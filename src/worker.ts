import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Disposable, JsonValue, OrcaWorkerApi } from 'orca/worker'
import {
  DEFAULT_BROWSER_PROFILE_PATH,
  defaultBrowserAuth,
  type BrowserAuthAdapter
} from './browser-auth'
import {
  discoverLocalAccounts,
  fetchAccountQuota,
  fetchSessionExpiry,
  type DiscoveredLocalAccount
} from './opendesign'
import type { AccountActionResult, AddAccountInput, UpdateAccountInput } from './protocol'
import {
  DEFAULT_API_BASE_URL,
  DEFAULT_POLL_INTERVAL_SECONDS,
  DEFAULT_SESSION_FILE_PATHS,
  MANUAL_REFRESH_COOLDOWN_MS,
  MAX_POLL_INTERVAL_SECONDS,
  QuotaError,
  SESSION_RENEW_LEAD_MS,
  SECRET_PREFIX,
  STORAGE_ACCOUNTS_KEY,
  STORAGE_ACTIVE_ACCOUNT_KEY,
  STORAGE_SNAPSHOT_KEY,
  accountDedupeKey,
  buildStatusBarPresentation,
  clampRetryAfterMs,
  formatUsd,
  isManagedAccountRecord,
  isPersistedCache,
  isQuotaSnapshot,
  normalizeDisplayText,
  normalizePollIntervalSeconds,
  normalizeStatusBarDisplay,
  parseCredentialInput,
  resolveActiveAccount,
  sessionRenewalDue,
  shortAccountLabel,
  type AccountView,
  type ManagedAccountRecord,
  type MultiAccountState,
  type PersistedCache,
  type QuotaErrorInfo,
  type QuotaSnapshot,
  type StatusBarDisplayMode
} from './quota'

export const DEFAULT_PLUGIN_KEYS = ['local.opendesign-quota'] as const
export const PANEL_ID = 'opendesign-quota'

export type PanelOpener = () => Promise<boolean>

export interface ResolveOrcaCliOptions {
  platform?: string
  execPath?: string
  fileExists?: (path: string) => boolean
}

export function resolveOrcaCliPath(options: ResolveOrcaCliOptions = {}): string {
  const platform = options.platform ?? process.platform
  const execPath = options.execPath ?? process.execPath
  const fileExists = options.fileExists ?? existsSync
  if (execPath) {
    const execDir = dirname(execPath)
    const candidates =
      platform === 'win32'
        ? [join(execDir, 'resources', 'bin', 'orca.exe')]
        : [
            join(execDir, 'resources', 'bin', 'orca'),
            join(execDir, '..', 'Resources', 'bin', 'orca')
          ]
    for (const candidate of candidates) {
      if (fileExists(candidate)) return candidate
    }
  }
  return platform === 'win32' ? 'orca.exe' : 'orca'
}

export function childEnvWithoutRunAsNode(env: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  const next: Record<string, string | undefined> = { ...env }
  delete next.ELECTRON_RUN_AS_NODE
  return next
}

function openPanelByKey(pluginKey: string, cliPath: string): Promise<boolean> {
  const { promise, resolve } = Promise.withResolvers<boolean>()
  try {
    const child = spawn(cliPath, ['plugin', 'open', pluginKey, '--panel', PANEL_ID], {
      stdio: 'ignore',
      windowsHide: true,
      env: childEnvWithoutRunAsNode()
    })
    let settled = false
    const finish = (ok: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      resolve(ok)
    }
    const timeout = setTimeout(() => {
      try {
        child.kill()
      } catch {}
      finish(false)
    }, 4000)
    const timer = timeout as unknown as { unref?: () => void }
    if (typeof timer.unref === 'function') timer.unref()
    child.once('error', () => finish(false))
    child.once('close', (code) => finish(code === 0))
  } catch {
    resolve(false)
  }
  return promise
}

const defaultPanelOpener: PanelOpener = async () => {
  const cliPath = resolveOrcaCliPath()
  for (const pluginKey of DEFAULT_PLUGIN_KEYS) {
    if (await openPanelByKey(pluginKey, cliPath)) return true
  }
  return false
}

export interface PollTimer {
  set(callback: () => void, ms: number): unknown
  clear(handle: unknown): void
}

export interface Poller {
  schedule(): void
  reschedule(): void
  cancel(): void
}

const defaultPollTimer: PollTimer = {
  set(callback, ms) {
    const handle = setTimeout(callback, ms)
    const timer = handle as unknown as { unref?: () => void }
    if (typeof timer.unref === 'function') timer.unref()
    return handle
  },
  clear(handle) {
    clearTimeout(handle as unknown as number)
  }
}

export function createPoller(
  intervalMs: () => number,
  onTick: () => unknown,
  timer: PollTimer = defaultPollTimer
): Poller {
  let handle: unknown = null
  let stopped = false
  const clearPending = (): void => {
    if (handle !== null) {
      timer.clear(handle)
      handle = null
    }
  }
  const schedule = (): void => {
    if (stopped || handle !== null) return
    handle = timer.set(() => {
      handle = null
      if (stopped) return
      let tick: Promise<unknown>
      try {
        tick = Promise.resolve(onTick())
      } catch {
        tick = Promise.resolve()
      }
      void tick
        .catch(() => {})
        .finally(() => {
          if (!stopped) schedule()
        })
    }, Math.max(1, intervalMs()))
  }
  return {
    schedule,
    reschedule() {
      if (stopped) return
      clearPending()
      schedule()
    },
    cancel() {
      stopped = true
      clearPending()
    }
  }
}

export function toErrorInfo(error: unknown): QuotaErrorInfo {
  if (error instanceof QuotaError) {
    const info: QuotaErrorInfo = { code: error.code, message: error.message }
    if (error.status !== undefined) info.status = error.status
    if (error.retryAfterMs !== undefined) info.retryAfterMs = error.retryAfterMs
    return info
  }
  return { code: 'unexpected_error', message: 'Unexpected error while refreshing OpenDesign quota.' }
}

function errorCode(error: unknown): string {
  if (error instanceof QuotaError) return error.code
  if (error instanceof Error) {
    if ('code' in error && typeof error.code === 'string' && error.code.length > 0) return error.code
    if (error.name.length > 0) return error.name
  }
  return 'error'
}

export function formatHostErrorDetail(error: unknown): string {
  const code = errorCode(error)
  if (!(error instanceof Error)) return code
  const detail = normalizeDisplayText(error.message, 200)
  if (detail.length === 0 || detail === code) return code
  return `${code}: ${detail}`
}

interface WorkerSettings {
  pollIntervalSeconds: number
  apiBaseUrl: string
  statusBarDisplay: StatusBarDisplayMode
  autoDiscoverLocal: boolean
  sessionFilePaths: string
  browserProfilePath: string
}

interface ActiveRefresh {
  controller: AbortController
  promise: Promise<MultiAccountState>
}

export interface StartWorkerOptions {
  timer?: PollTimer
  openPanel?: PanelOpener
  now?: () => number
  fetchQuota?: typeof fetchAccountQuota
  fetchSession?: typeof fetchSessionExpiry
  discoverLocal?: typeof discoverLocalAccounts
  browserAuth?: BrowserAuthAdapter
}

export function startWorker(orca: OrcaWorkerApi, options: StartWorkerOptions = {}): () => void {
  const timer = options.timer ?? defaultPollTimer
  const openPanel = options.openPanel ?? defaultPanelOpener
  const now = options.now ?? Date.now
  const fetchQuotaFn = options.fetchQuota ?? fetchAccountQuota
  const fetchSessionFn = options.fetchSession ?? fetchSessionExpiry
  const discoverLocalFn = options.discoverLocal ?? discoverLocalAccounts
  const browserAuth = options.browserAuth ?? defaultBrowserAuth

  let managedAccounts: ManagedAccountRecord[] = []
  let localAccounts: DiscoveredLocalAccount[] = []
  let snapshotMap: Record<string, QuotaSnapshot> = {}
  let errorMap: Record<string, QuotaErrorInfo> = {}
  let refreshingSet = new Set<string>()
  let activeAccountId: string | null = null
  let statusBarDisplay: StatusBarDisplayMode = 'remaining'
  let lastAttemptAt: number | null = null
  let globalError: QuotaErrorInfo | null = null
  let isRefreshingAll = false
  let browserLoginPending = false
  let browserLoginError: QuotaErrorInfo | null = null
  let browserLock: Promise<unknown> = Promise.resolve()
  const localSessionState = new Map<string, { sessionExpiresAt: number | null; sessionCheckedAt: number }>()

  let active: ActiveRefresh | null = null
  let disposed = false
  let pollIntervalMs = DEFAULT_POLL_INTERVAL_SECONDS * 1000
  let settingsRevision = 0
  let rerunNeeded = false
  let nextPollDelayMs: number | null = null
  let consecutiveErrors = 0
  let backoffActive = false
  const disposables: Disposable[] = []
  let settingsDisposable: Disposable | null = null

  const poller = createPoller(
    () => {
      if (nextPollDelayMs !== null) {
        const delay = nextPollDelayMs
        nextPollDelayMs = null
        return delay
      }
      return pollIntervalMs
    },
    () => refresh({ broadcast: true }),
    timer
  )

  async function readSettings(): Promise<WorkerSettings> {
    const [pollVal, apiVal, displayVal, autoVal, pathsVal, profileVal] = await Promise.all([
      orca.settings.get('pollIntervalSeconds').catch(() => undefined),
      orca.settings.get('apiBaseUrl').catch(() => undefined),
      orca.settings.get('statusBarDisplay').catch(() => undefined),
      orca.settings.get('autoDiscoverLocal').catch(() => undefined),
      orca.settings.get('sessionFilePaths').catch(() => undefined),
      orca.settings.get('browserProfilePath').catch(() => undefined)
    ])
    const apiBaseUrl =
      typeof apiVal === 'string' && apiVal.trim().length > 0 ? apiVal.trim() : DEFAULT_API_BASE_URL
    const sessionFilePaths =
      typeof pathsVal === 'string' ? pathsVal : DEFAULT_SESSION_FILE_PATHS
    const browserProfilePath =
      typeof profileVal === 'string' && profileVal.trim().length > 0
        ? profileVal.trim()
        : DEFAULT_BROWSER_PROFILE_PATH
    return {
      pollIntervalSeconds: normalizePollIntervalSeconds(pollVal),
      apiBaseUrl,
      statusBarDisplay: normalizeStatusBarDisplay(displayVal),
      autoDiscoverLocal: typeof autoVal === 'boolean' ? autoVal : true,
      sessionFilePaths,
      browserProfilePath
    }
  }

  function buildAccountViews(): AccountView[] {
    const views: AccountView[] = []
    const managedKeys = new Set<string>()
    const managedEmails = new Set<string>()

    for (const rec of managedAccounts) {
      const snap = snapshotMap[rec.id] ?? null
      const err = errorMap[rec.id] ?? null
      const email = snap?.email ?? rec.email
      const workspaceId = snap?.workspaceId ?? rec.workspaceId
      const workspaceName = snap?.workspaceName ?? rec.workspaceName
      const key = accountDedupeKey({ email, workspaceId })
      if (key) managedKeys.add(key)
      if (email) managedEmails.add(email.trim().toLowerCase())
      views.push({
        id: rec.id,
        label: rec.label || shortAccountLabel({ label: '', email, workspaceName }),
        source: 'managed',
        sourceDetail: null,
        authType: rec.authType,
        email,
        workspaceId,
        workspaceName,
        apiBaseUrl: rec.apiBaseUrl,
        enabled: rec.enabled,
        addedAt: rec.addedAt,
        snapshot: snap,
        error: err,
        updatedAt: snap?.fetchedAt ?? null,
        refreshing: refreshingSet.has(rec.id),
        browserManaged: Boolean(rec.browserManaged),
        sessionExpiresAt: rec.sessionExpiresAt ?? null
      })
    }

    for (const loc of localAccounts) {
      const snap = snapshotMap[loc.id] ?? null
      const err = errorMap[loc.id] ?? null
      const email = snap?.email ?? loc.email
      const workspaceId = snap?.workspaceId ?? loc.workspaceId
      const workspaceName = snap?.workspaceName ?? null
      const key = accountDedupeKey({ email, workspaceId })
      if (key && managedKeys.has(key)) continue
      // A trusted file entry without a workspace is just another copy of the
      // same person's session; once a managed account exists it supersedes it.
      if (!workspaceId && email && managedEmails.has(email.trim().toLowerCase())) continue
      views.push({
        id: loc.id,
        label: loc.label || shortAccountLabel({ label: '', email, workspaceName }),
        source: 'local',
        sourceDetail: loc.sourceDetail,
        authType: loc.authType,
        email,
        workspaceId,
        workspaceName,
        apiBaseUrl: loc.apiUrl,
        enabled: true,
        addedAt: null,
        snapshot: snap,
        error: err,
        updatedAt: snap?.fetchedAt ?? null,
        refreshing: refreshingSet.has(loc.id)
      })
    }

    return views
  }

  function getState(): MultiAccountState {
    const accounts = buildAccountViews()
    const resolved = resolveActiveAccount(accounts, activeAccountId)
    let latestUpdated: number | null = null
    for (const acc of accounts) {
      if (acc.updatedAt !== null && (latestUpdated === null || acc.updatedAt > latestUpdated)) {
        latestUpdated = acc.updatedAt
      }
    }
    return {
      accounts,
      activeAccountId,
      resolvedActiveId: resolved?.id ?? null,
      statusBarDisplay,
      updatedAt: latestUpdated,
      lastAttemptAt,
      refreshing: isRefreshingAll || refreshingSet.size > 0,
      globalError,
      browserLoginPending,
      browserLoginError
    }
  }

  async function updateStatusBar(): Promise<void> {
    try {
      await orca.host.call('statusBar.update', buildStatusBarPresentation(getState()))
    } catch (error) {
      orca.log(`OpenDesign quota status bar update failed (${formatHostErrorDetail(error)}).`)
    }
  }

  function postState(): void {
    if (disposed) return
    orca.panels.post('quota.changed', getState())
  }

  async function persistAccounts(): Promise<void> {
    try {
      await orca.storage.set(STORAGE_ACCOUNTS_KEY, managedAccounts as unknown as JsonValue)
    } catch (error) {
      orca.log(`OpenDesign accounts persist failed (${errorCode(error)}).`)
    }
  }

  async function persistCache(): Promise<void> {
    const cache: PersistedCache = {
      version: 1,
      snapshots: snapshotMap,
      updatedAt: now()
    }
    try {
      await orca.storage.set(STORAGE_SNAPSHOT_KEY, cache as unknown as JsonValue)
    } catch (error) {
      orca.log(`OpenDesign quota cache write failed (${errorCode(error)}).`)
    }
  }

  async function persistActiveAccount(): Promise<void> {
    try {
      await orca.storage.set(STORAGE_ACTIVE_ACCOUNT_KEY, activeAccountId)
    } catch (error) {
      orca.log(`OpenDesign active account persist failed (${errorCode(error)}).`)
    }
  }

  function applyPollDelayForOutcome(allFailed: boolean, maxRetryAfterMs: number | null): void {
    if (allFailed) {
      consecutiveErrors += 1
      const maxPollMs = MAX_POLL_INTERVAL_SECONDS * 1000
      const expBackoffMs = Math.min(maxPollMs, pollIntervalMs * Math.pow(2, Math.min(consecutiveErrors, 10)))
      const retryAfterMs = clampRetryAfterMs(maxRetryAfterMs)
      nextPollDelayMs = retryAfterMs !== null ? Math.max(expBackoffMs, retryAfterMs) : expBackoffMs
      backoffActive = true
      poller.reschedule()
    } else {
      consecutiveErrors = 0
      if (backoffActive) {
        backoffActive = false
        nextPollDelayMs = null
        poller.reschedule()
      }
    }
  }

  function withBrowserLock<T>(task: () => Promise<T>): Promise<T> {
    const next = browserLock.then(task, task)
    browserLock = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  /**
   * better-auth only moves a session forward when it is fetched after
   * `updateAge`; a cookie replayed into a live session therefore stays valid
   * forever. This is the quiet counterpart to "Browser Login": while the
   * plugin runs, sessions do not silently age out.
   */
  async function renewSessionIfDue(
    rec: ManagedAccountRecord,
    credential: string,
    settings: WorkerSettings,
    signal: AbortSignal
  ): Promise<void> {
    if (rec.authType !== 'cookie' || browserLoginPending) return
    if (!sessionRenewalDue(rec, now())) return
    try {
      const info = await fetchSessionFn({
        credential,
        apiBaseUrl: rec.apiBaseUrl,
        defaultApiBaseUrl: settings.apiBaseUrl,
        signal
      })
      if (signal.aborted || disposed) return
      rec.sessionCheckedAt = now()
      rec.sessionExpiresAt = info.expiresAt
      await persistAccounts()
      if (info.expiresAt === null) {
        orca.log(`OpenDesign [${shortAccountLabel(rec)}] session is no longer valid; run Browser Login.`)
      } else if (info.expiresAt > now() + SESSION_RENEW_LEAD_MS) {
        orca.log(
          `OpenDesign [${shortAccountLabel(rec)}] session renewed until ${new Date(info.expiresAt).toISOString()}.`
        )
      }
    } catch (error) {
      if (signal.aborted || disposed) return
      rec.sessionCheckedAt = now()
      void persistAccounts()
      orca.log(
        `OpenDesign [${shortAccountLabel(rec)}] session renewal failed (${formatHostErrorDetail(error)}).`
      )
    }
  }

  async function fetchSingleManaged(
    rec: ManagedAccountRecord,
    settings: WorkerSettings,
    signal: AbortSignal
  ): Promise<{ ok: boolean; error?: QuotaErrorInfo }> {
    const defaultApiBaseUrl = settings.apiBaseUrl
    const secret = await orca.secrets.get(`${SECRET_PREFIX}${rec.id}`).catch(() => null)
    if (!secret || !secret.trim()) {
      const info: QuotaErrorInfo = {
        code: 'missing_key',
        message: 'Stored credential is missing. Please update this account.'
      }
      errorMap[rec.id] = info
      return { ok: false, error: info }
    }

    await renewSessionIfDue(rec, secret, settings, signal)
    if (signal.aborted || disposed) return { ok: false }

    try {
      const snap = await fetchQuotaFn({
        authType: rec.authType,
        credential: secret,
        workspaceId: rec.workspaceId,
        fallbackEmail: rec.email,
        apiBaseUrl: rec.apiBaseUrl,
        defaultApiBaseUrl,
        signal,
        now
      })
      if (signal.aborted || disposed) return { ok: false }
      snapshotMap[rec.id] = snap
      delete errorMap[rec.id]
      // Enrich metadata from response when changed
      let dirty = false
      if (snap.email && snap.email !== rec.email) {
        rec.email = snap.email
        dirty = true
      }
      if (snap.workspaceName && snap.workspaceName !== rec.workspaceName) {
        rec.workspaceName = snap.workspaceName
        dirty = true
      }
      if (!rec.workspaceId && snap.workspaceId) {
        rec.workspaceId = snap.workspaceId
        dirty = true
      }
      if (dirty) void persistAccounts()
      return { ok: true }
    } catch (error) {
      if (signal.aborted || disposed) return { ok: false }
      const info = toErrorInfo(error)
      if (rec.authType === 'cookie' && info.code === 'unauthorized') {
        info.message =
          'OpenDesign session expired (HTTP 401). Run "Browser Login" to sign in again.'
      }
      errorMap[rec.id] = info
      orca.log(`OpenDesign [${shortAccountLabel(rec)}] refresh failed: ${info.code}: ${info.message}`)
      return { ok: false, error: info }
    }
  }

  async function fetchSingleLocal(
    loc: DiscoveredLocalAccount,
    settings: WorkerSettings,
    signal: AbortSignal
  ): Promise<{ ok: boolean; error?: QuotaErrorInfo }> {
    if (loc.authType === 'cookie' && !browserLoginPending) {
      // File-backed accounts are read-only here, but the shared server session
      // can still be kept alive while the plugin runs.
      const state = localSessionState.get(loc.id)
      if (sessionRenewalDue(state ?? {}, now())) {
        try {
          const info = await fetchSessionFn({
            credential: loc.credential,
            apiBaseUrl: loc.apiUrl,
            defaultApiBaseUrl: settings.apiBaseUrl,
            signal
          })
          if (signal.aborted || disposed) return { ok: false }
          localSessionState.set(loc.id, { sessionExpiresAt: info.expiresAt, sessionCheckedAt: now() })
        } catch {
          localSessionState.set(loc.id, {
            sessionExpiresAt: state?.sessionExpiresAt ?? null,
            sessionCheckedAt: now()
          })
        }
      }
    }
    try {
      const snap = await fetchQuotaFn({
        authType: loc.authType,
        credential: loc.credential,
        workspaceId: loc.workspaceId,
        fallbackEmail: loc.email,
        apiBaseUrl: loc.apiUrl,
        defaultApiBaseUrl: settings.apiBaseUrl,
        signal,
        now
      })
      if (signal.aborted || disposed) return { ok: false }
      snapshotMap[loc.id] = snap
      delete errorMap[loc.id]
      return { ok: true }
    } catch (error) {
      if (signal.aborted || disposed) return { ok: false }
      const info = toErrorInfo(error)
      if (loc.authType === 'cookie' && info.code === 'unauthorized') {
        info.message =
          'OpenDesign session from the local session file expired (HTTP 401). Run "Browser Login" to sign in again.'
      }
      errorMap[loc.id] = info
      orca.log(`OpenDesign [${loc.label}] refresh failed: ${info.code}: ${info.message}`)
      return { ok: false, error: info }
    }
  }

  function beginRefresh(broadcast: boolean, targetAccountId?: string): Promise<MultiAccountState> {
    if (disposed) return Promise.resolve(getState())
    rerunNeeded = false
    const revision = settingsRevision
    const controller = new AbortController()
    const attemptAt = now()
    lastAttemptAt = attemptAt
    if (!targetAccountId) isRefreshingAll = true

    const run = (async (): Promise<MultiAccountState> => {
      try {
        const settings = await readSettings()
        if (revision !== settingsRevision || controller.signal.aborted || disposed) return getState()
        statusBarDisplay = settings.statusBarDisplay
        const nextPollMs = settings.pollIntervalSeconds * 1000
        if (nextPollMs !== pollIntervalMs) {
          pollIntervalMs = nextPollMs
          poller.reschedule()
        }

        if (settings.autoDiscoverLocal) {
          const discovered = await discoverLocalFn({ pathsText: settings.sessionFilePaths })
          if (revision !== settingsRevision || controller.signal.aborted || disposed) return getState()
          localAccounts = discovered.accounts
          globalError =
            discovered.errors.length > 0 && managedAccounts.length === 0 && localAccounts.length === 0
              ? { code: 'invalid_config', message: discovered.errors.join(' · ') }
              : null
        } else {
          localAccounts = []
          globalError = null
        }

        const targetsManaged = managedAccounts.filter((r) => r.enabled && (!targetAccountId || r.id === targetAccountId))
        const targetsLocal = localAccounts.filter((l) => !targetAccountId || l.id === targetAccountId)

        const idsToFetch = [...targetsManaged.map((m) => m.id), ...targetsLocal.map((l) => l.id)]
        for (const id of idsToFetch) refreshingSet.add(id)
        if (broadcast) postState()

        const tasks: Promise<{ ok: boolean; error?: QuotaErrorInfo }>[] = []
        for (const rec of targetsManaged) {
          tasks.push(
            fetchSingleManaged(rec, settings, controller.signal).finally(() => {
              refreshingSet.delete(rec.id)
            })
          )
        }
        for (const loc of targetsLocal) {
          tasks.push(
            fetchSingleLocal(loc, settings, controller.signal).finally(() => {
              refreshingSet.delete(loc.id)
            })
          )
        }

        const outcomes = await Promise.all(tasks)
        if (revision !== settingsRevision || controller.signal.aborted || disposed) return getState()

        const anySuccess = outcomes.some((o) => o.ok)
        const allFailed = outcomes.length > 0 && !anySuccess
        let maxRetryAfterMs: number | null = null
        for (const o of outcomes) {
          if (o.error?.code === 'rate_limited' && o.error.retryAfterMs !== undefined) {
            maxRetryAfterMs = Math.max(maxRetryAfterMs ?? 0, o.error.retryAfterMs)
          }
        }

        if (anySuccess) {
          await persistCache()
        }
        if (!targetAccountId) {
          applyPollDelayForOutcome(allFailed, maxRetryAfterMs)
        }
        isRefreshingAll = false
        await updateStatusBar()
        if (broadcast && revision === settingsRevision && !controller.signal.aborted && !disposed) {
          postState()
        }
      } catch (error) {
        if (revision === settingsRevision && !controller.signal.aborted && !disposed) {
          globalError = toErrorInfo(error)
          isRefreshingAll = false
          refreshingSet.clear()
          orca.log(`OpenDesign refresh failed: ${globalError.code}: ${globalError.message}`)
          applyPollDelayForOutcome(true, globalError.retryAfterMs ?? null)
          await updateStatusBar()
          if (broadcast) postState()
        }
      } finally {
        if (revision === settingsRevision && !controller.signal.aborted) {
          isRefreshingAll = false
          refreshingSet.clear()
        }
      }
      return getState()
    })()

    const promise = run.finally(() => {
      if (active?.controller === controller) {
        active = null
        if (!disposed && rerunNeeded) {
          rerunNeeded = false
          void beginRefresh(true)
        }
      }
    })
    active = { controller, promise }
    return promise
  }

  function refresh(opts: { broadcast: boolean; manual?: boolean; accountId?: string }): Promise<MultiAccountState> {
    if (disposed) return Promise.resolve(getState())
    if (active) {
      if (!rerunNeeded) {
        return active.promise.then((current) => {
          if (opts.broadcast && !disposed) postState()
          return current
        })
      }
      return active.promise.then(() => refresh(opts))
    }
    if (opts.manual && !opts.accountId && lastAttemptAt !== null) {
      const elapsed = now() - lastAttemptAt
      if (elapsed >= 0 && elapsed < MANUAL_REFRESH_COOLDOWN_MS) {
        return Promise.resolve(getState())
      }
    }
    return beginRefresh(opts.broadcast, opts.accountId)
  }

  function invalidateSettings(): void {
    settingsRevision += 1
    rerunNeeded = true
    consecutiveErrors = 0
    backoffActive = false
    nextPollDelayMs = null
    if (active) {
      active.controller.abort()
    } else if (!disposed) {
      void beginRefresh(true)
    }
  }

  async function handleAddAccount(input: AddAccountInput): Promise<AccountActionResult> {
    let parsedCred: ReturnType<typeof parseCredentialInput>
    try {
      parsedCred = parseCredentialInput(input.credential, input.authType ?? 'auto')
    } catch (error) {
      return { ok: false, state: getState(), error: toErrorInfo(error) }
    }

    const settings = await readSettings()
    const workspaceId = input.workspaceId?.trim() || parsedCred.workspaceId || null
    const apiBaseUrl = input.apiBaseUrl?.trim() || parsedCred.apiUrl || null

    let snapshot: QuotaSnapshot
    try {
      snapshot = await fetchQuotaFn({
        authType: parsedCred.authType,
        credential: parsedCred.credential,
        workspaceId,
        fallbackEmail: parsedCred.email,
        apiBaseUrl,
        defaultApiBaseUrl: settings.apiBaseUrl,
        now
      })
    } catch (error) {
      return { ok: false, state: getState(), error: toErrorInfo(error) }
    }

    const id = randomUUID()
    try {
      await orca.secrets.set(`${SECRET_PREFIX}${id}`, parsedCred.credential)
    } catch (error) {
      return {
        ok: false,
        state: getState(),
        error: { code: 'secrets_failed', message: `Could not store credential securely (${errorCode(error)}).` }
      }
    }

    const label =
      input.label?.trim() ||
      parsedCred.label ||
      (snapshot.email ? snapshot.email.split('@')[0] ?? snapshot.email : snapshot.workspaceName ?? 'OpenDesign')

    const record: ManagedAccountRecord = {
      id,
      label,
      authType: parsedCred.authType,
      email: snapshot.email ?? parsedCred.email,
      workspaceId: snapshot.workspaceId,
      workspaceName: snapshot.workspaceName,
      apiBaseUrl,
      enabled: true,
      addedAt: now()
    }
    managedAccounts = [...managedAccounts, record]
    snapshotMap[id] = snapshot
    delete errorMap[id]
    if (!activeAccountId) {
      activeAccountId = id
      await persistActiveAccount()
    }
    await persistAccounts()
    await persistCache()
    await updateStatusBar()
    postState()
    return { ok: true, state: getState(), accountId: id }
  }

  async function handleUpdateAccount(input: UpdateAccountInput): Promise<AccountActionResult> {
    const rec = managedAccounts.find((a) => a.id === input.accountId)
    if (!rec) {
      return {
        ok: false,
        state: getState(),
        error: { code: 'not_found', message: 'Account not found.' }
      }
    }

    const settings = await readSettings()
    let nextAuthType = rec.authType
    let nextCredential: string | null = null
    let parsedEmail = rec.email
    let parsedWorkspace = input.workspaceId !== undefined ? input.workspaceId.trim() || null : rec.workspaceId
    let parsedApiUrl = input.apiBaseUrl !== undefined ? input.apiBaseUrl.trim() || null : rec.apiBaseUrl

    if (input.credential && input.credential.trim().length > 0) {
      try {
        const parsed = parseCredentialInput(input.credential, input.authType ?? 'auto')
        nextAuthType = parsed.authType
        nextCredential = parsed.credential
        parsedEmail = parsed.email ?? parsedEmail
        parsedWorkspace = input.workspaceId?.trim() || parsed.workspaceId || parsedWorkspace
        parsedApiUrl = input.apiBaseUrl?.trim() || parsed.apiUrl || parsedApiUrl
      } catch (error) {
        return { ok: false, state: getState(), error: toErrorInfo(error) }
      }
    } else {
      nextCredential = await orca.secrets.get(`${SECRET_PREFIX}${rec.id}`).catch(() => null)
    }

    if (!nextCredential) {
      return {
        ok: false,
        state: getState(),
        error: { code: 'missing_key', message: 'Missing credential for this account. Please enter a new credential.' }
      }
    }

    let snapshot: QuotaSnapshot
    try {
      snapshot = await fetchQuotaFn({
        authType: nextAuthType,
        credential: nextCredential,
        workspaceId: parsedWorkspace,
        fallbackEmail: parsedEmail,
        apiBaseUrl: parsedApiUrl,
        defaultApiBaseUrl: settings.apiBaseUrl,
        now
      })
    } catch (error) {
      return { ok: false, state: getState(), error: toErrorInfo(error) }
    }

    if (input.credential && input.credential.trim().length > 0) {
      try {
        await orca.secrets.set(`${SECRET_PREFIX}${rec.id}`, nextCredential)
      } catch (error) {
        return {
          ok: false,
          state: getState(),
          error: { code: 'secrets_failed', message: `Could not store credential securely (${errorCode(error)}).` }
        }
      }
    }

    rec.authType = nextAuthType
    if (input.label !== undefined && input.label.trim().length > 0) rec.label = input.label.trim()
    rec.email = snapshot.email ?? parsedEmail
    rec.workspaceId = snapshot.workspaceId
    rec.workspaceName = snapshot.workspaceName
    rec.apiBaseUrl = parsedApiUrl

    snapshotMap[rec.id] = snapshot
    delete errorMap[rec.id]
    await persistAccounts()
    await persistCache()
    await updateStatusBar()
    postState()
    return { ok: true, state: getState(), accountId: rec.id }
  }

  async function handleRemoveAccount(accountId: string): Promise<MultiAccountState> {
    const exists = managedAccounts.some((a) => a.id === accountId)
    if (!exists) return getState()
    managedAccounts = managedAccounts.filter((a) => a.id !== accountId)
    delete snapshotMap[accountId]
    delete errorMap[accountId]
    refreshingSet.delete(accountId)
    await orca.secrets.delete(`${SECRET_PREFIX}${accountId}`).catch(() => {})
    if (activeAccountId === accountId) {
      activeAccountId = null
      await persistActiveAccount()
    }
    await persistAccounts()
    await persistCache()
    await updateStatusBar()
    postState()
    return getState()
  }

  async function handleSelectAccount(accountId: string | null): Promise<MultiAccountState> {
    activeAccountId = accountId && accountId.trim().length > 0 ? accountId.trim() : null
    await persistActiveAccount()
    await updateStatusBar()
    postState()
    return getState()
  }

  async function handleToggleAccount(accountId: string, enabled: boolean): Promise<MultiAccountState> {
    const rec = managedAccounts.find((a) => a.id === accountId)
    if (!rec) return getState()
    rec.enabled = enabled
    if (!enabled && activeAccountId === accountId) {
      activeAccountId = null
      await persistActiveAccount()
    }
    await persistAccounts()
    await updateStatusBar()
    postState()
    return getState()
  }

  async function cycleAccount(): Promise<string> {
    const enabled = buildAccountViews().filter((a) => a.enabled)
    if (enabled.length === 0) return 'OpenDesign Quota: no accounts configured.'
    if (enabled.length === 1) {
      const only = enabled[0]!
      await handleSelectAccount(only.id)
      return `OpenDesign Quota: ${shortAccountLabel(only)} (only account).`
    }
    const current = resolveActiveAccount(enabled, activeAccountId)
    const idx = current ? enabled.findIndex((a) => a.id === current.id) : -1
    const next = enabled[(idx + 1) % enabled.length]!
    await handleSelectAccount(next.id)
    const balance = next.snapshot ? ` · ${formatUsd(next.snapshot.wallet.balanceUsd)}` : ''
    return `OpenDesign Quota: switched to ${shortAccountLabel(next)}${balance}.`
  }

  async function runBrowserLogin(accountId?: string): Promise<void> {
    const settings = await readSettings()
    const requested = accountId ? managedAccounts.find((a) => a.id === accountId) ?? null : null
    if (requested && requested.authType === 'cookie') {
      // The account's own cookie may still be alive; refreshing is enough and
      // saves the person a pointless second sign-in window.
      const stored = await orca.secrets.get(`${SECRET_PREFIX}${requested.id}`).catch(() => null)
      if (stored && stored.trim()) {
        try {
          const info = await fetchSessionFn({
            credential: stored,
            apiBaseUrl: requested.apiBaseUrl,
            defaultApiBaseUrl: settings.apiBaseUrl
          })
          if (info.expiresAt !== null && info.expiresAt > now() + SESSION_RENEW_LEAD_MS) {
            const snapshot = await fetchQuotaFn({
              authType: 'cookie',
              credential: stored,
              workspaceId: requested.workspaceId,
              fallbackEmail: requested.email,
              apiBaseUrl: requested.apiBaseUrl,
              defaultApiBaseUrl: settings.apiBaseUrl,
              now
            })
            if (disposed) return
            requested.browserManaged = true
            requested.sessionExpiresAt = info.expiresAt
            requested.sessionCheckedAt = now()
            requested.email = snapshot.email ?? requested.email
            requested.workspaceId = snapshot.workspaceId ?? requested.workspaceId
            requested.workspaceName = snapshot.workspaceName ?? requested.workspaceName
            snapshotMap[requested.id] = snapshot
            delete errorMap[requested.id]
            browserLoginError = null
            await persistAccounts()
            await persistCache()
            await updateStatusBar()
            orca.log(
              `OpenDesign [${shortAccountLabel(requested)}] session is healthy; refreshed quota instead of signing in again.`
            )
            return
          }
        } catch (error) {
          orca.log(
            `OpenDesign [${shortAccountLabel(requested)}] session pre-check failed (${formatHostErrorDetail(error)}); opening the sign-in browser.`
          )
        }
      }
    }
    const holder: { snapshot: QuotaSnapshot | null } = { snapshot: null }
    const session = await withBrowserLock(() =>
      browserAuth.login({
        profilePath: settings.browserProfilePath,
        verify: async (cookie) => {
          holder.snapshot = await fetchQuotaFn({
            authType: 'cookie',
            credential: cookie,
            defaultApiBaseUrl: settings.apiBaseUrl,
            now
          })
        }
      })
    )
    const snapshot = holder.snapshot
    if (!snapshot) throw new QuotaError('browser_session_empty', 'The browser profile returned no quota data.')
    if (disposed) return

    const sessionExpiry = await fetchSessionFn({
      credential: session.cookie,
      defaultApiBaseUrl: settings.apiBaseUrl
    }).catch(() => ({ expiresAt: null, createdAt: null, updatedAt: null }))
    if (disposed) return

    const requestedId = accountId?.trim() || null
    const normalizedEmail = (snapshot.email ?? '').trim().toLowerCase()
    let target = requestedId ? managedAccounts.find((a) => a.id === requestedId) ?? null : null
    if (!target && normalizedEmail) {
      target = managedAccounts.find((a) => (a.email ?? '').trim().toLowerCase() === normalizedEmail) ?? null
    }

    if (target) {
      await orca.secrets.set(`${SECRET_PREFIX}${target.id}`, session.cookie)
      target.authType = 'cookie'
      target.browserManaged = true
      target.sessionExpiresAt = sessionExpiry.expiresAt
      target.sessionCheckedAt = now()
      target.email = snapshot.email ?? target.email
      target.workspaceId = snapshot.workspaceId ?? target.workspaceId
      target.workspaceName = snapshot.workspaceName ?? target.workspaceName
      snapshotMap[target.id] = snapshot
      delete errorMap[target.id]
      await persistAccounts()
      orca.log(`OpenDesign [${shortAccountLabel(target)}] signed in through the browser (${session.count} cookie(s)).`)
    } else {
      const id = randomUUID()
      const label =
        snapshot.email && snapshot.email.includes('@')
          ? snapshot.email.split('@')[0] ?? snapshot.email
          : snapshot.workspaceName ?? 'OpenDesign'
      await orca.secrets.set(`${SECRET_PREFIX}${id}`, session.cookie)
      const record: ManagedAccountRecord = {
        id,
        label,
        authType: 'cookie',
        email: snapshot.email,
        workspaceId: snapshot.workspaceId,
        workspaceName: snapshot.workspaceName,
        apiBaseUrl: null,
        enabled: true,
        addedAt: now(),
        browserManaged: true,
        sessionExpiresAt: sessionExpiry.expiresAt,
        sessionCheckedAt: now()
      }
      managedAccounts = [...managedAccounts, record]
      snapshotMap[id] = snapshot
      delete errorMap[id]
      if (!activeAccountId) {
        activeAccountId = id
        await persistActiveAccount()
      }
      await persistAccounts()
      orca.log(`OpenDesign [${shortAccountLabel(record)}] signed in through the browser (${session.count} cookie(s)).`)
    }

    browserLoginError = null
    await persistCache()
    await updateStatusBar()
  }

  function startBrowserLogin(accountId?: string): boolean {
    if (disposed || browserLoginPending) return false
    browserLoginPending = true
    browserLoginError = null
    postState()
    void runBrowserLogin(accountId)
      .catch((error: unknown) => {
        browserLoginError = toErrorInfo(error)
        orca.log(`OpenDesign browser sign-in failed: ${browserLoginError.code}: ${browserLoginError.message}`)
      })
      .finally(() => {
        if (disposed) return
        browserLoginPending = false
        void updateStatusBar()
        postState()
      })
    return true
  }

  async function bootstrap(): Promise<void> {
    const revision = settingsRevision
    let freshCacheRemainingMs: number | null = null
    try {
      const settings = await readSettings()
      pollIntervalMs = settings.pollIntervalSeconds * 1000
      statusBarDisplay = settings.statusBarDisplay

      const [storedAccounts, storedActive, storedCache] = await Promise.all([
        orca.storage.get(STORAGE_ACCOUNTS_KEY).catch(() => null),
        orca.storage.get(STORAGE_ACTIVE_ACCOUNT_KEY).catch(() => null),
        orca.storage.get(STORAGE_SNAPSHOT_KEY).catch(() => null)
      ])

      if (Array.isArray(storedAccounts)) {
        managedAccounts = storedAccounts.flatMap((value) =>
          isManagedAccountRecord(value) ? [value] : []
        )
      }
      if (typeof storedActive === 'string' && storedActive.trim().length > 0) {
        activeAccountId = storedActive.trim()
      }
      if (isPersistedCache(storedCache)) {
        for (const [id, snap] of Object.entries(storedCache.snapshots)) {
          if (isQuotaSnapshot(snap)) snapshotMap[id] = snap
        }
        const age = now() - storedCache.updatedAt
        if (Object.keys(snapshotMap).length > 0 && age >= 0 && age < pollIntervalMs) {
          freshCacheRemainingMs = Math.max(1, pollIntervalMs - age)
        }
      }

      if (settings.autoDiscoverLocal) {
        const discovered = await discoverLocalFn({ pathsText: settings.sessionFilePaths })
        if (!disposed && revision === settingsRevision) {
          localAccounts = discovered.accounts
        }
      }

      if (!disposed && revision === settingsRevision) {
        await updateStatusBar()
      }
    } catch (error) {
      orca.log(`OpenDesign quota startup failed (${errorCode(error)}).`)
    }
    if (disposed) return
    if (freshCacheRemainingMs !== null) {
      nextPollDelayMs = freshCacheRemainingMs
      poller.schedule()
      return
    }
    poller.schedule()
    void refresh({ broadcast: true })
  }

  const ready = bootstrap()

  disposables.push(
    orca.panels.handle('quota.get', async () => {
      await ready
      return getState()
    })
  )
  disposables.push(
    orca.panels.handle('quota.refresh', async (input) => {
      await ready
      return refresh({ broadcast: true, manual: true, accountId: input?.accountId })
    })
  )
  disposables.push(
    orca.panels.handle('account.add', async (input) => {
      await ready
      return handleAddAccount(input)
    })
  )
  disposables.push(
    orca.panels.handle('account.update', async (input) => {
      await ready
      return handleUpdateAccount(input)
    })
  )
  disposables.push(
    orca.panels.handle('account.remove', async (input) => {
      await ready
      return handleRemoveAccount(input.accountId)
    })
  )
  disposables.push(
    orca.panels.handle('account.select', async (input) => {
      await ready
      return handleSelectAccount(input.accountId)
    })
  )
  disposables.push(
    orca.panels.handle('account.toggle', async (input) => {
      await ready
      return handleToggleAccount(input.accountId, input.enabled)
    })
  )
  disposables.push(
    orca.panels.handle('browser.login', async (input) => {
      await ready
      startBrowserLogin(input?.accountId)
      return getState()
    })
  )

  disposables.push(
    orca.commands.register('refresh', async () => {
      await ready
      const next = await refresh({ broadcast: true, manual: true })
      const okCount = next.accounts.filter((a) => a.snapshot && !a.error).length
      const errCount = next.accounts.filter((a) => a.error).length
      if (next.accounts.length === 0) return 'OpenDesign Quota: no accounts configured.'
      if (errCount > 0) return `OpenDesign Quota: ${okCount} ok, ${errCount} error(s).`
      return `OpenDesign Quota: refreshed ${okCount} account(s).`
    })
  )
  disposables.push(
    orca.commands.register('openPanel', async () => {
      const openedPromise = openPanel().catch(() => false)
      await ready
      const current = getState()
      const age = current.updatedAt !== null ? now() - current.updatedAt : Number.POSITIVE_INFINITY
      const needsRefresh = current.accounts.length > 0 && (current.updatedAt === null || age < 0 || age >= pollIntervalMs)
      if (needsRefresh) {
        const [opened] = await Promise.all([openedPromise, refresh({ broadcast: true })])
        return opened ? 'OpenDesign Quota panel opened and refreshed.' : 'OpenDesign Quota refreshed.'
      }
      const opened = await openedPromise
      return opened ? 'OpenDesign Quota panel opened.' : 'Open the OpenDesign Quota panel from the right sidebar.'
    })
  )
  disposables.push(
    orca.commands.register('cycleAccount', async () => {
      await ready
      return cycleAccount()
    })
  )
  disposables.push(
    orca.commands.register('browserLogin', async () => {
      await ready
      if (!startBrowserLogin()) return 'OpenDesign Quota: a browser sign-in is already in progress.'
      return 'OpenDesign Quota: browser sign-in started. Finish signing in, then quota refreshes automatically.'
    })
  )

  settingsDisposable = orca.settings.onDidChange(({ key }) => {
    if (disposed) return
    if (key === 'pollIntervalSeconds') {
      void readSettings()
        .then((settings) => {
          if (disposed) return
          pollIntervalMs = settings.pollIntervalSeconds * 1000
          poller.reschedule()
        })
        .catch(() => {})
    } else if (key === 'statusBarDisplay') {
      void readSettings()
        .then((settings) => {
          if (disposed) return
          statusBarDisplay = settings.statusBarDisplay
          void updateStatusBar()
          postState()
        })
        .catch(() => {})
    } else if (key === 'apiBaseUrl' || key === 'autoDiscoverLocal' || key === 'sessionFilePaths') {
      invalidateSettings()
    }
  })

  return () => {
    disposed = true
    active?.controller.abort()
    poller.cancel()
    settingsDisposable?.dispose()
    settingsDisposable = null
    for (const disposable of disposables) disposable.dispose()
    disposables.length = 0
  }
}

let cleanup: (() => void) | null = null

export default function activate(orca: OrcaWorkerApi): void {
  cleanup?.()
  cleanup = startWorker(orca)
}

export function deactivate(): void {
  cleanup?.()
  cleanup = null
}

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import {
  DEFAULT_API_BASE_URL,
  QuotaError,
  buildSnapshot,
  expandHomePath,
  isRecord,
  parseDateMs,
  parseLocalConfigContent,
  parseMe,
  parseSessionFilePaths,
  parseWorkspace,
  sanitizeText,
  type AuthType,
  type ParsedMe,
  type QuotaSnapshot
} from './quota'

export * from './quota'

export interface FetchResponseLike {
  ok: boolean
  status: number
  headers?: { get(name: string): string | null }
  json(): Promise<unknown>
}

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; signal?: AbortSignal }
) => Promise<FetchResponseLike>

export interface DiscoveredLocalAccount {
  id: string
  label: string
  sourceDetail: string
  authType: AuthType
  credential: string
  email: string | null
  workspaceId: string | null
  apiUrl: string | null
}

export interface FetchAccountQuotaInput {
  authType: AuthType
  credential: string
  workspaceId?: string | null
  fallbackEmail?: string | null
  apiBaseUrl?: string | null
  defaultApiBaseUrl?: string | null
  fetchImpl?: FetchLike
  now?: () => number
  timeoutMs?: number
  signal?: AbortSignal
}

const DEFAULT_FETCH_TIMEOUT_MS = 10_000

function defaultFetchImpl(): FetchLike {
  return async (url, init) => fetch(url, init)
}

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 12)
}

function parseRetryAfterMs(value: string | null | undefined): number | undefined {
  if (!value) return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0) return undefined
  const seconds = Number(trimmed)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000)
  const at = Date.parse(trimmed)
  if (!Number.isFinite(at)) return undefined
  return Math.max(0, at - Date.now())
}

export function normalizeApiBaseUrl(input: string | null | undefined, fallback?: string | null): string {
  let value = (input ?? '').trim()
  if (!value) value = (fallback ?? '').trim()
  if (!value) value = DEFAULT_API_BASE_URL
  if (value.includes('?') || value.includes('#')) {
    throw new QuotaError('invalid_config', 'OpenDesign API base URL must not include a query string or fragment.')
  }
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new QuotaError('invalid_config', 'OpenDesign API base URL must be a valid http:// or https:// URL.')
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new QuotaError('invalid_config', 'OpenDesign API base URL must not include embedded credentials.')
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    throw new QuotaError('invalid_config', 'OpenDesign API base URL must not include a query string or fragment.')
  }
  const hostname = parsed.hostname.toLowerCase()
  const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1'
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) {
    throw new QuotaError(
      'invalid_config',
      'OpenDesign API base URL must use https:// (http:// is only allowed for localhost, 127.0.0.1 or [::1]).'
    )
  }
  return parsed.href.replace(/\/+$/, '')
}

function authHeaders(authType: AuthType, credential: string, workspaceId?: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json'
  }
  if (authType === 'cookie') {
    headers.Cookie = credential
  } else {
    headers.Authorization = `Bearer ${credential}`
  }
  if (workspaceId && workspaceId.trim().length > 0) {
    headers['x-vela-workspace-id'] = workspaceId.trim()
  }
  return headers
}

async function requestJson(
  url: string,
  authType: AuthType,
  credential: string,
  workspaceId: string | null | undefined,
  fetchImpl: FetchLike,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<unknown> {
  const cancelled = (): QuotaError => new QuotaError('cancelled', 'OpenDesign quota request was cancelled.')
  if (externalSignal?.aborted) throw cancelled()
  const controller = new AbortController()
  let timedOut = false
  const onAbort = (): void => controller.abort()
  externalSignal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  try {
    let response: FetchResponseLike
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers: authHeaders(authType, credential, workspaceId),
        signal: controller.signal
      })
    } catch (error) {
      if (externalSignal?.aborted) throw cancelled()
      if (timedOut || (error instanceof Error && error.name === 'AbortError')) {
        throw new QuotaError('network_timeout', 'Timed out contacting the OpenDesign API.')
      }
      const name = error instanceof Error && error.name ? error.name : 'Error'
      throw new QuotaError('network_error', `Could not reach the OpenDesign API (${name}).`)
    }
    if (externalSignal?.aborted) throw cancelled()

    if (!response.ok) {
      const status = response.status
      if (status === 401) {
        const hint = authType === 'cookie'
          ? 'OpenDesign session Cookie expired or was rejected (HTTP 401). Please update it.'
          : 'OpenDesign rejected the controlKey (HTTP 401). Please verify it.'
        throw new QuotaError('unauthorized', hint, { status })
      }
      if (status === 402) {
        throw new QuotaError('payment_required', 'OpenDesign billing requires attention (HTTP 402).', { status })
      }
      if (status === 403) {
        throw new QuotaError('forbidden', 'OpenDesign denied access to this workspace (HTTP 403).', { status })
      }
      if (status === 404) {
        throw new QuotaError('not_found', 'OpenDesign API resource not found (HTTP 404).', { status })
      }
      if (status === 429) {
        const retryAfterMs = parseRetryAfterMs(response.headers?.get('retry-after'))
        throw new QuotaError('rate_limited', 'OpenDesign API rate limited the request (HTTP 429).', { status, retryAfterMs })
      }
      throw new QuotaError('http_error', `OpenDesign API request failed (HTTP ${status}).`, { status })
    }

    try {
      return await response.json()
    } catch {
      if (externalSignal?.aborted) throw cancelled()
      throw new QuotaError('invalid_response', 'OpenDesign API returned invalid JSON.')
    }
  } finally {
    clearTimeout(timer)
    externalSignal?.removeEventListener('abort', onAbort)
  }
}

export async function fetchAccountQuota(input: FetchAccountQuotaInput): Promise<QuotaSnapshot> {
  const { authType, credential } = input
  if (!credential || !credential.trim()) {
    throw new QuotaError('missing_key', 'Missing OpenDesign credential for this account.')
  }

  try {
    const baseUrl = normalizeApiBaseUrl(input.apiBaseUrl ?? '', input.defaultApiBaseUrl ?? DEFAULT_API_BASE_URL)
    const fetchImpl = input.fetchImpl ?? defaultFetchImpl()
    const timeoutMs = input.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS

    let me: ParsedMe | null = null
    if (authType === 'cookie') {
      const mePayload = await requestJson(`${baseUrl}/api/v1/me`, authType, credential, null, fetchImpl, timeoutMs, input.signal)
      me = parseMe(mePayload)
    }

    let workspaceId = (input.workspaceId ?? '').trim() || null
    let workspaceName: string | null = null

    if (!workspaceId) {
      if (authType === 'cookie') {
        try {
          const currentPayload = await requestJson(
            `${baseUrl}/api/v1/workspaces/current`,
            authType,
            credential,
            null,
            fetchImpl,
            timeoutMs,
            input.signal
          )
          const currentWs = parseWorkspace(currentPayload)
          if (currentWs) {
            workspaceId = currentWs.workspaceId
            workspaceName = currentWs.workspaceName
          }
        } catch (error) {
          if (
            error instanceof QuotaError &&
            (error.code === 'unauthorized' || error.code === 'forbidden' || error.code === 'cancelled')
          ) {
            throw error
          }
        }
      }
      if (!workspaceId) {
        const listPayload = await requestJson(`${baseUrl}/api/v1/workspaces`, authType, credential, null, fetchImpl, timeoutMs, input.signal)
        const picked = parseWorkspace(listPayload)
        if (!picked) {
          throw new QuotaError('missing_workspace', 'No OpenDesign workspace found for this account.')
        }
        workspaceId = picked.workspaceId
        workspaceName = picked.workspaceName
      }
    }

    const encodedWs = encodeURIComponent(workspaceId)
    const preflightPromise = requestJson(
      `${baseUrl}/api/v1/workspaces/${encodedWs}/billing/preflight`,
      authType,
      credential,
      workspaceId,
      fetchImpl,
      timeoutMs,
      input.signal
    ).catch(async (error: unknown) => {
      if (
        error instanceof QuotaError &&
        (error.code === 'unauthorized' || error.code === 'forbidden' || error.code === 'cancelled')
      ) {
        throw error
      }
      // Fallback to coding-plan-usage if preflight is unavailable (e.g. older API or 404)
      return requestJson(
        `${baseUrl}/api/v1/workspaces/${encodedWs}/billing/coding-plan-usage`,
        authType,
        credential,
        workspaceId,
        fetchImpl,
        timeoutMs,
        input.signal
      )
    })

    const walletPromise = requestJson(
      `${baseUrl}/api/v1/workspaces/${encodedWs}/wallet/balance`,
      authType,
      credential,
      workspaceId,
      fetchImpl,
      timeoutMs,
      input.signal
    ).catch((error: unknown) => {
      if (
        error instanceof QuotaError &&
        (error.code === 'unauthorized' || error.code === 'forbidden' || error.code === 'cancelled')
      ) {
        throw error
      }
      return null
    })

    const [preflight, wallet] = await Promise.all([preflightPromise, walletPromise])
    const now = input.now ? input.now() : Date.now()
    return buildSnapshot(preflight, wallet, {
      workspaceId,
      workspaceName,
      me,
      fallbackEmail: input.fallbackEmail ?? null,
      now
    })
  } catch (error) {
    if (error instanceof QuotaError) {
      throw new QuotaError(error.code, sanitizeText(error.message, credential), {
        status: error.status,
        retryAfterMs: error.retryAfterMs
      })
    }
    throw new QuotaError('unexpected_error', 'Unexpected error while reading OpenDesign quota.')
  }
}

export interface FetchSessionExpiryInput {
  credential: string
  apiBaseUrl?: string | null
  defaultApiBaseUrl?: string | null
  fetchImpl?: FetchLike
  timeoutMs?: number
  signal?: AbortSignal
}

export interface SessionExpiryInfo {
  /** When the better-auth session dies; null when the cookie no longer maps to a session. */
  expiresAt: number | null
  createdAt: number | null
  updatedAt: number | null
}

/**
 * Reads `session.expiresAt` from better-auth's get-session endpoint. Calling it
 * after the session's updateAge has elapsed renews the session server-side, so
 * a long-running plugin can keep a browser cookie alive without a browser.
 */
export async function fetchSessionExpiry(input: FetchSessionExpiryInput): Promise<SessionExpiryInfo> {
  const baseUrl = normalizeApiBaseUrl(input.apiBaseUrl ?? '', input.defaultApiBaseUrl ?? DEFAULT_API_BASE_URL)
  const fetchImpl = input.fetchImpl ?? defaultFetchImpl()
  const payload = await requestJson(
    `${baseUrl}/api/auth/get-session`,
    'cookie',
    input.credential,
    null,
    fetchImpl,
    input.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS,
    input.signal
  )
  if (!isRecord(payload)) return { expiresAt: null, createdAt: null, updatedAt: null }
  const session = isRecord(payload.session) ? payload.session : null
  if (!session) return { expiresAt: null, createdAt: null, updatedAt: null }
  return {
    expiresAt: parseDateMs(session.expiresAt),
    createdAt: parseDateMs(session.createdAt),
    updatedAt: parseDateMs(session.updatedAt)
  }
}

export interface DiscoverLocalOptions {
  pathsText: string
  home?: string
  readFileImpl?: (path: string, encoding: 'utf8') => Promise<string>
}

export async function discoverLocalAccounts(options: DiscoverLocalOptions): Promise<{
  accounts: DiscoveredLocalAccount[]
  errors: string[]
}> {
  const home = options.home ?? homedir()
  const reader = options.readFileImpl ?? readFile
  const rawPaths = parseSessionFilePaths(options.pathsText)
  const accounts: DiscoveredLocalAccount[] = []
  const errors: string[] = []
  const seenIds = new Set<string>()

  for (const rawPath of rawPaths) {
    const resolved = expandHomePath(rawPath, home)
    if (!resolved) continue
    let content: string
    try {
      content = await reader(resolved, 'utf8')
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
      if (code === 'ENOENT' || code === 'ENOTDIR') continue
      errors.push(`Could not read ${rawPath}`)
      continue
    }
    try {
      const entries = parseLocalConfigContent(content, rawPath)
      for (const entry of entries) {
        const stableId = `local:${shortHash(`${resolved}|${entry.keySuffix}`)}`
        if (seenIds.has(stableId)) continue
        seenIds.add(stableId)
        const label =
          entry.label ??
          (entry.email ? entry.email.split('@')[0] ?? entry.email : rawPath.split(/[\\/]/).pop()?.replace(/\.json$/i, '') ?? 'Local')
        accounts.push({
          id: stableId,
          label,
          sourceDetail: rawPath,
          authType: entry.authType,
          credential: entry.credential,
          email: entry.email,
          workspaceId: entry.workspaceId,
          apiUrl: entry.apiUrl
        })
      }
    } catch (error) {
      const message = error instanceof QuotaError ? error.message : `Invalid config file: ${rawPath}`
      errors.push(message)
    }
  }

  return { accounts, errors }
}

export const DEFAULT_API_BASE_URL = 'https://amr-api.open-design.ai'
export const DEFAULT_SESSION_FILE_PATHS = '~/.config/agent-usage-bar/opendesign-session.json\n~/.amr/config.json'
export const DEFAULT_POLL_INTERVAL_SECONDS = 300
export const MIN_POLL_INTERVAL_SECONDS = 60
export const MAX_POLL_INTERVAL_SECONDS = 3600
export const MANUAL_REFRESH_COOLDOWN_MS = 15_000
export const MIN_RETRY_AFTER_MS = 1000
export const MAX_RETRY_AFTER_MS = MAX_POLL_INTERVAL_SECONDS * 1000
export const STATUS_BAR_ITEM_ID = 'quota'
export const STORAGE_SNAPSHOT_KEY = 'lastSnapshot'
export const STORAGE_ACCOUNTS_KEY = 'accounts'
export const STORAGE_ACTIVE_ACCOUNT_KEY = 'activeAccountId'
export const SECRET_PREFIX = 'account:'
export const WARNING_THRESHOLD_PERCENT = 20
export const ERROR_THRESHOLD_PERCENT = 5
export const MAX_STATUS_BAR_TEXT_LENGTH = 64
export const MAX_TOOLTIP_LENGTH = 256
export const CLOUD_DASHBOARD_URL = 'https://open-design.ai/cloud/dashboard'
/** Renew the better-auth session once its expiry is this close. */
export const SESSION_RENEW_LEAD_MS = 48 * 60 * 60 * 1000
/** Do not retry a renewal that did not extend the expiry for this long. */
export const SESSION_RENEW_RETRY_MS = 60 * 60 * 1000
/** Retry interval for cookies whose session is already gone. */
export const SESSION_EXPIRED_RECHECK_MS = 6 * 60 * 60 * 1000

export type AuthType = 'cookie' | 'controlKey'
export type AccountSource = 'managed' | 'local'
export type QuotaTone = 'default' | 'warning' | 'error'
export type HostTone = 'neutral' | 'warning' | 'danger'
export type WindowKey = 'fiveHour' | 'sevenDay'
export type StatusBarDisplayMode = 'remaining' | 'used'

export interface ManagedAccountRecord {
  id: string
  label: string
  authType: AuthType
  email: string | null
  workspaceId: string | null
  workspaceName: string | null
  apiBaseUrl: string | null
  enabled: boolean
  addedAt: number
  /** True when the stored cookie came from the plugin's browser sign-in flow. */
  browserManaged?: boolean
  /** better-auth session expiry (ms epoch); null/undefined until the API reports it. */
  sessionExpiresAt?: number | null
  /** Last get-session check used for session renewal (ms epoch). */
  sessionCheckedAt?: number | null
}

export interface QuotaWindow {
  key: WindowKey
  durationSeconds: number
  usedCredits: number
  limitCredits: number
  remainingCredits: number
  remainingPercent: number
  usedPercent: number
  resetsAt: number | null
  windowStart: number | null
}

export interface WalletInfo {
  balanceUsd: number
  expiresAt: number | null
  updatedAt: number | null
}

export interface QuotaSnapshot {
  workspaceId: string
  workspaceName: string | null
  userId: string | null
  email: string | null
  displayName: string | null
  planTier: string | null
  planEligible: boolean | null
  funding: string | null
  modelCovered: boolean | null
  fiveHour: QuotaWindow | null
  sevenDay: QuotaWindow | null
  wallet: WalletInfo
  minRemainingPercent: number | null
  tone: QuotaTone
  fetchedAt: number
  generatedAt: number | null
}

export interface QuotaErrorInfo {
  code: string
  message: string
  status?: number
  retryAfterMs?: number
}

export interface AccountView {
  id: string
  label: string
  source: AccountSource
  sourceDetail: string | null
  authType: AuthType
  email: string | null
  workspaceId: string | null
  workspaceName: string | null
  apiBaseUrl: string | null
  enabled: boolean
  addedAt: number | null
  snapshot: QuotaSnapshot | null
  error: QuotaErrorInfo | null
  updatedAt: number | null
  refreshing: boolean
  browserManaged?: boolean
  sessionExpiresAt?: number | null
}

export interface MultiAccountState {
  accounts: AccountView[]
  activeAccountId: string | null
  resolvedActiveId: string | null
  statusBarDisplay: StatusBarDisplayMode
  updatedAt: number | null
  lastAttemptAt: number | null
  refreshing: boolean
  globalError: QuotaErrorInfo | null
  /** A browser sign-in window is open and the worker is polling for the session. */
  browserLoginPending?: boolean
  browserLoginError?: QuotaErrorInfo | null
}

export interface PersistedCache {
  version: 1
  snapshots: Record<string, QuotaSnapshot>
  updatedAt: number
}

export interface ParsedCredentialEntry {
  keySuffix: string
  label: string | null
  authType: AuthType
  credential: string
  email: string | null
  workspaceId: string | null
  apiUrl: string | null
}

export interface ParsedMe {
  id: string | null
  email: string | null
  name: string | null
  balanceUsd: number | null
}

export interface ParsedWorkspace {
  workspaceId: string
  workspaceName: string | null
  planId: string | null
}

export interface ParsedPreflight {
  workspaceId: string | null
  balanceUsd: number | null
  planTier: string | null
  eligible: boolean | null
  funding: string | null
  modelCovered: boolean | null
  generatedAt: number | null
  fiveHour: QuotaWindow | null
  sevenDay: QuotaWindow | null
}

export interface ParsedWallet {
  workspaceId: string | null
  balanceUsd: number | null
  expiresAt: number | null
  updatedAt: number | null
}

export class QuotaError extends Error {
  readonly code: string
  readonly status?: number
  readonly retryAfterMs?: number

  constructor(code: string, message: string, details?: { status?: number; retryAfterMs?: number }) {
    super(message)
    this.name = 'QuotaError'
    this.code = code
    this.status = details?.status
    this.retryAfterMs = details?.retryAfterMs
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, '')
}

function ownValue(record: Record<string, unknown>, normalizedKey: string): unknown {
  for (const [key, value] of Object.entries(record)) {
    if (normalizeKey(key) === normalizedKey) return value
  }
  return undefined
}

function field(record: Record<string, unknown> | null, ...names: string[]): unknown {
  if (!record) return undefined
  for (const name of names) {
    const value = ownValue(record, normalizeKey(name))
    if (value !== undefined && value !== null) return value
  }
  return undefined
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') {
    const trimmed = value.replace(/,/g, '').trim()
    if (trimmed.length === 0) return null
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

export function parseDateMs(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value > 86_400 ? value : null
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed.length === 0) return null
  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) && parsed > 86_400_000 ? parsed : null
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

export function cleanCookieHeader(raw: string): string {
  let value = raw.trim()
  if (value.toLowerCase().startsWith('cookie:')) {
    value = value.slice('cookie:'.length).trim()
  }
  value = value.split(/\r?\n/)[0]?.trim() ?? ''
  return value
}

export function looksLikeCookie(value: string): boolean {
  const cleaned = cleanCookieHeader(value)
  return cleaned.includes('__Secure-better-auth.session_token') || (cleaned.includes('=') && cleaned.includes(';'))
}

export function looksLikeControlKey(value: string): boolean {
  const trimmed = value.trim()
  return /^vela_ctrl_[A-Za-z0-9_-]+/.test(trimmed)
}

export function parseCredentialInput(
  rawInput: string,
  authTypeHint: AuthType | 'auto' = 'auto'
): { authType: AuthType; credential: string; email: string | null; workspaceId: string | null; apiUrl: string | null; label: string | null } {
  const trimmed = rawInput.trim()
  if (!trimmed) {
    throw new QuotaError('missing_key', 'Please enter a session Cookie, Control Key, or config JSON.')
  }

  // Try JSON formats first (AgentUsageBar session JSON or AMR config.json)
  if (trimmed.startsWith('{')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      throw new QuotaError('invalid_config', 'Credential JSON is not valid JSON.')
    }
    const entries = parseLocalConfigContent(trimmed, 'manual')
    if (entries.length === 0) {
      throw new QuotaError('missing_key', 'No Cookie or controlKey found in the provided JSON.')
    }
    const first = entries[0]!
    if (authTypeHint !== 'auto' && first.authType !== authTypeHint) {
      // Respect hint only if the JSON matches; otherwise use detected type
      return {
        authType: first.authType,
        credential: first.credential,
        email: first.email,
        workspaceId: first.workspaceId,
        apiUrl: first.apiUrl,
        label: first.label
      }
    }
    void parsed
    return {
      authType: first.authType,
      credential: first.credential,
      email: first.email,
      workspaceId: first.workspaceId,
      apiUrl: first.apiUrl,
      label: first.label
    }
  }

  if (authTypeHint === 'cookie') {
    const cookie = cleanCookieHeader(trimmed)
    if (!cookie || !cookie.includes('=')) {
      throw new QuotaError('invalid_config', 'Cookie must contain key=value pairs (e.g. __Secure-better-auth.session_token=...).')
    }
    return { authType: 'cookie', credential: cookie, email: null, workspaceId: null, apiUrl: null, label: null }
  }

  if (authTypeHint === 'controlKey') {
    if (/\s/.test(trimmed)) {
      throw new QuotaError('invalid_config', 'Control Key must be a single token without whitespace.')
    }
    return { authType: 'controlKey', credential: trimmed, email: null, workspaceId: null, apiUrl: null, label: null }
  }

  // Auto-detect
  if (looksLikeControlKey(trimmed)) {
    return { authType: 'controlKey', credential: trimmed, email: null, workspaceId: null, apiUrl: null, label: null }
  }
  if (looksLikeCookie(trimmed) || trimmed.includes('=')) {
    const cookie = cleanCookieHeader(trimmed)
    return { authType: 'cookie', credential: cookie, email: null, workspaceId: null, apiUrl: null, label: null }
  }
  return { authType: 'controlKey', credential: trimmed, email: null, workspaceId: null, apiUrl: null, label: null }
}

function entryFromRecord(record: Record<string, unknown>, keySuffix: string, fallbackLabel: string | null): ParsedCredentialEntry | null {
  const cookieRaw = nonEmptyString(field(record, 'cookie', 'cookieHeader', 'sessionCookie'))
  const controlKeyRaw = nonEmptyString(field(record, 'controlKey', 'control_key'))
  const email = nonEmptyString(field(record, 'email'))
  const workspaceId = nonEmptyString(field(record, 'workspaceId', 'workspace_id', 'defaultWorkspaceId', 'default_workspace_id'))
  const apiUrl = nonEmptyString(field(record, 'apiUrl', 'api_url', 'apiBaseUrl', 'api_base_url'))
  const label = nonEmptyString(field(record, 'label', 'name', 'displayName')) ?? fallbackLabel

  if (cookieRaw) {
    const cleaned = cleanCookieHeader(cookieRaw)
    if (cleaned) {
      return {
        keySuffix,
        label,
        authType: 'cookie',
        credential: cleaned,
        email,
        workspaceId,
        apiUrl
      }
    }
  }
  if (controlKeyRaw) {
    return {
      keySuffix,
      label,
      authType: 'controlKey',
      credential: controlKeyRaw,
      email,
      workspaceId,
      apiUrl
    }
  }
  return null
}

/**
 * Parses a local config/session file into zero or more credential entries.
 * Supports:
 *   1. AgentUsageBar session JSON: { cookie, email, source }
 *   2. Raw Cookie text: "Cookie: __Secure-..." or "__Secure-..."
 *   3. AMR CLI config JSON: { controlKey, workspaceId, apiUrl }
 *   4. Multi-profile AMR config JSON: { activeProfile, profiles: { a: {...}, b: {...} } }
 *   5. Multi-account JSON: { accounts: [ ... ] } or top-level array
 */
export function parseLocalConfigContent(content: string, sourceTag: string): ParsedCredentialEntry[] {
  const trimmed = content.trim()
  if (!trimmed) return []

  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    const cookie = cleanCookieHeader(trimmed)
    if (cookie && looksLikeCookie(cookie)) {
      return [{
        keySuffix: `${sourceTag}:cookie`,
        label: null,
        authType: 'cookie',
        credential: cookie,
        email: null,
        workspaceId: null,
        apiUrl: null
      }]
    }
    return []
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    throw new QuotaError('invalid_config', `Config file is not valid JSON: ${sourceTag}`)
  }

  if (Array.isArray(parsed)) {
    const entries: ParsedCredentialEntry[] = []
    parsed.forEach((item, index) => {
      if (!isRecord(item)) return
      const entry = entryFromRecord(item, `${sourceTag}:${index}`, null)
      if (entry) entries.push(entry)
    })
    return entries
  }

  if (!isRecord(parsed)) return []

  // { accounts: [...] }
  const accountsRaw = ownValue(parsed, 'accounts')
  if (Array.isArray(accountsRaw)) {
    const entries: ParsedCredentialEntry[] = []
    accountsRaw.forEach((item, index) => {
      if (!isRecord(item)) return
      const entry = entryFromRecord(item, `${sourceTag}:acc:${index}`, null)
      if (entry) entries.push(entry)
    })
    if (entries.length > 0) return entries
  }

  // { profiles: { prod: {...}, work: {...} } }
  const profilesRaw = ownValue(parsed, 'profiles')
  if (isRecord(profilesRaw)) {
    const entries: ParsedCredentialEntry[] = []
    const rootWorkspace = nonEmptyString(field(parsed, 'workspaceId', 'workspace_id', 'defaultWorkspaceId'))
    const rootApiUrl = nonEmptyString(field(parsed, 'apiUrl', 'api_url', 'apiBaseUrl', 'api_base_url'))
    const activeName = nonEmptyString(field(parsed, 'activeProfile', 'currentProfile', 'defaultProfile'))
    const profileKeys = Object.keys(profilesRaw).sort((a, b) => {
      if (activeName) {
        if (normalizeKey(a) === normalizeKey(activeName)) return -1
        if (normalizeKey(b) === normalizeKey(activeName)) return 1
      }
      return a.localeCompare(b)
    })
    for (const profileName of profileKeys) {
      const profileVal = profilesRaw[profileName]
      if (!isRecord(profileVal)) continue
      const entry = entryFromRecord(profileVal, `${sourceTag}:profile:${profileName}`, profileName)
      if (entry) {
        entries.push({
          ...entry,
          workspaceId: entry.workspaceId ?? rootWorkspace,
          apiUrl: entry.apiUrl ?? rootApiUrl
        })
      }
    }
    if (entries.length > 0) return entries
  }

  // Single object
  const single = entryFromRecord(parsed, `${sourceTag}:default`, null)
  return single ? [single] : []
}

export function expandHomePath(input: string, home: string): string {
  const trimmed = input.trim()
  if (!trimmed) return ''
  if (trimmed === '~') return home
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    const rest = trimmed.slice(2).replace(/^[\\/]+/, '')
    const sep = home.includes('\\') && !home.includes('/') ? '\\' : '/'
    const normalizedRest = rest.replace(/[\\/]+/g, sep)
    return `${home.replace(/[\\/]+$/, '')}${sep}${normalizedRest}`
  }
  return trimmed
}

export function parseSessionFilePaths(raw: string | null | undefined): string[] {
  const value = (raw ?? '').trim()
  if (!value) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const part of value.split(/[\r\n,]+/)) {
    const trimmed = part.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    result.push(trimmed)
  }
  return result
}

export function parseMe(raw: unknown): ParsedMe {
  if (!isRecord(raw)) return { id: null, email: null, name: null, balanceUsd: null }
  const nestedUser = isRecord(raw.user) ? raw.user : null
  const nestedProfile = isRecord(raw.profile) ? raw.profile : null
  const sources = [raw, nestedUser, nestedProfile].filter((s): s is Record<string, unknown> => s !== null)
  const pickString = (...keys: string[]): string | null => {
    for (const source of sources) {
      const value = nonEmptyString(field(source, ...keys))
      if (value) return value
    }
    return null
  }
  return {
    id: pickString('id', 'userId', 'appUserId'),
    email: pickString('email'),
    name: pickString('name', 'displayName'),
    balanceUsd: toNumber(field(raw, 'balanceUsd', 'balance_usd'))
  }
}

export function parseWorkspace(payload: unknown): ParsedWorkspace | null {
  if (isRecord(payload)) {
    const directId = nonEmptyString(field(payload, 'workspaceId', 'workspace_id'))
    if (directId) {
      return {
        workspaceId: directId,
        workspaceName: nonEmptyString(field(payload, 'workspaceName', 'workspace_name', 'name')),
        planId: nonEmptyString(field(payload, 'planId', 'plan_id', 'personalMembershipTier'))
      }
    }
  }
  let items: unknown[] = []
  if (Array.isArray(payload)) {
    items = payload
  } else if (isRecord(payload)) {
    const candidate = field(payload, 'items', 'workspaces')
    if (Array.isArray(candidate)) items = candidate
  }
  const entries: (ParsedWorkspace & { isDefault: boolean; active: boolean; isPersonal: boolean })[] = []
  for (const item of items) {
    if (!isRecord(item)) continue
    const id = nonEmptyString(field(item, 'workspaceId', 'workspace_id', 'id'))
    if (!id) continue
    const state = nonEmptyString(field(item, 'lifecycleState', 'lifecycle_state', 'status'))?.toLowerCase() ?? null
    const active = state === null || state === 'active'
    const isDefault = field(item, 'isDefault', 'is_default') === true
    const isPersonal = nonEmptyString(field(item, 'workspaceType', 'workspace_type'))?.toLowerCase() === 'personal'
    entries.push({
      workspaceId: id,
      workspaceName: nonEmptyString(field(item, 'workspaceName', 'workspace_name', 'name')),
      planId: nonEmptyString(field(item, 'planId', 'plan_id', 'personalMembershipTier')),
      isDefault,
      active,
      isPersonal
    })
  }
  const pick =
    entries.find((e) => e.active && e.isDefault) ??
    entries.find((e) => e.active && e.isPersonal) ??
    entries.find((e) => e.active) ??
    entries.find((e) => e.isDefault) ??
    entries[0]
  if (!pick) return null
  return {
    workspaceId: pick.workspaceId,
    workspaceName: pick.workspaceName,
    planId: pick.planId
  }
}

function classifyWindow(record: Record<string, unknown>, index: number): WindowKey | null {
  const seconds = toNumber(field(record, 'durationSeconds', 'duration_seconds', 'duration'))
  if (seconds !== null) {
    if (seconds >= 2 * 86400) return 'sevenDay'
    if (seconds >= 3 * 3600 && seconds <= 12 * 3600) return 'fiveHour'
  }
  const hints = [
    field(record, 'policyId', 'policy_id'),
    field(record, 'name'),
    field(record, 'key'),
    field(record, 'label')
  ]
    .filter((value): value is string => typeof value === 'string')
    .join(' ')
    .toLowerCase()
  if (/(^|[^0-9])7d([^0-9]|$)|week|604800/.test(hints)) return 'sevenDay'
  if (/(^|[^0-9])5h([^0-9]|$)|five.?hour|18000/.test(hints)) return 'fiveHour'
  if (index === 0) return 'fiveHour'
  if (index === 1) return 'sevenDay'
  return null
}

function parseWindowRecord(record: Record<string, unknown>, key: WindowKey): QuotaWindow | null {
  const limitCredits = toNumber(field(record, 'limitCredits', 'limit_credits', 'limit'))
  if (limitCredits === null || limitCredits < 0) return null
  const usedRaw = toNumber(field(record, 'usedCredits', 'used_credits', 'used'))
  const remainingRaw = toNumber(field(record, 'remainingCredits', 'remaining_credits', 'remaining'))
  if (usedRaw === null && remainingRaw === null) return null
  // Keep raw usedCredits (may exceed limitCredits in real responses, e.g. 150,452 / 150,000)
  const usedCredits = Math.max(0, usedRaw ?? Math.max(0, limitCredits - (remainingRaw ?? 0)))
  const remainingCredits = clamp(remainingRaw ?? Math.max(0, limitCredits - usedCredits), 0, limitCredits)
  const durationSeconds = toNumber(field(record, 'durationSeconds', 'duration_seconds', 'duration')) ?? (key === 'fiveHour' ? 18000 : 604800)
  const windowStart = parseDateMs(field(record, 'windowStart', 'window_start'))
  let resetsAt = parseDateMs(field(record, 'resetsAt', 'resets_at', 'resetAt', 'reset_at'))
  if (resetsAt === null && windowStart !== null) resetsAt = windowStart + durationSeconds * 1000
  const remainingPercent = limitCredits > 0 ? round1(clamp((remainingCredits / limitCredits) * 100, 0, 100)) : 0
  const usedPercent = limitCredits > 0 ? round1(clamp((usedCredits / limitCredits) * 100, 0, 100)) : 0
  return {
    key,
    durationSeconds,
    usedCredits,
    limitCredits,
    remainingCredits,
    remainingPercent,
    usedPercent,
    resetsAt,
    windowStart
  }
}

export function parsePreflight(raw: unknown): ParsedPreflight {
  if (!isRecord(raw)) throw new QuotaError('invalid_response', 'OpenDesign quota response must be a JSON object.')
  const planRaw = field(raw, 'codingPlan', 'coding_plan')
  const plan = isRecord(planRaw) ? planRaw : null
  let fiveHour: QuotaWindow | null = null
  let sevenDay: QuotaWindow | null = null
  const windowsRaw = field(plan, 'windows') ?? field(raw, 'windows')
  if (Array.isArray(windowsRaw)) {
    for (let index = 0; index < windowsRaw.length; index += 1) {
      const candidate = windowsRaw[index]
      if (!isRecord(candidate)) continue
      const key = classifyWindow(candidate, index)
      if (!key) continue
      if (key === 'fiveHour' && !fiveHour) fiveHour = parseWindowRecord(candidate, key)
      if (key === 'sevenDay' && !sevenDay) sevenDay = parseWindowRecord(candidate, key)
    }
  } else if (isRecord(windowsRaw)) {
    const fiveRaw = field(windowsRaw, 'fiveHour', 'five_hour', '5h', 'fiveHourWindow')
    if (isRecord(fiveRaw)) fiveHour = parseWindowRecord(fiveRaw, 'fiveHour')
    const sevenRaw = field(windowsRaw, 'sevenDay', 'seven_day', '7d', 'sevenDayWindow')
    if (isRecord(sevenRaw)) sevenDay = parseWindowRecord(sevenRaw, 'sevenDay')
  }
  const eligibleRaw = field(plan, 'eligible') ?? field(raw, 'eligible')
  const modelCoveredRaw = field(raw, 'modelCovered', 'model_covered')
  return {
    workspaceId: nonEmptyString(field(raw, 'workspaceId', 'workspace_id')) ?? nonEmptyString(field(plan, 'workspaceId', 'workspace_id')),
    balanceUsd: toNumber(field(raw, 'balanceUsd', 'balance_usd')),
    planTier: nonEmptyString(field(plan, 'tier') ?? field(raw, 'tier')),
    eligible: typeof eligibleRaw === 'boolean' ? eligibleRaw : null,
    funding: nonEmptyString(field(raw, 'funding')),
    modelCovered: typeof modelCoveredRaw === 'boolean' ? modelCoveredRaw : null,
    generatedAt: parseDateMs(field(raw, 'generatedAt', 'generated_at') ?? field(plan, 'generatedAt', 'generated_at')),
    fiveHour,
    sevenDay
  }
}

export function parseWallet(raw: unknown): ParsedWallet | null {
  if (raw === null || raw === undefined) return null
  if (!isRecord(raw)) throw new QuotaError('invalid_response', 'OpenDesign wallet response must be a JSON object.')
  return {
    workspaceId: nonEmptyString(field(raw, 'workspaceId', 'workspace_id')),
    balanceUsd: toNumber(field(raw, 'balanceUsd', 'balance_usd', 'balance')),
    expiresAt: parseDateMs(field(raw, 'expiresAt', 'expires_at')),
    updatedAt: parseDateMs(field(raw, 'updatedAt', 'updated_at'))
  }
}

export function computeMinRemainingPercent(fiveHour: QuotaWindow | null, sevenDay: QuotaWindow | null): number | null {
  const values: number[] = []
  if (fiveHour) values.push(fiveHour.remainingPercent)
  if (sevenDay) values.push(sevenDay.remainingPercent)
  return values.length > 0 ? Math.min(...values) : null
}

export function computeTone(minRemainingPercent: number | null): QuotaTone {
  if (minRemainingPercent === null || !Number.isFinite(minRemainingPercent)) return 'default'
  if (minRemainingPercent <= ERROR_THRESHOLD_PERCENT) return 'error'
  if (minRemainingPercent <= WARNING_THRESHOLD_PERCENT) return 'warning'
  return 'default'
}

export function toStatusBarTone(tone: QuotaTone): HostTone {
  if (tone === 'error') return 'danger'
  if (tone === 'warning') return 'warning'
  return 'neutral'
}

export function buildSnapshot(
  preflightRaw: unknown,
  walletRaw: unknown,
  options: {
    workspaceId?: string | null
    workspaceName?: string | null
    me?: ParsedMe | null
    fallbackEmail?: string | null
    now: number
  }
): QuotaSnapshot {
  const preflight = parsePreflight(preflightRaw)
  const wallet = parseWallet(walletRaw)
  const workspaceId = nonEmptyString(options.workspaceId) ?? preflight.workspaceId ?? wallet?.workspaceId ?? null
  if (!workspaceId) throw new QuotaError('invalid_response', 'OpenDesign API response did not include a workspace id.')
  const minRemainingPercent = computeMinRemainingPercent(preflight.fiveHour, preflight.sevenDay)
  const tone = computeTone(minRemainingPercent)
  return {
    workspaceId,
    workspaceName: nonEmptyString(options.workspaceName),
    userId: options.me?.id ?? null,
    email: options.me?.email ?? nonEmptyString(options.fallbackEmail),
    displayName: options.me?.name ?? null,
    planTier: preflight.planTier,
    planEligible: preflight.eligible,
    funding: preflight.funding,
    modelCovered: preflight.modelCovered,
    fiveHour: preflight.fiveHour,
    sevenDay: preflight.sevenDay,
    wallet: {
      balanceUsd: wallet?.balanceUsd ?? preflight.balanceUsd ?? options.me?.balanceUsd ?? 0,
      expiresAt: wallet?.expiresAt ?? null,
      updatedAt: wallet?.updatedAt ?? null
    },
    minRemainingPercent,
    tone,
    fetchedAt: options.now,
    generatedAt: preflight.generatedAt
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isPercent(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0 && value <= 100
}

function isTimestampOrNull(value: unknown): value is number | null {
  return value === null || (isFiniteNumber(value) && value > 0)
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function isQuotaWindow(value: unknown, expectedKey: WindowKey): value is QuotaWindow {
  if (!isRecord(value)) return false
  if (value.key !== expectedKey) return false
  if (!isFiniteNumber(value.durationSeconds) || value.durationSeconds < 0) return false
  if (!isFiniteNumber(value.usedCredits) || value.usedCredits < 0) return false
  if (!isFiniteNumber(value.limitCredits) || value.limitCredits < 0) return false
  if (!isFiniteNumber(value.remainingCredits) || value.remainingCredits < 0) return false
  if (!isPercent(value.remainingPercent)) return false
  if (!isPercent(value.usedPercent)) return false
  if (!isTimestampOrNull(value.resetsAt)) return false
  if (!isTimestampOrNull(value.windowStart)) return false
  return true
}

function isWalletInfo(value: unknown): value is WalletInfo {
  if (!isRecord(value)) return false
  if (!isFiniteNumber(value.balanceUsd)) return false
  if (!isTimestampOrNull(value.expiresAt)) return false
  if (!isTimestampOrNull(value.updatedAt)) return false
  return true
}

export function isQuotaSnapshot(value: unknown): value is QuotaSnapshot {
  if (!isRecord(value)) return false
  if (typeof value.workspaceId !== 'string' || value.workspaceId.length === 0) return false
  if (!isFiniteNumber(value.fetchedAt)) return false
  if (!isTimestampOrNull(value.generatedAt)) return false
  if (value.tone !== 'default' && value.tone !== 'warning' && value.tone !== 'error') return false
  if (!isNullableString(value.workspaceName)) return false
  if (!isNullableString(value.userId)) return false
  if (!isNullableString(value.email)) return false
  if (!isNullableString(value.displayName)) return false
  if (!isNullableString(value.planTier) || !isNullableString(value.funding)) return false
  if (value.planEligible !== null && typeof value.planEligible !== 'boolean') return false
  if (value.modelCovered !== null && typeof value.modelCovered !== 'boolean') return false
  if (value.fiveHour !== null && !isQuotaWindow(value.fiveHour, 'fiveHour')) return false
  if (value.sevenDay !== null && !isQuotaWindow(value.sevenDay, 'sevenDay')) return false
  if (!isWalletInfo(value.wallet)) return false
  if (value.minRemainingPercent !== null && !isPercent(value.minRemainingPercent)) return false
  return true
}

export function isManagedAccountRecord(value: unknown): value is ManagedAccountRecord {
  if (!isRecord(value)) return false
  if (typeof value.id !== 'string' || value.id.length === 0) return false
  if (typeof value.label !== 'string') return false
  if (value.authType !== 'cookie' && value.authType !== 'controlKey') return false
  if (!isNullableString(value.email)) return false
  if (!isNullableString(value.workspaceId)) return false
  if (!isNullableString(value.workspaceName)) return false
  if (!isNullableString(value.apiBaseUrl)) return false
  if (typeof value.enabled !== 'boolean') return false
  if (!isFiniteNumber(value.addedAt)) return false
  if (value.browserManaged !== undefined && typeof value.browserManaged !== 'boolean') return false
  for (const key of ['sessionExpiresAt', 'sessionCheckedAt'] as const) {
    const fieldValue = value[key]
    if (fieldValue !== undefined && fieldValue !== null && !isFiniteNumber(fieldValue)) return false
  }
  return true
}

export function isPersistedCache(value: unknown): value is PersistedCache {
  if (!isRecord(value)) return false
  if (value.version !== 1) return false
  if (!isFiniteNumber(value.updatedAt)) return false
  if (!isRecord(value.snapshots)) return false
  return true
}

export function shortAccountLabel(account: { label: string; email: string | null; workspaceName: string | null }): string {
  const label = account.label.trim()
  if (label) return label
  if (account.email) return account.email.split('@')[0] ?? account.email
  if (account.workspaceName) return account.workspaceName
  return 'Account'
}

export function formatPercent(value: number): string {
  if (!Number.isFinite(value)) return '0%'
  const rounded = round1(value)
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`
}

export function formatCredits(value: number): string {
  if (!Number.isFinite(value)) return '0'
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(value)
}

export function formatUsd(value: number): string {
  if (!Number.isFinite(value)) return '$0.00'
  // Avoid displaying "-$0.00" for tiny negative rounding dust like -0.0003
  if (Math.abs(value) < 0.005) return '$0.00'
  return value < 0 ? `-$${Math.abs(value).toFixed(2)}` : `$${value.toFixed(2)}`
}

export function formatWindowName(key: WindowKey): string {
  return key === 'fiveHour' ? '5-hour window' : '7-day window'
}

export function formatUtcTime(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return 'unknown'
  return `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

const UNSAFE_DISPLAY_CHARS = /(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu
const LINE_BREAK_CHARS = /[\t\n\v\f\r\u0085\u2028\u2029]+/g

export function normalizeDisplayText(text: string, maxLength: number): string {
  const cleaned = text.replace(LINE_BREAK_CHARS, ' ').replace(UNSAFE_DISPLAY_CHARS, '').replace(/ {2,}/g, ' ').trim()
  if (cleaned.length <= maxLength) return cleaned
  return `${cleaned.slice(0, maxLength - 1)}…`
}

export function truncateTooltip(text: string): string {
  return normalizeDisplayText(text, MAX_TOOLTIP_LENGTH)
}

export function primaryWindow(snapshot: QuotaSnapshot): QuotaWindow | null {
  return snapshot.sevenDay ?? snapshot.fiveHour ?? null
}

export function formatCompactMetric(snapshot: QuotaSnapshot, mode: StatusBarDisplayMode): string {
  const win = primaryWindow(snapshot)
  if (!win) return '--'
  return mode === 'remaining' ? formatPercent(win.remainingPercent) : formatPercent(win.usedPercent)
}

export function resolveActiveAccount(accounts: readonly AccountView[], activeAccountId: string | null): AccountView | null {
  const enabled = accounts.filter((a) => a.enabled)
  if (enabled.length === 0) return accounts[0] ?? null
  if (activeAccountId) {
    const pinned = enabled.find((a) => a.id === activeAccountId)
    if (pinned) return pinned
  }
  // Auto-pick first account with a snapshot, else first enabled account
  return enabled.find((a) => a.snapshot !== null) ?? enabled[0] ?? null
}

export function buildStatusBarPresentation(state: MultiAccountState): {
  id: string
  text: string
  tone: HostTone
  tooltip: string
  visible: boolean
} {
  const mode = state.statusBarDisplay
  const enabledAccounts = state.accounts.filter((a) => a.enabled)
  const active = resolveActiveAccount(state.accounts, state.activeAccountId)

  if (!active) {
    return {
      id: STATUS_BAR_ITEM_ID,
      text: 'OD --',
      tone: 'neutral',
      tooltip: state.refreshing ? 'Refreshing OpenDesign quota…' : 'OpenDesign Quota: click to add an account',
      visible: true
    }
  }

  const countSuffix = enabledAccounts.length > 1 ? ` · ${enabledAccounts.length}` : ''
  const activeName = shortAccountLabel(active)

  if (active.error) {
    const metric = active.snapshot ? formatCompactMetric(active.snapshot, mode) : '!'
    const lastUpdated = active.updatedAt ? ` (last ${formatUtcTime(active.updatedAt)})` : ''
    return {
      id: STATUS_BAR_ITEM_ID,
      text: normalizeDisplayText(`OD ${metric}${active.snapshot ? '!' : ''}${countSuffix}`, MAX_STATUS_BAR_TEXT_LENGTH),
      tone: 'danger',
      tooltip: truncateTooltip(`OpenDesign [${activeName}] error: ${active.error.message}${lastUpdated}`),
      visible: true
    }
  }

  if (!active.snapshot) {
    return {
      id: STATUS_BAR_ITEM_ID,
      text: normalizeDisplayText(`OD --${countSuffix}`, MAX_STATUS_BAR_TEXT_LENGTH),
      tone: 'neutral',
      tooltip: state.refreshing ? `Refreshing OpenDesign (${activeName})…` : `OpenDesign (${activeName}) not loaded yet`,
      visible: true
    }
  }

  const snap = active.snapshot
  const metric = formatCompactMetric(snap, mode)
  const hasOtherError = enabledAccounts.some((a) => a.id !== active.id && a.error !== null)
  const baseTone = toStatusBarTone(snap.tone)
  const tone: HostTone = baseTone === 'neutral' && hasOtherError ? 'warning' : baseTone

  const activeParts: string[] = []
  if (snap.sevenDay) {
    activeParts.push(
      mode === 'remaining'
        ? `7d ${formatPercent(snap.sevenDay.remainingPercent)} left`
        : `7d ${formatPercent(snap.sevenDay.usedPercent)} used`
    )
  }
  if (snap.fiveHour) {
    activeParts.push(
      mode === 'remaining'
        ? `5h ${formatPercent(snap.fiveHour.remainingPercent)} left`
        : `5h ${formatPercent(snap.fiveHour.usedPercent)} used`
    )
  }
  activeParts.push(formatUsd(snap.wallet.balanceUsd))

  let tooltip = `${activeName}: ${activeParts.join(' · ')}`
  if (enabledAccounts.length > 1) {
    const others = enabledAccounts
      .filter((a) => a.id !== active.id)
      .map((a) => {
        const name = shortAccountLabel(a)
        if (a.error && !a.snapshot) return `${name} ERR`
        if (!a.snapshot) return `${name} --`
        return `${name} ${formatCompactMetric(a.snapshot, mode)}${a.error ? '!' : ''}`
      })
    tooltip += ` | Others: ${others.join(', ')}`
  }

  return {
    id: STATUS_BAR_ITEM_ID,
    text: normalizeDisplayText(`OD ${metric}${countSuffix}`, MAX_STATUS_BAR_TEXT_LENGTH),
    tone,
    tooltip: truncateTooltip(tooltip),
    visible: true
  }
}

export function sanitizeText(text: string, secret?: string | null): string {
  if (!secret) return text
  let result = text.split(secret).join('[redacted]')
  // Also redact individual cookie values when secret is a cookie header
  if (secret.includes('=')) {
    for (const part of secret.split(';')) {
      const eq = part.indexOf('=')
      if (eq === -1) continue
      const val = part.slice(eq + 1).trim()
      if (val.length >= 6) {
        result = result.split(val).join('[redacted]')
      }
    }
  }
  return result
}

export function normalizePollIntervalSeconds(value: unknown): number {
  const numeric = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
  if (!Number.isFinite(numeric) || numeric <= 0) return DEFAULT_POLL_INTERVAL_SECONDS
  return Math.min(MAX_POLL_INTERVAL_SECONDS, Math.max(MIN_POLL_INTERVAL_SECONDS, Math.round(numeric)))
}

export function normalizeStatusBarDisplay(value: unknown): StatusBarDisplayMode {
  return value === 'used' ? 'used' : 'remaining'
}

export function clampRetryAfterMs(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, Math.round(value)))
}

export function accountDedupeKey(info: { email?: string | null; workspaceId?: string | null }): string | null {
  const ws = nonEmptyString(info.workspaceId)?.toLowerCase()
  const email = nonEmptyString(info.email)?.toLowerCase()
  if (ws && email) return `${email}|${ws}`
  if (ws) return `ws:${ws}`
  return null
}

/**
 * Whether a cookie account should ping better-auth's get-session endpoint now.
 * Calls made after the session's updateAge renew the expiry server-side, so a
 * plugin that keeps running never lets a browser cookie die of old age.
 */
export function sessionRenewalDue(
  state: { sessionExpiresAt?: number | null; sessionCheckedAt?: number | null },
  nowMs: number
): boolean {
  const expires = state.sessionExpiresAt ?? null
  const checked = state.sessionCheckedAt ?? null
  if (checked === null) return true
  if (expires === null || expires <= nowMs) {
    return nowMs - checked >= SESSION_EXPIRED_RECHECK_MS
  }
  if (expires - nowMs > SESSION_RENEW_LEAD_MS) return false
  return nowMs - checked >= SESSION_RENEW_RETRY_MS
}

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { CLOUD_DASHBOARD_URL, QuotaError, expandHomePath } from './quota'

/**
 * Browser-session login for OpenDesign.
 *
 * The Cloud app keeps its better-auth session cookie alive only while a browser
 * talks to it. A cookie copied out of a browser therefore goes stale even though
 * the original browser session is still fine. This module drives a dedicated
 * browser profile (through Orca's bundled `agent-browser` CLI) so the plugin can
 * sign in once and re-read a refreshed session cookie on demand.
 */

export const BROWSER_SESSION_NAME = 'opendesign-quota'
/** Kept short: agent-browser rejects socket paths longer than 103 bytes. */
export const BROWSER_SOCKET_DIR = '/tmp/odq'
export const DEFAULT_BROWSER_PROFILE_PATH = '~/.opendesign-quota/browser-profile'
export const BROWSER_LOGIN_TIMEOUT_MS = 240_000
export const BROWSER_SYNC_TIMEOUT_MS = 30_000
export const BROWSER_POLL_INTERVAL_MS = 2_000
export const BROWSER_OPEN_TIMEOUT_MS = 60_000
export const BROWSER_COOKIES_TIMEOUT_MS = 20_000
export const BROWSER_ENV_OVERRIDE = 'OPEN_DESIGN_AGENT_BROWSER'

const OPEN_DESIGN_DOMAIN = 'open-design.ai'
const SESSION_COOKIE_PREFIXES = ['__Secure-better-auth.session_token', 'better-auth.session_token']
const DEVICE_COOKIE_NAMES = ['vela_auth_device']

export interface BrowserCookie {
  name: string
  value: string
  domain: string
  expiresAt: number | null
}

export interface BrowserSessionCookies {
  /** Raw `Cookie:` header value, ready for an HTTP request. */
  cookie: string
  count: number
  expiresAt: number | null
}

export interface CommandResult {
  stdout: string
  stderr: string
  code: number | null
  timedOut: boolean
  spawnError: string | null
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
  options: { timeoutMs: number; env?: Record<string, string | undefined> }
) => Promise<CommandResult>

export interface ResolveAgentBrowserOptions {
  platform?: string
  arch?: string
  execPath?: string
  env?: Record<string, string | undefined>
  fileExists?: (path: string) => boolean
}

function executableName(platform: string, arch: string): string {
  return `agent-browser-${platform}-${arch}`
}

/**
 * Finds the browser automation CLI: an explicit override, the copy bundled with
 * Orca, then whatever `agent-browser` is on PATH.
 */
export function resolveAgentBrowserPath(options: ResolveAgentBrowserOptions = {}): string {
  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  const env = options.env ?? process.env
  const fileExists = options.fileExists ?? existsSync
  const override = (env[BROWSER_ENV_OVERRIDE] ?? '').trim()
  if (override) return override
  const execPath = options.execPath ?? process.execPath
  if (execPath) {
    const name = executableName(platform, arch)
    const execDir = dirname(execPath)
    const candidates =
      platform === 'win32'
        ? [join(execDir, 'resources', name)]
        : [
            join(execDir, 'resources', name),
            join(execDir, '..', 'Resources', name),
            join(execDir, '..', '..', 'Resources', name),
            join(execDir, '..', '..', '..', 'Resources', name)
          ]
    for (const candidate of candidates) {
      if (fileExists(candidate)) return candidate
    }
  }
  return platform === 'win32' ? 'agent-browser.exe' : 'agent-browser'
}

function envWithoutElectronNode(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const next: Record<string, string | undefined> = { ...env }
  delete next.ELECTRON_RUN_AS_NODE
  return next
}

function processEnvWith(extra: Record<string, string | undefined> | undefined): Record<string, string | undefined> {
  return envWithoutElectronNode({ ...process.env, ...(extra ?? {}) })
}

/** Default runner: spawn the CLI, capture stdout/stderr, never throw on exit codes. */
export const runCommand: CommandRunner = (command, args, options) =>
  new Promise((resolve) => {
    try {
      execFile(
        command,
        args,
        {
          timeout: Math.max(1, options.timeoutMs),
          maxBuffer: 4 * 1024 * 1024,
          windowsHide: true,
          env: processEnvWith(options.env)
        },
        (error, stdout, stderr) => {
          const spawnError =
            error && typeof error.code === 'string' && error.code === 'ENOENT' ? 'ENOENT' : null
          const exitCode = !error ? 0 : typeof error.code === 'number' ? error.code : null
          resolve({
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? ''),
            code: exitCode,
            timedOut: Boolean(error?.killed || error?.signal === 'SIGTERM'),
            spawnError
          })
        }
      )
    } catch {
      resolve({
        stdout: '',
        stderr: '',
        code: null,
        timedOut: false,
        spawnError: 'ENOENT'
      })
    }
  })

function isOpenDesignDomain(domain: string): boolean {
  const normalized = domain.replace(/^\./, '').toLowerCase()
  return normalized === OPEN_DESIGN_DOMAIN || normalized.endsWith(`.${OPEN_DESIGN_DOMAIN}`)
}

function isSessionCookieName(name: string): boolean {
  return SESSION_COOKIE_PREFIXES.some((prefix) => name.startsWith(prefix))
}

function domainRank(domain: string): number {
  return domain.replace(/^\./, '').length
}

function readCookieValue(entry: Record<string, unknown>): BrowserCookie | null {
  const name = typeof entry.name === 'string' ? entry.name.trim() : ''
  const value = typeof entry.value === 'string' ? entry.value : ''
  if (!name || !value) return null
  const domain = typeof entry.domain === 'string' ? entry.domain : ''
  let expiresAt: number | null = null
  const expires = entry.expires
  if (typeof expires === 'number' && Number.isFinite(expires) && expires > 0) {
    expiresAt = Math.round(expires * 1000)
  } else if (typeof entry.expirationDate === 'number' && Number.isFinite(entry.expirationDate) && entry.expirationDate > 0) {
    expiresAt = Math.round(entry.expirationDate * 1000)
  }
  return { name, value, domain, expiresAt }
}

/** Accepts `agent-browser --json` payloads as well as plain cookie arrays. */
export function parseBrowserCookies(payload: unknown): BrowserCookie[] {
  if (Array.isArray(payload)) {
    return payload
      .map((entry) => (entry && typeof entry === 'object' ? readCookieValue(entry as Record<string, unknown>) : null))
      .filter((cookie): cookie is BrowserCookie => cookie !== null)
  }
  if (!payload || typeof payload !== 'object') return []
  const record = payload as Record<string, unknown>
  const data = record.data
  if (data && typeof data === 'object') {
    const cookies = (data as Record<string, unknown>).cookies
    if (Array.isArray(cookies)) return parseBrowserCookies(cookies)
  }
  const cookies = record.cookies
  if (Array.isArray(cookies)) return parseBrowserCookies(cookies)
  return []
}

/** Reads cookie JSON from CLI stdout, tolerating banners before/after the payload. */
export function parseCookiesOutput(stdout: string): BrowserCookie[] {
  const trimmed = stdout.trim()
  if (!trimmed) return []
  const candidates: string[] = [trimmed]
  const firstBrace = trimmed.indexOf('{')
  const lastBrace = trimmed.lastIndexOf('}')
  if (firstBrace >= 0 && lastBrace > firstBrace) candidates.push(trimmed.slice(firstBrace, lastBrace + 1))
  const firstBracket = trimmed.indexOf('[')
  const lastBracket = trimmed.lastIndexOf(']')
  if (firstBracket >= 0 && lastBracket > firstBracket) candidates.push(trimmed.slice(firstBracket, lastBracket + 1))
  for (const candidate of candidates) {
    try {
      return parseBrowserCookies(JSON.parse(candidate))
    } catch {
      continue
    }
  }
  return []
}

/**
 * Picks the better-auth session cookies for OpenDesign out of a browser cookie
 * dump. Same-name cookies set on several hosts collapse to the most specific
 * host so the outgoing header never repeats a name.
 */
export function pickSessionCookies(cookies: readonly BrowserCookie[]): BrowserSessionCookies | null {
  const winners = new Map<string, BrowserCookie>()
  for (const cookie of cookies) {
    if (!cookie.name || !cookie.value || !isOpenDesignDomain(cookie.domain)) continue
    if (!isSessionCookieName(cookie.name) && !DEVICE_COOKIE_NAMES.includes(cookie.name)) continue
    const current = winners.get(cookie.name)
    if (!current || domainRank(cookie.domain) > domainRank(current.domain)) winners.set(cookie.name, cookie)
  }
  const session = [...winners.values()].filter((cookie) => isSessionCookieName(cookie.name))
  if (session.length === 0) return null
  const device = [...winners.values()].filter((cookie) => !isSessionCookieName(cookie.name))
  const selected = [...session, ...device].sort((a, b) => a.name.localeCompare(b.name))
  const expiries = selected
    .map((cookie) => cookie.expiresAt)
    .filter((value): value is number => value !== null && Number.isFinite(value))
  return {
    cookie: selected.map((cookie) => `${cookie.name}=${cookie.value}`).join('; '),
    count: selected.length,
    expiresAt: expiries.length > 0 ? Math.min(...expiries) : null
  }
}

interface BrowserCommandOptions {
  runner: CommandRunner
  binary: string
  profilePath: string
  timeoutMs: number
}

function sessionArgs(profilePath: string): string[] {
  return ['--session', BROWSER_SESSION_NAME, '--profile', profilePath]
}

async function runBrowserCommand(
  options: BrowserCommandOptions,
  args: readonly string[]
): Promise<CommandResult> {
  const result = await options.runner(options.binary, args, {
    timeoutMs: options.timeoutMs,
    env: { AGENT_BROWSER_SOCKET_DIR: BROWSER_SOCKET_DIR }
  })
  if (result.spawnError === 'ENOENT') {
    throw new QuotaError(
      'browser_unavailable',
      'Could not find the agent-browser CLI. Install it with "npm i -g agent-browser && agent-browser install", or set OPEN_DESIGN_AGENT_BROWSER.'
    )
  }
  return result
}

function commandFailure(result: CommandResult, action: string): QuotaError {
  if (result.timedOut) {
    return new QuotaError('browser_command_timeout', `agent-browser ${action} timed out.`)
  }
  // agent-browser reports most failures as JSON on stdout, not on stderr.
  const payload = parseJsonObject(result.stdout)
  const jsonError = payload && typeof payload.error === 'string' ? payload.error.trim() : ''
  const detail =
    jsonError || (result.stderr.trim().split('\n').filter(Boolean).at(-1) ?? '')
  return new QuotaError(
    'browser_command_failed',
    detail ? `agent-browser ${action} failed: ${detail.slice(0, 200)}` : `agent-browser ${action} failed.`
  )
}

async function closeBrowserSession(options: BrowserCommandOptions): Promise<void> {
  try {
    await runBrowserCommand(options, [...sessionArgs(options.profilePath), 'close'])
  } catch {
    // Closing is best effort: a missing session or CLI must not fail the sync.
  }
}

async function openDashboard(
  options: BrowserCommandOptions,
  headed: boolean
): Promise<void> {
  const args = [
    ...sessionArgs(options.profilePath),
    ...(headed ? ['--headed'] : []),
    '--json',
    'open',
    CLOUD_DASHBOARD_URL
  ]
  const result = await runBrowserCommand(options, args)
  if (result.code !== 0) throw commandFailure(result, 'open')
  const parsed = parseJsonObject(result.stdout)
  if (parsed && parsed.success === false) {
    const reason = typeof parsed.error === 'string' && parsed.error.trim() ? parsed.error.trim() : 'unknown error'
    throw new QuotaError('browser_command_failed', `agent-browser could not open the sign-in page: ${reason.slice(0, 200)}`)
  }
}

async function readBrowserCookies(options: BrowserCommandOptions): Promise<BrowserSessionCookies | null> {
  const result = await runBrowserCommand(options, [...sessionArgs(options.profilePath), '--json', 'cookies'])
  if (result.code !== 0) throw commandFailure(result, 'cookies')
  return pickSessionCookies(parseCookiesOutput(result.stdout))
}

function parseJsonObject(stdout: string): Record<string, unknown> | null {
  const trimmed = stdout.trim()
  if (!trimmed) return null
  const first = trimmed.indexOf('{')
  const last = trimmed.lastIndexOf('}')
  const candidates = first >= 0 && last > first ? [trimmed, trimmed.slice(first, last + 1)] : [trimmed]
  for (const candidate of candidates) {
    try {
      const value: unknown = JSON.parse(candidate)
      if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
    } catch {
      continue
    }
  }
  return null
}

export interface BrowserAuthRequest {
  profilePath: string
  /** Throws when the extracted cookies are not a usable OpenDesign session. */
  verify: (cookie: string) => Promise<void>
  timeoutMs?: number
}

export interface BrowserAuthAdapter {
  login(request: BrowserAuthRequest): Promise<BrowserSessionCookies>
}

export interface CaptureBrowserSessionOptions extends BrowserAuthRequest {
  runner?: CommandRunner
  binary?: string
  headed: boolean
  pollMs?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

/**
 * Opens the OpenDesign dashboard in the plugin's own browser profile and waits
 * until the profile holds a session cookie `verify` accepts.
 */
export async function captureBrowserSession(
  options: CaptureBrowserSessionOptions
): Promise<BrowserSessionCookies> {
  const profilePath = expandHomePath(options.profilePath || DEFAULT_BROWSER_PROFILE_PATH, homedir())
  const commandOptions: BrowserCommandOptions = {
    runner: options.runner ?? runCommand,
    binary: options.binary ?? resolveAgentBrowserPath(),
    profilePath,
    timeoutMs: BROWSER_OPEN_TIMEOUT_MS
  }
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const timeoutMs = options.timeoutMs ?? (options.headed ? BROWSER_LOGIN_TIMEOUT_MS : BROWSER_SYNC_TIMEOUT_MS)
  const pollMs = options.pollMs ?? BROWSER_POLL_INTERVAL_MS

  await openDashboard(commandOptions, options.headed)

  const deadline = now() + Math.max(1, timeoutMs)
  let lastProblem: string | null = null
  for (;;) {
    commandOptions.timeoutMs = BROWSER_COOKIES_TIMEOUT_MS
    try {
      const cookies = await readBrowserCookies(commandOptions)
      if (cookies) {
        try {
          await options.verify(cookies.cookie)
          await closeBrowserSession(commandOptions)
          return cookies
        } catch (error) {
          if (error instanceof QuotaError && error.code === 'cancelled') throw error
          lastProblem = error instanceof Error ? error.message : String(error)
        }
      }
    } catch (error) {
      if (error instanceof QuotaError && (error.code === 'browser_unavailable' || error.code === 'cancelled')) throw error
      lastProblem = error instanceof Error ? error.message : String(error)
    }
    if (now() >= deadline) break
    await sleep(pollMs)
  }
  if (options.headed) {
    // Keep the window: the person can finish signing in and press Browser Login
    // again, which attaches to the same browser instead of starting over.
    throw new QuotaError(
      'browser_login_timeout',
      'Browser sign-in did not finish in time. Finish signing in the window, then press "Browser Login" again.'
    )
  }
  await closeBrowserSession(commandOptions)
  throw new QuotaError(
    'browser_session_missing',
    lastProblem
      ? `Could not read a valid OpenDesign session from the browser profile (${lastProblem.slice(0, 160)}).`
      : 'The browser profile is not signed in to OpenDesign. Run "Browser Login" to sign in again.'
  )
}

export const defaultBrowserAuth: BrowserAuthAdapter = {
  login(request) {
    return captureBrowserSession({ ...request, headed: true })
  }
}

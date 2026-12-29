import { assert, test } from 'orca/testing'
import {
  DEFAULT_BROWSER_PROFILE_PATH,
  captureBrowserSession,
  parseBrowserCookies,
  parseCookiesOutput,
  pickSessionCookies,
  resolveAgentBrowserPath,
  type BrowserCookie,
  type CommandResult
} from './browser-auth'
import { QuotaError } from './quota'

const agentBrowserPayload = {
  success: true,
  data: {
    cookies: [
      { name: 'od_device_id', value: 'device-1', domain: '.open-design.ai', expires: 1_800_000_000 },
      {
        name: '__Secure-better-auth.session_token',
        value: 'tok_abc',
        domain: 'amr-api.open-design.ai',
        expires: -1
      },
      {
        name: '__Secure-better-auth.session_token',
        value: 'tok_stale',
        domain: '.open-design.ai',
        expires: 1_700_000_000
      },
      { name: 'vela_auth_device', value: 'dev_1', domain: 'open-design.ai', expires: -1 },
      { name: '__Secure-better-auth.session_token', value: 'other-site', domain: 'example.com' }
    ]
  }
}

test('parses agent-browser cookie payloads and tolerates CLI banners', () => {
  const fromPayload = parseBrowserCookies(agentBrowserPayload)
  assert.equal(fromPayload.length, 5)
  const noisy = `noise line\n${JSON.stringify(agentBrowserPayload)}\n`
  const fromStdout = parseCookiesOutput(noisy)
  assert.equal(fromStdout.length, 5)
  const plainArray = parseCookiesOutput(
    JSON.stringify([{ name: 'a', value: 'b', domain: 'open-design.ai' }])
  )
  assert.equal(plainArray[0]?.value, 'b')
})

test('picks the most specific better-auth session cookies and ignores other hosts', () => {
  const session = pickSessionCookies(parseBrowserCookies(agentBrowserPayload))
  assert.ok(session)
  assert.equal(
    session.cookie,
    '__Secure-better-auth.session_token=tok_abc; vela_auth_device=dev_1'
  )
  assert.equal(session.count, 2)
  assert.equal(session.expiresAt, null)

  const withoutSession = pickSessionCookies([
    { name: 'od_device_id', value: 'x', domain: '.open-design.ai', expiresAt: null }
  ])
  assert.equal(withoutSession, null)
})

test('keeps the earliest expiry of the selected cookies', () => {
  const cookies: BrowserCookie[] = [
    { name: '__Secure-better-auth.session_token', value: 'a', domain: '.open-design.ai', expiresAt: 900 },
    { name: 'vela_auth_device', value: 'b', domain: '.open-design.ai', expiresAt: 1_000 }
  ]
  const session = pickSessionCookies(cookies)
  assert.equal(session?.expiresAt, 900)
})

test('resolves the CLI from an override, the bundled copy, then PATH', () => {
  const override = resolveAgentBrowserPath({
    env: { OPEN_DESIGN_AGENT_BROWSER: '/opt/agent-browser' },
    fileExists: () => false
  })
  assert.equal(override, '/opt/agent-browser')

  const bundled = resolveAgentBrowserPath({
    platform: 'darwin',
    arch: 'arm64',
    execPath: '/Applications/Orca.app/Contents/MacOS/Orca',
    env: {},
    fileExists: (path) => path === '/Applications/Orca.app/Contents/Resources/agent-browser-darwin-arm64'
  })
  assert.equal(bundled, '/Applications/Orca.app/Contents/Resources/agent-browser-darwin-arm64')

  const fallback = resolveAgentBrowserPath({ env: {}, execPath: '', fileExists: () => false })
  assert.equal(fallback, 'agent-browser')
})

interface FakeRunnerState {
  cookies: BrowserCookie[][]
  calls: string[][]
  verifyCalls: string[]
}

function makeRunner(state: FakeRunnerState, options: { spawnError?: string } = {}) {
  let cookieIndex = 0
  return async (_command: string, args: readonly string[]): Promise<CommandResult> => {
    state.calls.push([...args])
    if (options.spawnError) {
      return { stdout: '', stderr: '', code: null, timedOut: false, spawnError: options.spawnError }
    }
    if (args.includes('close')) return { stdout: '{"success":true}', stderr: '', code: 0, timedOut: false, spawnError: null }
    if (args.includes('open')) {
      return {
        stdout: '{"success":true,"data":{"url":"https://open-design.ai/cloud/dashboard"}}',
        stderr: '',
        code: 0,
        timedOut: false,
        spawnError: null
      }
    }
    const payload = state.cookies[Math.min(cookieIndex, state.cookies.length - 1)] ?? []
    cookieIndex += 1
    return {
      stdout: JSON.stringify({ success: true, data: { cookies: payload } }),
      stderr: '',
      code: 0,
      timedOut: false,
      spawnError: null
    }
  }
}

test('captureBrowserSession waits for a verified session cookie and closes the browser', async () => {
  const state: FakeRunnerState = {
    cookies: [
      [],
      [
        { name: '__Secure-better-auth.session_token', value: 'tok_1', domain: 'amr-api.open-design.ai', expiresAt: null },
        { name: 'vela_auth_device', value: 'dev_1', domain: 'open-design.ai', expiresAt: null }
      ]
    ],
    calls: [],
    verifyCalls: []
  }
  let now = 1_000
  const result = await captureBrowserSession({
    runner: makeRunner(state),
    binary: '/opt/agent-browser',
    profilePath: DEFAULT_BROWSER_PROFILE_PATH,
    headed: false,
    now: () => now,
    sleep: async (ms) => {
      now += ms
    },
    pollMs: 10,
    timeoutMs: 1_000,
    verify: async (cookie) => {
      state.verifyCalls.push(cookie)
    }
  })
  assert.equal(result.cookie, '__Secure-better-auth.session_token=tok_1; vela_auth_device=dev_1')
  assert.equal(state.verifyCalls.length, 1)
  assert.equal(state.calls.some((args) => args.includes('close')), true)
})

test('captureBrowserSession reports a timeout when sign-in never completes', async () => {
  const state: FakeRunnerState = { cookies: [[]], calls: [], verifyCalls: [] }
  let now = 0
  await assert.rejects(
    () =>
      captureBrowserSession({
        runner: makeRunner(state),
        binary: '/opt/agent-browser',
        profilePath: '/tmp/opendesign-test-profile',
        headed: true,
        now: () => now,
        sleep: async (ms) => {
          now += ms
        },
        pollMs: 10,
        timeoutMs: 50,
        verify: async () => {}
      }),
    (error: unknown) => (error instanceof QuotaError ? error.code === 'browser_login_timeout' : false)
  )
})

test('captureBrowserSession surfaces a missing CLI as browser_unavailable', async () => {
  const state: FakeRunnerState = { cookies: [[]], calls: [], verifyCalls: [] }
  await assert.rejects(
    () =>
      captureBrowserSession({
        runner: makeRunner(state, { spawnError: 'ENOENT' }),
        binary: 'agent-browser',
        profilePath: '/tmp/opendesign-test-profile',
        headed: false,
        verify: async () => {}
      }),
    (error: unknown) => (error instanceof QuotaError ? error.code === 'browser_unavailable' : false)
  )
})

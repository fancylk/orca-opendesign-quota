import { assert, test } from 'orca/testing'
import {
  QuotaError,
  buildSnapshot,
  buildStatusBarPresentation,
  discoverLocalAccounts,
  fetchAccountQuota,
  fetchSessionExpiry,
  formatUsd,
  normalizeApiBaseUrl,
  parseCredentialInput,
  parseLocalConfigContent,
  sanitizeText,
  sessionRenewalDue,
  type AccountView,
  type MultiAccountState
} from './opendesign'

const realCookiePreflightFixture = {
  schemaVersion: 1,
  workspaceId: 'dh1te5cbgp8i6g7mfub3r5r8',
  balanceUsd: '-0.0003',
  codingPlan: {
    workspaceId: 'dh1te5cbgp8i6g7mfub3r5r8',
    generatedAt: '2026-12-25T14:04:07.781Z',
    eligible: true,
    tier: 'go',
    windows: [
      {
        policyId: 'model_limit_policy_ixbr9h9o2rh00ih9cicbtarw',
        durationSeconds: 18000,
        usedCredits: '0',
        limitCredits: '50000',
        remainingCredits: '50000',
        windowStart: '2026-12-25T12:14:56.000Z',
        resetsAt: '2026-12-25T17:14:56.000Z'
      },
      {
        policyId: 'model_limit_policy_c89t0x4szgim022zd4zywys5',
        durationSeconds: 604800,
        usedCredits: '150452',
        limitCredits: '150000',
        remainingCredits: '0',
        windowStart: '2026-12-21T08:14:56.000Z',
        resetsAt: '2026-12-28T08:14:56.000Z'
      }
    ]
  }
}

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    async json() {
      return body
    }
  }
}

test('parses AgentUsageBar session JSON, raw cookie, AMR multi-profile, and multi-account JSON', () => {
  const sessionEntries = parseLocalConfigContent(
    JSON.stringify({ cookie: '__Secure-better-auth.session_token=abc123', email: 'alice@example.com' }),
    'session.json'
  )
  assert.equal(sessionEntries.length, 1)
  assert.equal(sessionEntries[0]?.authType, 'cookie')
  assert.equal(sessionEntries[0]?.email, 'alice@example.com')

  const rawCookie = parseLocalConfigContent(
    'Cookie: __Secure-better-auth.session_token=xyz999; vela_auth_device=dev1',
    'cookie.txt'
  )
  assert.equal(rawCookie.length, 1)
  assert.equal(rawCookie[0]?.authType, 'cookie')
  assert.equal(rawCookie[0]?.credential, '__Secure-better-auth.session_token=xyz999; vela_auth_device=dev1')

  const multiProfile = parseLocalConfigContent(
    JSON.stringify({
      activeProfile: 'work',
      profiles: {
        personal: { controlKey: 'vela_ctrl_p1', workspaceId: 'ws-p' },
        work: { controlKey: 'vela_ctrl_w1', workspaceId: 'ws-w' }
      }
    }),
    'amr.json'
  )
  assert.equal(multiProfile.length, 2)
  assert.equal(multiProfile[0]?.label, 'work')
  assert.equal(multiProfile[1]?.label, 'personal')

  const multiAccounts = parseLocalConfigContent(
    JSON.stringify({
      accounts: [
        { label: 'One', cookie: '__Secure-better-auth.session_token=one' },
        { label: 'Two', controlKey: 'vela_ctrl_two', workspaceId: 'ws-2' }
      ]
    }),
    'accounts.json'
  )
  assert.equal(multiAccounts.length, 2)
  assert.equal(multiAccounts[0]?.authType, 'cookie')
  assert.equal(multiAccounts[1]?.authType, 'controlKey')
})

test('auto-detects credential types from pasted input', () => {
  const ck = parseCredentialInput('vela_ctrl_secret123', 'auto')
  assert.equal(ck.authType, 'controlKey')
  assert.equal(ck.credential, 'vela_ctrl_secret123')

  const cookie = parseCredentialInput('Cookie: __Secure-better-auth.session_token=tok_abc; foo=bar', 'auto')
  assert.equal(cookie.authType, 'cookie')
  assert.equal(cookie.credential, '__Secure-better-auth.session_token=tok_abc; foo=bar')
})

test('builds snapshot keeping raw over-limit usedCredits and cleaning dust negative USD', () => {
  const snap = buildSnapshot(realCookiePreflightFixture, { balanceUsd: '-0.0003', expiresAt: null }, {
    workspaceName: "Alice's workspace",
    me: { id: 'u1', email: 'alice@example.com', name: 'Alice', balanceUsd: -0.0003 },
    now: 1_700_000_000_000
  })
  assert.equal(snap.sevenDay?.usedCredits, 150452)
  assert.equal(snap.sevenDay?.limitCredits, 150000)
  assert.equal(snap.sevenDay?.usedPercent, 100)
  assert.equal(snap.sevenDay?.remainingPercent, 0)
  assert.equal(snap.fiveHour?.remainingPercent, 100)
  assert.equal(snap.tone, 'error')
  assert.equal(formatUsd(snap.wallet.balanceUsd), '$0.00')
  assert.equal(formatUsd(-1.5), '-$1.50')
})

test('sanitizes control keys and cookie token values from error strings', () => {
  const key = 'vela_ctrl_super_secret_token'
  assert.equal(sanitizeText(`Failed with ${key}`, key), 'Failed with [redacted]')

  const cookie = '__Secure-better-auth.session_token=super_secret_cookie_val; vela_auth_device=dev_secret_123'
  const clean = sanitizeText('Header had super_secret_cookie_val and dev_secret_123', cookie)
  assert.equal(clean, 'Header had [redacted] and [redacted]')
})

test('rejects insecure or credentialed API base URLs', () => {
  assert.equal(normalizeApiBaseUrl('https://amr-api.open-design.ai/'), 'https://amr-api.open-design.ai')
  assert.equal(normalizeApiBaseUrl('http://127.0.0.1:8787/'), 'http://127.0.0.1:8787')
  assert.throws(() => normalizeApiBaseUrl('http://example.com'), (err) => err instanceof QuotaError && err.code === 'invalid_config')
  assert.throws(() => normalizeApiBaseUrl('https://user:pass@example.com'), (err) => err instanceof QuotaError && err.code === 'invalid_config')
})

test('fetchAccountQuota supports cookie auth with fallback to coding-plan-usage', async () => {
  const calls: string[] = []
  const snapshot = await fetchAccountQuota({
    authType: 'cookie',
    credential: '__Secure-better-auth.session_token=tok123456',
    now: () => 1_700_000_000_000,
    fetchImpl: async (url, init) => {
      calls.push(url)
      assert.equal(init.headers.Cookie, '__Secure-better-auth.session_token=tok123456')
      if (url.endsWith('/v1/me')) return jsonResponse({ id: 'u1', email: 'alice@example.com', name: 'Alice' })
      if (url.endsWith('/v1/workspaces/current')) return jsonResponse({ workspaceId: 'ws1', workspaceName: 'Alice WS' })
      if (url.endsWith('/billing/preflight')) return jsonResponse({ error: 'not found' }, 404)
      if (url.endsWith('/billing/coding-plan-usage')) return jsonResponse(realCookiePreflightFixture.codingPlan)
      if (url.endsWith('/wallet/balance')) return jsonResponse({ error: 'down' }, 500)
      return jsonResponse({}, 404)
    }
  })
  assert.equal(snapshot.email, 'alice@example.com')
  assert.equal(snapshot.workspaceName, 'Alice WS')
  assert.equal(snapshot.sevenDay?.usedCredits, 150452)
  assert.ok(calls.some((u) => u.endsWith('/billing/coding-plan-usage')))
})

test('fetchAccountQuota supports controlKey auth', async () => {
  const snapshot = await fetchAccountQuota({
    authType: 'controlKey',
    credential: 'vela_ctrl_abc123',
    now: () => 1_700_000_000_000,
    fetchImpl: async (url, init) => {
      assert.equal(init.headers.Authorization, 'Bearer vela_ctrl_abc123')
      if (url.endsWith('/v1/workspaces')) return jsonResponse({ items: [{ workspaceId: 'ws-ck', isDefault: true, workspaceName: 'Team' }] })
      if (url.endsWith('/billing/preflight')) return jsonResponse(realCookiePreflightFixture)
      if (url.endsWith('/wallet/balance')) return jsonResponse({ balanceUsd: '4.50', expiresAt: null })
      return jsonResponse({}, 404)
    }
  })
  assert.equal(snapshot.workspaceId, 'ws-ck')
  assert.equal(snapshot.wallet.balanceUsd, 4.5)
})

test('discoverLocalAccounts skips missing files and discovers multiple entries', async () => {
  const files: Record<string, string> = {
    '/home/u/.config/agent-usage-bar/opendesign-session.json': JSON.stringify({
      cookie: '__Secure-better-auth.session_token=a1',
      email: 'a@example.com'
    })
  }
  const result = await discoverLocalAccounts({
    home: '/home/u',
    pathsText: '~/.config/agent-usage-bar/opendesign-session.json\n~/.amr/config.json',
    readFileImpl: async (path) => {
      const content = files[path]
      if (content === undefined) {
        const err = new Error('ENOENT') as Error & { code: string }
        err.code = 'ENOENT'
        throw err
      }
      return content
    }
  })
  assert.equal(result.errors.length, 0)
  assert.equal(result.accounts.length, 1)
  assert.equal(result.accounts[0]?.email, 'a@example.com')
})

test('buildStatusBarPresentation handles multi-account counts and display modes', () => {
  const makeAcc = (id: string, label: string, remPct: number, usedPct: number, err = false): AccountView => ({
    id,
    label,
    source: 'managed',
    sourceDetail: null,
    authType: 'cookie',
    email: `${label.toLowerCase()}@example.com`,
    workspaceId: `ws-${id}`,
    workspaceName: label,
    apiBaseUrl: null,
    enabled: true,
    addedAt: 1,
    snapshot: err
      ? null
      : {
          workspaceId: `ws-${id}`,
          workspaceName: label,
          userId: id,
          email: `${label.toLowerCase()}@example.com`,
          displayName: label,
          planTier: 'go',
          planEligible: true,
          funding: 'coding_plan',
          modelCovered: true,
          fiveHour: null,
          sevenDay: {
            key: 'sevenDay',
            durationSeconds: 604800,
            usedCredits: usedPct * 1000,
            limitCredits: 100_000,
            remainingCredits: remPct * 1000,
            remainingPercent: remPct,
            usedPercent: usedPct,
            resetsAt: null,
            windowStart: null
          },
          wallet: { balanceUsd: 2.5, expiresAt: null, updatedAt: null },
          minRemainingPercent: remPct,
          tone: remPct <= 5 ? 'error' : remPct <= 20 ? 'warning' : 'default',
          fetchedAt: 10,
          generatedAt: 10
        },
    error: err ? { code: 'unauthorized', message: 'Expired' } : null,
    updatedAt: err ? null : 10,
    refreshing: false
  })

  const state: MultiAccountState = {
    accounts: [makeAcc('1', 'Personal', 75, 25), makeAcc('2', 'Work', 40, 60)],
    activeAccountId: '1',
    resolvedActiveId: '1',
    statusBarDisplay: 'remaining',
    updatedAt: 10,
    lastAttemptAt: 10,
    refreshing: false,
    globalError: null
  }
  const barRem = buildStatusBarPresentation(state)
  assert.equal(barRem.text, 'OD 75% · 2')
  assert.equal(barRem.tone, 'neutral')
  assert.ok(barRem.tooltip.includes('Personal: 7d 75% left'))
  assert.ok(barRem.tooltip.includes('Work 40%'))

  const barUsed = buildStatusBarPresentation({ ...state, statusBarDisplay: 'used' })
  assert.equal(barUsed.text, 'OD 25% · 2')
  assert.ok(barUsed.tooltip.includes('7d 25% used'))
})

test('fetchSessionExpiry reads better-auth session dates from get-session', async () => {
  const session = await fetchSessionExpiry({
    credential: '__Secure-better-auth.session_token=tok123456',
    defaultApiBaseUrl: 'https://amr-api.open-design.ai',
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://amr-api.open-design.ai/api/auth/get-session')
      assert.equal(init.headers.Cookie, '__Secure-better-auth.session_token=tok123456')
      return jsonResponse({
        session: {
          expiresAt: '2027-01-04T06:48:24.830Z',
          createdAt: '2026-12-28T06:48:24.831Z',
          updatedAt: '2026-12-28T06:48:24.831Z'
        },
        user: { email: 'alice@example.com' }
      })
    }
  })
  assert.equal(session.expiresAt, Date.parse('2027-01-04T06:48:24.830Z'))
  assert.equal(session.createdAt, Date.parse('2026-12-28T06:48:24.831Z'))
  assert.equal(session.updatedAt, Date.parse('2026-12-28T06:48:24.831Z'))
})

test('fetchSessionExpiry reports a missing session as null', async () => {
  const session = await fetchSessionExpiry({
    credential: '__Secure-better-auth.session_token=gone',
    defaultApiBaseUrl: 'https://amr-api.open-design.ai',
    fetchImpl: async () => jsonResponse(null)
  })
  assert.equal(session.expiresAt, null)
})

test('sessionRenewalDue pings before expiry and backs off after failures', () => {
  const now = 1_700_000_000_000
  const day = 24 * 60 * 60 * 1000
  assert.equal(sessionRenewalDue({}, now), true)
  assert.equal(sessionRenewalDue({ sessionCheckedAt: now, sessionExpiresAt: now + 5 * day }, now), false)
  assert.equal(sessionRenewalDue({ sessionCheckedAt: now - 3 * day, sessionExpiresAt: now + day }, now), true)
  assert.equal(sessionRenewalDue({ sessionCheckedAt: now - 60_000, sessionExpiresAt: now + day }, now), false)
  assert.equal(sessionRenewalDue({ sessionCheckedAt: now - 7 * 60 * 60 * 1000, sessionExpiresAt: now - 1 }, now), true)
})

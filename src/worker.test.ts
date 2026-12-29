import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { FetchAccountQuotaInput } from './opendesign'
import { QuotaError, type QuotaSnapshot } from './quota'
import * as main from './worker'
import { startWorker } from './worker'

function makeSnap(email: string, workspaceId: string, remPct: number): QuotaSnapshot {
  const limit = 100_000
  const remaining = Math.round((limit * remPct) / 100)
  const used = limit - remaining
  return {
    workspaceId,
    workspaceName: `${email} WS`,
    userId: `uid-${workspaceId}`,
    email,
    displayName: email,
    planTier: 'go',
    planEligible: true,
    funding: 'coding_plan',
    modelCovered: true,
    fiveHour: null,
    sevenDay: {
      key: 'sevenDay',
      durationSeconds: 604800,
      usedCredits: used,
      limitCredits: limit,
      remainingCredits: remaining,
      remainingPercent: remPct,
      usedPercent: 100 - remPct,
      resetsAt: 1_700_500_000_000,
      windowStart: 1_700_000_000_000
    },
    wallet: { balanceUsd: 3.25, expiresAt: null, updatedAt: null },
    minRemainingPercent: remPct,
    tone: remPct <= 5 ? 'error' : remPct <= 20 ? 'warning' : 'default',
    fetchedAt: 1_700_000_000_000,
    generatedAt: 1_700_000_000_000
  }
}

test('worker supports adding, selecting, cycling, isolating errors, and removing multiple accounts', async () => {
  const host = mockHost({
    capabilities: ['settings:own', 'storage:own', 'secrets:own'],
    settings: { autoDiscoverLocal: false, pollIntervalSeconds: 3600, statusBarDisplay: 'remaining' }
  })
  const worker = await mountWorker(main, { host })
  assert.deepEqual(worker.refusals, [])
  const initial = await worker.request('quota.get')
  assert.equal(initial.accounts.length, 0)
  await worker.deactivate()

  // Direct startWorker test with injected fetchQuota for full multi-account lifecycle
  const fakeOrca = {
    api: { major: 1, minor: 10 },
    grantedCapabilities: ['settings:own', 'storage:own', 'secrets:own'],
    logs: [] as string[],
    posts: [] as { event: string; payload: unknown }[],
    statusBars: [] as unknown[],
    handlers: new Map<string, (input: unknown) => Promise<unknown>>(),
    commandHandlers: new Map<string, () => Promise<unknown>>(),
    storageData: new Map<string, unknown>(),
    secretsData: new Map<string, string>(),
    settingsData: new Map<string, unknown>([
      ['autoDiscoverLocal', false],
      ['pollIntervalSeconds', 3600],
      ['statusBarDisplay', 'remaining']
    ]),
    log(msg: string) {
      this.logs.push(msg)
    },
    host: {
      async call(method: string, params: unknown) {
        if (method === 'statusBar.update') fakeOrca.statusBars.push(params)
        return undefined
      }
    },
    panels: {
      handle(name: string, fn: (input: unknown) => Promise<unknown>) {
        fakeOrca.handlers.set(name, fn)
        return { dispose() {} }
      },
      post(event: string, payload: unknown) {
        fakeOrca.posts.push({ event, payload })
      }
    },
    commands: {
      register(id: string, fn: () => Promise<unknown>) {
        fakeOrca.commandHandlers.set(id, fn)
        return { dispose() {} }
      }
    },
    storage: {
      async get(k: string) {
        return fakeOrca.storageData.get(k) ?? null
      },
      async set(k: string, v: unknown) {
        fakeOrca.storageData.set(k, v)
      },
      async delete(k: string) {
        fakeOrca.storageData.delete(k)
      },
      async keys() {
        return [...fakeOrca.storageData.keys()]
      },
      onDidChange() {
        return { dispose() {} }
      }
    },
    secrets: {
      async get(k: string) {
        return fakeOrca.secretsData.get(k) ?? null
      },
      async set(k: string, v: string) {
        fakeOrca.secretsData.set(k, v)
      },
      async delete(k: string) {
        fakeOrca.secretsData.delete(k)
      }
    },
    settings: {
      async get(k?: string) {
        return k ? fakeOrca.settingsData.get(k) : Object.fromEntries(fakeOrca.settingsData)
      },
      async set(k: string, v: unknown) {
        fakeOrca.settingsData.set(k, v)
      },
      onDidChange() {
        return { dispose() {} }
      }
    }
  }

  let failSecond = false
  const stop = startWorker(fakeOrca as never, {
    now: () => 1_700_000_000_000,
    discoverLocal: async () => ({ accounts: [], errors: [] }),
    fetchQuota: async (input: FetchAccountQuotaInput) => {
      if (input.credential.includes('tok_1')) return makeSnap('one@example.com', 'ws-1', 80)
      if (input.credential.includes('vela_ctrl_2')) {
        if (failSecond) throw new QuotaError('unauthorized', 'Expired key', { status: 401 })
        return makeSnap('two@example.com', 'ws-2', 15)
      }
      throw new QuotaError('unauthorized', 'Invalid')
    }
  })

  try {
    const add = fakeOrca.handlers.get('account.add')!
    const select = fakeOrca.handlers.get('account.select')!
    const remove = fakeOrca.handlers.get('account.remove')!
    const refresh = fakeOrca.handlers.get('quota.refresh')!
    const cycle = fakeOrca.commandHandlers.get('cycleAccount')!

    const res1 = (await add({
      label: 'Personal',
      authType: 'cookie',
      credential: '__Secure-better-auth.session_token=tok_1'
    })) as { ok: boolean; accountId: string; state: { accounts: { id: string }[] } }
    assert.equal(res1.ok, true)

    const res2 = (await add({
      label: 'Work',
      authType: 'controlKey',
      credential: 'vela_ctrl_2'
    })) as { ok: boolean; accountId: string; state: { accounts: { id: string }[] } }
    assert.equal(res2.ok, true)
    assert.equal(res2.state.accounts.length, 2)

    // Ensure secrets live ONLY in secretsData and NEVER in storageData
    assert.equal(fakeOrca.secretsData.size, 2)
    const serializedStorage = JSON.stringify([...fakeOrca.storageData.entries()])
    assert.equal(serializedStorage.includes('tok_1'), false)
    assert.equal(serializedStorage.includes('vela_ctrl_2'), false)

    // Cycle switches active account from Personal -> Work
    const cycleMsg = (await cycle()) as string
    assert.ok(cycleMsg.includes('Work'))
    const lastBar = fakeOrca.statusBars.at(-1) as { text: string; tone: string }
    assert.equal(lastBar.text, 'OD 15% · 2')
    assert.equal(lastBar.tone, 'warning')

    // Partial failure isolation: account 2 fails, account 1 stays healthy
    failSecond = true
    const afterRefresh = (await refresh({ accountId: res2.accountId })) as {
      accounts: { id: string; error: { code: string } | null; snapshot: QuotaSnapshot | null }[]
    }
    const acc1 = afterRefresh.accounts.find((a) => a.id === res1.accountId)!
    const acc2 = afterRefresh.accounts.find((a) => a.id === res2.accountId)!
    assert.equal(acc1.error, null)
    assert.ok(acc1.snapshot)
    assert.equal(acc2.error?.code, 'unauthorized')
    assert.ok(acc2.snapshot) // Cached snapshot preserved

    // Select Personal explicitly, then remove Work
    await select({ accountId: res1.accountId })
    const afterRemove = (await remove({ accountId: res2.accountId })) as { accounts: unknown[] }
    assert.equal(afterRemove.accounts.length, 1)
    assert.equal(fakeOrca.secretsData.size, 1)
  } finally {
    stop()
  }
})

function makeFakeOrca(settingsInput: Record<string, unknown>) {
  const fake = {
    api: { major: 1, minor: 10 },
    grantedCapabilities: ['settings:own', 'storage:own', 'secrets:own'],
    logs: [] as string[],
    posts: [] as { event: string; payload: unknown }[],
    statusBars: [] as unknown[],
    handlers: new Map<string, (input: unknown) => Promise<unknown>>(),
    commandHandlers: new Map<string, () => Promise<unknown>>(),
    storageData: new Map<string, unknown>(),
    secretsData: new Map<string, string>(),
    settingsData: new Map<string, unknown>(Object.entries(settingsInput)),
    log(msg: string) {
      fake.logs.push(msg)
    },
    host: {
      async call(method: string, params: unknown) {
        if (method === 'statusBar.update') fake.statusBars.push(params)
        return undefined
      }
    },
    panels: {
      handle(name: string, fn: (input: unknown) => Promise<unknown>) {
        fake.handlers.set(name, fn)
        return { dispose() {} }
      },
      post(event: string, payload: unknown) {
        fake.posts.push({ event, payload })
      }
    },
    commands: {
      register(id: string, fn: () => Promise<unknown>) {
        fake.commandHandlers.set(id, fn)
        return { dispose() {} }
      }
    },
    storage: {
      async get(key: string) {
        return fake.storageData.get(key) ?? null
      },
      async set(key: string, value: unknown) {
        fake.storageData.set(key, value)
      },
      async delete(key: string) {
        fake.storageData.delete(key)
      },
      async keys() {
        return [...fake.storageData.keys()]
      },
      onDidChange() {
        return { dispose() {} }
      }
    },
    secrets: {
      async get(key: string) {
        return fake.secretsData.get(key) ?? null
      },
      async set(key: string, value: string) {
        fake.secretsData.set(key, value)
      },
      async delete(key: string) {
        fake.secretsData.delete(key)
      }
    },
    settings: {
      async get(key?: string) {
        return key ? fake.settingsData.get(key) : Object.fromEntries(fake.settingsData)
      },
      async set(key: string, value: unknown) {
        fake.settingsData.set(key, value)
      },
      onDidChange() {
        return { dispose() {} }
      }
    }
  }
  return fake
}

async function waitForBrowserLogin(fake: ReturnType<typeof makeFakeOrca>) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const last = fake.posts.at(-1)?.payload as
      | { browserLoginPending?: boolean; accounts: unknown[] }
      | undefined
    if (last && last.browserLoginPending === false) return last
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('browser login never finished')
}

test('browser login stores a browser-managed account and renews its session', async () => {
  const day = 24 * 60 * 60 * 1000
  let clock = 1_700_000_000_000
  const fakeOrca = makeFakeOrca({
    autoDiscoverLocal: false,
    pollIntervalSeconds: 3600,
    statusBarDisplay: 'remaining',
    browserProfilePath: '~/.opendesign-quota/test-profile'
  })
  let expired = false
  let loginCalls = 0
  const stop = startWorker(fakeOrca as never, {
    now: () => clock,
    discoverLocal: async () => ({ accounts: [], errors: [] }),
    fetchQuota: async (input: FetchAccountQuotaInput) => {
      if (input.credential !== 'fresh-cookie') throw new QuotaError('unauthorized', 'Invalid credential')
      if (expired) throw new QuotaError('unauthorized', 'Session expired', { status: 401 })
      return makeSnap('browser@example.com', 'ws-b', 60)
    },
    fetchSession: async () => ({
      expiresAt: clock + 7 * day,
      createdAt: clock,
      updatedAt: clock
    }),
    browserAuth: {
      async login({ verify }) {
        loginCalls += 1
        await verify('fresh-cookie')
        return { cookie: 'fresh-cookie', count: 2, expiresAt: null }
      }
    }
  })

  try {
    const login = fakeOrca.handlers.get('browser.login')!
    const started = (await login(undefined)) as { browserLoginPending?: boolean }
    assert.equal(started.browserLoginPending, true)
    const finished = (await waitForBrowserLogin(fakeOrca)) as {
      accounts: {
        id: string
        browserManaged?: boolean
        sessionExpiresAt?: number | null
        error: unknown
        snapshot: QuotaSnapshot | null
      }[]
    }
    assert.equal(finished.accounts.length, 1)
    const account = finished.accounts[0]!
    assert.equal(account.browserManaged, true)
    assert.equal(account.error, null)
    assert.ok(account.snapshot)
    assert.equal(account.sessionExpiresAt, clock + 7 * day)
    assert.equal(fakeOrca.secretsData.get(`account:${account.id}`), 'fresh-cookie')
    assert.equal(JSON.stringify([...fakeOrca.storageData.entries()]).includes('fresh-cookie'), false)

    // Pressing Browser Login on a healthy account refreshes quota without a window.
    await login({ accountId: account.id })
    await waitForBrowserLogin(fakeOrca)
    assert.equal(loginCalls, 1)

    // Six days later the session is close to expiring, so the poll renews it.
    clock += 6 * day
    const refreshed = (await fakeOrca.handlers.get('quota.refresh')!({ accountId: account.id })) as {
      accounts: {
        id: string
        sessionExpiresAt?: number | null
        error: { code: string } | null
        snapshot: QuotaSnapshot | null
      }[]
    }
    const renewed = refreshed.accounts.find((a) => a.id === account.id)!
    assert.equal(renewed.sessionExpiresAt, clock + 7 * day)
    assert.equal(renewed.error, null)
    assert.ok(fakeOrca.logs.some((line) => line.includes('session renewed')))

    // A rejected cookie keeps the cached quota and points at Browser Login.
    expired = true
    const afterExpiry = (await fakeOrca.handlers.get('quota.refresh')!({ accountId: account.id })) as {
      accounts: { error: { code: string; message: string } | null; snapshot: QuotaSnapshot | null }[]
    }
    const failed = afterExpiry.accounts[0]!
    assert.equal(failed.error?.code, 'unauthorized')
    assert.ok(failed.error?.message.includes('Browser Login'))
    assert.ok(failed.snapshot)
  } finally {
    stop()
  }
})

test('cookie accounts discovered from local files keep their server session alive', async () => {
  const day = 24 * 60 * 60 * 1000
  const day0 = 1_700_000_000_000
  const fakeOrca = makeFakeOrca({
    autoDiscoverLocal: true,
    pollIntervalSeconds: 3600,
    statusBarDisplay: 'remaining'
  })
  let sessionChecks = 0
  const stop = startWorker(fakeOrca as never, {
    now: () => day0,
    discoverLocal: async () => ({
      accounts: [
        {
          id: 'local:test:cookie',
          label: 'File',
          sourceDetail: '~/.config/agent-usage-bar/opendesign-session.json',
          authType: 'cookie',
          credential: 'file-cookie',
          email: 'file@example.com',
          workspaceId: 'ws-f',
          apiUrl: null
        }
      ],
      errors: []
    }),
    fetchQuota: async () => makeSnap('file@example.com', 'ws-f', 55),
    fetchSession: async () => {
      sessionChecks += 1
      return { expiresAt: day0 + 7 * day, createdAt: day0, updatedAt: day0 }
    }
  })

  try {
    type LocalState = { accounts: { error: unknown }[]; refreshing?: boolean }
    let settled: LocalState | null = null
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const last = fakeOrca.posts.at(-1)?.payload as LocalState | undefined
      if (last && last.accounts.length === 1 && last.refreshing === false) {
        settled = last
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    assert.ok(settled)
    assert.equal(settled.accounts[0]?.error, null)
    assert.equal(sessionChecks, 1)
  } finally {
    stop()
  }
})

test('a managed account supersedes a workspace-less local session entry for the same email', async () => {
  const fakeOrca = makeFakeOrca({
    autoDiscoverLocal: true,
    pollIntervalSeconds: 3600,
    statusBarDisplay: 'remaining',
    sessionFilePaths: '~/.config/opensession.json'
  })
  const stop = startWorker(fakeOrca as never, {
    now: () => 1_700_000_000_000,
    discoverLocal: async () => ({
      accounts: [
        {
          id: 'local:test:dupe',
          label: 'File copy',
          sourceDetail: '~/.config/opensession.json',
          authType: 'cookie',
          credential: 'file-cookie',
          email: 'dupe@example.com',
          workspaceId: null,
          apiUrl: null
        }
      ],
      errors: []
    }),
    fetchQuota: async (input: FetchAccountQuotaInput) => {
      if (input.credential === 'file-cookie') {
        throw new QuotaError('unauthorized', 'Session expired', { status: 401 })
      }
      return makeSnap('dupe@example.com', 'ws-dupe', 80)
    },
    fetchSession: async () => ({ expiresAt: null, createdAt: null, updatedAt: null }),
    browserAuth: {
      async login() {
        throw new Error('browser login is not used in this test')
      }
    }
  })

  try {
    const add = fakeOrca.handlers.get('account.add')!
    const added = (await add({
      label: 'Managed',
      authType: 'cookie',
      credential: '__Secure-better-auth.session_token=managed-token'
    })) as { ok: boolean; state: { accounts: { id: string; source: string }[] } }
    assert.equal(added.ok, true)

    const refreshed = (await fakeOrca.handlers.get('quota.refresh')!({})) as {
      accounts: { id: string; source: string; email: string | null }[]
    }
    const matches = refreshed.accounts.filter((a) => a.email === 'dupe@example.com')
    assert.equal(matches.length, 1)
    assert.equal(matches[0]?.source, 'managed')
  } finally {
    stop()
  }
})

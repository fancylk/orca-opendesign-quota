import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panelModule from './panel'
import type { AccountView, MultiAccountState } from './quota'

let panel: TestPanel | undefined
afterEach(() => panel?.unmount())

function makeAccount(id: string, label: string, opts?: { error?: string; remPct?: number }): AccountView {
  const remPct = opts?.remPct ?? 70
  return {
    id,
    label,
    source: 'managed',
    sourceDetail: null,
    authType: id === 'a1' ? 'cookie' : 'controlKey',
    email: `${label.toLowerCase()}@example.com`,
    workspaceId: `ws-${id}`,
    workspaceName: `${label} WS`,
    apiBaseUrl: null,
    enabled: true,
    addedAt: 1,
    snapshot: opts?.error
      ? null
      : {
          workspaceId: `ws-${id}`,
          workspaceName: `${label} WS`,
          userId: id,
          email: `${label.toLowerCase()}@example.com`,
          displayName: label,
          planTier: 'go',
          planEligible: true,
          funding: 'coding_plan',
          modelCovered: true,
          fiveHour: {
            key: 'fiveHour',
            durationSeconds: 18000,
            usedCredits: 5000,
            limitCredits: 50000,
            remainingCredits: 45000,
            remainingPercent: 90,
            usedPercent: 10,
            resetsAt: Date.now() + 3_600_000,
            windowStart: Date.now() - 3_600_000
          },
          sevenDay: {
            key: 'sevenDay',
            durationSeconds: 604800,
            usedCredits: Math.round(150_000 * ((100 - remPct) / 100)),
            limitCredits: 150_000,
            remainingCredits: Math.round(150_000 * (remPct / 100)),
            remainingPercent: remPct,
            usedPercent: 100 - remPct,
            resetsAt: Date.now() + 86_400_000 * 3,
            windowStart: Date.now() - 86_400_000 * 4
          },
          wallet: { balanceUsd: 1.5, expiresAt: null, updatedAt: null },
          minRemainingPercent: remPct,
          tone: remPct <= 5 ? 'error' : remPct <= 20 ? 'warning' : 'default',
          fetchedAt: Date.now() - 60_000,
          generatedAt: Date.now() - 60_000
        },
    error: opts?.error ? { code: 'unauthorized', message: opts.error } : null,
    updatedAt: opts?.error ? null : Date.now() - 60_000,
    refreshing: false
  }
}

test('empty state opens Add Account form and submits a new account', async () => {
  let state: MultiAccountState = {
    accounts: [],
    activeAccountId: null,
    resolvedActiveId: null,
    statusBarDisplay: 'remaining',
    updatedAt: null,
    lastAttemptAt: null,
    refreshing: false,
    globalError: null
  }
  const host = mockHost({
    capabilities: ['settings:own', 'storage:own', 'secrets:own'],
    requests: {
      'quota.get': () => state,
      'account.add': () => {
        const added = makeAccount('a1', 'Personal', { remPct: 75 })
        state = {
          ...state,
          accounts: [added],
          activeAccountId: 'a1',
          resolvedActiveId: 'a1',
          updatedAt: added.updatedAt
        }
        return { ok: true, state, accountId: 'a1' }
      }
    }
  })

  panel = await mount(panelModule, { host })
  assert.ok(panel.find({ text: /No OpenDesign accounts yet/ }))
  await panel.press({ text: 'Add Account' })
  await panel.type({ label: 'Account label' }, 'Personal')
  await panel.type({ label: 'Credential' }, '__Secure-better-auth.session_token=demo')
  await panel.press({ text: 'Save & Fetch' })

  assert.ok(panel.find({ text: 'Active' }))
  assert.ok(panel.find({ text: /75% min left/ }))
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
  assert.deepEqual(panel.refusals, [])
})

test('multi-account panel shows isolated error and allows pinning another account', async () => {
  let state: MultiAccountState = {
    accounts: [
      makeAccount('a1', 'Personal', { remPct: 80 }),
      makeAccount('a2', 'Work', { error: 'Cookie expired (401)' })
    ],
    activeAccountId: 'a1',
    resolvedActiveId: 'a1',
    statusBarDisplay: 'remaining',
    updatedAt: Date.now() - 60_000,
    lastAttemptAt: Date.now() - 60_000,
    refreshing: false,
    globalError: null
  }
  const host = mockHost({
    capabilities: ['settings:own', 'storage:own', 'secrets:own'],
    requests: {
      'quota.get': () => state,
      'account.select': (input: unknown) => {
        const accountId = (input as { accountId: string | null }).accountId
        state = { ...state, activeAccountId: accountId, resolvedActiveId: accountId }
        return state
      }
    }
  })

  panel = await mount(panelModule, { host })
  assert.ok(panel.find({ text: /2 accounts/ }))
  assert.ok(panel.find({ text: /1 healthy/ }))
  assert.ok(panel.find({ text: /1 error/ }))
  assert.ok(panel.find({ text: /Cookie expired/ }))

  await panel.press({ text: 'Use in bar' })
  assert.equal(state.activeAccountId, 'a2')
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
  assert.deepEqual(panel.refusals, [])
})

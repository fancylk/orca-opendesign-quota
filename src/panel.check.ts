import { defineCheck } from 'orca/testing'
import {
  computeTone,
  type AccountView,
  type MultiAccountState,
  type QuotaSnapshot,
  type QuotaWindow
} from './quota'

const now = Date.now()
const hour = 3_600_000
const day = 86_400_000

const checkSettings = {
  autoDiscoverLocal: false,
  pollIntervalSeconds: 3600
}

function makeWindow(key: 'fiveHour' | 'sevenDay', used: number, limit: number): QuotaWindow {
  const remaining = Math.max(0, limit - used)
  return {
    key,
    durationSeconds: key === 'fiveHour' ? 18000 : 604800,
    usedCredits: used,
    limitCredits: limit,
    remainingCredits: remaining,
    remainingPercent: Math.round((remaining / limit) * 1000) / 10,
    usedPercent: Math.min(100, Math.round((used / limit) * 1000) / 10),
    resetsAt: key === 'fiveHour' ? now + 3 * hour : now + 5 * day,
    windowStart: key === 'fiveHour' ? now - 2 * hour : now - 2 * day
  }
}

function makeSnapshot(opts: {
  workspaceId: string
  workspaceName: string
  email: string
  fiveUsed: number
  sevenUsed: number
  balanceUsd: number
  tier?: string
}): QuotaSnapshot {
  const fiveHour = makeWindow('fiveHour', opts.fiveUsed, 50_000)
  const sevenDay = makeWindow('sevenDay', opts.sevenUsed, 150_000)
  const minRemainingPercent = Math.min(fiveHour.remainingPercent, sevenDay.remainingPercent)
  return {
    workspaceId: opts.workspaceId,
    workspaceName: opts.workspaceName,
    userId: `user-${opts.workspaceId}`,
    email: opts.email,
    displayName: opts.workspaceName,
    planTier: opts.tier ?? 'go',
    planEligible: true,
    funding: 'coding_plan',
    modelCovered: true,
    fiveHour,
    sevenDay,
    wallet: {
      balanceUsd: opts.balanceUsd,
      expiresAt: now + 30 * day,
      updatedAt: now - 60_000
    },
    minRemainingPercent,
    tone: computeTone(minRemainingPercent),
    fetchedAt: now - 60_000,
    generatedAt: now - 60_000
  }
}

const personalAccount: AccountView = {
  id: 'acc-personal',
  label: 'Personal',
  source: 'local',
  sourceDetail: '~/.config/agent-usage-bar/opendesign-session.json',
  authType: 'cookie',
  email: 'alice@example.com',
  workspaceId: 'ws-personal',
  workspaceName: "Alice's workspace",
  apiBaseUrl: null,
  enabled: true,
  addedAt: null,
  snapshot: makeSnapshot({
    workspaceId: 'ws-personal',
    workspaceName: "Alice's workspace",
    email: 'alice@example.com',
    fiveUsed: 12_500,
    sevenUsed: 42_000,
    balanceUsd: 1.25
  }),
  error: null,
  updatedAt: now - 60_000,
  refreshing: false
}

const workLowAccount: AccountView = {
  id: 'acc-work',
  label: 'Work',
  source: 'managed',
  sourceDetail: null,
  authType: 'controlKey',
  email: 'work@example.com',
  workspaceId: 'ws-work',
  workspaceName: 'Acme Design',
  apiBaseUrl: null,
  enabled: true,
  addedAt: now - 3 * day,
  snapshot: makeSnapshot({
    workspaceId: 'ws-work',
    workspaceName: 'Acme Design',
    email: 'work@example.com',
    fiveUsed: 42_000,
    sevenUsed: 138_000,
    balanceUsd: 0.42,
    tier: 'pro'
  }),
  error: null,
  updatedAt: now - 90_000,
  refreshing: false
}

const expiredAccount: AccountView = {
  id: 'acc-expired',
  label: 'Backup',
  source: 'managed',
  sourceDetail: null,
  authType: 'cookie',
  email: 'backup@example.com',
  workspaceId: 'ws-backup',
  workspaceName: 'Backup WS',
  apiBaseUrl: null,
  enabled: true,
  addedAt: now - 7 * day,
  snapshot: null,
  error: {
    code: 'unauthorized',
    message: 'OpenDesign session Cookie expired or was rejected (HTTP 401). Please update it.',
    status: 401
  },
  updatedAt: null,
  refreshing: false
}

const browserAccount: AccountView = {
  id: 'acc-browser',
  label: 'Browser',
  source: 'managed',
  sourceDetail: null,
  authType: 'cookie',
  email: 'browser@example.com',
  workspaceId: 'ws-browser',
  workspaceName: 'Browser WS',
  apiBaseUrl: null,
  enabled: true,
  addedAt: now - day,
  snapshot: makeSnapshot({
    workspaceId: 'ws-browser',
    workspaceName: 'Browser WS',
    email: 'browser@example.com',
    fiveUsed: 1000,
    sevenUsed: 3000,
    balanceUsd: 2.5
  }),
  error: null,
  updatedAt: now - 30_000,
  refreshing: false,
  browserManaged: true,
  sessionExpiresAt: now + 2 * day
}

const browserLoginPendingState: MultiAccountState = {
  accounts: [browserAccount],
  activeAccountId: browserAccount.id,
  resolvedActiveId: browserAccount.id,
  statusBarDisplay: 'remaining',
  updatedAt: now - 30_000,
  lastAttemptAt: now - 30_000,
  refreshing: false,
  globalError: null,
  browserLoginPending: true,
  browserLoginError: null
}

const browserSessionState: MultiAccountState = {
  accounts: [browserAccount, expiredAccount],
  activeAccountId: browserAccount.id,
  resolvedActiveId: browserAccount.id,
  statusBarDisplay: 'remaining',
  updatedAt: now - 30_000,
  lastAttemptAt: now - 30_000,
  refreshing: false,
  globalError: null,
  browserLoginPending: false,
  browserLoginError: {
    code: 'browser_login_timeout',
    message: 'Browser sign-in did not finish in time.'
  }
}

const multiAccountState: MultiAccountState = {
  accounts: [personalAccount, workLowAccount],
  activeAccountId: personalAccount.id,
  resolvedActiveId: personalAccount.id,
  statusBarDisplay: 'remaining',
  updatedAt: now - 60_000,
  lastAttemptAt: now - 60_000,
  refreshing: false,
  globalError: null
}

const partialErrorState: MultiAccountState = {
  accounts: [personalAccount, expiredAccount],
  activeAccountId: personalAccount.id,
  resolvedActiveId: personalAccount.id,
  statusBarDisplay: 'remaining',
  updatedAt: now - 60_000,
  lastAttemptAt: now - 60_000,
  refreshing: false,
  globalError: null
}

const emptyState: MultiAccountState = {
  accounts: [],
  activeAccountId: null,
  resolvedActiveId: null,
  statusBarDisplay: 'remaining',
  updatedAt: null,
  lastAttemptAt: null,
  refreshing: false,
  globalError: null
}

export default defineCheck({
  multiAccount: {
    settings: { ...checkSettings },
    requests: { 'quota.get': multiAccountState, 'quota.refresh': multiAccountState }
  },
  partialError: {
    settings: { ...checkSettings },
    requests: { 'quota.get': partialErrorState, 'quota.refresh': partialErrorState }
  },
  empty: {
    settings: { ...checkSettings },
    requests: { 'quota.get': emptyState, 'quota.refresh': emptyState }
  },
  browserSession: {
    settings: { ...checkSettings },
    requests: { 'quota.get': browserSessionState, 'quota.refresh': browserSessionState }
  },
  browserLoginPending: {
    settings: { ...checkSettings },
    requests: { 'quota.get': browserLoginPendingState, 'quota.refresh': browserLoginPendingState }
  }
})

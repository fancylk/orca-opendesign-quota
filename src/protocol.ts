import type { AuthType, MultiAccountState, QuotaErrorInfo } from './quota'

export type { MultiAccountState }

export interface AddAccountInput {
  label?: string
  authType?: AuthType | 'auto'
  credential: string
  workspaceId?: string
  apiBaseUrl?: string
}

export interface UpdateAccountInput {
  accountId: string
  label?: string
  authType?: AuthType | 'auto'
  credential?: string
  workspaceId?: string
  apiBaseUrl?: string
}

export interface AccountActionResult {
  ok: boolean
  state: MultiAccountState
  error?: QuotaErrorInfo
  accountId?: string
}

declare module 'orca' {
  interface PluginRequests {
    'quota.get': { output: MultiAccountState }
    'quota.refresh': { input: { accountId?: string } | undefined; output: MultiAccountState }
    'account.add': { input: AddAccountInput; output: AccountActionResult }
    'account.update': { input: UpdateAccountInput; output: AccountActionResult }
    'account.remove': { input: { accountId: string }; output: MultiAccountState }
    'account.select': { input: { accountId: string | null }; output: MultiAccountState }
    'account.toggle': { input: { accountId: string; enabled: boolean }; output: MultiAccountState }
    'browser.login': { input: { accountId?: string } | undefined; output: MultiAccountState }
  }
  interface PluginPanelEvents {
    'quota.changed': MultiAccountState
  }
}

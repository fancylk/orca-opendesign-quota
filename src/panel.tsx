import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  EmptyState,
  Field,
  Heading,
  IconButton,
  Link,
  plugin,
  Progress,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  shell,
  Spinner,
  Stack,
  Text,
  Textarea,
  Input,
  update,
  type PanelContext
} from 'orca'
import {
  CLOUD_DASHBOARD_URL,
  ERROR_THRESHOLD_PERCENT,
  WARNING_THRESHOLD_PERCENT,
  formatCredits,
  formatPercent,
  formatUsd,
  formatWindowName,
  shortAccountLabel,
  type AccountView,
  type AuthType,
  type MultiAccountState,
  type QuotaTone,
  type QuotaWindow,
  type StatusBarDisplayMode
} from './quota'

const initialState: MultiAccountState = {
  accounts: [],
  activeAccountId: null,
  resolvedActiveId: null,
  statusBarDisplay: 'remaining',
  updatedAt: null,
  lastAttemptAt: null,
  refreshing: true,
  globalError: null
}

const quotaState = atom<MultiAccountState>('quotaState', initialState)
const addFormOpen = atom<boolean>('addFormOpen', false)
const addLabel = atom<string>('addLabel', '')
const addAuthType = atom<AuthType | 'auto'>('addAuthType', 'auto')
const addCredential = atom<string>('addCredential', '')
const addWorkspaceId = atom<string>('addWorkspaceId', '')
const addSubmitting = atom<boolean>('addSubmitting', false)
const addError = atom<string | null>('addError', null)

const editingAccountId = atom<string | null>('editingAccountId', null)
const editLabel = atom<string>('editLabel', '')
const editCredential = atom<string>('editCredential', '')
const editWorkspaceId = atom<string>('editWorkspaceId', '')
const editSubmitting = atom<boolean>('editSubmitting', false)
const editError = atom<string | null>('editError', null)

const confirmRemoveId = atom<string | null>('confirmRemoveId', null)
const browserRequestError = atom<string | null>('browserRequestError', null)

function snapshotToneBadge(tone: QuotaTone): 'success' | 'warning' | 'danger' {
  if (tone === 'error') return 'danger'
  if (tone === 'warning') return 'warning'
  return 'success'
}

function windowTone(remainingPercent: number): 'neutral' | 'warning' | 'danger' {
  if (remainingPercent <= ERROR_THRESHOLD_PERCENT) return 'danger'
  if (remainingPercent <= WARNING_THRESHOLD_PERCENT) return 'warning'
  return 'neutral'
}

function windowStatus(remainingPercent: number): string {
  if (remainingPercent <= ERROR_THRESHOLD_PERCENT) return 'Critical'
  if (remainingPercent <= WARNING_THRESHOLD_PERCENT) return 'Low'
  return 'Healthy'
}

function requestFailure(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message
  return 'Could not reach the plugin worker.'
}

function refreshAll(): void {
  update(quotaState, (current) => ({ ...current, refreshing: true, globalError: null }))
  void plugin
    .request('quota.refresh', {})
    .then((next) => set(quotaState, next))
    .catch((error: unknown) => {
      update(quotaState, (current) => ({
        ...current,
        refreshing: false,
        globalError: { code: 'request_failed', message: requestFailure(error) }
      }))
    })
}

function refreshOne(accountId: string): void {
  update(quotaState, (current) => ({
    ...current,
    refreshing: true,
    accounts: current.accounts.map((a) => (a.id === accountId ? { ...a, refreshing: true } : a))
  }))
  void plugin
    .request('quota.refresh', { accountId })
    .then((next) => set(quotaState, next))
    .catch((error: unknown) => {
      update(quotaState, (current) => ({
        ...current,
        refreshing: false,
        globalError: { code: 'request_failed', message: requestFailure(error) }
      }))
    })
}

function selectActive(accountId: string | null): void {
  void plugin
    .request('account.select', { accountId })
    .then((next) => set(quotaState, next))
    .catch((error: unknown) => {
      update(quotaState, (current) => ({
        ...current,
        globalError: { code: 'request_failed', message: requestFailure(error) }
      }))
    })
}

function removeAccount(accountId: string): void {
  set(confirmRemoveId, null)
  void plugin
    .request('account.remove', { accountId })
    .then((next) => set(quotaState, next))
    .catch((error: unknown) => {
      update(quotaState, (current) => ({
        ...current,
        globalError: { code: 'request_failed', message: requestFailure(error) }
      }))
    })
}

function openAddForm(): void {
  set(editingAccountId, null)
  set(editError, null)
  set(addError, null)
  set(addFormOpen, true)
}

function closeAddForm(): void {
  set(addFormOpen, false)
  set(addError, null)
  set(addCredential, '')
}

function submitAddAccount(): void {
  const credential = read(addCredential).trim()
  if (!credential) {
    set(addError, 'Please paste a Cookie header, Control Key (vela_ctrl_...), or config JSON.')
    return
  }
  set(addSubmitting, true)
  set(addError, null)
  const label = read(addLabel).trim()
  const workspaceId = read(addWorkspaceId).trim()
  const payload: {
    credential: string
    authType: AuthType | 'auto'
    label?: string
    workspaceId?: string
  } = {
    authType: read(addAuthType),
    credential
  }
  if (label) payload.label = label
  if (workspaceId) payload.workspaceId = workspaceId
  void plugin
    .request('account.add', payload)
    .then((res) => {
      set(quotaState, res.state)
      set(addSubmitting, false)
      if (!res.ok) {
        set(addError, res.error?.message ?? 'Failed to add account.')
        return
      }
      set(addLabel, '')
      set(addCredential, '')
      set(addWorkspaceId, '')
      set(addAuthType, 'auto')
      set(addFormOpen, false)
    })
    .catch((error: unknown) => {
      set(addSubmitting, false)
      set(addError, requestFailure(error))
    })
}

function openEditForm(account: AccountView): void {
  set(addFormOpen, false)
  set(editingAccountId, account.id)
  set(editLabel, account.label)
  set(editCredential, '')
  set(editWorkspaceId, account.workspaceId ?? '')
  set(editError, null)
}

function closeEditForm(): void {
  set(editingAccountId, null)
  set(editCredential, '')
  set(editError, null)
}

function submitEditAccount(accountId: string): void {
  set(editSubmitting, true)
  set(editError, null)
  const label = read(editLabel).trim()
  const credential = read(editCredential).trim()
  const workspaceId = read(editWorkspaceId).trim()
  const payload: {
    accountId: string
    label?: string
    credential?: string
    workspaceId?: string
  } = {
    accountId,
    workspaceId
  }
  if (label) payload.label = label
  if (credential.length > 0) payload.credential = credential
  void plugin
    .request('account.update', payload)
    .then((res) => {
      set(quotaState, res.state)
      set(editSubmitting, false)
      if (!res.ok) {
        set(editError, res.error?.message ?? 'Failed to update account.')
        return
      }
      closeEditForm()
    })
    .catch((error: unknown) => {
      set(editSubmitting, false)
      set(editError, requestFailure(error))
    })
}

function browserLogin(accountId?: string): void {
  set(browserRequestError, null)
  void plugin
    .request('browser.login', accountId ? { accountId } : undefined)
    .then((next) => set(quotaState, next))
    .catch((error: unknown) => set(browserRequestError, requestFailure(error)))
}

function openCloudDashboard(): void {
  void shell.openExternal(CLOUD_DASHBOARD_URL).catch(() => {})
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('quota.changed', (next) => set(quotaState, next)))
  void plugin
    .request('quota.get', undefined, { signal: ctx.signal })
    .then((next) => {
      if (!ctx.signal.aborted) set(quotaState, next)
    })
    .catch((error: unknown) => {
      if (ctx.signal.aborted) return
      update(quotaState, (current) => ({
        ...current,
        refreshing: false,
        globalError: { code: 'request_failed', message: requestFailure(error) }
      }))
    })
}

function WindowMeter({
  quotaWindow,
  mode
}: {
  quotaWindow: QuotaWindow
  mode: StatusBarDisplayMode
}) {
  const tone = windowTone(quotaWindow.remainingPercent)
  const progressValue = mode === 'remaining' ? quotaWindow.remainingPercent : quotaWindow.usedPercent
  const overLimit = quotaWindow.usedCredits > quotaWindow.limitCredits && quotaWindow.limitCredits > 0
  return (
    <Stack gap="xs">
      <Row justify="between" align="center" gap="xs">
        <Text size="sm" weight="medium">{formatWindowName(quotaWindow.key)}</Text>
        <Row gap="xs" align="center">
          <Text size="sm" weight="semibold">
            {mode === 'remaining'
              ? `${formatPercent(quotaWindow.remainingPercent)} left`
              : `${formatPercent(quotaWindow.usedPercent)} used`}
          </Text>
          <Badge tone={tone}>{windowStatus(quotaWindow.remainingPercent)}</Badge>
        </Row>
      </Row>
      <Progress
        label={`${formatWindowName(quotaWindow.key)} ${mode === 'remaining' ? 'remaining' : 'used'}`}
        labelHidden
        value={progressValue}
      />
      <Row justify="between" wrap gap="xs">
        <Text muted={!overLimit} size="xs" tone={overLimit ? 'danger' : 'neutral'}>
          {`${formatCredits(quotaWindow.usedCredits)} / ${formatCredits(quotaWindow.limitCredits)} credits`}
        </Text>
        {quotaWindow.resetsAt !== null ? (
          <Text muted size="xs">
            Resets <RelativeTime at={quotaWindow.resetsAt} format="long" />
          </Text>
        ) : (
          <Text muted size="xs">Reset unknown</Text>
        )}
      </Row>
    </Stack>
  )
}

function AccountCard({
  account,
  isActive,
  mode
}: {
  account: AccountView
  isActive: boolean
  mode: StatusBarDisplayMode
}) {
  const snap = account.snapshot
  const isEditing = read(editingAccountId) === account.id
  const isConfirmingRemove = read(confirmRemoveId) === account.id
  const isBrowserLoginPending = read(quotaState).browserLoginPending === true
  const sessionExpiringSoon =
    Boolean(account.browserManaged) &&
    account.sessionExpiresAt != null &&
    account.sessionExpiresAt - Date.now() < 48 * 60 * 60 * 1000
  const title = shortAccountLabel(account)
  const subtitleParts: string[] = []
  if (account.email && account.email !== title) subtitleParts.push(account.email)
  if (account.workspaceName) subtitleParts.push(account.workspaceName)
  const subtitle = subtitleParts.join(' · ') || undefined

  return (
    <Card title={title} description={subtitle}>
      <Stack gap="sm">
        <Row gap="xs" align="center" wrap>
          {isActive ? <Badge tone="accent">Active</Badge> : null}
          {snap?.planTier ? <Badge tone="accent">{`${snap.planTier} plan`}</Badge> : null}
          <Badge tone="neutral">{account.authType === 'cookie' ? 'Cookie' : 'Control Key'}</Badge>
          <Badge tone="neutral">{account.source === 'managed' ? 'Managed' : 'Local'}</Badge>
          {account.browserManaged ? <Badge tone="accent">Browser session</Badge> : null}
          {sessionExpiringSoon ? <Badge tone="warning">Session expires soon</Badge> : null}
          {snap ? (
            <Badge tone={snapshotToneBadge(snap.tone)}>
              {snap.minRemainingPercent !== null ? `${formatPercent(snap.minRemainingPercent)} min left` : 'No window'}
            </Badge>
          ) : null}
        </Row>

        {account.browserManaged ? (
          <Text muted size="xs">
            {account.sessionExpiresAt ? (
              <>
                Browser session until <RelativeTime at={account.sessionExpiresAt} format="long" />
              </>
            ) : (
              'Browser session'
            )}
          </Text>
        ) : null}

        {account.error ? (
          <Callout
            tone={snap ? 'warning' : 'danger'}
            title={snap ? 'Refresh failed — showing cached quota' : 'Account error'}
            icon="warning"
          >
            <Stack gap="xs">
              <Text size="sm">{account.error.message}</Text>
              {account.authType === 'cookie' ? (
                <Row justify="end">
                  <Button
                    size="xs"
                    variant="outline"
                    icon="globe"
                    disabled={isBrowserLoginPending}
                    tooltip="Sign in to OpenDesign in a browser window and save the session automatically"
                    onPress={() => browserLogin(account.id)}
                  >
                    {isBrowserLoginPending ? 'Waiting for sign-in…' : 'Browser login'}
                  </Button>
                </Row>
              ) : null}
            </Stack>
          </Callout>
        ) : null}

        {isEditing ? (
          <Stack gap="xs">
            <Field label="Label">
              <Input
                label="Label"
                labelHidden
                value={read(editLabel)}
                placeholder="Personal / Work"
                disabled={read(editSubmitting)}
                onChange={(v) => set(editLabel, v)}
              />
            </Field>
            <Field label="New credential (leave blank to keep current)">
              <Textarea
                label="New credential"
                labelHidden
                rows={3}
                value={read(editCredential)}
                placeholder="Cookie: __Secure-better-auth.session_token=... or vela_ctrl_..."
                disabled={read(editSubmitting)}
                onChange={(v) => set(editCredential, v)}
              />
            </Field>
            <Field label="Workspace ID (optional)">
              <Input
                label="Workspace ID"
                labelHidden
                value={read(editWorkspaceId)}
                placeholder="Auto-detect"
                disabled={read(editSubmitting)}
                onChange={(v) => set(editWorkspaceId, v)}
              />
            </Field>
            {read(editError) ? (
              <Text tone="danger" size="xs">{read(editError)}</Text>
            ) : null}
            <Row gap="xs" justify="end">
              <Button size="xs" variant="ghost" disabled={read(editSubmitting)} onPress={closeEditForm}>
                Cancel
              </Button>
              <Button
                size="xs"
                variant="solid"
                disabled={read(editSubmitting)}
                onPress={() => submitEditAccount(account.id)}
              >
                {read(editSubmitting) ? 'Validating…' : 'Save'}
              </Button>
            </Row>
            <Separator />
          </Stack>
        ) : null}

        {snap ? (
          <Stack gap="sm">
            {snap.sevenDay ? <WindowMeter quotaWindow={snap.sevenDay} mode={mode} /> : null}
            {snap.fiveHour ? <WindowMeter quotaWindow={snap.fiveHour} mode={mode} /> : null}
            {!snap.fiveHour && !snap.sevenDay ? (
              <Text muted size="sm">
                {snap.planEligible === false ? 'No active Coding Plan on this workspace.' : 'No quota windows reported.'}
              </Text>
            ) : null}
            <Separator />
            <Row justify="between" align="center" wrap gap="xs">
              <Text size="sm">
                Wallet <Text weight="semibold">{formatUsd(snap.wallet.balanceUsd)}</Text>
              </Text>
              {snap.wallet.expiresAt !== null ? (
                <Text muted size="xs">
                  Expires <RelativeTime at={snap.wallet.expiresAt} format="long" />
                </Text>
              ) : account.updatedAt !== null ? (
                <Text muted size="xs">
                  Updated <RelativeTime at={account.updatedAt} format="short" />
                </Text>
              ) : null}
            </Row>
          </Stack>
        ) : account.refreshing ? (
          <Row gap="xs" align="center">
            <Spinner label={`Loading ${title}`} />
            <Text muted size="sm">Loading quota…</Text>
          </Row>
        ) : !account.error ? (
          <Text muted size="sm">Waiting for first refresh.</Text>
        ) : null}

        <Row justify="between" align="center" gap="xs" wrap>
          <Row gap="xs" align="center">
            {!isActive && account.enabled ? (
              <Button
                size="xs"
                variant="outline"
                icon="star"
                tooltip="Pin this account to the status bar"
                onPress={() => selectActive(account.id)}
              >
                Use in bar
              </Button>
            ) : null}
            <IconButton
              icon="refresh"
              label={`Refresh ${title}`}
              tooltip="Refresh this account"
              size="xs"
              variant="ghost"
              disabled={account.refreshing}
              onPress={() => refreshOne(account.id)}
            />
          </Row>
          {account.source === 'managed' ? (
            <Row gap="xs" align="center">
              <IconButton
                icon="edit"
                label={`Edit ${title}`}
                tooltip="Update label or credential"
                size="xs"
                variant="ghost"
                onPress={() => (isEditing ? closeEditForm() : openEditForm(account))}
              />
              {isConfirmingRemove ? (
                <>
                  <Button
                    size="xs"
                    tone="danger"
                    variant="solid"
                    onPress={() => removeAccount(account.id)}
                  >
                    Remove
                  </Button>
                  <Button size="xs" variant="ghost" onPress={() => set(confirmRemoveId, null)}>
                    Cancel
                  </Button>
                </>
              ) : (
                <IconButton
                  icon="delete"
                  label={`Remove ${title}`}
                  tooltip="Remove this account"
                  size="xs"
                  variant="ghost"
                  tone="danger"
                  onPress={() => set(confirmRemoveId, account.id)}
                />
              )}
            </Row>
          ) : account.sourceDetail ? (
            <Text muted size="xs" truncate>{account.sourceDetail}</Text>
          ) : null}
        </Row>
      </Stack>
    </Card>
  )
}

function AddAccountCard() {
  const submitting = read(addSubmitting)
  const err = read(addError)
  return (
    <Card title="Add OpenDesign Account" description="Credentials are stored encrypted in Orca secrets.">
      <Stack gap="xs">
        <Field label="Account label">
          <Input
            label="Account label"
            labelHidden
            value={read(addLabel)}
            placeholder="e.g. Personal, Work (optional)"
            disabled={submitting}
            onChange={(v) => set(addLabel, v)}
          />
        </Field>
        <Field label="Credential type">
          <Select
            label="Credential type"
            labelHidden
            value={read(addAuthType)}
            disabled={submitting}
            options={[
              { value: 'auto', label: 'Auto-detect (Cookie / Control Key / JSON)' },
              { value: 'cookie', label: 'Browser Session Cookie' },
              { value: 'controlKey', label: 'Control Key (vela_ctrl_...)' }
            ]}
            onChange={(v) => set(addAuthType, v === 'cookie' || v === 'controlKey' ? v : 'auto')}
          />
        </Field>
        <Field
          label="Credential"
          required
          description="Paste Cookie header, vela_ctrl_... key, opendesign-session.json, or ~/.amr/config.json."
        >
          <Textarea
            label="Credential"
            labelHidden
            rows={3}
            value={read(addCredential)}
            placeholder="__Secure-better-auth.session_token=... or vela_ctrl_..."
            disabled={submitting}
            onChange={(v) => set(addCredential, v)}
          />
        </Field>
        <Field label="Workspace ID (optional)">
          <Input
            label="Workspace ID"
            labelHidden
            value={read(addWorkspaceId)}
            placeholder="Auto-detect default workspace"
            disabled={submitting}
            onChange={(v) => set(addWorkspaceId, v)}
          />
        </Field>
        {err ? (
          <Callout tone="danger" title="Could not add account" icon="error">
            <Text size="sm">{err}</Text>
          </Callout>
        ) : null}
        <Row justify="end" gap="xs">
          <Button size="sm" variant="ghost" disabled={submitting} onPress={closeAddForm}>
            Cancel
          </Button>
          <Button size="sm" variant="solid" icon="add" disabled={submitting} onPress={submitAddAccount}>
            {submitting ? 'Validating…' : 'Save & Fetch'}
          </Button>
        </Row>
      </Stack>
    </Card>
  )
}

export default function Panel() {
  const state = read(quotaState)
  const formOpen = read(addFormOpen)
  const accounts = state.accounts
  const orderedAccounts = [...accounts].sort((a, b) => {
    const aActive = a.id === state.resolvedActiveId ? 0 : 1
    const bActive = b.id === state.resolvedActiveId ? 0 : 1
    return aActive - bActive
  })
  const okCount = accounts.filter((a) => a.snapshot && !a.error).length
  const errCount = accounts.filter((a) => a.error !== null).length

  return (
    <Stack gap="sm">
      <Row justify="between" align="center" gap="xs">
        <Heading level={2}>OpenDesign Quota</Heading>
        <Row gap="xs" align="center">
          <IconButton
            icon="globe"
            label="Browser login"
            tooltip="Sign in to OpenDesign in a browser window"
            size="sm"
            variant="outline"
            disabled={state.browserLoginPending}
            onPress={() => browserLogin()}
          />
          <IconButton
            icon="add"
            label="Add account"
            tooltip="Add another OpenDesign account"
            size="sm"
            variant="outline"
            onPress={() => (formOpen ? closeAddForm() : openAddForm())}
          />
          <Button
            icon="refresh"
            size="sm"
            variant="solid"
            tooltip="Refresh all accounts"
            disabled={state.refreshing}
            onPress={refreshAll}
          >
            {state.refreshing ? 'Refreshing…' : 'Refresh'}
          </Button>
        </Row>
      </Row>

      {state.globalError ? (
        <Callout tone="danger" title="Error" icon="warning">
          <Text size="sm">{state.globalError.message}</Text>
        </Callout>
      ) : null}

      {state.browserLoginPending ? (
        <Callout tone="neutral" title="Waiting for browser sign-in" icon="globe">
          <Row gap="xs" align="center">
            <Spinner label="Waiting for browser sign-in" />
            <Text size="sm">Complete the sign-in in the browser window; the session is saved automatically.</Text>
          </Row>
        </Callout>
      ) : null}

      {!state.browserLoginPending && (read(browserRequestError) || state.browserLoginError) ? (
        <Callout tone="danger" title="Browser sign-in failed" icon="warning">
          <Stack gap="xs">
            <Text size="sm">{read(browserRequestError) ?? state.browserLoginError?.message}</Text>
            <Row justify="end">
              <Button size="xs" variant="outline" icon="globe" onPress={() => browserLogin()}>
                Try again
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}

      {accounts.length > 1 ? (
        <Row gap="xs" align="center" wrap>
          <Badge tone="neutral">{`${accounts.length} accounts`}</Badge>
          {okCount > 0 ? <Badge tone="success">{`${okCount} healthy`}</Badge> : null}
          {errCount > 0 ? <Badge tone="danger">{`${errCount} error`}</Badge> : null}
        </Row>
      ) : null}

      {formOpen ? <AddAccountCard /> : null}

      {accounts.length === 0 && !formOpen ? (
        state.refreshing ? (
          <Row gap="sm" align="center">
            <Spinner label="Loading OpenDesign accounts" />
            <Text muted>Discovering accounts…</Text>
          </Row>
        ) : (
          <EmptyState
            title="No OpenDesign accounts yet"
            description="Sign in with the browser, or add a session Cookie / Control Key (vela_ctrl_...)."
            icon="gauge"
          >
            <Row gap="xs">
              <Button size="sm" variant="solid" icon="globe" onPress={() => browserLogin()}>
                Browser Login
              </Button>
              <Button size="sm" variant="outline" icon="add" onPress={openAddForm}>
                Add Account
              </Button>
            </Row>
          </EmptyState>
        )
      ) : null}

      {orderedAccounts.map((account) => (
        <AccountCard
          key={account.id}
          account={account}
          isActive={account.id === state.resolvedActiveId}
          mode={state.statusBarDisplay}
        />
      ))}

      <Row justify="between" align="center" wrap gap="xs">
        {state.updatedAt !== null ? (
          <Text muted size="xs">
            Last sync <RelativeTime at={state.updatedAt} format="long" />
          </Text>
        ) : (
          <Text muted size="xs">Not synced yet</Text>
        )}
        <Link onPress={openCloudDashboard}>OpenDesign Cloud</Link>
      </Row>
    </Stack>
  )
}

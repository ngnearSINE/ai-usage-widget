import type { AccountConfig, AccountUsage } from '../common/types.js'
import { ClaudeLocalClient } from './claude-local-client.js'
import { ClaudeDesktopClient } from './claude-desktop-client.js'
import { msg } from '../common/i18n.js'
import { CLAUDE_CODE_BRAND, failedUsage } from './usage-quota.js'

type UsageSources = {
  cli: () => Promise<AccountUsage>
  desktop: () => AccountUsage | Promise<AccountUsage>
}

const sourceError = (account: AccountConfig, reason: string): AccountUsage => failedUsage(account, CLAUDE_CODE_BRAND, 'error', reason)

export async function fetchClaudeUsage(account: AccountConfig, sources: UsageSources = {
  cli: () => ClaudeLocalClient.fetchUsage(account),
  desktop: () => ClaudeDesktopClient.fetchLiveOrHistory(account)
}): Promise<AccountUsage> {
  let cliUsage: AccountUsage
  try {
    cliUsage = await sources.cli()
  } catch (err) {
    cliUsage = sourceError(account, err instanceof Error ? err.message : String(err))
  }
  if (cliUsage.status === 'ready') return cliUsage

  let desktopUsage: AccountUsage
  try {
    desktopUsage = await sources.desktop()
  } catch (err) {
    desktopUsage = sourceError(account, err instanceof Error ? err.message : String(err))
  }
  if (desktopUsage.status === 'ready' || desktopUsage.status === 'stale') return desktopUsage

  return sourceError(account,
    msg('CLI: {cli} · Claude 앱: {app}', { cli: cliUsage.errorMessage || msg('조회 실패'), app: desktopUsage.errorMessage || msg('기록 없음') }))
}

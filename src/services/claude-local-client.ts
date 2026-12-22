import type { AccountConfig, AccountUsage } from '../common/types.js'
import { msg } from '../common/i18n.js'
import { cliOauthExpired, readCliOauth } from './claude-cli-refresh.js'
import { CLAUDE_CODE_BRAND, failedUsage } from './usage-quota.js'
import { ClaudeRateLimitError, parseClaudeDesktopLiveUsage, requestClaudeUsage } from './claude-desktop-oauth.js'

export class ClaudeLocalClient {
  private static cachedUsage?: AccountUsage
  private static lastFetchTime: number = 0
  // 429를 받으면 Retry-After가 지날 때까지 다시 부르지 않는다(그동안 Claude 앱 쪽 값으로 넘어간다).
  private static blockedUntil = 0

  public static async fetchUsage(account: AccountConfig): Promise<AccountUsage> {
    const now = Date.now()
    // 15초 캐싱
    if (this.cachedUsage && (now - this.lastFetchTime < 15000)) {
      return { ...this.cachedUsage, id: account.id, name: account.name }
    }
    if (now < this.blockedUntil) return this.getFallback(account, msg('Claude 사용량 API 요청 제한으로 잠시 쉬는 중'))

    const oauth = readCliOauth()
    if (!oauth) return this.getFallback(account, msg('Claude 로그인 세션 파일 없음 (~/.claude)'))
    // 만료된 토큰은 보내지 않는다(어차피 거절된다). 대신 갱신은 조회 앞 단계(claude-cli-refresh)가 한다.
    if (cliOauthExpired(oauth)) return this.getFallback(account, msg('Claude Code CLI 토큰이 만료됐어요. 앱이 곧 자동으로 다시 연결해요'))

    try {
      const res = await requestClaudeUsage(oauth.accessToken!)
      if (typeof res === 'number') return this.getFallback(account, msg('Anthropic 사용량 응답 오류'))
      // 응답 해석(모델 전용 주간 한도 포함)은 Claude 앱 경로·조직 조회와 같은 함수로 한다.
      const result: AccountUsage = {
        ...parseClaudeDesktopLiveUsage(await res.json(), account),
        tier: msg('{plan} (실시간 세션)', { plan: (oauth.subscriptionType || 'Pro').toUpperCase() }),
        dataSource: 'claude-cli',
      }

      this.cachedUsage = result
      this.lastFetchTime = now
      return result
    } catch (err) {
      if (err instanceof ClaudeRateLimitError) this.blockedUntil = Date.now() + err.retryAfterMs
      console.error('[ClaudeLocalClient] Error fetching usage:', err)
      return this.getFallback(account, err instanceof Error ? err.message : String(err))
    }
  }

  // 조회 실패는 항상 error. customMock(프리셋 숫자)으로 정상값을 위장하지 않는다 — 사용량 모니터에서 가짜 수치는 오답보다 나쁘다
  private static getFallback(account: AccountConfig, reason: string): AccountUsage {
    return failedUsage(account, CLAUDE_CODE_BRAND, 'error', reason)
  }
}

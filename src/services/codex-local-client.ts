import type { AccountConfig, AccountUsage } from '../common/types.js'
import { CODEX_NOT_LOGGED_IN, CodexAppServerClient } from './codex-app-server-client.js'
import { OrcaLocalClient } from './orca-local-client.js'
import { msg } from '../common/i18n.js'

/**
 * Codex 사용량. 공식 `codex app-server`(JSON-RPC)에 묻고, 안 되면 실행 중인 Orca가 가진 값을 쓴다.
 * 둘 다 안 되면 app-server의 실패 이유를 그대로 올린다(안내 문구가 그 이유로 할 일을 고른다). 토큰 수로 짐작한 값은 쓰지 않는다.
 */
export class CodexLocalClient {
  public static async fetchUsage(account: AccountConfig): Promise<AccountUsage> {
    try {
      return await CodexAppServerClient.fetchUsage(account)
    } catch (err) {
      console.warn('[CodexLocalClient] Codex app-server failed:', err instanceof Error ? err.message : err)
      // 다른 로그인 폴더 계정은 그 폴더의 실측만 쓴다(기본 계정의 값과 섞이지 않게).
      if (account.homeDir) {
        if (err instanceof Error && err.message === CODEX_NOT_LOGGED_IN) throw new Error(msg('이 로그인 폴더의 Codex 사용량을 받지 못했어요. 터미널에서 CODEX_HOME을 이 폴더로 두고 codex login을 했는지 확인해 주세요'))
        throw err
      }
      const orca = await OrcaLocalClient.fetchCodexUsage(account).catch(() => null)
      if (orca) return orca
      throw err
    }
  }
}

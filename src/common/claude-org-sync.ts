import type { AccountConfig } from './types.js'

export interface ClaudeOrgSeen { orgUuid: string; label: string; fromCli: boolean }
/** CLI 로그인은 있는데 이번에 조직을 확인하지 못한 상태(토큰 만료·확인 실패). orgUuid는 CLI 설정 파일에 적힌 조직(모르면 null). */
export type UnresolvedCli = { orgUuid: string | null } | null

const DEFAULT_NAME = 'Claude Code'

/**
 * 발견된 Claude 조직을 계정 목록에 맞춘다.
 * - 조직 ID가 없는 예전 Claude 카드는 CLI 조직(없으면 아직 카드가 없는 첫 조직)에 한 번 연결하고, 기본 이름이면 새 이름으로 바꾼다.
 *   기록·알림·숨김 설정이 카드 ID에 묶여 있어 새 카드를 만들지 않고 이어 쓴다.
 * - 처음 보는 조직은 카드로 추가한다. 한 번 추가했던 조직(seen)은 지운 뒤 다시 넣지 않는다.
 */
export function syncClaudeOrgAccounts(accounts: AccountConfig[], seenList: string[], orgs: ClaudeOrgSeen[], unresolvedCli: UnresolvedCli = null) {
  const seen = new Set(seenList)
  let next = [...accounts], changed = false
  if (!orgs.length) return { accounts: next, seen: [...seen], changed }
  const free = (o: ClaudeOrgSeen) => !next.some(a => a.orgUuid === o.orgUuid)
  const legacy = next.find(a => a.provider === 'claude' && !a.orgUuid && !a.homeDir && !a.customMock)
  if (legacy) {
    // 예전 카드는 CLI 로그인을 보던 카드다. CLI의 조직을 이번에 확인하지 못했으면 설정 파일에 적힌 조직에 묶고,
    // 그것도 모르면 엉뚱한 조직에 영구히 묶이지 않게 미룬다(그동안 예전 카드는 전처럼 CLI 경로로 보인다).
    const known = orgs.find(o => o.fromCli && free(o))
    if (!known && unresolvedCli && !unresolvedCli.orgUuid) return { accounts: next, seen: [...seen], changed }
    const target = known || (unresolvedCli
      ? orgs.find(o => o.orgUuid === unresolvedCli.orgUuid) || { orgUuid: unresolvedCli.orgUuid!, label: legacy.name }
      : orgs.find(free))
    if (target && !next.some(a => a.orgUuid === target.orgUuid)) {
      next = next.map(a => a === legacy ? { ...a, orgUuid: target.orgUuid, name: a.name === DEFAULT_NAME ? target.label : a.name } : a)
      seen.add(target.orgUuid)
      changed = true
    }
  }
  for (const org of orgs) {
    if (!free(org) || seen.has(org.orgUuid)) continue
    next.push({ id: `claude-${org.orgUuid.slice(0, 8)}`, name: org.label, provider: 'claude', enabled: true, orgUuid: org.orgUuid })
    seen.add(org.orgUuid)
    changed = true
  }
  return { accounts: next, seen: [...seen], changed }
}

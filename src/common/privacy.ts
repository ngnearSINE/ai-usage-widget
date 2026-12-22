import type { AccountUsage, AppState } from './types.js'

/**
 * 화면 공유·녹화용 개인정보 가리기(설정 '이메일 가리기').
 * 화면마다 따로 가리면 빠지는 곳이 생기므로, 메인이 화면·웹으로 상태를 내보내는 한 곳(maskState)에서 가린다.
 * 알림·메뉴처럼 메인이 직접 쓰는 이름만 maskName을 부른다. 저장된 값은 바꾸지 않는다.
 * - 이메일: 'sunnyday@gmail.com' → 's···@g···'
 * - 자동으로 붙인 이름의 마지막 칸(이메일 앞부분·조직 이름·폴더 이름): 'Claude 팀 · Coral Robotics' → 'Claude 팀 · C···'
 * 사용자가 직접 바꾼 이름(가운뎃점 없이)은 그대로 둔다.
 */
const EMAIL = /([\w.+-])[\w.+-]*@([\w-])[\w.-]*\.[a-z]{2,}/gi
/** Claude 조직 카드의 플랜 줄: '개인 · 이메일', '팀 · 조직 이름'. 다른 서비스의 플랜 줄('Cursor · 무제한')은 건드리지 않는다. */
const ORG_TIER = /^(개인|팀|엔터프라이즈) · (\S.*)$/ // i18n-ok

const first = (s: string) => `${[...s][0]}···`

/** 문장 안의 이메일만 가린다(오류 문구·설명). */
export const maskEmails = (text: string) => text.replace(EMAIL, '$1···@$2···')

/** 카드 이름: 이메일과, 자동 이름의 마지막 칸. */
export const maskName = (name: string) => maskEmails(name).replace(/^(.+ · )(\S.*)$/, (_, head: string, tail: string) => head + (tail.includes('···') ? tail : first(tail)))

const maskTier = (tier: string) => maskEmails(tier).replace(ORG_TIER, (_, kind: string, who: string) => `${kind} · ${who.includes('···') ? who : first(who)}`)

const maskUsage = (u: AccountUsage): AccountUsage => ({
  ...u, name: maskName(u.name), email: undefined,
  ...(u.tier ? { tier: maskTier(u.tier) } : {}), ...(u.errorMessage ? { errorMessage: maskEmails(u.errorMessage) } : {}),
})

/** 화면으로 보낼 상태. 이름 바꾸기 칸만 원래 이름(fullName)이 필요하다. */
export function maskState(s: AppState): AppState {
  if (s.config.maskEmail !== true) return s
  return { ...s, accounts: s.accounts.map(a => ({ ...a, name: maskName(a.name), fullName: a.name })), usages: s.usages.map(maskUsage) }
}

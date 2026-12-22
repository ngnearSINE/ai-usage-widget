import { msg } from './i18n.js'

/** 어디서나 쓰는 단축키(다른 앱을 쓰는 중에도 동작). 기본값과 이름은 설정·도움말·등록 실패 안내가 함께 쓴다(이름은 그릴 때 trText). */
export const SHORTCUT_DEFAULTS = { toggle: 'Ctrl+Alt+U', lock: 'Ctrl+Alt+L', cycle: 'Ctrl+Alt+D' }
export type ShortcutKey = keyof typeof SHORTCUT_DEFAULTS
export const SHORTCUT_NAMES: Record<ShortcutKey, string> = { toggle: msg('창·작업 표시줄 독 보이기·숨기기'), lock: msg('클릭 통과 잠금·풀기'), cycle: msg('다음 디자인') }
export const SHORTCUT_KEYS = Object.keys(SHORTCUT_DEFAULTS) as ShortcutKey[]

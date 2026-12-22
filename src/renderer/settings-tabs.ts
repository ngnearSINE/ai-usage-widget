import { msg } from '../common/i18n.js'

/** 설정 창의 분류. 설정 창의 메뉴와 명령 찾기의 '설정: ○○'가 같은 목록을 쓴다(이름은 그릴 때 trText). */
export type SettingsTab = 'design' | 'display' | 'services' | 'alerts' | 'general'
export const SETTINGS_TABS: Array<[SettingsTab, string]> = [['design', msg('디자인')], ['display', msg('표시')], ['services', msg('서비스')], ['alerts', msg('알림')], ['general', msg('일반')]]

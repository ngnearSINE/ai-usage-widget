import { ownColor } from './bar-color.js'
import type { AccountConfig, WidgetConfig } from './types.js'

/** 설정 내보내기·불러오기 파일의 규칙(파일 읽기·쓰기는 메인이 한다). */

/** 이 PC에서만 뜻이 있는 값(창 자리·이미 본 계정·암호 등). 내보내지도 불러오지도 않는다. */
const LOCAL_ONLY: ReadonlySet<string> = new Set<keyof WidgetConfig>(['windowBounds', 'popupBounds', 'layoutsByMonitor', 'focusId', 'claudeOrgsSeen', 'cursorUsersSeen',
  'profileLearned', 'grokOffered', 'uiVersion', 'updateNotified', 'webPasswordHash'])
export const portableConfig = (config: Partial<WidgetConfig>): Partial<WidgetConfig> =>
  Object.fromEntries(Object.entries(config).filter(([k]) => !LOCAL_ONLY.has(k)))

/** 파일에서 읽은 카드 목록에서 아는 항목만 골라 낸다. 형식이 틀린 항목은 버린다. */
export function importedAccounts(raw: unknown): AccountConfig[] {
  if (!Array.isArray(raw)) return []
  const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max
  return raw.filter(a => a && text(a.id, 200) && typeof a.name === 'string' && typeof a.provider === 'string').map((a): AccountConfig => {
    const pick = (keys: ReadonlyArray<keyof AccountConfig>, ok: (v: unknown) => boolean) => Object.fromEntries(keys.filter(k => ok(a[k])).map(k => [k, a[k]]))
    return {
      id: a.id, name: a.name.slice(0, 80), provider: a.provider, enabled: a.enabled !== false,
      ...pick(['orgUuid', 'cursorUser', 'homeDir', 'launchCli', 'launchApp', 'launchCwd'], v => text(v, 1000)),
      ...pick(['hidden', 'hiddenInDock', 'isLocalIde'], v => v === true),
      ...pick(['showScoped'], v => v === false),
      ...pick(['barColor'], v => typeof v === 'string' && !!ownColor(v)),
      ...pick(['customMock'], v => !!v && typeof v === 'object'),
    }
  })
}

import type { AccountUsage } from '../common/types.js'
import { quotaFromUsed } from './usage-quota.js'

/** Codex가 알려 준 한도 창 하나. 길이(분)와 쓴 비율(%), 리셋 시각. */
export interface CodexWindow { usedPercent?: unknown; minutes?: unknown; resetsAtMs?: unknown }

const DAY_MIN = 1440
type Kind = '5h' | 'daily' | 'weekly' | 'monthly'

/** 창의 종류. 요금제 이름이 아니라 실제 길이로 판단하고, 길이를 모르면 자리(첫째=5시간, 둘째=주간)로 본다. */
function kindOf(minutes: unknown, fallback: Kind): Kind {
  const m = Number(minutes)
  if (!(m > 0)) return fallback
  return m < DAY_MIN ? '5h' : m < 3 * DAY_MIN ? 'daily' : m < 15 * DAY_MIN ? 'weekly' : 'monthly'
}

/**
 * 첫째·둘째 창을 카드의 두 칸으로 옮긴다(app-server·Orca 공용). 쓴 비율이 없는 창은 없는 것으로 본다
 * (없는 한도를 '100% 남음'으로 지어내지 않게). 둘 다 없으면 null.
 */
export function codexQuotas(primary?: CodexWindow | null, secondary?: CodexWindow | null):
  Pick<AccountUsage, 'isWeeklyOnly' | 'primaryKind' | 'primaryQuota' | 'weeklyQuota'> | null {
  const read = (w: CodexWindow | null | undefined, fallback: Kind) => {
    if (!w || typeof w.usedPercent !== 'number' || !Number.isFinite(w.usedPercent)) return []
    const at = Number(w.resetsAtMs)
    return [{ kind: kindOf(w.minutes, fallback), quota: quotaFromUsed(w.usedPercent, at > 0 ? new Date(at).toISOString() : undefined) }]
  }
  const windows = [...read(primary, '5h'), ...read(secondary, 'weekly')]
  const weekly = windows.find(w => w.kind === 'weekly'), first = windows.find(w => w.kind !== 'weekly')
  if (first) return {
    isWeeklyOnly: false, primaryQuota: first.quota, weeklyQuota: weekly?.quota,
    ...(first.kind === 'daily' || first.kind === 'monthly' ? { primaryKind: first.kind } : {}),
  }
  return weekly ? { isWeeklyOnly: true, primaryQuota: weekly.quota, weeklyQuota: weekly.quota } : null
}

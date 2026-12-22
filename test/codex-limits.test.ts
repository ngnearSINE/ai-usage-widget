import test from 'node:test'
import assert from 'node:assert/strict'
import { codexQuotas } from '../src/services/codex-limits.js'

const win = (usedPercent: unknown, minutes?: number) => ({ usedPercent, minutes, resetsAtMs: 1_800_000_000_000 })

test('Codex 한도 창: 5시간·주간은 두 칸으로', () => {
  const q = codexQuotas(win(12, 300), win(40, 10080))!
  assert.deepEqual([q.isWeeklyOnly, q.primaryKind, q.primaryQuota.percentUsed, q.weeklyQuota?.percentUsed], [false, undefined, 12, 40])
  assert.equal(q.primaryQuota.resetTime, new Date(1_800_000_000_000).toISOString())
})

test('Codex 한도 창: 주간만 있으면 어느 자리에 와도 주간 카드', () => {
  for (const q of [codexQuotas(win(40, 10080), null), codexQuotas(null, win(40))]) assert.deepEqual([q?.isWeeklyOnly, q?.primaryQuota.percentUsed], [true, 40])
})

test('Codex 한도 창: 일간·월간은 길이로 이름을 붙인다', () => {
  assert.equal(codexQuotas(win(5, 1440), win(9, 10080))?.primaryKind, 'daily')
  const month = codexQuotas(win(5, 43200), null)!
  assert.deepEqual([month.primaryKind, month.isWeeklyOnly, month.weeklyQuota], ['monthly', false, undefined])
})

test('Codex 한도 창: 쓴 비율이 없으면 100% 남음으로 지어내지 않는다', () => {
  assert.equal(codexQuotas(null, undefined), null)
  assert.equal(codexQuotas(win(undefined, 300), win('12', 10080)), null)
  assert.equal(codexQuotas(win(undefined, 300), win(20, 10080))?.isWeeklyOnly, true)
})

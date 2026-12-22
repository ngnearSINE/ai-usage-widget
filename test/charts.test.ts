import test from 'node:test'
import assert from 'node:assert/strict'
import { barChart, niceTop } from '../src/renderer/components/charts.js'

test('눈금 꼭대기는 가장 큰 값을 조금만 넘기는 딱 떨어지는 수', () => {
  assert.deepEqual([1, 3, 16.4, 80, 100, 115, .02].map(niceTop), [1, 3, 20, 80, 100, 120, .02])
})

test('막대그래프: 좁으면 가로 라벨을 솎되 가장 최근 칸은 남기고, 폭과 상관없이 글자는 12px', () => {
  const bars = Array.from({ length: 30 }, (_, i) => ({ value: i, label: `L${i}`, tip: '' }))
  const draw = (width: number) => barChart({ bars, color: 'red', width, top: 40, format: String, label: '' })
  const labels = (svg: string) => [...svg.matchAll(/>(L\d+)</g)].map(m => m[1])
  assert.ok(labels(draw(1400)).length > labels(draw(420)).length)
  for (const w of [420, 1400]) assert.equal(labels(draw(w)).at(-1), 'L29')
  assert.ok([...draw(420).matchAll(/font-size="(\d+)"/g)].every(m => m[1] === '12'))
})

import type { AppState, HistoryPoint } from '../../common/types.js'
import { buckets, type DailyStore, type Period } from '../../common/stats.js'
import { renderAiIcon } from './ai-icons.js'
import { firstWindowLabel } from '../../common/usage-model.js'
import { dailyCosts, modelName, summarize, usd, type CostReport } from '../../common/cost.js'
import { dayKey } from '../../common/time-utils.js'
import { escapeText } from '../../common/html.js'
import { usageColor } from '../../common/bar-color.js'
import { applyAppearance } from './appearance.js'
import { barChart, lineChart, niceTop } from './charts.js'
import { bindWindowFrame, windowFrame } from './window-frame.js'
import { updateMarkup } from '../dom-update.js'
import { locale, msg, tr, trText } from '../../common/i18n.js'

/**
 * '사용량 통계' 창. 일간(최근 30일)·주간(12주)·월간(12달) 막대그래프와 합계·평균, 그리고 남은 양 흐름(24시간·7일).
 * 단위는 모두 주간 한도의 %다. 날짜별 사용량은 메인이 1년 보관하고(getDaily), 남은 양은 원본 기록(getHistory)에서 그린다.
 * 'API 요금 환산'은 Claude Code·Codex 기록의 토큰을 API 정가로 계산한 추정치다(getCosts).
 */
type View = Period | 'remain' | 'cost'
// 라벨은 msg 원문, 그릴 때 trText로 옮긴다.
const VIEWS: Array<[View, string]> = [['day', msg('일간')], ['week', msg('주간')], ['month', msg('월간')], ['remain', msg('남은 양')], ['cost', msg('API 요금 환산')]]
const PER: Record<Period, string> = { day: msg('하루'), week: msg('한 주'), month: msg('한 달') }
const RANGE: Record<Period, string> = { day: msg('최근 30일'), week: msg('최근 12주'), month: msg('최근 12달') }
// 고르게 쓰면 이만큼: 하루는 주간 한도의 1/7, 한 주는 주간 한도 전부
const PACE: Partial<Record<Period, [number, string]>> = { day: [100 / 7, msg('고르게 쓰면 하루 14%')], week: [100, msg('주간 한도 100%')] }

let view: View = 'day'
let daily: DailyStore = {}
let state: AppState
let host: HTMLElement
let focusId = ''
let remainId = ''
let remainRange: 'day' | 'week' = 'day'
let lastRefreshed: string | undefined
let bound = false
let cost: CostReport | null = null
let costFailed = false
let costTimer: ReturnType<typeof setTimeout> | undefined
let chartWidth = 600 // 그래프 하나의 실제 폭(카드 안쪽)

const hint = (text: string) => `<p class="setting-hint">${text}</p>`
const pct = (n: number) => `${n >= 100 ? Math.round(n) : Math.round(n * 10) / 10}%`

/** 통계에 보여 줄 서비스: 켜 둔 계정 중 지금 값이 있거나 쌓인 기록이 있는 것(지금 카드 순서대로). */
function services() {
  return state.accounts.filter(a => a.enabled).map(a => ({ a, u: state.usages.find(u => u.id === a.id) }))
    .filter(({ a, u }) => (u && ['ready', 'stale'].includes(u.status)) || daily[a.id])
}

export async function renderStats(container: HTMLElement, s: AppState, focus?: string) {
  host = container
  state = s
  if (focus) { focusId = focus; remainId = focus }
  applyAppearance(s.config)
  // 사용량을 새로 확인했으면 날짜별 합계도 다시 받는다.
  if (lastRefreshed !== s.lastRefreshedAt) { lastRefreshed = s.lastRefreshedAt; daily = await window.api.getDaily().catch(() => daily) }
  draw()
  // 비용을 보고 있으면 새로 쓴 만큼도 더한다(집계 중이면 이미 이어서 받고 있다).
  if (view === 'cost' && !cost?.scanning) void loadCosts()
}

/** 카드 안쪽 폭. 창 폭에서 본문·카드의 여백(18+14)과 테두리, 스크롤바 자리를 뺀다. */
const measure = () => Math.max(260, Math.round(host.clientWidth - 2 * (18 + 14) - 2 - 10))

function draw() {
  chartWidth = measure()
  const list = services()
  const body = !list.length && view !== 'cost' ? hint(tr('아직 보여 줄 서비스가 없어요. 사용량을 조회할 때마다 이 PC에 기록이 쌓여요.'))
    : view === 'cost' ? costView() : view === 'remain' ? remainView(list) : list.map(x => periodCard(x.a.id, x.a.name, x.a.provider, usageColor(x.u, 'var(--accent)'), view as Period)).join('')
  updateMarkup(host, `<div class="dashboard stats-root">
    ${windowFrame(tr('AI 사용량 통계'))}
    <div class="stats-bar"><div class="segmented" role="group" aria-label="${tr('기간')}">${VIEWS.map(([k, label]) => `<button data-view="${k}" aria-pressed="${view === k}">${trText(label)}</button>`).join('')}</div>
      <span class="stats-unit">${view === 'remain' ? tr('남은 양(%)의 흐름') : view === 'cost' ? tr('API 정가로 계산한 추정치 · 단위: 달러') : tr('{range} · 단위: 주간 한도의 %', { range: trText(RANGE[view]) })}</span></div>
    <main class="stats-body">${body}</main>
  </div>`)
  if (view === 'remain') void drawRemain()
  if (focusId) { host.querySelector(`[data-st="${CSS.escape(focusId)}"]`)?.scrollIntoView({ block: 'nearest' }); focusId = '' }
  bind()
}

/** 서비스 하나의 기간별 막대그래프와 합계·평균·가장 많이 쓴 칸. */
function periodCard(id: string, name: string, provider: string, color: string, period: Period) {
  const bs = buckets(daily[id], period)
  const first = bs.findIndex(b => b.total > 0)
  const shown = first < 0 ? [] : bs.slice(first)
  const sum = shown.reduce((n, b) => n + b.total, 0)
  // 평균은 기록이 처음 생긴 칸부터 센다(설치 전 기간까지 0으로 넣으면 평균이 낮아 보인다).
  const avg = shown.length ? sum / shown.length : 0
  const top = shown.reduce((m, b) => b.total > m.total ? b : m, shown[0] || bs[0])
  const head = `<div class="st-head">${renderAiIcon(provider, name, state.config.iconStyle, 18)}<b>${escapeText(name)}</b>
    <span class="st-sum">${first < 0 ? tr('아직 기록이 없어요') : tr('합계 {sum} · 평균 {avg}/{per} · 가장 많이 {when} {top}', { sum: `<b>${pct(sum)}</b>`, avg: `<b>${pct(avg)}</b>`, per: trText(PER[period]), when: escapeText(top.tip), top: `<b>${pct(top.total)}</b>` })}</span></div>`
  return `<section class="st-card ${focusId === id ? 'is-focus' : ''}" data-st="${escapeText(id)}">${head}${periodChart(name, bs, color, period)}</section>`
}

function periodChart(name: string, bs: ReturnType<typeof buckets>, color: string, period: Period) {
  const pace = PACE[period], max = Math.max(pace ? pace[0] * 1.15 : 0, ...bs.map(b => b.total), 1)
  const last = bs.length - 1
  return barChart({
    bars: bs.map((b, i) => ({ value: b.total, label: b.label, tip: i === last ? tr('{when} (진행 중) · 주간 한도의 {pct}', { when: b.tip, pct: pct(b.total) }) : tr('{when} · 주간 한도의 {pct}', { when: b.tip, pct: pct(b.total) }) })),
    color, width: chartWidth, top: niceTop(max), format: v => `${Math.round(v * 10) / 10}`, line: pace?.[0],
    label: tr('{name} 사용량, {range}', { name, range: trText(RANGE[period]) }),
  }) + (pace ? `<div class="hist-legend"><span><i class="dash"></i>${trText(pace[1])}</span></div>` : '')
}

/** 남은 양 흐름: 서비스 하나를 골라 최근 24시간·7일의 5시간·주간 남은 %. */
function remainView(list: ReturnType<typeof services>) {
  if (!list.some(x => x.a.id === remainId)) remainId = list[0].a.id
  return `<div class="chip-row">${list.map(({ a }) => `<button class="chip-btn" data-remain="${escapeText(a.id)}" aria-pressed="${a.id === remainId}">${renderAiIcon(a.provider, a.name, state.config.iconStyle, 16)}${escapeText(a.name)}</button>`).join('')}</div>
    <div class="segmented st-range" role="group" aria-label="${tr('범위')}"><button data-rrange="day" aria-pressed="${remainRange === 'day'}">${tr('최근 24시간')}</button><button data-rrange="week" aria-pressed="${remainRange === 'week'}">${tr('최근 7일')}</button></div>
    <section class="st-card"><div class="hist-chart" data-hist-chart data-keep>${hint(tr('불러오는 중…'))}</div>${hint(tr('남은 양(%)의 흐름이에요. 원본 기록은 30일 동안 보관해요.'))}</section>`
}

let remainSeq = 0
async function drawRemain() {
  const box = host.querySelector<HTMLElement>('[data-hist-chart]'); if (!box || !remainId) return
  const seq = ++remainSeq
  const now = Date.now(), span = remainRange === 'day' ? 86400e3 : 7 * 86400e3, from = now - span
  const u = state.usages.find(x => x.id === remainId), a = state.accounts.find(x => x.id === remainId)
  let pts: HistoryPoint[]
  try { pts = await window.api.getHistory(remainId, from, now, 300) }
  catch { if (seq === remainSeq) box.innerHTML = hint(tr('기록을 불러오지 못했어요.')); return }
  if (seq !== remainSeq || !box.isConnected) return
  if (pts.length < 2) { box.innerHTML = hint(tr('이 기간에는 기록이 아직 충분하지 않아요.')); return }
  const line = (idx: 1 | 2) => pts.filter(p => p[idx] !== null).map((p): [number, number] => [p[0], p[idx]!])
  const color = usageColor(u, 'var(--accent)'), weekColor = `color-mix(in srgb,${color} 55%,var(--muted))`
  const lines = [
    { points: line(2), color: weekColor, dash: true, name: tr('주간') },
    { points: line(1), color, dash: false, name: firstWindowLabel(u?.primaryKind) },
  ].filter(l => l.points.length > 1)
  const ago = (text: string, ms: number) => ({ value: now - ms, text })
  const ticks = remainRange === 'day' ? [ago(tr('{n}시간 전', { n: 24 }), 24 * 3600e3), ago(tr('{n}시간 전', { n: 12 }), 12 * 3600e3)] : [ago(tr('{n}일 전', { n: 7 }), 7 * 86400e3), ago(tr('{n}일 전', { n: 3 }), 3 * 86400e3)]
  box.innerHTML = lineChart({ lines, width: chartWidth, from, to: now, ticks: [...ticks, { value: now, text: tr('지금') }], label: tr('{name} 남은 양 추이', { name: a?.name || '' }) })
    + `<div class="hist-legend">${lines.reverse().map(l => `<span><i ${l.dash ? 'class="dash" ' : ''}style="${l.dash ? 'border-color' : 'background'}:${l.color}"></i>${tr('{window} · 최저 {n}%', { window: l.name, n: Math.min(...l.points.map(p => p[1])) })}</span>`).join('')}</div>`
}

function bind() {
  if (bound) return
  bound = true
  bindWindowFrame(host)
  // 창 폭이 바뀌면 그래프도 그 폭으로 다시 그린다.
  let frame = 0
  new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => { if (measure() !== chartWidth) draw() }) }).observe(host)
  host.addEventListener('click', e => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('button'); if (!t) return
    if (t.dataset.view) { view = t.dataset.view as View; draw(); if (view === 'cost') void loadCosts() }
    else if (t.dataset.remain) { remainId = t.dataset.remain; draw() }
    else if (t.dataset.rrange) { remainRange = t.dataset.rrange as 'day' | 'week'; draw() }
    else if (t.hasAttribute('data-cost-retry')) { costFailed = false; draw(); void loadCosts() }
  })
}

/** 비용 집계를 받는다. 메인이 기록을 읽는 중이면 1.5초 뒤 다시 받아 숫자를 채워 간다. */
async function loadCosts() {
  clearTimeout(costTimer)
  try { cost = await window.api.getCosts(); costFailed = false } catch { costFailed = !cost } // 실패하면 지난 값을 그대로 둔다
  if (view !== 'cost') return
  draw()
  if (cost?.scanning) costTimer = setTimeout(() => void loadCosts(), 1500)
}

const COST_SOURCES = [['claude', 'Claude Code', 'claude'], ['codex', 'Codex', 'codex']] as const
const fmtTokens = (n: number) => n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : `${Math.round(n)}`

/** API 요금 환산: 기간별 합계, 서비스별 최근 30일 막대와 모델별 비용. */
function costView() {
  if (!cost) return costFailed ? `${hint(tr('기록을 불러오지 못했어요.'))}<button class="secondary-button st-retry" data-cost-retry>${tr('다시 시도')}</button>` : hint(tr('기록을 불러오는 중…'))
  const now = new Date(), today = dayKey(now), back = (d: number) => dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - d))
  const monthStart = dayKey(new Date(now.getFullYear(), now.getMonth(), 1))
  const both = (from: string) => COST_SOURCES.reduce((s, [k]) => s + summarize(cost!.daily[k], cost!.prices, from, today).total, 0)
  const tiles: Array<[string, number]> = [[tr('오늘'), both(today)], [tr('최근 7일'), both(back(6))], [tr('이번 달'), both(monthStart)], [tr('최근 30일'), both(back(29))]]
  const progress = cost.scanning ? hint(tr('이 PC의 기록을 읽는 중이에요… {done}/{total}개 파일. 처음 한 번은 오래 걸리고, 다음부터는 새로 생긴 부분만 읽어요.', { done: cost.done, total: cost.total })) : ''
  const noPrice = !Object.keys(cost.prices).length ? hint(tr('가격표를 받지 못해 비용을 계산할 수 없어요. 인터넷에 연결되면 다시 시도해요.')) : ''
  const cards = COST_SOURCES.map(([k, name, provider]) => {
    const daily = cost!.daily[k]
    if (!Object.keys(daily).length) return ''
    const sum = summarize(daily, cost!.prices, back(29), today)
    const rows = Object.entries(sum.models).sort((a, b) => b[1].cost - a[1].cost || b[1].tokens - a[1].tokens).slice(0, 8)
      .map(([model, r]) => `<tr><td data-tip="${escapeText(model)}">${escapeText(modelName(model))}</td><td class="num">${fmtTokens(r.tokens)}</td><td class="num">${r.known ? usd(r.cost) : `<span class="dim" data-tip="${tr('가격표에 없는 모델이라 합계에서 뺐어요')}">${tr('가격 모름')}</span>`}</td></tr>`).join('')
    const brand = k === 'claude' ? '#D97757' : '#6366F1'
    return `<section class="st-card"><div class="st-head">${renderAiIcon(provider, name, state.config.iconStyle, 18)}<b>${name}</b><span class="st-sum">${tr('최근 30일 {total} · 하루 평균 {avg}', { total: `<b>${usd(sum.total)}</b>`, avg: `<b>${usd(sum.total / 30)}</b>` })}</span></div>
      ${costChart(name, dailyCosts(daily, cost!.prices, 30, now), brand)}
      ${rows ? `<table class="cost-table"><thead><tr><th>${tr('모델(최근 30일)')}</th><th class="num">${tr('토큰')}</th><th class="num">${tr('비용')}</th></tr></thead><tbody>${rows}</tbody></table>` : ''}</section>`
  }).join('')
  const priceSrc = cost.pricesAt ? tr('가격표: LiteLLM ({date} 받음).', { date: new Date(cost.pricesAt).toLocaleDateString(locale()) }) : tr('가격표: LiteLLM.')
  return `${progress}${noPrice}<div class="cost-tiles">${tiles.map(([label, v]) => `<div class="cost-tile"><span>${label}</span><b>${v || !cost!.scanning && !noPrice ? usd(v) : `<span class="dim">${cost!.scanning ? tr('계산 중') : '—'}</span>`}</b></div>`).join('')}</div>
    ${cards || (cost.scanning ? '' : hint(tr('Claude Code·Codex 기록을 찾지 못했어요. 이 PC에서 쓴 기록만 계산해요.')))}
    ${hint(`${tr('Claude Code·Codex가 이 PC에 남긴 기록의 토큰을 API 정가로 계산한 추정치예요.')} ${tr('구독 요금과는 다르고, 긴 문맥 할증 같은 세부 요금은 빠져 있어요.')} ${priceSrc}`)}`
}

function costChart(name: string, points: Array<{ date: string; cost: number }>, color: string) {
  const last = points.length - 1
  return barChart({
    bars: points.map((p, i) => { const [, m, d] = p.date.split('-').map(Number); return { value: p.cost, label: `${m}/${d}`, tip: `${m}/${d}${i === last ? ` (${tr('오늘')})` : ''} · ${usd(p.cost)}` } }),
    color, width: chartWidth, left: 56, top: niceTop(Math.max(...points.map(p => p.cost), .02)), format: usd,
    label: tr('{name} 하루 비용, {range}', { name, range: tr('최근 30일') }),
  })
}

/** 이미 열린 통계 창에서 다른 서비스를 고르면(카드 우클릭 '이 서비스 통계') 그 서비스로 옮겨 간다. */
export function focusStats(id: string) {
  focusId = id; remainId = id
  if (state) draw()
}

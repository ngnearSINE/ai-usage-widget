import { staleTip } from '../../common/stale-notice.js'
import type { AccountUsage, AppState, QuotaInfo, WidgetConfig, MenuItemSpec } from '../../common/types.js'
import { LANG_NAMES, LANGUAGE_LABEL, tr, trText } from '../../common/i18n.js'
import { barColor, gradientColor, normalizeStops, usageColor } from '../../common/bar-color.js'
import { initCardGlow } from './card-glow.js'
import { displayOf } from '../../common/display-options.js'
import { focusedUsages, SCALE_RANGE, visibleUsages } from '../../common/widget-layout.js'
import { DESIGNS, firstWindowLabel, SOURCE_LABEL, thresholds, type ValueSource } from '../../common/usage-model.js'
import { SHORTCUT_KEYS, SHORTCUT_NAMES } from '../../common/shortcuts.js'
import { clockText } from '../../common/time-utils.js'
import { renderAiIcon } from './ai-icons.js'
import { viewContext, isOutOfDate, PENDING_TIP } from './usage-views.js'
import { arrangeUsages, clustered, designOf, renderGrid, warnCount } from './card-grid.js'
import { applyAppearance } from './appearance.js'
import { icon } from './icons.js'
import { updateMarkup } from '../dom-update.js'
import { buildCommands, type Command } from '../commands.js'
import { closeOverlay, openHelp, openPalette, paletteOpen } from './palette.js'
import { escapeText } from '../../common/html.js'
import { createToast } from './toast.js'

const clamp = (n: number) => Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 0
let dragId: string | null = null
let previewOrder: string[] | null = null // 카드를 끄는 동안의 임시 순서
let lastState: AppState
let host: HTMLElement
const toast = createToast(() => host), notify = toast.notify
let layoutFrame = 0
const layoutObserver = new ResizeObserver(() => { cancelAnimationFrame(layoutFrame); layoutFrame = requestAnimationFrame(layoutCards) })
let observed: Element | null = null // 크기를 지켜보는 카드 영역(다시 그려도 요소가 같으면 그대로 둔다)
let pageIndex = 0
let pageCount = 1
let pageSize = 1 // 한 쪽에 보이는 카드 수
let delegated = false

/* ---------- 작업표시줄 도킹 표시(기존 유지) ---------- */
function miniSummary(u: AccountUsage, config: WidgetConfig) {
  const available = ['ready', 'stale'].includes(u.status)
  const quotas: Array<QuotaInfo | undefined> = [u.isWeeklyOnly ? undefined : u.primaryQuota, u.isWeeklyOnly ? u.primaryQuota : u.weeklyQuota]
  // 모델 전용 주간 한도(Fable 등)를 보기로 둔 계정은 작업표시줄에도 세 번째 줄로 보인다(숨긴 계정은 상태에서 이미 빠져 있다).
  const scoped = u.scopedQuotas || []
  const rows = [...quotas, ...scoped.map(s => s.quota)]
  const { warn, crit } = thresholds(config), showUsed = displayOf(config, u.id).showUsed
  const colorOpts = { on: config.colorByUsage !== false, mode: config.colorMode, stops: normalizeStops(config.barStops), warn, crit }
  return `<div class="mini-summary">${renderAiIcon(u.provider, u.name, config.iconStyle, 20)}<div class="mini-quotas ${rows.length > 2 ? 'three' : ''}">${rows.map((q, i) => {
    const value = available && q ? clamp(showUsed ? q.percentUsed : q.percentLeft) : null
    const name = i === 0 ? trText(firstWindowLabel(u.primaryKind)) : i === 1 ? tr('전체(주간)') : tr('{label}(주간)', { label: trText(scoped[i - 2].label) })
    const label = showUsed ? tr('{name} 사용한 양', { name }) : tr('{name} 남은 양', { name }), none = tr('정보 없음')
    // 줄마다 기본 색(--row-base: 서비스 평소 색과 그 흐린 색)에서 경고색으로 바뀐다(CSS에서 줄별로 정함).
    const fill = available && q ? barColor(clamp(q.percentLeft), 'var(--row-base)', colorOpts) : 'var(--row-base)'
    // 숫자도 막대와 같은 색 점을 따른다('서비스 색' 자리는 평소 글씨색)
    const ink = available && q && colorOpts.on ? ` style="color:${gradientColor(clamp(q.percentLeft), i === 0 ? 'var(--ink)' : 'var(--muted)', colorOpts.stops, colorOpts.mode)}"` : ''
    return `<div class="mini-quota ${i === 1 ? 'secondary' : i > 1 ? 'secondary scoped' : ''}" title="${label}: ${value === null ? none : `${value}%`}"><div class="meter"><div class="meter-fill" style="--value:${value ?? 0}%;--fill:${fill}"></div></div><span class="mini-value"${ink} aria-label="${label}: ${value === null ? none : `${value}%`}">${value === null ? '—' : `${value}<small>%</small>`}</span></div>`
  }).join('')}</div></div>`
}
export function renderDockedUsage(u: AccountUsage, config: WidgetConfig) {
  return `<div class="docked-service" data-account-id="${escapeText(u.id)}" style="--brand:${usageColor(u)}" title="${escapeText((n => u.pending ? `${n}\n${trText(PENDING_TIP)}` : isOutOfDate(u) ? `${n}\n${trText(staleTip(u, Date.now(), u.status === 'stale'))}` : n)(u.name))}">${u.pending ? '<span class="stale-mark dock pending" aria-hidden="true"><i></i><i></i><i></i></span>' : isOutOfDate(u) ? '<span class="stale-mark dock" aria-hidden="true">!</span>' : ''}${miniSummary(u, config)}</div>`
}

/* ---------- 본체 ---------- */
function shownUsages(state: AppState) {
  const focused = focusedUsages(state)
  if (focused) return focused
  const list = visibleUsages(state.usages, state.accounts, state.config)
  if (!previewOrder) return arrangeUsages(list, state.config)
  const at = new Map(previewOrder.map((id, i) => [id, i]))
  return [...list].sort((a, b) => (at.get(a.id) ?? 999) - (at.get(b.id) ?? 999))
}

/* ---------- 카드 순서 끌기 ----------
   카드를 누른 채 6px 넘게 움직이면 시작한다. 끄는 카드는 복제본이 포인터에 붙어 다니고, 원래 카드는 반투명 점선 칸이 되어
   놓으면 들어갈 자리를 보여 준다. 그 칸이 옮겨 갈 때 다른 카드는 미끄러지듯 비켜 준다. 놓으면 복제본이 그 칸으로 들어간다.
   여유 적은 순 정렬이 켜져 있으면 순서를 바꿀 수 없음을 알린다. */
function startCardReorder(card: HTMLElement, down: PointerEvent) {
  const id = card.dataset.card!, startX = down.clientX, startY = down.clientY
  let started = false, grabX = 0, grabY = 0, order: string[] = [], dropBefore: string | null = null, slots: DOMRect[] = []
  let ghost: HTMLElement | null = null, frame: DOMRect, cardW = 0, cardH = 0
  const dash = () => host.querySelector<HTMLElement>('.dashboard')!
  const cardEl = () => host.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"]`)
  const rects = () => new Map([...host.querySelectorAll<HTMLElement>('[data-card]')].map(c => [c.dataset.card!, c.getBoundingClientRect()]))
  const follow = (x: number, y: number) => { if (ghost) ghost.style.transform = `translate(${x - grabX - frame.left}px, ${y - grabY - frame.top}px)` }
  const markSlot = () => cardEl()?.classList.add('drop-slot')
  const relayout = (next: string[]) => {
    const before = rects()
    previewOrder = next
    layoutCards()
    markSlot() // 다시 그리면 클래스가 원래대로 돌아가므로 다시 붙인다
    for (const c of host.querySelectorAll<HTMLElement>('[data-card]')) {
      const a = before.get(c.dataset.card!), b = c.getBoundingClientRect()
      if (!a || (a.left === b.left && a.top === b.top)) continue
      c.style.transition = 'none'; c.style.transform = `translate(${a.left - b.left}px, ${a.top - b.top}px)`
      requestAnimationFrame(() => { c.style.transition = 'transform .2s cubic-bezier(.2,.8,.2,1)'; c.style.transform = '' })
    }
  }
  const move = (e: PointerEvent) => {
    if (!started) {
      if (Math.abs(e.clientX - startX) + Math.abs(e.clientY - startY) < 6) return
      if (lastState.config.sortLowFirst) { notify(tr('‘여유가 적은 서비스를 앞으로’가 켜져 있어 순서를 바꿀 수 없어요. 설정 → 표시에서 끌 수 있어요.')); cleanup(); return }
      started = true; dragId = id
      const r = card.getBoundingClientRect(); grabX = startX - r.left; grabY = startY - r.top; cardW = r.width; cardH = r.height
      order = shownUsages(lastState).map(u => u.id)
      // 칸 위치는 시작할 때 고정한다(비켜 가는 애니메이션 도중의 위치로 계산하면 자리가 흔들린다).
      const at = rects(); slots = order.map(x => at.get(x)!).filter(Boolean)
      frame = dash().getBoundingClientRect()
      ghost = card.cloneNode(true) as HTMLElement
      ghost.removeAttribute('data-card'); ghost.removeAttribute('data-tip')
      ghost.classList.add('drag-ghost')
      Object.assign(ghost.style, { width: `${r.width}px`, height: `${r.height}px` })
      dash().appendChild(ghost)
      markSlot()
      document.body.classList.add('reordering')
      window.api.hideTip?.()
      // 카드는 자리를 옮길 때 DOM에서 빠졌다 들어가 포인터 붙잡기가 풀린다. 움직이지 않는 바깥 틀이 붙잡는다.
      try { host.setPointerCapture(e.pointerId) } catch {}
    }
    follow(e.clientX, e.clientY)
    // 들고 있는 카드의 가운데가 있는(없으면 가장 가까운) 칸에 들어간다. 카드를 어디를 잡았든 같은 만큼 끌면 자리가 바뀐다.
    const cx = e.clientX - grabX + cardW / 2, cy = e.clientY - grabY + cardH / 2
    let slot = 0, best = Infinity
    slots.forEach((r, i) => {
      const inside = cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom
      const dx = cx - (r.left + r.width / 2), dy = cy - (r.top + r.height / 2), d = inside ? -1 : dx * dx + dy * dy
      if (d < best) { best = d; slot = i }
    })
    const next = order.filter(x => x !== id)
    // 여러 쪽으로 나뉘어 있으면 지금 쪽의 칸 번호다.
    const to = Math.min(slot + pageIndex * pageSize, next.length)
    dropBefore = next[to] ?? null
    next.splice(to, 0, id)
    // 놓은 뒤에는 같은 서비스 계정이 다시 붙으므로, 끄는 동안에도 그 결과를 보여 준다.
    const byId = new Map(lastState.usages.map(u => [u.id, u]))
    const settled = clustered(next.map(x => byId.get(x)!).filter(Boolean), lastState.config).map(u => u.id)
    if (settled.join('|') !== (previewOrder || order).join('|')) relayout(settled)
  }
  const cleanup = () => { host.removeEventListener('pointermove', move); host.removeEventListener('pointerup', up); host.removeEventListener('pointercancel', cancel); document.body.classList.remove('reordering') }
  const finish = async (save: boolean) => {
    cleanup()
    if (!started) return
    const final = save ? previewOrder || order : order
    // 들고 있던 카드를 들어갈 칸으로 내려놓는 짧은 움직임
    const slotRect = cardEl()?.getBoundingClientRect()
    if (ghost && slotRect && save) {
      ghost.style.transition = 'transform .16s cubic-bezier(.2,.8,.2,1), box-shadow .16s'
      ghost.style.transform = `translate(${slotRect.left - frame.left}px, ${slotRect.top - frame.top}px)`
      ghost.classList.add('landing')
      await new Promise(r => setTimeout(r, 170))
    }
    ghost?.remove(); ghost = null
    previewOrder = null; dragId = null
    if (save && final.join('|') !== order.join('|')) {
      try { const next = await window.api.moveAccount(id, dropBefore); renderDashboard(host, next, true); notify(tr('순서를 저장했어요.')); return }
      catch { notify(tr('순서를 저장하지 못했어요.')) }
    }
    renderDashboard(host, lastState, true)
  }
  const up = () => { void finish(true) }
  const cancel = () => { void finish(false) }
  host.addEventListener('pointermove', move)
  host.addEventListener('pointerup', up)
  host.addEventListener('pointercancel', cancel)
}

/** 위젯 창과 작업 표시줄 상세 팝업이 같은 화면을 쓴다. 다른 점은 팝업은 Esc로 닫히고 오른쪽 위 단추가 닫기라는 것뿐. */
let popup = false
export function setPopupSurface(on: boolean) { popup = on }
/** 웹 페이지(브라우저)로 볼 때: 같은 화면이지만 보기만 한다(제목줄 단추·창 끌기·카드 끌기·메뉴·단축키 없음). */
let web = false
export function setWebSurface(on: boolean) { web = on }

export function renderDashboard(container: HTMLElement, state: AppState, force = false) {
  host = container
  lastState = state
  applyAppearance(state.config)
  if (!force && dragId) return
  const design = designOf(state.config)
  const header = web
    ? `<header class="dashboard-header"><div class="window-handle"><span class="app-symbol" aria-hidden="true"><i></i><i></i><i></i></span><span class="app-title">${tr('AI 사용량')}</span><span class="header-status" data-status></span></div>
      <span class="header-clock num" data-clock aria-hidden="true"></span></header>`
    : `<header class="dashboard-header"><div class="window-handle" data-window-drag title="${popup || state.dockSupported === false ? tr('끌어서 창 이동') : tr('끌어서 창 이동 · 아래로 끌면 도킹')}"><span class="app-symbol" aria-hidden="true"><i></i><i></i><i></i></span><span class="app-title">${tr('AI 사용량')}</span><span class="header-status" data-status></span></div>
      <span class="header-clock num" data-clock aria-hidden="true"></span>
      ${updatePill(state)}
      <button class="tool pin ${state.config.alwaysOnTop !== false ? 'on' : ''}" data-action="pin" aria-pressed="${state.config.alwaysOnTop !== false}" title="${state.config.alwaysOnTop !== false ? tr('항상 위 켜짐 · 눌러서 끄기') : tr('항상 위 꺼짐 · 눌러서 켜기')}" aria-label="${tr('항상 위에 표시')}">${icon(state.config.alwaysOnTop !== false ? 'pinFill' : 'pin')}</button>
      <button class="tool ${state.isRefreshing ? 'is-refreshing' : ''}" data-action="refresh" aria-label="${tr('사용량 새로고침')}" title="${tr('새로고침')}" ${state.isRefreshing ? 'disabled' : ''}>${icon('refresh')}</button>
      <button class="tool" data-settings="last" title="${tr('설정')}" aria-label="${tr('설정 열기')}">${icon('sliders')}</button>
      <button class="tool" data-view-menu aria-haspopup="menu" title="${tr('메뉴 · 지금 디자인: {design}', { design: trText(DESIGNS.find(d => d[0] === design)![1]) })}" aria-label="${tr('메뉴')}">${icon('menu')}</button>
      ${popup ? `<button class="tool window-hide" data-action="close" title="${tr('닫기 (Esc)')}" aria-label="${tr('닫기')}">${icon('close')}</button>` : `<button class="tool window-hide" data-action="hide" title="${tr('트레이로 숨기기')}" aria-label="${tr('트레이로 숨기기')}">${icon('minus')}</button>`}</header>`
  updateMarkup(container, `<div class="dashboard ${state.focus ? 'focus-mode' : ''} ${state.config.hideHeader && !web ? 'header-auto' : ''}">
    <div class="header-hot" aria-hidden="true"></div>
    ${header}
    <main class="dashboard-content" data-grid-host data-keep><div class="service-grid"></div></main>
    ${toast.html()}
    ${web ? '' : ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].map(edge => `<div class="resize-handle resize-${edge}" data-resize="${edge}" aria-hidden="true"${edge.length === 2 ? ` title="${tr('끌어서 크기 바꾸기 · Ctrl을 누른 채 끌면 스케일(전체 확대·축소)')}"` : ''}></div>`).join('')}
  </div>`)
  bindEvents(container)
  const gridHost = container.querySelector('[data-grid-host]')
  if (gridHost !== observed) {
    layoutObserver.disconnect()
    observed = gridHost
    if (gridHost) layoutObserver.observe(gridHost)
  }
  layoutCards()
}

/** 격자 크기를 재고 배치를 고른 뒤 카드를 그린다. 창 크기가 바뀔 때마다 다시 호출된다. */
function layoutCards() {
  const gridHost = host?.querySelector<HTMLElement>('[data-grid-host]')
  if (!gridHost || !lastState) return
  const state = lastState, visible = visibleUsages(state.usages, state.accounts, state.config)
  const x = { ...viewContext(state.config, state.history, visible), focusable: !web }
  const all = shownUsages(state)
  // clientWidth/Height에는 안쪽 여백이 포함되므로 빼고 계산한다.
  const pad = parseFloat(getComputedStyle(gridHost).paddingLeft) || 0
  const W = gridHost.clientWidth - pad * 2, H = gridHost.clientHeight - pad * 2
  const anyLoading = state.isRefreshing || state.usages.some(u => u.status === 'loading')
  const hidden = state.accounts.filter(a => a.enabled).length - visible.length
  let gridHtml: string
  if (all.length) {
    const g = renderGrid(all, state.config, x, W, H, pageIndex)
    gridHtml = g.html; pageCount = g.pages; pageIndex = g.page; pageSize = g.per
  } else {
    pageCount = 1; pageIndex = 0
    const why = anyLoading ? tr('기존 로그인으로 사용량을 가져옵니다.')
      : hidden > 0 ? tr('서비스 {n}개를 숨겨 두었어요. 서비스 관리에서 다시 보이게 할 수 있어요.', { n: hidden })
      : tr('연결 상태와 숨김 설정을 서비스 관리에서 확인해 주세요.')
    // 작은 창에서는 덜 중요한 것(그림·설명)부터 뺀다.
    gridHtml = `<div class="service-grid empty"><div class="empty-state">${H > 130 ? icon(anyLoading ? 'refresh' : 'grid') : ''}${W > 150 && H > 80 ? `<h2>${anyLoading ? tr('서비스를 확인하고 있어요') : tr('표시할 서비스가 없어요')}</h2>` : ''}${W > 260 && H > 140 ? `<p>${why}</p>` : ''}<button class="secondary-button" data-settings="services">${tr('서비스 관리')}</button></div></div>`
  }
  updateMarkup(gridHost, gridHtml)
  // 제목줄 상태: 연결 수·마지막 확인·주의 수, 페이지가 나뉘면 페이지 넘김.
  const connected = state.usages.filter(u => ['ready', 'stale'].includes(u.status)).length
  const warnN = warnCount(all, x)
  const last = state.lastRefreshedAt ? Date.parse(state.lastRefreshedAt) : NaN
  // 마지막·다음 갱신 시각은 제목줄에 쓰지 않고 새로고침 단추의 설명으로만 보여 준다.
  const refreshBtn = host.querySelector<HTMLElement>('[data-action="refresh"]')
  if (refreshBtn) refreshBtn.title = Number.isFinite(last) ? tr('새로고침 · 마지막 갱신 {last} · 다음 {next}', { last: clockText(last), next: clockText(last + (state.config.refreshIntervalSec || 60) * 1000) }) : tr('새로고침')
  const status = host.querySelector<HTMLElement>('[data-status]')
  const lock = state.config.clickThrough ? `<span class="lock-badge" title="${tr('클릭 통과 잠금 중')}">${icon('lock')}${tr('잠김')}${state.config.shortcuts?.lock ? ` · ${tr('{key}로 풀기', { key: escapeText(state.config.shortcuts.lock) })}` : ''}</span> · ` : ''
  const focusName = state.focus ? state.accounts.find(a => a.id === state.focus)?.name || '' : ''
  const warnHtml = warnN ? ` · <span class="w">${tr('{n}개 주의', { n: warnN })}</span>` : ''
  // 새로 만들지 않고 고쳐 쓴다(누르고 있던 쪽 넘김 단추의 초점이 풀리지 않게).
  if (status) updateMarkup(status, `<span class="status-line">${focusName
    ? `<button class="focus-chip" data-focus-off title="${popup ? tr('집중 모드 끄기 (카드 더블클릭)') : tr('집중 모드 끄기 (Esc · 카드 더블클릭)')}">${tr('집중: {name}', { name: escapeText(focusName) })} <span aria-hidden="true">✕</span></button>`
    : lock + (pageCount > 1
      ? `<button class="pager" data-page="-1" aria-label="${tr('이전 서비스')}">‹</button><span>${pageIndex + 1}/${pageCount}</span><button class="pager" data-page="1" aria-label="${tr('다음 서비스')}">›</button>${warnHtml}`
      : `<b>${anyLoading ? tr('확인 중') : tr('{n}개 연결', { n: connected })}</b>${state.preview ? `<span data-pv-fallback hidden> · ${tr('미리보기')}</span>` : ''}${warnHtml}${hidden > 0 ? web ? ` · ${tr('{n}개 숨김', { n: hidden })}` : ` · <button class="status-link" data-settings="services">${tr('{n}개 숨김', { n: hidden })}</button>` : ''}`)}</span>`)
  tickClock(true)
}
const turnPage = (by: number) => { if (pageCount > 1) { pageIndex = (pageIndex + by + pageCount) % pageCount; layoutCards() } }

/**
 * 제목줄 가운데 현재 시각. 왼쪽 상태 문구나 오른쪽 단추와 겹치면 숨긴다.
 * force면 자리를 다시 재고, 아니면 분이 바뀔 때만 글자를 바꾼다.
 */
function tickClock(force = false) {
  const clock = host?.querySelector<HTMLElement>('[data-clock]')
  if (!clock) return
  // 미리보기 앱이면 시각 뒤에 '(미리보기)'를 붙인다. 시계를 숨길 때는 왼쪽 상태 문구에 대신 보인다.
  const now = clockText(Date.now()) + (lastState?.preview ? ` (${tr('미리보기')})` : '')
  if (!force) { if (clock.dataset.on === '1' && clock.textContent !== now) clock.textContent = now; return }
  clock.textContent = now; clock.dataset.on = '1'
  const header = clock.parentElement!, r = clock.getBoundingClientRect()
  // 끌기 손잡이는 제목줄 폭을 다 차지하므로 글자(제목·상태)의 실제 끝으로 잰다.
  const left = header.querySelector('.app-title')?.getBoundingClientRect(), right = header.querySelector('.tool, .update-pill')?.getBoundingClientRect()
  const status = header.querySelector('[data-status]')
  // 상태 칸은 늘어나 있을 수 있어 글자가 실제로 차지한 끝을 잰다.
  let statusRight = left?.right ?? 0
  if (status?.textContent) { const range = document.createRange(); range.selectNodeContents(status); statusRight = Math.max(statusRight, Math.min(range.getBoundingClientRect().right, status.getBoundingClientRect().right)) }
  if (r.left < statusRight + 12 || (right && r.right > right.left - 12)) {
    clock.textContent = ''; clock.dataset.on = ''
    header.querySelector<HTMLElement>('[data-pv-fallback]')?.removeAttribute('hidden')
  }
}

/* ---------- 메뉴 ---------- */
/** 새 버전을 받아 두었으면 제목줄에 짧은 '업데이트' 단추(마우스를 올리면 전체 안내). */
export function updatePill(state: AppState) {
  const u = state.update
  if (u?.status !== 'ready') return ''
  const tip = tr('새 버전 {v} 설치하고 다시 시작', { v: escapeText(u.version || '') })
  return `<button class="update-pill" data-update-install data-tip="${tip}" aria-label="${tip}">${tr('업데이트')}</button>`
}

/** 단추 아래에 메뉴를 띄운다. Windows 기본 메뉴라서 창이 작아도 창 밖까지 펼쳐진다. */
type MenuItem = { key: string; label: string; accel?: string; on?: boolean; check?: boolean; run: () => void } | { key: string; label: string; sub: MenuItem[] } | '-'
/** 기본 메뉴를 띄운다. 요소를 주면 그 아래에, 좌표를 주면 그 자리(우클릭한 곳)에. */
function openMenu(anchor: HTMLElement | { x: number; y: number }, items: MenuItem[]) {
  const at = anchor instanceof HTMLElement ? (r => ({ x: r.left, y: r.bottom + 2 }))(anchor.getBoundingClientRect()) : anchor
  const spec = (list: MenuItem[]): MenuItemSpec[] => list.map(it => it === '-' ? '-' : 'sub' in it ? { key: it.key, label: it.label, sub: spec(it.sub) } : { key: it.key, label: it.label, on: it.on, check: it.check, accel: it.accel })
  const flat = (list: MenuItem[]): MenuItem[] => list.flatMap(it => it !== '-' && 'sub' in it ? flat(it.sub) : [it])
  void window.api.popupMenu(spec(items), { x: Math.round(at.x), y: Math.round(at.y) })
    .then(key => { const it = flat(items).find(i => i !== '-' && i.key === key); if (it && it !== '-' && 'run' in it) it.run() })
}

/** CLI·앱 열기(못 찾으면 안내). */
async function openTool(kind: 'cli' | 'app', id: string) {
  const ok = await window.api.openServiceTool(kind, id).catch(() => false)
  const name = lastState?.accounts.find(a => a.id === id)?.name || tr('이 서비스')
  notify(kind === 'cli'
    ? ok ? tr('{name} CLI를 터미널에서 여는 중이에요.', { name }) : tr('이 PC에서 {name} CLI를 찾지 못했어요.', { name })
    : ok ? tr('{name} 앱을 여는 중이에요.', { name }) : tr('이 PC에서 {name} 앱을 찾지 못했어요.', { name }))
}

async function update(patch: Partial<WidgetConfig>) {
  try { const next = await window.api.updateConfig(patch); renderDashboard(host, next, true) }
  catch { notify(tr('설정을 저장하지 못했어요. 다시 시도해 주세요.')) }
}

function toggleLockCards() {
  const on = !lastState.config.lockCards
  void update({ lockCards: on }); notify(on ? tr('카드 위치를 고정했어요. 카드를 끌면 창이 움직여요.') : tr('카드를 끌어 순서를 바꿀 수 있어요.'))
}
function toggleHideHeader() {
  const on = !lastState.config.hideHeader
  void update({ hideHeader: on }); notify(on ? tr('제목줄을 숨겼어요. 위쪽 가장자리에 마우스를 올리면 나타나요.') : tr('제목줄을 늘 보여 줘요.'))
}

/** 창의 모든 명령(☰ 메뉴·명령 팔레트·도움말이 같이 쓴다). 열 때마다 지금 상태로 새로 만든다. */
function commands(): Command[] {
  return buildCommands({ state: lastState, update: p => { void update(p) }, notify, openTool: (k, id) => { void openTool(k, id) }, toggleLockCards, toggleHideHeader, openPalette: showPalette, openHelp: showHelp })
}
function showPalette() { if (!web) openPalette(commands) }
function showHelp() {
  if (web) return
  const sc = lastState.config.shortcuts || {}
  const global = SHORTCUT_KEYS.filter(k => sc[k]).map((k): [string, string] => [sc[k]!, trText(SHORTCUT_NAMES[k])])
  openHelp(commands, global)
}

/** 제목줄 메뉴(☰ 단추, 제목줄 우클릭): 명령 목록에서 디자인·창 설정·열기·언어·숨기기·종료를 골라 보인다. */
function mainMenu(): MenuItem[] {
  const all = new Map(commands().map(c => [c.id, c]))
  const item = (id: string): MenuItem => { const c = all.get(id)!; return { key: c.id, label: c.title, accel: c.accel, on: c.on, check: c.check, run: c.run } }
  const lang = (id: string, label: string): MenuItem => { const c = all.get(id)!; return { key: c.id, label, on: c.on, run: c.run } }
  return [...DESIGNS.map(([key]) => item(`design-${key}`)), '-',
    item('pin'), item('lock-cards'), item('hide-header'), item('group-accounts'), item('mask-email'),
    '-',
    item('palette'), item('settings'), item('stats'), item('about'),
    { key: 'language', label: LANGUAGE_LABEL, sub: [lang('lang-system', tr('시스템 따라')), '-', lang('lang-ko', LANG_NAMES.ko), lang('lang-en', LANG_NAMES.en)] },
    item('hide'),
    '-',
    item('quit')]
}

/** 작업 표시줄에 붙어 있는 동안에는 창의 단축키를 받지 않는다. */
const docked = () => !document.body.classList.contains('is-dashboard-view')

/** 카드·메뉴처럼 배치 때마다 다시 그려지는 요소는 컨테이너에 한 번만 위임해 처리한다. */
function bindDelegated(container: HTMLElement) {
  if (delegated) return
  delegated = true
  initCardGlow(container)
  // 분이 바뀔 때 시각을 고친다. 잠자기에서 깨어난 뒤 오래 틀려 있지 않게 15초를 넘겨 기다리지 않고, 창이 숨어 있으면 쉰다.
  const clockLoop = () => { if (!document.hidden) tickClock(); setTimeout(clockLoop, Math.min(15000, 60050 - Date.now() % 60000)) }
  clockLoop()
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tickClock() })
  container.addEventListener('click', e => {
    const t = e.target as HTMLElement
    if (web && !t.closest('[data-page]')) return
    const view = t.closest<HTMLElement>('[data-view-menu]')
    if (view) {
      e.stopPropagation()
      openMenu(view, mainMenu())
      return
    }
    const src = t.closest<HTMLElement>('[data-src]')
    if (src) {
      e.stopPropagation()
      const id = src.dataset.src!, now = lastState.config.valueSource?.[id] || 'weekly'
      const kind = lastState.usages.find(u => u.id === id)?.primaryKind
      openMenu(src, [...(Object.keys(SOURCE_LABEL) as ValueSource[]).map(k => ({ key: k, label: trText(k === '5h' ? firstWindowLabel(kind) : SOURCE_LABEL[k]), on: now === k, run: () => { void update({ valueSource: { ...lastState.config.valueSource, [id]: k } }) } })), '-',
        { key: 'all', label: tr('모든 카드에 같은 기준 적용'), run: () => { const all: Record<string, ValueSource> = {}; for (const u of lastState.usages) all[u.id] = now; void update({ valueSource: all }) } }])
      return
    }
    // 제목줄 상태 줄의 'n개 숨김'처럼 배치할 때 새로 만들어지는 단추도 있어 개별 연결 대신 여기서 받는다.
    const settings = t.closest<HTMLElement>('[data-settings]')
    if (settings) { void window.api.openSettings(settings.dataset.settings as 'design' | 'services' | 'last'); return }
    if (t.closest('[data-focus-off]')) { void window.api.setFocus(null); return }
    const hand = t.closest<HTMLElement>('[data-open-cli]')
    if (hand) { e.stopPropagation(); void openTool('cli', hand.dataset.openCli!); return }
    if (t.closest('[data-update-install]')) { void window.api.installUpdate(); return }
    const pg = t.closest<HTMLElement>('[data-page]')
    if (pg) turnPage(Number(pg.dataset.page))
  })
  // 여러 쪽이면 휠로도 넘긴다(한 번 굴릴 때 한 쪽).
  let wheelAt = 0
  container.addEventListener('wheel', e => {
    if (pageCount < 2 || dragId || Math.abs(e.deltaY) < 4 || e.timeStamp - wheelAt < 260) return
    wheelAt = e.timeStamp
    turnPage(e.deltaY > 0 ? 1 : -1)
  }, { passive: true })
  // Esc: 창은 집중 모드를 끄고, 위젯은 닫는다(열린 메뉴는 Windows가 먼저 닫는다).
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || paletteOpen() || docked()) return
    if (popup) { void window.api.unlockPopup(); void window.api.hidePopup() }
    else if (lastState?.focus) void window.api.setFocus(null)
  })
  // 카드를 두 번 누르면 그 서비스의 사용량 페이지를 연다(한 번 누르기는 끌어서 순서 바꾸기와 겹치지 않게 비워 둔다).
  container.addEventListener('dblclick', async e => {
    if (web) return
    const t = e.target as HTMLElement, card = t.closest<HTMLElement>('[data-card]')
    if (!card || t.closest('button')) return
    // Ctrl+두 번 클릭: CLI, Shift+두 번 클릭: 데스크톱 앱, 그냥 두 번 클릭: 집중 모드
    if (e.ctrlKey || e.shiftKey) { void openTool(e.ctrlKey ? 'cli' : 'app', card.dataset.card!); return }
    void window.api.setFocus(card.dataset.card!)
  })
  // 카드를 끌어 순서를 바꾼다(버튼 위에서 시작한 끌기와 오른쪽 단추는 제외).
  container.addEventListener('pointerdown', e => {
    if (web) return
    const card = (e.target as HTMLElement).closest<HTMLElement>('[data-card]')
    if (!card || e.button !== 0 || (e.target as HTMLElement).closest('button')) return
    // 보이는 카드가 한 장이면(집중 모드 포함) 바꿀 순서가 없고, 카드 위치를 고정했으면 순서를 바꾸지 않으니 제목줄처럼 창 전체를 옮긴다.
    if (lastState?.focus || lastState?.config.lockCards || container.querySelectorAll('.service-grid [data-card]').length <= 1) { startWindowGesture(card, e, 'move'); return }
    startCardReorder(card, e)
  })
  // 카드 우클릭: 그 서비스의 메뉴(메인 프로세스의 기본 메뉴라 작은 위젯에서도 잘리지 않는다). 제목줄 우클릭: ☰ 메뉴를 그 자리에.
  container.addEventListener('contextmenu', e => {
    if (web) return
    const t = e.target as HTMLElement
    const card = t.closest<HTMLElement>('[data-card]')
    if (card) {
      e.preventDefault()
      // 메뉴 키·Shift+F10으로 열면 마우스가 아니라 그 카드 자리에 연다.
      const r = e.button === 2 ? null : card.getBoundingClientRect()
      void window.api.showCardMenu(card.dataset.card!, r ? { x: Math.round(r.left + 12), y: Math.round(r.top + 28) } : undefined)
      return
    }
    if (t.closest('.dashboard-header')) { e.preventDefault(); openMenu({ x: e.clientX, y: e.clientY }, mainMenu()) }
  })
  // 숫자키 1~5로 크기, Ctrl+1~6으로 디자인 바꾸기, `로 제목줄 항상 숨기기, ~(Shift+`)로 카드 위치 고정(글자 입력 중이 아닐 때)
  document.addEventListener('keydown', e => {
    if (web || docked() || paletteOpen() || (e.target as HTMLElement).closest?.('input,textarea') || e.altKey || e.metaKey || e.repeat) return
    // Tab으로 고른 카드에서 Enter: 집중 모드(두 번 누르기와 같다)
    if (e.key === 'Enter' && (e.target as HTMLElement).matches?.('[data-card]')) { e.preventDefault(); void window.api.setFocus((e.target as HTMLElement).dataset.card!); return }
    if (e.key === 'PageDown' || e.key === 'PageUp') { turnPage(e.key === 'PageDown' ? 1 : -1); return }
    if (e.ctrlKey && e.code === 'KeyK') { e.preventDefault(); showPalette(); return }
    if (e.key === '?') { e.preventDefault(); showHelp(); return }
    if (e.code === 'Backquote' && !e.ctrlKey) { e.preventDefault(); if (e.shiftKey) toggleLockCards(); else toggleHideHeader(); return }
    if (e.shiftKey) return
    const m = /^Digit([1-9])$/.exec(e.code)
    if (!m) return
    const n = Number(m[1])
    if (e.ctrlKey) {
      if (n > DESIGNS.length) return
      e.preventDefault(); void update({ design: DESIGNS[n - 1][0] }); notify(tr('디자인: {name}', { name: trText(DESIGNS[n - 1][1]) }))
    } else if (n <= 5) void window.api.sizePreset(n).then(label => { if (label) notify(tr('크기: {name}', { name: trText(label) })) })
  })
}

function bindEvents(container: HTMLElement) {
  bindDelegated(container)
  container.querySelectorAll<HTMLElement>('[data-action]').forEach(el => el.onclick = async () => {
    switch (el.dataset.action) {
      case 'refresh': try { await window.api.refreshQuota() } catch { notify(tr('새로고침에 실패했어요.')) }; break
      case 'hide': await window.api.hideWidget(); break
      case 'close': closeOverlay(); void window.api.unlockPopup(); await window.api.hidePopup(); break
      case 'pin': { const on = lastState.config.alwaysOnTop === false; await update({ alwaysOnTop: on }); notify(on ? tr('항상 위에 표시해요.') : tr('다른 창 뒤로 갈 수 있어요.')); break }
    }
  })
  container.querySelectorAll<HTMLElement>('[data-window-drag],[data-resize]').forEach(el => el.onpointerdown = e => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return
    const edge = el.dataset.resize
    // Ctrl을 누른 채 모서리를 끌면 창 크기 대신 스케일(창 전체 확대·축소)을 바꾼다.
    startWindowGesture(el, e, edge ? (e.ctrlKey && edge.length === 2 ? `scale-${edge}` : `resize-${edge}`) : 'move')
  })
}

/** 창 옮기기·크기 바꾸기 제스처(제목줄·가장자리, 카드가 한 장일 때는 카드). */
function startWindowGesture(el: HTMLElement, e: PointerEvent, kind: string) {
  e.preventDefault()
  el.setPointerCapture(e.pointerId)
  // 입력 주기(최대 1000Hz)마다 창을 옮기면 메인 프로세스에 작업이 밀리므로 화면 프레임마다 최신 좌표 하나만 보낸다.
  let pending: { x: number; y: number } | null = null, frame = 0
  const flush = () => { frame = 0; if (pending) window.api.moveInteraction?.(pending); pending = null }
  const onMove = (move: PointerEvent) => {
    if (!el.hasPointerCapture(move.pointerId)) return
    pending = { x: move.screenX, y: move.screenY }
    frame ||= requestAnimationFrame(flush)
  }
  el.onpointermove = onMove
  const stop = () => { cancelAnimationFrame(frame); el.onpointermove = null; el.onpointerup = null; el.onpointercancel = null }
  const scaleBefore = lastState?.config.fontScale ?? 100
  el.onpointerup = up => {
    const done = window.api.endInteraction?.({ x: up.screenX, y: up.screenY })
    stop()
    // 스케일을 바꿨으면 몇 %가 됐는지 알린다(새 설정은 메인이 상태로 다시 보낸다).
    if (kind.startsWith('scale-')) void Promise.resolve(done).then(() => setTimeout(() => {
      const now = lastState?.config.fontScale ?? 100
      notify(now !== scaleBefore ? tr('스케일 {n}%', { n: now }) : tr('스케일은 {min}~{max}% 사이에서 바뀌어요.', SCALE_RANGE))
    }, 150))
  }
  el.onpointercancel = () => { void window.api.endInteraction?.(); stop() }
  void window.api.beginInteraction(kind, { x: e.screenX, y: e.screenY }).catch(() => notify(tr('창 조작을 시작하지 못했어요.')))
}


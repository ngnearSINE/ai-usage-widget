import type { AccountConfig, AccountUsage, AppState, WidgetConfig } from './types.js'
import { msg } from './i18n.js'
import { clampNumber } from './numbers.js'

export const DEFAULT_WINDOW_SIZE = { width: 620, height: 540 }
/** 카드 하나 + 안쪽 여백(6px×2). 서비스가 하나뿐이어도 이 크기까지 줄일 수 있다. */
export const CARD_MIN = { width: 160, height: 56 }
export const MIN_WINDOW_SIZE = { width: CARD_MIN.width + 12, height: CARD_MIN.height + 12 }
/** 이 너비·높이보다 작으면 제목줄을 숨기고 마우스를 위쪽 가장자리에 올릴 때만 겹쳐 보인다(dashboard.css와 같은 값). */
export const HEADER_HIDE = { width: 300, height: 110 }
const HEADER_H = 36

/** 너비가 width일 때 카드 n개가 모두 들어가는 최소 창 높이. 남는 높이가 제목줄 숨김 기준보다 작거나 제목줄을 항상 숨기면 제목줄을 빼고 잰다. */
export function minWindowHeight(width: number, n: number, gap = 6, headerHidden = false) {
  const cols = Math.max(1, Math.min(Math.max(1, n), Math.floor((width - 12 + gap) / (CARD_MIN.width + gap))))
  const rows = Math.ceil(Math.max(1, n) / cols)
  const base = rows * CARD_MIN.height + (rows - 1) * gap + 12
  return !headerHidden && width >= HEADER_HIDE.width && base + HEADER_H >= HEADER_HIDE.height ? base + HEADER_H : base
}
export interface Rect { x: number; y: number; width: number; height: number }

export function fitWindow(rect: Rect, area: Rect): Rect {
  const width = Math.min(area.width, Math.max(MIN_WINDOW_SIZE.width, Number.isFinite(rect.width) ? rect.width : DEFAULT_WINDOW_SIZE.width))
  const height = Math.min(area.height, Math.max(MIN_WINDOW_SIZE.height, Number.isFinite(rect.height) ? rect.height : DEFAULT_WINDOW_SIZE.height))
  const x = Number.isFinite(rect.x) ? rect.x : area.x + (area.width - width) / 2
  const y = Number.isFinite(rect.y) ? rect.y : area.y + (area.height - height) / 2
  return { x: Math.round(Math.max(area.x, Math.min(x, area.x + area.width - width))),
    y: Math.round(Math.max(area.y, Math.min(y, area.y + area.height - height))), width: Math.round(width), height: Math.round(height) }
}

/** 스케일(창 전체 확대·축소)의 범위(%). 설정 슬라이더와 같다. */
export const SCALE_RANGE = { min: 80, max: 150 }
/** 설정의 스케일을 배율로(100% = 1). */
export const scaleOf = (config?: Pick<WidgetConfig, 'fontScale'>) => clampNumber(config?.fontScale, SCALE_RANGE.min, SCALE_RANGE.max, 100) / 100

/** 숫자키 1~5로 고르는 창 크기의 이름(그릴 때 trText). */
export const SIZE_NAMES = [msg('아주 작게'), msg('작게'), msg('보통'), msg('크게'), msg('아주 크게')]

/**
 * Ctrl을 누른 채 모서리를 끌 때: 창을 비율 그대로 키우거나 줄이고, 같은 비율로 스케일을 바꾼다(창 안의 배치는 그대로).
 * 끈 거리를 가로·세로 비율로 바꿔 평균을 내고, 스케일은 정수 %로 범위 안에 맞춘 뒤 창 크기를 그 비율로 정한다.
 * 끄는 모서리의 반대쪽 모서리는 제자리에 둔다.
 */
export function scaleGesture(start: Rect, corner: 'ne' | 'nw' | 'se' | 'sw', dx: number, dy: number, startScale: number): { scale: number; bounds: Rect } {
  const sx = corner.includes('e') ? 1 : -1, sy = corner.includes('s') ? 1 : -1
  const raw = ((start.width + sx * dx) / start.width + (start.height + sy * dy) / start.height) / 2
  const scale = Math.max(SCALE_RANGE.min, Math.min(SCALE_RANGE.max, Math.round(startScale * raw)))
  const r = scale / startScale
  const width = Math.round(start.width * r), height = Math.round(start.height * r)
  return { scale, bounds: {
    x: corner.includes('w') ? start.x + start.width - width : start.x,
    y: corner.includes('n') ? start.y + start.height - height : start.y,
    width, height } }
}

/**
 * 가장자리·모서리(n·s·e·w 조합)를 끌 때의 창 자리. 반대쪽 가장자리는 제자리에 두고, 최소 너비·높이에서 멈춘다.
 * 최소 높이는 너비에 따라 달라지므로(카드가 몇 줄로 놓이는지) 함수로 받는다. 옆만 끌어도 높이가 모자라면 늘린다.
 */
export function resizeGesture(start: Rect, edge: string, dx: number, dy: number, minHeight: (width: number) => number, minWidth = MIN_WINDOW_SIZE.width): Rect {
  let { x, y, width, height } = start
  if (edge.includes('e')) width = Math.max(minWidth, start.width + dx)
  if (edge.includes('w')) { width = Math.max(minWidth, start.width - dx); x = start.x + start.width - width }
  const minH = minHeight(width)
  if (edge.includes('s')) height = Math.max(minH, start.height + dy)
  else if (edge.includes('n')) { height = Math.max(minH, start.height - dy); y = start.y + start.height - height }
  else height = Math.max(minH, height)
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }
}

/** 이 거리(px) 안으로 가장자리에 다가가면 붙는다. 더 끌어 이 거리를 넘으면 바로 떨어진다(붙는 기준과 떨어지는 기준이 같아 떨리지 않는다). */
export const SNAP_PX = 12

/**
 * 끄는 창을 모니터 작업 영역(작업 표시줄 제외)의 가장자리에 붙인다. 가로·세로를 따로 보므로 둘 다 붙으면 모서리에 붙는다.
 * 각 가장자리는 창의 같은 쪽 경계와 잰다(위는 창 위쪽, 아래는 창 아래쪽). 아래는 작업 표시줄 바로 위다.
 * 다른 모니터와 맞닿은 경계에는 붙지 않는다(모니터를 건너갈 때 걸리지 않게). 맞닿았는지는 창이 걸친 범위로 본다:
 * 옆 모니터가 낮게 붙어 있으면 그 위쪽 구석은 바깥 경계라 붙는다.
 */
export function snapToEdges(rect: Rect, area: Rect, bounds: Rect, others: Rect[] = [], threshold = SNAP_PX): { x: number; y: number } {
  const overlapsY = (o: Rect) => o.y < rect.y + rect.height && o.y + o.height > rect.y
  const overlapsX = (o: Rect) => o.x < rect.x + rect.width && o.x + o.width > rect.x
  // 작업 영역 가장자리가 모니터 가장자리이고 그 너머에 다른 모니터가 붙어 있으면 안쪽 경계다.
  const inner = {
    left: area.x === bounds.x && others.some(o => o.x + o.width === bounds.x && overlapsY(o)),
    right: area.x + area.width === bounds.x + bounds.width && others.some(o => o.x === bounds.x + bounds.width && overlapsY(o)),
    top: area.y === bounds.y && others.some(o => o.y + o.height === bounds.y && overlapsX(o)),
    bottom: area.y + area.height === bounds.y + bounds.height && others.some(o => o.y === bounds.y + bounds.height && overlapsX(o)),
  }
  const near = (a: number, b: number) => Math.abs(a - b) <= threshold
  let { x, y } = rect
  if (!inner.left && near(rect.x, area.x)) x = area.x
  else if (!inner.right && near(rect.x + rect.width, area.x + area.width)) x = area.x + area.width - rect.width
  if (!inner.top && near(rect.y, area.y)) y = area.y
  else if (!inner.bottom && near(rect.y + rect.height, area.y + area.height)) y = area.y + area.height - rect.height
  return { x, y }
}

export function isDockTarget(point: { x: number; y: number }, bounds: Rect, workArea: Rect): boolean {
  // 하단 작업표시줄과 자동 숨김 작업표시줄만 드롭 대상으로 삼는다.
  if (workArea.y > bounds.y || workArea.x > bounds.x || workArea.width < bounds.width) return false
  return point.x >= bounds.x && point.x < bounds.x + bounds.width
    && point.y >= Math.min(workArea.y + workArea.height - 12, bounds.y + bounds.height - 20)
    && point.y < bounds.y + bounds.height
}

/** 화면에 보일 계정. docked면 '작업표시줄에서만 숨김' 계정도 뺀다. */
export function visibleUsages(usages: AccountUsage[], accounts: AccountConfig[], config: WidgetConfig, docked = false): AccountUsage[] {
  const byId = new Map(usages.map(u => [u.id, u]))
  return accounts.filter(a => a.enabled && !a.hidden && !(docked && a.hiddenInDock)).flatMap(a => {
    const u = byId.get(a.id)
    // '연결 안 된 서비스 숨기기'는 한 번도 연결된 적 없는 계정에만. 한 번 연결됐던 계정은 끊겨도 계속 보여 준다.
    if (!u || (config.hideDisconnected && !['ready', 'stale'].includes(u.status) && !u.everConnected)) return []
    return [u]
  })
}

/** 집중 모드로 보는 카드 하나. 집중 모드가 아니거나 그 계정이 없으면 null. */
export function focusedUsages(state: Pick<AppState, 'focus' | 'usages'>): AccountUsage[] | null {
  const u = state.focus ? state.usages.find(x => x.id === state.focus) : undefined
  return u ? [u] : null
}

export function moveAccountBefore(accounts: AccountConfig[], id: string, beforeId: string | null): AccountConfig[] {
  const moving = accounts.find(a => a.id === id)
  if (!moving || id === beforeId || (beforeId !== null && !accounts.some(a => a.id === beforeId))) return accounts
  const next = accounts.filter(a => a.id !== id)
  const index = beforeId === null ? next.length : next.findIndex(a => a.id === beforeId)
  next.splice(index, 0, moving)
  return next
}

/**
 * 카드에 보여 줄 값: 이번에 받은 값이 있으면 그것, 아직 조회 전이면 기억해 둔 마지막 값을 '확인 중'으로,
 * 둘 다 없으면 처음 상태. 한 번이라도 값을 받은 계정은 everConnected(끊겨도 숨기지 않음).
 */
export function displayUsage(current: AccountUsage | undefined, last: AccountUsage | undefined, initial: AccountUsage): AccountUsage {
  const usage = current || (last ? { ...last, status: 'stale' as const, pending: true } : initial)
  return last ? { ...usage, everConnected: true } : usage
}

export function retainedUsage(current: AccountUsage, previous?: AccountUsage): AccountUsage {
  if ((current.status === 'error' || current.status === 'unauthenticated') && previous && ['ready', 'stale'].includes(previous.status)) {
    return { ...previous, status: 'stale', errorMessage: current.errorMessage }
  }
  // 실측이 잠깐 실패해 어림값(로컬 기록 추정)으로 바뀌면 마지막 실측을 '갱신 지연'으로 유지한다(숫자가 갑자기 튀지 않게).
  if (current.isEstimated && previous && !previous.isEstimated && ['ready', 'stale'].includes(previous.status)) {
    return { ...previous, status: 'stale' }
  }
  return current
}

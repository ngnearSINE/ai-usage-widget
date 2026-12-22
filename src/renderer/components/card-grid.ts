import type { AccountUsage, WidgetConfig } from '../../common/types.js'
import { clusterByGroup } from '../../common/account-groups.js'
import { clampNumber } from '../../common/numbers.js'
import { chooseLayout, DESIGNS, lowestLeft, serviceModel, severity, type DesignId } from '../../common/usage-model.js'
import { renderCard, type ViewContext } from './usage-views.js'

/** 카드 격자: 창과 설정의 미리보기가 같은 순서·배치·카드를 쓴다. */
export const designOf = (config: WidgetConfig): DesignId => (DESIGNS.some(d => d[0] === config.design) ? config.design : 'rich') as DesignId
export const gapOf = (config: WidgetConfig) => clampNumber(config.cardGap, 4, 16, 6)

/** 같은 서비스의 여러 계정은 붙여 놓는다(묶음은 그 서비스가 처음 나온 자리에). '여러 계정 묶기'를 끄면 그대로. */
export const clustered = (list: AccountUsage[], config: WidgetConfig) => config.groupAccounts !== false ? clusterByGroup(list) : list

/** 보이는 순서: 여유가 적은 순(켰을 때) → 같은 서비스 묶기. */
export function arrangeUsages(list: AccountUsage[], config: WidgetConfig) {
  return clustered(config.sortLowFirst ? [...list].sort((a, b) => lowestLeft(serviceModel(a)) - lowestLeft(serviceModel(b))) : list, config)
}

/** 주의가 필요한 카드 수(제목줄의 'n개 주의'). */
export const warnCount = (list: AccountUsage[], x: ViewContext) =>
  list.filter(u => severity(serviceModel(u), x.warn, x.crit, x.per ? x.per(u.id).showPace : x.showPace)).length

/** 너비·높이에 맞는 배치로 카드를 그린다. 한 쪽에 다 못 들어가면 page쪽만 그리고, 전체 쪽 수를 돌려준다. */
export function renderGrid(all: AccountUsage[], config: WidgetConfig, x: ViewContext, W: number, H: number, page = 0) {
  const design = designOf(config), gap = gapOf(config), L = chooseLayout(W, H, all.length, design, gap)
  const pages = Math.max(1, Math.ceil(all.length / L.per)), at = Math.max(0, Math.min(page, pages - 1))
  const list = all.slice(at * L.per, (at + 1) * L.per), spare = L.rows * L.cols - list.length
  // 빈 격자 칸은 마지막 카드를 넓혀 채우고, 넓어진 카드는 자기 크기로 다시 판정한다.
  const html = `<div class="service-grid" style="grid-template-columns:repeat(${L.cols},minmax(0,1fr));grid-template-rows:repeat(${L.rows},minmax(0,1fr))">${list.map((u, i) => {
    const last = spare && i === list.length - 1, w = last ? L.cw * (spare + 1) + gap * spare : L.cw
    return renderCard(u, design, x, { w, h: L.ch }, `${last ? `grid-column:span ${spare + 1};` : ''}--index:${i};`)
  }).join('')}</div>`
  return { html, per: L.per, pages, page: at }
}

import { escapeText } from '../../common/html.js'

/**
 * 통계 창의 그래프. 실제 폭(px)으로 그려 창이 좁아도 글자가 줄어들지 않는다(글자는 늘 12px).
 * 눈금·가로 라벨은 막대그래프와 꺾은선이 같은 것을 쓴다.
 */
const FONT = 12, RIGHT = 8, TOP = 8, BOTTOM = 22
export interface Tick { value: number; text: string }

/** 가로 눈금선과 그 값. left는 값 글자가 들어갈 너비. */
function gridLines(ticks: Tick[], y: (v: number) => number, left: number, W: number) {
  return ticks.map(t => `<line x1="${left}" x2="${W - RIGHT}" y1="${y(t.value).toFixed(1)}" y2="${y(t.value).toFixed(1)}" stroke="var(--line)"/><text x="${left - 7}" y="${(y(t.value) + 4).toFixed(1)}" text-anchor="end" font-size="${FONT}" fill="var(--muted)">${escapeText(t.text)}</text>`).join('')
}
const svg = (W: number, H: number, label: string, inner: string) => `<svg viewBox="0 0 ${W} ${H}" class="st-svg" role="img" aria-label="${escapeText(label)}">${inner}</svg>`
const scale = (H: number, top: number) => (v: number) => TOP + (1 - v / top) * (H - TOP - BOTTOM)

/** 보기 좋은 눈금 꼭대기: 큰 값을 조금만 넘기면서 가운데 눈금도 딱 떨어지는 수. */
export function niceTop(max: number) {
  const unit = 10 ** Math.floor(Math.log10(Math.max(max, 1e-6)))
  return [1, 1.2, 1.5, 2, 3, 4, 5, 6, 8, 10].map(n => n * unit).find(n => n >= max * .999)!
}

export interface Bar { value: number; label: string; tip: string }
/** 막대그래프. 마지막 막대는 아직 진행 중이라 옅게 칠한다. line은 기준선(점선)의 값. */
export function barChart(o: { bars: Bar[]; color: string; width: number; height?: number; left?: number; top: number; format: (v: number) => string; line?: number; label: string }) {
  const { bars, color, width: W, height: H = 160, left: L = 36, top } = o
  const y = scale(H, top), slot = (W - L - RIGHT) / bars.length, bw = Math.min(44, Math.max(3, slot * .64)), last = bars.length - 1
  // 가로 라벨은 서로 닿지 않을 만큼만, 가장 최근 칸부터 거꾸로 센다.
  const every = Math.max(1, Math.ceil(56 / slot))
  const body = bars.map((b, i) => {
    const x = L + slot * i, h = Math.max(b.value > 0 ? 2 : 0, y(0) - y(b.value))
    return `<g class="st-bar" data-tip="${escapeText(b.tip)}"><rect x="${x.toFixed(1)}" y="${TOP}" width="${slot.toFixed(1)}" height="${H - TOP - BOTTOM}" fill="transparent"/>`
      + `<rect class="fill" x="${(x + (slot - bw) / 2).toFixed(1)}" y="${(y(0) - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${color}" opacity="${i === last ? .55 : .9}"/></g>`
      + ((last - i) % every === 0 ? `<text x="${Math.min(W - 16, x + slot / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="${FONT}" fill="var(--muted)">${escapeText(b.label)}</text>` : '')
  }).join('')
  const line = o.line === undefined ? '' : `<line x1="${L}" x2="${W - RIGHT}" y1="${y(o.line).toFixed(1)}" y2="${y(o.line).toFixed(1)}" stroke="var(--muted)" stroke-dasharray="4 3" pointer-events="none"/>`
  return svg(W, H, o.label, gridLines([0, top / 2, top].map(v => ({ value: v, text: o.format(v) })), y, L, W) + body + line)
}

export interface Line { points: Array<[number, number]>; color: string; dash?: boolean }
/** 꺾은선(0~100%). x는 from~to 사이의 시각이고, ticks는 가로 라벨이다. */
export function lineChart(o: { lines: Line[]; width: number; height?: number; from: number; to: number; ticks: Tick[]; label: string }) {
  const { width: W, height: H = 220 } = o, L = 36, y = scale(H, 100)
  const x = (t: number) => L + (t - o.from) / (o.to - o.from) * (W - L - RIGHT)
  return svg(W, H, o.label, gridLines([0, 50, 100].map(v => ({ value: v, text: `${v}` })), y, L, W)
    + o.ticks.map((t, i) => `<text x="${x(t.value).toFixed(1)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === o.ticks.length - 1 ? 'end' : 'middle'}" font-size="${FONT}" fill="var(--muted)">${escapeText(t.text)}</text>`).join('')
    + o.lines.map(l => `<path d="${l.points.map((p, i) => `${i ? 'L' : 'M'}${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)}`).join('')}" fill="none" stroke="${l.color}" stroke-width="1.8" stroke-linejoin="round" ${l.dash ? 'stroke-dasharray="4 3"' : ''}/>`).join(''))
}

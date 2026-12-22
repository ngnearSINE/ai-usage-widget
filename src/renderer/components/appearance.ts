import type { HeatSide, WidgetConfig } from '../../common/types.js'
import { hexColor } from '../../common/bar-color.js'
import { clampNumber } from '../../common/numbers.js'
import { appearanceOf } from '../../common/surface.js'

/** 진한 곳: 예전 값(네 모서리→테두리, 한 모서리→한쪽 왼쪽 위)을 지금 값으로 읽는다. */
export function heatPlacement(config: WidgetConfig): { origin: 'edge' | 'center' | 'side'; side: HeatSide } {
  const o = config.warnTintOrigin
  if (o === 'corner') return { origin: 'side', side: config.warnTintSide || 'top-left' }
  return { origin: o === 'center' || o === 'side' ? o : 'edge', side: config.warnTintSide || 'top-left' }
}

const lightScheme = matchMedia('(prefers-color-scheme: light)')
let applied: WidgetConfig | null = null
// '시스템'을 골랐으면 Windows의 밝은·어두운 모드가 바뀔 때 따라간다.
lightScheme.addEventListener('change', () => { if (applied?.appearance === 'system') applyAppearance(applied) })

/** 설정의 모양(테마·색·불투명도·간격)을 문서 전체에 적용한다. 창마다 이것 하나를 쓴다. */
export function applyAppearance(config: WidgetConfig) {
  applied = config
  const root = document.documentElement.style, data = document.documentElement.dataset
  const theme = appearanceOf(config)
  data.appearance = theme === 'system' ? (lightScheme.matches ? 'light' : 'dark') : theme
  data.bar = config.barStyle || 'silk'
  data.motion = config.motion || 'subtle'
  data.acrylic = String(config.useAcrylic !== false)
  // 경고 배경: 세기는 0~100 연속값(기본 30 = 예전 100%), 진한 곳은 테두리·가운데·한쪽(8방향)
  const heat = heatPlacement(config)
  data.heatOrigin = heat.origin
  data.heatSide = heat.side
  root.setProperty('--heat-max', (clampNumber(config.warnTintStrength, 0, 100, 30) / 100 * 1.5).toFixed(3))
  // 퍼짐 0~100(기본 30 = 예전 모양): 진한 곳에서 번지는 길이와, 30을 넘으면 카드 전체에 깔리는 옅은 바탕
  const spread = clampNumber(config.warnTintSpread, 0, 100, 30)
  root.setProperty('--heat-reach', (.4 + spread / 50).toFixed(3))
  root.setProperty('--heat-inner', `${(46 * (1 - spread / 100)).toFixed(1)}%`)
  root.setProperty('--heat-soft-pct', `${(Math.max(0, spread - 30) / 70 * 35).toFixed(1)}%`)
  root.setProperty('--accent', hexColor(config.accentColor))
  root.setProperty('--panel-alpha', String(clampNumber(config.opacity, 0, 100, 70) / 100))
  // 배경 색: 고르지 않으면 테마 바탕(라이트·다크에 따라 바뀜). 고르면 바탕은 그 색 그대로, 글씨·선 색만 테마를 따른다.
  const bg = hexColor(config.backgroundColor, '')
  if (bg) {
    const n = parseInt(bg.slice(1), 16)
    root.setProperty('--surface', `${n >> 16}, ${n >> 8 & 255}, ${n & 255}`)
    root.setProperty('--surface-raised', `color-mix(in srgb, ${bg} 94%, var(--ink))`)
    root.setProperty('--surface-hover', `color-mix(in srgb, ${bg} 86%, var(--ink))`)
  } else for (const k of ['--surface', '--surface-raised', '--surface-hover']) root.removeProperty(k)
  root.setProperty('--card-gap', `${clampNumber(config.cardGap, 4, 16, 6)}px`)
}

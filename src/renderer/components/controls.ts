import type { AppState } from '../../common/types.js'
import { tr } from '../../common/i18n.js'

/** 자동 업데이트 설치 시각 표기와 고르기. */
export const hourLabel = (h: number) => h < 12 ? tr('오전 {h}시', { h: h % 12 || 12 }) : tr('오후 {h}시', { h: h % 12 || 12 })
export function updateHourSelect(state: AppState) {
  const cur = state.config.updateHour ?? 3
  return `<select class="text-input short hour-select" data-update-hour aria-label="${tr('자동 업데이트 설치 시각')}" ${state.config.autoUpdate === false ? 'disabled' : ''}>${Array.from({ length: 24 }, (_, h) => `<option value="${h}" ${h === cur ? 'selected' : ''}>${hourLabel(h)}</option>`).join('')}</select>`
}

/** 슬라이더의 채워진 길이(--at)를 지금 값에 맞춘다. 값은 그릴 때의 style과 움직일 때 모두 이 식을 쓴다. */
export const sliderAt = (value: number, min: number, max: number) => `${max > min ? Math.round((value - min) / (max - min) * 1000) / 10 : 0}%`
export function setSlider(input: HTMLInputElement, value = Number(input.value)) {
  input.value = String(value)
  input.style.setProperty('--at', sliderAt(value, Number(input.min), Number(input.max)))
  const out = input.closest('label')?.querySelector('output')
  if (out) out.textContent = `${value}${input.dataset.unit || ''}`
}

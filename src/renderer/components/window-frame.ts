import { tr } from '../../common/i18n.js'

/** 설정·통계·정보 창의 제목줄. 창 테두리가 없는 창이라 최소화·최대화·닫기도 직접 그린다. */
type WinButton = 'minimize' | 'maximize' | 'close'
const GLYPH: Record<WinButton, string> = {
  minimize: '<path d="M0 5h10"/>', maximize: '<rect x=".5" y=".5" width="9" height="9"/>', close: '<path d="M0 0l10 10M10 0L0 10"/>',
}
const NAME: Record<WinButton, () => string> = { minimize: () => tr('최소화'), maximize: () => tr('최대화'), close: () => tr('닫기') }

export const windowFrame = (title: string, buttons: WinButton[] = ['minimize', 'maximize', 'close'], extra = '') =>
  `<header class="s-titlebar"><span class="app-symbol" aria-hidden="true"><i></i><i></i><i></i></span><span class="app-title">${title}</span>${extra}<div class="s-winbtns">${buttons.map(b =>
    `<button data-win="${b}" class="${b}" title="${NAME[b]()}" aria-label="${NAME[b]()}"><svg viewBox="0 0 10 10" aria-hidden="true">${GLYPH[b]}</svg></button>`).join('')}</div></header>`

/** 제목줄 단추와 Esc(닫기)를 연결한다. 창마다 한 번만 부른다. 입력 칸에서 누른 Esc는 그 칸이 쓴다. */
export function bindWindowFrame(root: HTMLElement) {
  root.addEventListener('click', e => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-win]')
    if (b) void window.api.windowControl(b.dataset.win as WinButton)
  })
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !e.defaultPrevented && !(e.target as HTMLElement).closest?.('input,select,textarea,dialog')) void window.api.windowControl('close')
  })
}

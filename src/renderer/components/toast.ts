import { escapeText } from '../../common/html.js'

export interface ToastAction { label: string; run: () => void }

/**
 * 화면 아래에 잠깐 뜨는 알림. 설정을 바꾸면 화면을 다시 그리므로 글자와 표시 여부를 여기 두고
 * 그릴 때마다 html()을 그대로 넣는다(안 그러면 뜨자마자 지워진다). 새 알림이 이전 것을 대신한다.
 * action을 주면 '실행 취소' 같은 단추가 붙고, 누를 시간을 더 준다.
 */
export function createToast(root: () => HTMLElement | null | undefined, showMs = 2400) {
  let text = '', shown = false, action: ToastAction | undefined, timer: ReturnType<typeof setTimeout>
  const element = () => root()?.querySelector<HTMLElement>('.toast')
  const inner = () => escapeText(text) + (action ? `<button data-toast-action>${escapeText(action.label)}</button>` : '')
  const hide = () => { shown = false; element()?.classList.remove('visible') }
  document.addEventListener('click', e => {
    const b = (e.target as HTMLElement).closest?.('[data-toast-action]')
    if (!b || !shown || !element()?.contains(b)) return
    clearTimeout(timer); hide()
    action?.run()
  })
  return {
    html: () => `<div class="toast${shown ? ' visible' : ''}" role="status" aria-live="polite">${inner()}</div>`,
    notify(message: string, withAction?: ToastAction) {
      text = message; action = withAction; shown = true
      const el = element()
      if (el) { el.innerHTML = inner(); el.classList.add('visible') }
      clearTimeout(timer)
      // 긴 안내(왜 안 됐는지 등)는 읽을 시간을 더 준다.
      timer = setTimeout(hide, action ? 8000 : Math.max(showMs, Math.min(7000, message.length * 90)))
    },
  }
}

import { BrowserWindow, screen } from 'electron'
import { tr } from '../common/i18n.js'

/** 마우스를 올리면 뜨는 설명 창. 작은 위젯 창 안에 그리면 잘리므로 창 밖까지 나오는 별도 창에 띄운다. 클릭은 통과시킨다. */
const TIP_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;background:transparent;overflow:hidden}
:root{--bg:#ffffff;--fg:#1f1f22;--sub:#5f5f66;--line:#d9d9dc}
:root.dark{--bg:#262626;--fg:#ededed;--sub:#b0b0b0;--line:#444444}
#t{display:block;width:max-content;max-width:300px;padding:7px 10px;border-radius:7px;font:12px/1.5 "Segoe UI Variable Text","Segoe UI","Malgun Gothic",sans-serif;
background:var(--bg);color:var(--fg);border:1px solid var(--line);white-space:pre-wrap;word-break:keep-all;overflow-wrap:anywhere}
#t b{display:block;font-weight:650;margin-bottom:1px}#t span{display:block;color:var(--sub)}
</style></head><body><div id="t"></div><script>
window.setTip=(lines,dark)=>{const t=document.getElementById('t');document.documentElement.classList.toggle('dark',dark)
t.replaceChildren(...lines.map((l,i)=>{const e=document.createElement(i?'span':'b');e.textContent=l;return e}))
const r=t.getBoundingClientRect();return{w:Math.ceil(r.width),h:Math.ceil(r.height)}}
</script></body></html>`
const LEVEL = 10000

export interface TipRect { x: number; y: number; width: number; height: number }

export class TipWindow {
  private win: BrowserWindow | null = null
  private loaded: Promise<void> = Promise.resolve()
  private seq = 0

  constructor(private readonly opts: {
    dark: () => boolean
    /** 창 내용의 왼쪽 위 화면 좌표. 작업 표시줄에 붙은 위젯은 Electron 좌표가 작업 표시줄 기준이라 따로 구한다. */
    originOf: (win: BrowserWindow) => Promise<{ x: number; y: number }>
  }) {}

  /** 처음 띄울 때 끊기지 않게 미리 만들어 둔다. */
  prepare(): Promise<void> {
    if (this.win && !this.win.isDestroyed()) return this.loaded
    const win = this.win = new BrowserWindow({ width: 10, height: 10, frame: false, transparent: true, show: false, focusable: false, skipTaskbar: true,
      resizable: false, hasShadow: false, alwaysOnTop: true, title: tr('설명'), webPreferences: { nodeIntegration: false, contextIsolation: true } })
    win.setIgnoreMouseEvents(true)
    win.setAlwaysOnTop(true, 'screen-saver', LEVEL)
    return this.loaded = win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(TIP_HTML)).catch(() => {})
  }

  hide() {
    this.seq++
    if (this.win && !this.win.isDestroyed() && this.win.isVisible()) this.win.hide()
  }

  /** rect: 설명할 요소의 자리(창 내용 기준). 첫 줄은 제목, 나머지는 설명. */
  async show(sender: Electron.WebContents, text: string, rect: TipRect) {
    const seq = ++this.seq, from = BrowserWindow.fromWebContents(sender)
    if (!from || from.isDestroyed() || !text) return
    const origin = await this.opts.originOf(from)
    await this.prepare()
    const win = this.win
    if (seq !== this.seq || !win || win.isDestroyed()) return
    const size = await win.webContents.executeJavaScript(`setTip(${JSON.stringify(text.split('\n').slice(0, 12))}, ${this.opts.dark()})`).catch(() => null) as { w: number; h: number } | null
    if (!size || seq !== this.seq || win.isDestroyed()) return
    const t = { x: origin.x + rect.x, y: origin.y + rect.y, w: rect.width, h: rect.height }
    const area = screen.getDisplayNearestPoint({ x: Math.round(t.x + t.w / 2), y: Math.round(t.y) }).workArea
    const x = Math.max(area.x + 4, Math.min(t.x + t.w / 2 - size.w / 2, area.x + area.width - size.w - 4))
    // 아래에 자리가 없으면(작업표시줄 도킹 등) 위에 띄운다.
    const below = t.y + t.h + 6
    const y = below + size.h <= area.y + area.height ? below : Math.max(area.y, t.y - size.h - 6)
    win.setBounds({ x: Math.round(x), y: Math.round(y), width: size.w, height: size.h })
    // 위젯도 '항상 위' 창이라, 숨겼다 다시 보이는 설명 창은 예전 순서 그대로면 위젯을 누른 뒤 그 뒤에 깔린다. 띄울 때마다 맨 앞으로 올린다.
    win.setAlwaysOnTop(true, 'screen-saver', LEVEL)
    win.showInactive()
    win.moveTop()
  }

  setTitle(title: string) { if (this.win && !this.win.isDestroyed()) this.win.setTitle(title) }
  destroy() { this.win?.destroy() }
}

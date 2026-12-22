import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BrowserWindow, type BrowserWindowConstructorOptions } from 'electron'
import { type SurfaceKind } from '../common/surface.js'
import { TaskbarDocker } from './taskbar-docker.js'

const dir = path.dirname(fileURLToPath(import.meta.url))

/** 앱 화면(index.html)을 연다. view로 어느 화면인지 고른다. 개발 서버가 있으면 그쪽을 쓴다. */
export function loadView(win: BrowserWindow, view: string, query: Record<string, string> = {}) {
  const q = { view, ...query }, dev = process.env.VITE_DEV_SERVER_URL
  if (dev) void win.loadURL(`${dev}?${new URLSearchParams(q)}`)
  else void win.loadFile(path.join(dir, '../dist/index.html'), { query: q })
}

const RELOADS_PER_MINUTE = 3
/** 화면 프로세스가 죽으면(그래픽 재설정·메모리 부족) 다시 읽는다. 읽자마자 또 죽기를 되풀이하면 1분에 세 번까지만. */
function reviveOnCrash(win: BrowserWindow) {
  let times: number[] = []
  win.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit' || win.isDestroyed()) return
    const now = Date.now()
    times = times.filter(t => now - t < 60e3)
    console.warn(`[Window] 화면 프로세스가 끝났습니다(${details.reason}). ${times.length < RELOADS_PER_MINUTE ? '다시 읽습니다.' : '되풀이되어 멈춥니다.'}`) // i18n-ok
    if (times.length >= RELOADS_PER_MINUTE) return
    times.push(now)
    win.webContents.reload()
  })
}

/**
 * 앱의 모든 창(위젯·팝업·설정)이 상속하는 공통 창. 배경은 Windows Terminal처럼 '불투명도 + 아크릴 켬/끔' 두 값으로 정한다.
 *
 * - backdrop: transparent:false + 투명 배경색 + DWM 아크릴. 아크릴 흐림이 실제로 그려지는 유일한 조합이며,
 *   렌더러가 칠하는 틴트 알파가 곧 불투명도다.
 *   작업표시줄에 도킹(child 창)해도 뒤가 그대로 비친다.
 * - layered: transparent:true. 흐림 없이 비치는 반투명은 이 종류로만 그릴 수 있다. 아크릴을 끄면 불투명도와 상관없이 이 종류다.
 *
 * 두 종류는 창을 만들 때만 정할 수 있으므로 종류가 바뀌면 창을 다시 만든다(아크릴을 켜고 끌 때만 일어난다).
 */
export { surfaceKind, type SurfaceKind } from '../common/surface.js'

export class SurfaceWindow extends BrowserWindow {
  readonly kind: SurfaceKind

  constructor(options: BrowserWindowConstructorOptions, kind: SurfaceKind) {
    super({
      ...options,
      frame: false,
      ...(kind === 'backdrop'
        ? { transparent: false, backgroundColor: '#00000000', backgroundMaterial: 'acrylic' as const }
        : { transparent: true, backgroundColor: '#00000000' })
    })
    this.kind = kind
    reviveOnCrash(this)
    // Windows 11은 활성 창에만 아크릴 흐림을 그리고 비활성 창은 단색으로 바꾼다.
    // 위젯처럼 늘 비활성인 창도 흐림을 유지하도록, 보이거나 활성을 잃을 때마다 활성처럼 그리게 한다.
    if (kind === 'backdrop') {
      const keep = () => setTimeout(() => this.keepBackdrop(), 0)
      this.on('show', keep)
      this.on('blur', keep)
      this.once('ready-to-show', keep)
    }
  }

  keepBackdrop() {
    if (this.kind === 'backdrop' && !this.isDestroyed() && this.isVisible()) TaskbarDocker.keepBackdropActive(this)
  }
}

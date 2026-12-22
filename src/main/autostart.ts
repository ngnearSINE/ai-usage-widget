import { app } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { desktopExecQuote } from '../common/desktop-entry.js'

/**
 * 컴퓨터를 켤 때 함께 시작. Windows는 시작 프로그램 등록, Linux는 ~/.config/autostart의 .desktop 파일(XDG 표준)을 쓴다.
 * 설치하지 않은 실행(개발·미리보기)은 아무것도 건드리지 않는다. 설치판이 해 둔 등록을 지우지 않게 하려는 것이다.
 */
const linuxFile = () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart', 'ai-usage-widget.desktop')

/** Windows 시작 프로그램에 등록할 명령. Electron은 경로를 따옴표 없이 그대로 쓰므로(Electron 34, CVE-2026-34768) 직접 감싼다.
 *  감싸지 않으면 경로의 공백('AI Usage Widget.exe')에서 끊겨 로그인할 때 앱이 시작되지 않았다.
 *  등록 여부를 읽을 때도 같은 값으로 비교해야 한다(Electron은 등록값과 이 명령이 정확히 같은지 본다). */
const windowsItem = () => ({ path: `"${process.execPath}"`, args: ['--hidden'] })

const supported = () => app.isPackaged

function autoStartEnabled(): boolean {
  if (!supported()) return false
  return process.platform === 'linux' ? fs.existsSync(linuxFile()) : app.getLoginItemSettings(windowsItem()).openAtLogin
}

export function setAutoStart(on: boolean) {
  if (!supported()) return
  try {
    if (process.platform !== 'linux') { app.setLoginItemSettings({ openAtLogin: on, ...windowsItem() }); return }
    const file = linuxFile()
    if (!on) { fs.rmSync(file, { force: true }); return }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    // AppImage는 실행할 때마다 풀리는 임시 경로가 아니라 파일 자신의 경로로 등록한다.
    const exec = desktopExecQuote(process.env.APPIMAGE || process.execPath)
    fs.writeFileSync(file, ['[Desktop Entry]', 'Type=Application', 'Name=AI Usage Widget', `Exec=${exec} --hidden`, 'X-GNOME-Autostart-enabled=true', 'NoDisplay=false', ''].join('\n'))
  } catch (err) { console.warn('[AutoStart] 자동 시작을 바꾸지 못했습니다:', err) } // i18n-ok
}

/** Windows '시작 앱'(작업 관리자·설정)에서 사용자가 이 앱을 꺼 두었는지. 등록은 남아 있고 꺼짐 표시만 있다. */
function disabledByWindows(): boolean {
  if (process.platform !== 'win32') return false
  const exe = process.execPath.toLowerCase()
  const mine = (app.getLoginItemSettings(windowsItem()).launchItems || []).filter(i => i.path.toLowerCase().includes(exe))
  return mine.length > 0 && mine.every(i => !i.enabled)
}

/**
 * 앱을 켤 때 한 번: 설정대로 등록돼 있는지 보고 필요할 때만 쓴다. 그대로 다시 등록하면 Windows에서 꺼 둔 것이 도로 켜진다.
 * 돌려주는 값은 실제 상태다(Windows에서 껐으면 false → 앱 설정도 꺼짐으로 맞춘다).
 */
export function syncAutoStart(wanted: boolean): boolean {
  if (!supported()) return wanted
  if (wanted && disabledByWindows()) return false
  // Linux는 AppImage를 새 버전으로 바꾸면 파일 경로가 달라질 수 있어 켤 때마다 다시 쓴다.
  if (process.platform === 'linux' || autoStartEnabled() !== wanted) setAutoStart(wanted)
  return wanted
}

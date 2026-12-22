import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, powerMonitor, screen, shell, Tray } from 'electron'
import os from 'node:os'
import { IPC_CHANNELS } from '../common/ipc-events.js'
import type { AccountConfig, AppState, WidgetConfig } from '../common/types.js'
import { AccountStore } from '../services/account-store.js'
import { QuotaManager } from '../services/quota-manager.js'
import { calculatePopupPosition, calculateWidgetPosition, getTaskbarInfo } from './taskbar-position.js'
import { AppProfiles } from '../services/app-profiles.js'
import { CodexAppServerClient } from '../services/codex-app-server-client.js'
import { TaskbarDocker } from './taskbar-docker.js'
import { LANG_NAMES, LANGUAGE_LABEL, msg, resolveLang, setLang, tr, trText, type Lang, type LangSetting } from '../common/i18n.js'
import { SHORTCUT_NAMES } from '../common/shortcuts.js'
import { DEFAULT_WINDOW_SIZE, MIN_WINDOW_SIZE, SIZE_NAMES, fitWindow, isDockTarget, minWindowHeight, resizeGesture, scaleGesture, scaleOf, snapToEdges, visibleUsages } from '../common/widget-layout.js'
import { sanitizeConfigPatch } from '../common/config-schema.js'
import { ownColor } from '../common/bar-color.js'
import { maskName, maskState } from '../common/privacy.js'
import { DISPLAY_KEYS, displayOf, setDisplay } from '../common/display-options.js'
import { Updater } from './updater.js'
import { setCliRefreshEnabled } from '../services/claude-cli-refresh.js'
import { CostScanner } from '../services/cost-scanner.js'
import { ModelPrices } from '../services/model-prices.js'
import type { CostReport } from '../common/cost.js'
import { findApp, findCli, openApp, openCli, warmLaunchers } from './service-launch.js'
import { previewSpread, previewUsages } from '../common/preview-data.js'
import { UsageNotifier } from './notifier.js'
import { UsageHistory } from './history-store.js'
import { previewHistory } from '../common/history.js'
import { previewDaily } from '../common/stats.js'
import { DESIGNS, firstWindowLabel } from '../common/usage-model.js'
import { SurfaceWindow, loadView, surfaceKind } from './surface-window.js'
import { appearanceOf } from '../common/surface.js'
import { WebServer, DEFAULT_WEB_PORT, hashPassword } from './web-server.js'
import { setAutoStart, syncAutoStart } from './autostart.js'
import { costRoots } from './cli-folders.js'
import { TipWindow } from './tip-window.js'
import type { IpcContext } from './ipc/context.js'
import { registerAccountIpc } from './ipc/accounts.js'
import { registerProfileIpc } from './ipc/profiles.js'
import { registerSettingsIoIpc } from './ipc/settings-io.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/** 화면 언어: 설정이 '시스템 따라'면 Windows 표시 언어(첫 언어)가 한국어일 때만 한국어. */
function systemLocales(): string[] {
  try { const l = app.getPreferredSystemLanguages(); if (l.length) return l } catch { /* 이전 Electron */ }
  return [app.getLocale()]
}
let currentLang: Lang = resolveLang(undefined, systemLocales())
setLang(currentLang)
function applyLang(setting: LangSetting | undefined) {
  currentLang = resolveLang(setting, systemLocales())
  setLang(currentLang)
}

function getPreloadPath(): string {
  const cjsPath = path.join(__dirname, 'preload.cjs')
  if (fs.existsSync(cjsPath)) return cjsPath
  return path.join(__dirname, 'preload.js')
}

// 일관된 userData 경로 유지 (개발/프로덕션 동일 설정 공유)
app.name = 'ai-usage-taskbar-widget'
const isPreview = process.argv.includes('--preview')
setCliRefreshEnabled(!isPreview)
const acrylicSupported = process.platform === 'win32' && Number(os.release().split('.')[2]) >= 22621
/** 작업 표시줄 도킹·상세 팝업은 Windows 작업 표시줄 전용. Linux는 창(위젯) 모드만. */
const dockSupported = process.platform === 'win32'
// Ubuntu 24.04 등은 비특권 사용자 이름공간을 막아 AppImage의 Chromium 샌드박스가 뜨지 못한다(deb은 chrome-sandbox에 setuid가 붙어 괜찮다).
if (process.platform === 'linux' && process.env.APPIMAGE) app.commandLine.appendSwitch('no-sandbox')
if (isPreview) {
  app.name = 'ai-usage-design-preview'
  app.setPath('userData', path.join(app.getPath('temp'), 'ai-usage-design-preview'))
}
// Windows 알림에 쓰는 앱 ID. 시작 메뉴 바로가기가 없는 로컬 빌드에서는 이 ID가 알림 머리에 그대로 보이므로 읽을 수 있는 이름으로 둔다.
if (process.platform === 'win32') app.setAppUserModelId(isPreview ? 'AI 사용량 (미리보기)' : 'AI 사용량') // i18n-ok: 알림 머리의 앱 ID(시작 때 한 번, 바꾸면 알림 묶음이 갈린다)
let notifier: UsageNotifier | null = null
let updater: Updater | null = null
/** 집중 모드로 보는 계정(하나만 보인다). 설정에 남겨 앱을 다시 켜도 이어진다. */
let focusId: string | null = null
function setFocus(id: string | null) {
  const next = id && accountStore.getAccounts().some(a => a.id === id) ? (focusId === id ? null : id) : null
  if (next === focusId) return
  focusId = next
  accountStore.patchConfig({ focusId: next ?? undefined })
  broadcastState()
  if (accountStore.getConfig().placementMode === 'docked') void updateWidgetBounds()
  else if (!next) growToFitCards()
}

/** 카드 구성이 바뀐 뒤: 집중해서 보던 카드가 사라졌으면 집중 모드를 끝내고, 카드가 늘어 창이 모자라면 늘린다. */
function cardsChanged() {
  const seen = accountStore.getAccounts().find(a => a.id === focusId)
  if (focusId && (!seen || !seen.enabled || seen.hidden)) setFocus(null)
  else if (!focusId && accountStore.getConfig().placementMode !== 'docked') growToFitCards()
}

/** 집중 모드를 풀었을 때 창이 카드 n장의 최소 높이보다 낮으면 그 높이까지 늘린다(왼쪽 위는 그대로, 화면 안으로). */
function growToFitCards() {
  if (!widgetWindow || widgetWindow.isDestroyed()) return
  const b = widgetWindow.getBounds(), minH = cardMetrics().minHeight(b.width)
  if (b.height >= minH) return
  const area = screen.getDisplayMatching(b).workArea
  const next = fitWindow({ ...b, height: Math.min(minH, area.height) }, area)
  widgetWindow.setBounds(next)
  accountStore.patchConfig({ windowBounds: next })
  rememberLayout()
}
let history: UsageHistory | null = null
let costScanner: CostScanner | null = null
let modelPrices: ModelPrices | null = null

function costReport(): CostReport {
  return { ...costScanner!.progress, prices: modelPrices!.table, pricesAt: modelPrices!.updatedAt, daily: costScanner!.totals() }
}
let web: WebServer | null = null
let shortcutErrors: string[] = []

const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) {
  app.quit()
  process.exit(0)
}
// 이미 실행 중일 때 시작 메뉴 등으로 다시 실행하면 숨겨 둔 위젯을 보여 준다(아무 반응이 없으면 실행이 안 된 줄 안다).
app.on('second-instance', () => { void showWidgetWindow() })
const appPageUrl = () => pathToFileURL(path.join(__dirname, '../dist/index.html')).href
// 앱 화면은 모두 로컬 파일이다. 링크나 스크립트로 다른 주소로 이동하거나 새 창을 여는 것을 막는다(외부 페이지는 openExternal로만).
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event, url) => {
    const dev = process.env.VITE_DEV_SERVER_URL
    if (!(url.split(/[?#]/)[0] === appPageUrl() || (dev && url.startsWith(dev)))) event.preventDefault()
  })
})

// 백그라운드 스로틀링 해제 (작업표시줄 상시 모니터링)
app.commandLine.appendSwitch('disable-renderer-backgrounding')

let widgetWindow: SurfaceWindow | null = null
let popupWindow: SurfaceWindow | null = null
let settingsWindow: SurfaceWindow | null = null
let tray: Tray | null = null
let accountStore: AccountStore
let quotaManager: QuotaManager

let currentWidgetWidth = 520
let currentWidgetHeight = 36
const POPUP_WIDTH = 380
const POPUP_HEIGHT = 440

let isPopupLocked = false // 클릭으로 열었거나 팝업 조작 중일 때 자동 닫힘 방지
/** 위젯을 숨긴 까닭. user는 직접 숨긴 것(전체 화면 감지로 되살리지 않는다), fullscreen은 전체 화면 앱이 떠서. null이면 보인다. */
let widgetHidden: 'user' | 'fullscreen' | null = null
/** 앱을 끝내는 중. 이때만 위젯 창이 닫힌다. */
let quitting = false
let popupHideTimer: NodeJS.Timeout | null = null
let popupRevealTimer: NodeJS.Timeout | null = null
let lastDockedWidgetClickAt = 0
const DOUBLE_CLICK_WINDOW_MS = 400
let dockClickTimer: ReturnType<typeof setTimeout> | undefined

function guidePath(): string | null {
  // 언어에 맞는 설명서를 먼저, 없으면 다른 언어 설명서.
  const exe = path.dirname(app.getPath('exe')), root = app.getAppPath()
  const ko = [path.join(exe, '사용 설명서.pdf'), path.join(root, 'docs/user-guide.pdf')] // i18n-ok
  const en = [path.join(exe, 'User Guide.pdf'), path.join(root, 'docs/user-guide.en.pdf')]
  return (currentLang === 'en' ? [...en, ...ko] : [...ko, ...en]).find(p => fs.existsSync(p)) || null
}
let guideKnown: boolean | undefined

/** 화면에 보낼 계정별 값. 모델 전용 한도(Fable 등)를 숨긴 계정은 그 값을 빼고, 설정 화면이 스위치를 보이도록 이름만 남긴다. */
function currentUsages(accounts = accountStore.getAccounts()) {
  const raw = isPreview ? previewUsages(Date.now(), previewSpread()).filter(u => accounts.some(a => a.id === u.id && a.enabled)) : quotaManager.getUsages()
  return raw.map(u => {
    const acc = accounts.find(a => a.id === u.id), bar = ownColor(acc?.barColor)
    const v = acc?.showScoped === false && u.scopedQuotas?.length ? { ...u, scopedQuotas: undefined, scopedHidden: u.scopedQuotas.map(s => s.label) } : u
    return bar ? { ...v, barColor: bar } : v
  })
}

/** 위젯(docked면 작업 표시줄 독)에 보이는 카드 수와, 그 너비에서 카드가 모두 들어가는 최소 창 높이. 집중 모드는 늘 한 장으로 본다. */
function cardMetrics(docked = false) {
  const accounts = accountStore.getAccounts(), config = accountStore.getConfig(), usages = currentUsages(accounts), zoom = uiZoom()
  const count = focusId && usages.some(u => u.id === focusId) ? 1 : visibleUsages(usages, accounts, config, docked).length
  const gap = Math.max(4, Math.min(16, config.cardGap ?? 6))
  return { count, minHeight: (width: number) => Math.round(minWindowHeight(width / zoom, Math.max(1, count), gap, !!config.hideHeader) * zoom) }
}

/** 작업 표시줄이 밝은 색인지(독의 글씨색). 시작할 때 한 번 읽고, 붙어 있는 동안에는 바뀔 때마다 알림을 받는다. */
let taskbarLight = false
function setTaskbarLight(light: boolean) { if (light !== taskbarLight) { taskbarLight = light; broadcastState() } }

function getAppState(): AppState {
  const accounts = accountStore.getAccounts(), usages = currentUsages(accounts)
  return maskState({
    preview: isPreview,
    lang: currentLang,
    acrylicSupported,
    dockSupported,
    taskbarLight,
    launchers,
    // 미리보기도 이 PC에서 찾은 프로필을 보여 준다(읽기만 하고 조회하지 않는다).
    profiles: AppProfiles.known(),
    config: (({ webPasswordHash: _h, ...c }) => c)(accountStore.getConfig()),
    accounts,
    usages,
    isRefreshing: !isPreview && quotaManager.refreshing,
    lastRefreshedAt: usages.map(u => u.updatedAt).sort().at(-1) || '',
    history: history?.recent(),
    shortcutErrors,
    version: app.getVersion(),
    guideAvailable: guideKnown ??= !!guidePath(),
    update: updater?.state,
    focus: focusId && usages.some(u => u.id === focusId) ? focusId : undefined,
    web: web ? { ...web.status, hasPassword: !!accountStore.getConfig().webPasswordHash } : undefined
  })
}
/** 메뉴처럼 메인이 직접 쓰는 계정 이름('이메일 가리기'를 따른다). */
const accountLabel = (a: AccountConfig) => accountStore.getConfig().maskEmail === true ? maskName(a.name) : a.name

/** 웹 페이지로 보기: 설정대로 서버를 켜고 끈다. */
function applyWeb() {
  const c = accountStore.getConfig()
  web?.apply({ enabled: c.webEnabled === true, remote: c.webRemote === true, port: c.webPort ?? DEFAULT_WEB_PORT, passwordHash: c.webPasswordHash })
}

/** 바뀐 상태를 열린 창 모두와 웹 페이지에 보낸다. 한 번에 여러 곳에서 불러도 모아서 한 번만 보낸다. */
let broadcastQueued = false
function broadcastState() {
  if (broadcastQueued) return
  broadcastQueued = true
  setImmediate(() => {
    broadcastQueued = false
    const state = getAppState()
    web?.push(state)
    // 숨은 팝업에는 보내지 않는다(열 때 POPUP_OPENED로 새 상태를 준다).
    for (const win of [widgetWindow, popupWindow?.isDestroyed() === false && popupWindow.isVisible() ? popupWindow : null, settingsWindow, aboutWindow, statsWindow]) {
      if (win && !win.isDestroyed()) win.webContents.send(IPC_CHANNELS.STATE_CHANGED, state)
    }
  })
}
/** 지금 다시 조회하고 끝나면 알린다. 미리보기는 합성 데이터라 조회하지 않는다. */
async function refreshNow() {
  if (!isPreview) await quotaManager.refreshAll()
  broadcastState()
}
/** 설정을 바꾼다: 저장하고, 바뀐 만큼 적용하고, 열린 창에 알린다. */
function changeConfig(patch: Partial<WidgetConfig>) {
  const prev = accountStore.getConfig()
  accountStore.patchConfig(patch)
  applyConfigChange(prev, accountStore.getConfig())
  broadcastState()
}

/** 저장된 설정이 prev에서 next로 바뀐 만큼 창·서비스에 적용한다(화면·메뉴·단축키·파일 불러오기 공용). 창 ↔ 작업 표시줄 전환은 setPlacement가 한다. */
function applyConfigChange(prev: WidgetConfig, next: WidgetConfig) {
  const changed = (...keys: Array<keyof WidgetConfig>) => keys.some(k => JSON.stringify(prev[k]) !== JSON.stringify(next[k]))
  const docked = next.placementMode === 'docked'
  // 스케일을 바꾸면 창 크기도 같은 비율로 바꿔 창 안의 배치가 그대로인 채 균일하게 커지고 작아지게 한다.
  if (changed('fontScale')) setTimeout(() => { rescaleWindows((next.fontScale || 100) / (prev.fontScale || 100)); applyZoom() }, 0)
  if (changed('openAtLogin')) setAutoStart(next.openAtLogin !== false)
  if (changed('autoUpdate', 'updateHour')) updater?.schedule(next.autoUpdate !== false, next.updateHour ?? 3)
  if (changed('refreshIntervalSec') && !isPreview) quotaManager.startPolling(next.refreshIntervalSec, false)
  if (docked && changed('offsetPx', 'alignment', 'verticalOffsetPx')) void updateWidgetBounds()
  if (changed('alwaysOnTop')) applyWindowTopmost(next)
  // 제목줄을 다시 보이면 카드가 다 들어가도록 창 높이를 늘린다
  if (changed('hideHeader') && !next.hideHeader && !docked && !focusId) growToFitCards()
  if (changed('appearance', 'useAcrylic', 'opacity')) applySurface()
  if (changed('clickThrough')) applyClickThrough()
  if (changed('hideOnFullscreen')) startFullscreenWatch()
  if (changed('language')) { applyLang(next.language); relabelForLanguage() }
  if (changed('design') || changed('rememberPerMonitor') && next.rememberPerMonitor !== false) rememberLayout()
  if (changed('shortcuts')) registerShortcuts()
  if (changed('webEnabled', 'webRemote', 'webPort')) applyWeb()
  if (changed('clickThrough', 'language', 'shortcuts', 'openAtLogin')) updateTrayMenu()
}

const tips = new TipWindow({
  dark: () => { const c = appearanceOf(accountStore.getConfig()); return c === 'system' ? nativeTheme.shouldUseDarkColors : c === 'dark' },
  originOf: async win => (win === widgetWindow && accountStore.getConfig().placementMode === 'docked' && await TaskbarDocker.getWidgetScreenRect(win)) || win.getContentBounds(),
})

/* ---------- 모니터별 배치 ---------- */
// 모니터 구성(위치·해상도·배율)마다 자유 창 위치·크기와 디자인을 기억했다가, 구성이 바뀌면 되살린다.
function monitorKey() {
  return screen.getAllDisplays().map(d => `${d.bounds.x},${d.bounds.y},${d.bounds.width}x${d.bounds.height}@${d.scaleFactor}`).sort().join('|')
}
/** 지금 창 자리와 디자인을 기억한다. 작업 표시줄에 붙어 있을 때는 창 자리는 그대로 두고 디자인만 고친다. */
function rememberLayout() {
  const c = accountStore.getConfig(), key = monitorKey(), saved = c.layoutsByMonitor?.[key]
  const windowBounds = c.placementMode === 'docked' ? saved?.windowBounds : c.windowBounds
  if (c.rememberPerMonitor === false || !windowBounds) return
  accountStore.patchConfig({ layoutsByMonitor: { ...c.layoutsByMonitor, [key]: { windowBounds, design: c.design } } })
}
/** 지금 모니터 구성에 저장된 배치가 있으면 설정에 적용한다. 적용했으면 true. */
function restoreLayout() {
  const c = accountStore.getConfig(), saved = c.layoutsByMonitor?.[monitorKey()]
  if (c.rememberPerMonitor === false || !saved?.windowBounds) return false
  accountStore.patchConfig({ windowBounds: saved.windowBounds, design: saved.design || c.design })
  return true
}
/** 카드 우클릭 메뉴. 기본 메뉴라 작은 위젯에서도 잘리지 않는다. */
/** 메뉴를 열 자리: 화면 좌표(CSS 픽셀)에 스케일(확대 비율)을 곱해 창 좌표로. 자리가 없으면 마우스 위치에 열린다. */
function menuPoint(sender: Electron.WebContents, at?: { x?: unknown; y?: unknown }) {
  const z = sender.getZoomFactor(), x = Math.round(Number(at?.x) * z), y = Math.round(Number(at?.y) * z)
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : undefined
}

async function showCardMenu(sender: Electron.WebContents, id: string, at?: { x: number; y: number }) {
  const acc = accountStore.getAccounts().find(a => a.id === id)
  const win = BrowserWindow.fromWebContents(sender)
  if (!acc || !win) return
  // 이 서비스의 CLI·데스크톱 앱(못 찾으면 흐리게)
  const cli = acc.launchCli || findCli(acc.provider), app = acc.launchApp || await findApp(acc.provider).catch(() => null)
  if (win.isDestroyed()) return
  const cfg = accountStore.getConfig(), usage = quotaManager?.getUsages().find(u => u.id === id)
  const save = (patch: Partial<WidgetConfig>) => changeConfig(sanitizeConfigPatch(patch))
  const src = cfg.valueSource?.[id] || 'weekly', disp = displayOf(cfg, id)
  const accounts = accountStore.getAccounts(), index = accounts.findIndex(a => a.id === id)
  const url = servicePageUrl(id)
  Menu.buildFromTemplate([
    { label: accountLabel(acc), enabled: false },
    // Esc는 집중 모드를 끌 때만 쓰이므로 켜져 있을 때만 보여 준다
    { label: tr('집중 모드'), type: 'checkbox', checked: focusId === id, ...(focusId === id ? { accelerator: 'Esc', registerAccelerator: false } : {}), click: () => setFocus(id) },
    { type: 'separator' },
    { label: tr('CLI 열기  (Ctrl+두 번 클릭)'), enabled: !!cli, click: () => { void openCli(acc) } },
    { label: tr('앱 열기  (Shift+두 번 클릭)'), enabled: !!app, click: () => { void openApp(acc) } },
    { type: 'separator' },
    { label: tr('이 서비스 통계'), click: () => openStatsWindow(id) },
    { label: tr('새로고침'), click: () => { void refreshNow() } },
    ...(url ? [{ label: tr('공식 사용량 페이지 열기'), click: () => { void shell.openExternal(url) } }] : []),
    { type: 'separator' },
    { label: tr('큰 숫자 기준'), submenu: ([['weekly', tr('주간')], ['5h', trText(firstWindowLabel(usage?.primaryKind))], ['tight', tr('빠듯한 쪽')]] as const).map(([k, label]) => ({
      label, type: 'radio' as const, checked: src === k, click: () => save({ valueSource: { ...accountStore.getConfig().valueSource, [id]: k } }) })) },
    { label: tr('보여 줄 정보'), submenu: DISPLAY_KEYS.map(([k, label]) => ({ label: k === 'showUsed' ? tr('쓴 양으로 표시') : k === 'showReset' ? tr('리셋까지 남은 시간') : trText(label), type: 'checkbox' as const, checked: disp[k],
      click: (item: Electron.MenuItem) => save(setDisplay(accountStore.getConfig(), id, k, item.checked)) })) },
    { type: 'separator' },
    { label: tr('앞으로 옮기기'), enabled: index > 0, click: () => { accountStore.reorderAccount(id, 'up'); broadcastState() } },
    { label: tr('뒤로 옮기기'), enabled: index < accounts.length - 1, click: () => { accountStore.reorderAccount(id, 'down'); broadcastState() } },
    { label: tr('카드 위치 고정'), type: 'checkbox', checked: !!cfg.lockCards, click: item => save({ lockCards: item.checked }) },
    { type: 'separator' },
    { label: tr('작업 표시줄에서만 숨기기'), type: 'checkbox', visible: dockSupported, checked: !!acc.hiddenInDock, click: item => { accountStore.patchAccountDisplay(id, { hiddenInDock: item.checked }); broadcastState(); relayoutDock() } },
    { label: tr('이 카드 숨기기'), click: () => { accountStore.hideAccount(id, true); cardsChanged(); broadcastState() } },
    { type: 'separator' },
    { label: tr('서비스 설정…'), click: () => openSettingsWindow('services') },
  ]).popup({ window: win, ...at })
}

/** 서비스 종류별 사용량 웹페이지. 렌더러는 계정 ID만 보내고 주소는 여기서 정한다. */
function servicePageUrl(accountId: string) {
  const acc = accountStore.getAccounts().find(a => a.id === accountId)
  const key = `${acc?.provider || ''} ${acc?.name || ''}`.toLowerCase()
  if (key.includes('claude')) return 'https://claude.ai/settings/usage'
  if (key.includes('codex') || key.includes('openai') || key.includes('gpt')) return 'https://chatgpt.com/codex/settings/usage'
  if (key.includes('xai') || key.includes('grok')) return 'https://grok.com/'
  if (key.includes('cursor')) return 'https://cursor.com/dashboard?tab=usage'
  if (key.includes('copilot')) return 'https://github.com/settings/copilot/features'
  return null
}

/* ---------- 클릭 통과 잠금·전역 단축키 ---------- */
// 잠그면 위젯 위 클릭이 뒤 창으로 간다(자유 창 전용). 마우스로는 풀 수 없으므로 단축키·트레이로 푼다.
function applyClickThrough() {
  if (!widgetWindow || widgetWindow.isDestroyed()) return
  const c = accountStore.getConfig()
  const locked = !!c.clickThrough && c.placementMode !== 'docked'
  widgetWindow.setIgnoreMouseEvents(locked, locked ? { forward: true } : undefined)
}
const setClickThrough = (on: boolean) => changeConfig({ clickThrough: on })
async function toggleWidgetVisibility() {
  // 최소화된 창은 보이지 않으므로 숨긴 것으로 보고 다시 보인다.
  if (widgetWindow && !widgetWindow.isDestroyed() && widgetWindow.isVisible() && !widgetWindow.isMinimized()) hideWidget('user')
  else await showWidgetWindow()
}
/** 위젯을 숨긴다. 작업 표시줄에 붙어 있었으면 그 자리의 클릭·끌기를 지켜보던 것도 멈춘다(숨은 자리를 누르면 팝업이 열리지 않게). */
function hideWidget(why: 'user' | 'fullscreen') {
  widgetHidden = why
  if (interacting && !cancelPopupInteraction) void endInteraction?.()
  TaskbarDocker.stopDockWatcher()
  if (widgetWindow && !widgetWindow.isDestroyed()) widgetWindow.hide()
  tips.hide()
  hidePopup(true)
}
/** 숨긴 창(또는 독)을 다시 보인다. 창이 없으면 새로 만든다. front면 맨 앞으로 가져온다. 이미 보이면 그대로 둔다. */
async function showWidgetWindow(front = true) {
  widgetHidden = null
  if (!widgetWindow || widgetWindow.isDestroyed()) { createWidgetWindow(); startFullscreenWatch(); return }
  const win = widgetWindow
  if (win.isMinimized()) win.restore()
  if (!win.isVisible()) {
    if (front) win.show(); else win.showInactive()
    await updateWidgetBounds()
  }
  if (front && !win.isDestroyed() && accountStore.getConfig().placementMode !== 'docked') win.moveTop()
}
function cycleDesign() {
  const ids = DESIGNS.map(d => d[0])
  changeConfig({ design: ids[(ids.indexOf(accountStore.getConfig().design || 'rich') + 1) % ids.length] })
}
function registerShortcuts() {
  globalShortcut.unregisterAll()
  shortcutErrors = []
  const s = accountStore.getConfig().shortcuts || {}
  const actions: Array<[string | undefined, string, () => void]> = [
    [s.toggle, trText(SHORTCUT_NAMES.toggle), () => { void toggleWidgetVisibility() }],
    [s.lock, trText(SHORTCUT_NAMES.lock), () => setClickThrough(!accountStore.getConfig().clickThrough)],
    [s.cycle, trText(SHORTCUT_NAMES.cycle), cycleDesign],
  ]
  for (const [accel, label, run] of actions) {
    if (!accel) continue
    let ok = false
    try { ok = globalShortcut.register(accel, run) } catch { ok = false }
    // 다른 앱이 이미 쓰는 조합이거나 형식이 잘못된 경우
    if (!ok) shortcutErrors.push(`${label}(${accel})`)
  }
}

/* ---------- 설정 창: 큰 미리보기 + 조절 항목. 위젯이 작아도 편하게 편집하고, 바꾸면 위젯에도 즉시 반영된다. ---------- */
const SETTINGS_TABS = ['design', 'display', 'services', 'alerts', 'general', 'convenience', 'accounts', 'api', 'last'] as const
type SettingsTab = typeof SETTINGS_TABS[number]
let aboutWindow: SurfaceWindow | null = null
let statsWindow: SurfaceWindow | null = null
/** 열려 있는 앱 화면 창 모두(설명·도킹 미리보기 창은 빼고). */
const openWindows = () => [widgetWindow, popupWindow, settingsWindow, aboutWindow, statsWindow].filter((w): w is SurfaceWindow => !!w && !w.isDestroyed())
/** 스케일(설정의 %): 창 전체 확대·축소. 작업 표시줄에 붙은 위젯은 작업 표시줄 높이에 맞춰야 하므로 늘 1. */
const uiZoom = () => scaleOf(accountStore?.getConfig())
function applyZoom() {
  const z = uiZoom(), docked = accountStore.getConfig().placementMode === 'docked'
  for (const w of openWindows()) {
    const factor = w === widgetWindow && docked ? 1 : z
    if (Math.abs(w.webContents.getZoomFactor() - factor) > .001) w.webContents.setZoomFactor(factor)
  }
}
/** 스케일이 바뀐 비율만큼 창 크기를 바꾼다(왼쪽 위는 그대로, 화면 안으로). 작업 표시줄에 붙은 위젯은 빼고. */
function rescaleWindows(ratio: number, skip?: SurfaceWindow | null) {
  const docked = accountStore.getConfig().placementMode === 'docked'
  const resize = (w: SurfaceWindow | null, save?: (b: Electron.Rectangle) => void) => {
    if (!w || w.isDestroyed() || w === skip) return
    const b = w.getBounds(), area = screen.getDisplayMatching(b).workArea
    const next = fitWindow({ x: b.x, y: b.y, width: Math.min(area.width, Math.round(b.width * ratio)), height: Math.min(area.height, Math.round(b.height * ratio)) }, area)
    w.setBounds(next)
    save?.(next)
  }
  if (!docked) resize(widgetWindow, b => { accountStore.patchConfig({ windowBounds: b }); rememberLayout() })
  else { const wb = accountStore.getConfig().windowBounds; if (wb) accountStore.patchConfig({ windowBounds: { ...wb, width: Math.round(wb.width * ratio), height: Math.round(wb.height * ratio) } }) }
  const pb = accountStore.getConfig().popupBounds
  if (popupWindow && !popupWindow.isDestroyed() && popupWindow.isVisible()) resize(popupWindow, b => savePopupBounds(b))
  else if (pb && popupWindow !== skip) accountStore.patchConfig({ popupBounds: { ...pb, width: Math.round(pb.width * ratio), height: Math.round(pb.height * ratio) } })
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    // 최소 크기도 스케일을 따라야 줄였을 때 배치가 깨지지 않는다
    const area = screen.getDisplayMatching(settingsWindow.getBounds()).workArea
    settingsWindow.setMinimumSize(Math.min(area.width - 40, Math.round(SETTINGS_MIN.minWidth * uiZoom())), Math.min(area.height - 40, Math.round(SETTINGS_MIN.minHeight * uiZoom())))
  }
  resize(settingsWindow); resize(aboutWindow); resize(statsWindow)
  broadcastState() // 설정 미리보기가 바뀐 위젯 크기를 따라가게
}

/**
 * Ctrl+모서리 끌기로 정한 스케일을 저장한다. 끈 창은 이미 그 크기·배율이므로 빼고, 나머지 창만 같은 비율로 맞춘다
 * (설정의 스케일 슬라이더와 같은 결과).
 */
function commitGestureScale(scale: number, startScale: number, dragged: SurfaceWindow) {
  if (scale === startScale) return
  accountStore.patchConfig({ fontScale: scale })
  rescaleWindows(scale / startScale, dragged)
  applyZoom()
}
type ScaleCorner = 'ne' | 'nw' | 'se' | 'sw'

/** 창이 페이지를 다시 읽으면 확대 비율이 처음으로 돌아가므로 그때마다 다시 맞춘다. */
function keepZoom(w: { webContents: Electron.WebContents }) { w.webContents.on('did-finish-load', () => applyZoom()) }

/** 계정마다 자동으로 찾은 CLI·앱. 설정 화면에 보여 주려고 따로 기억한다. */
let launchers: Record<string, { cli?: string; app?: string }> = {}
async function refreshLaunchers() {
  const next: typeof launchers = {}
  for (const a of accountStore.getAccounts()) {
    const app = await findApp(a.provider).catch(() => null)
    next[a.id] = { cli: findCli(a.provider) || undefined, app: app?.name }
  }
  launchers = next
  broadcastState()
}

/**
 * 정보·통계·설정 창 공용: 위젯이 있는 화면 가운데에 띄우고 제목·모서리·배율·층을 맞춘다. 위젯과 같은 배경(불투명도·아크릴)을 쓰는
 * 테두리 없는 창이라 창 단추는 화면이 그린다. 크기는 스케일만큼 키워 배치를 그대로 둔다.
 */
function createDialog(view: string, title: string, size: { width: number; height: number; minWidth?: number; minHeight?: number },
  opts: { query?: Record<string, string>; bounds?: Electron.Rectangle; window?: Electron.BrowserWindowConstructorOptions; onClosed: (win: SurfaceWindow) => void }) {
  const anchor = widgetWindow && !widgetWindow.isDestroyed() ? widgetWindow.getBounds() : screen.getPrimaryDisplay().bounds
  const area = screen.getDisplayMatching(anchor).workArea, zoom = uiZoom()
  const w = (n: number) => Math.min(area.width - 40, Math.round(n * zoom)), h = (n: number) => Math.min(area.height - 40, Math.round(n * zoom))
  const width = w(size.width), height = h(size.height)
  const win = new SurfaceWindow({
    ...(opts.bounds || { x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 2), width, height }),
    ...(size.minWidth ? { minWidth: w(size.minWidth) } : {}), ...(size.minHeight ? { minHeight: h(size.minHeight) } : {}),
    show: false, title, autoHideMenuBar: true, ...opts.window,
    webPreferences: { preload: getPreloadPath(), nodeIntegration: false, contextIsolation: true },
  }, currentSurfaceKind())
  keepZoom(win)
  win.on('page-title-updated', event => event.preventDefault())
  win.once('ready-to-show', () => { syncDialogTopmost(); win.show(); applyWindowShape(win) })
  win.on('focus', syncDialogTopmost)
  win.on('resize', () => applyWindowShape(win))
  win.on('closed', () => opts.onClosed(win))
  loadView(win, view, opts.query)
  return win
}
/** 이미 열려 있는 창이면 앞으로 가져오고 true. */
function raise(win: SurfaceWindow | null): win is SurfaceWindow {
  if (!win || win.isDestroyed()) return false
  if (win.isMinimized()) win.restore()
  win.show(); win.focus()
  return true
}

/** '정보·업데이트' 창. 하나만 띄운다. */
function openAboutWindow(bounds?: Electron.Rectangle) {
  // 위젯에서 열어도 위젯은 그대로 둔다. 정보 창으로 초점이 옮겨 가도 닫히지 않게 고정하고, 정보 창은 위젯 위에 띄운다(syncDialogTopmost).
  if (popupWindow && !popupWindow.isDestroyed() && popupWindow.isVisible()) { cancelHidePopup(); isPopupLocked = true }
  if (raise(aboutWindow)) return
  aboutWindow = createDialog('about', tr('AI 사용량 정보'), { width: 460, height: 680 }, {
    bounds, window: { resizable: false, maximizable: false, minimizable: false }, onClosed: win => { if (aboutWindow === win) aboutWindow = null } })
}

/** 사용량 통계 창. id를 주면 그 서비스를 앞에 보여 준다(카드 우클릭 '이 서비스 통계'). */
function openStatsWindow(id?: string, bounds?: Electron.Rectangle) {
  if (raise(statsWindow)) { if (id) statsWindow.webContents.send(IPC_CHANNELS.OPEN_STATS, id); return }
  hidePopup(true)
  statsWindow = createDialog('stats', tr('AI 사용량 통계'), { width: 820, height: 640, minWidth: 420, minHeight: 360 }, {
    bounds, query: id ? { id } : {}, onClosed: win => { if (statsWindow === win) statsWindow = null } })
}

const SETTINGS_MIN = { minWidth: 760, minHeight: 520 }
function openSettingsWindow(tab: SettingsTab = 'design', bounds?: Electron.Rectangle) {
  void refreshLaunchers()
  if (!SETTINGS_TABS.includes(tab)) tab = 'design'
  if (raise(settingsWindow)) { settingsWindow.webContents.send(IPC_CHANNELS.SETTINGS_TAB, tab); return }
  hidePopup(true)
  settingsWindow = createDialog('settings', tr('AI 사용량 설정'), { width: 1120, height: 680, ...SETTINGS_MIN }, {
    bounds, query: { tab }, onClosed: win => { if (settingsWindow === win) settingsWindow = null } })
}

const shapeKeys = new WeakMap<BrowserWindow, string>()
/**
 * 창 모양을 맞춘다. 보통 창은 Windows 11의 둥근 모서리(setShape는 웹 내용만 자르고 아크릴은 사각형으로 남기므로 쓰지 않는다. CSS 반경도 같은 8px),
 * 최대화한 창은 네모, 작업 표시줄에 붙은 위젯은 작업 표시줄 높이만큼만 보이게 자른다.
 */
function applyWindowShape(win: BrowserWindow) {
  if (process.platform !== 'win32' || win.isDestroyed()) return
  const kind = win === widgetWindow && accountStore.getConfig().placementMode === 'docked' ? 'dock' : win.isMaximized() ? 'square' : 'round'
  const [width, height] = win.getSize()
  const key = kind === 'dock' ? `dock:${width}:${height}` : kind
  if (shapeKeys.get(win) === key) return
  // setShape는 그 자리에서 resize 이벤트를 다시 일으키므로 먼저 기록해 재귀 호출을 막는다.
  shapeKeys.set(win, key)
  win.setShape(kind === 'dock' ? [{ x: 0, y: 0, width, height: getTaskbarInfo(screen.getDisplayMatching(win.getBounds())).taskbarHeight }] : [])
  TaskbarDocker.setCornerPreference(win, kind === 'round' ? 'round' : 'none')
}

const currentSurfaceKind = () => surfaceKind(accountStore.getConfig(), acrylicSupported)

/** 테마·창 모양·아크릴을 다시 맞춘다. 배경 종류(흐림 가능/흐림 없는 투명)가 바뀌었으면 창을 다시 만든다. */
function applySurface() {
  nativeTheme.themeSource = appearanceOf(accountStore.getConfig())
  const kind = currentSurfaceKind()
  if (openWindows().some(w => w.kind !== kind)) { scheduleSurfaceRebuild(); return }
  for (const win of openWindows()) {
    shapeKeys.delete(win)
    applyWindowShape(win)
    win.keepBackdrop()
  }
}

// 슬라이더를 끄는 동안 창이 여러 번 바뀌지 않게, 조작이 멈춘 뒤 한 번만 다시 만든다.
let surfaceRebuildTimer: NodeJS.Timeout | undefined
function scheduleSurfaceRebuild() {
  clearTimeout(surfaceRebuildTimer)
  surfaceRebuildTimer = setTimeout(rebuildSurfaces, 450)
}
function rebuildSurfaces() {
  if (interacting) { scheduleSurfaceRebuild(); return }
  const kind = currentSurfaceKind()
  const stale = (win: SurfaceWindow | null): win is SurfaceWindow => !!win && !win.isDestroyed() && win.kind !== kind
  if (stale(widgetWindow)) {
    const old = widgetWindow
    if (accountStore.getConfig().placementMode === 'floating') accountStore.patchConfig({ windowBounds: old.getBounds() })
    TaskbarDocker.stopDockWatcher()
    TaskbarDocker.stopStayTop()
    widgetWindow = null
    old.destroy()
    createWidgetWindow()
    startFullscreenWatch()
  }
  if (stale(popupWindow)) {
    hidePopup(true)
    const old = popupWindow
    popupWindow = null
    old.destroy()
    if (accountStore.getConfig().placementMode === 'docked') createPopupWindow()
  }
  if (stale(aboutWindow)) { const old = aboutWindow, b = old.getBounds(); aboutWindow = null; old.destroy(); openAboutWindow(b) }
  if (stale(statsWindow)) { const old = statsWindow, b = old.getNormalBounds(); statsWindow = null; old.destroy(); openStatsWindow(undefined, b) }
  if (stale(settingsWindow)) {
    const old = settingsWindow, b = old.getNormalBounds()
    settingsWindow = null
    // 보던 탭을 그대로 연다(배경을 바꾸려고 디자인 탭이 아닌 곳에서 바꿨을 수 있다).
    void old.webContents.executeJavaScript(`document.querySelector('[role=tab][aria-selected=true]')?.dataset.tab||''`).catch(() => '').then((tab: string) => {
      old.destroy()
      openSettingsWindow((SETTINGS_TABS as readonly string[]).includes(tab) ? tab as SettingsTab : 'design', b)
    })
  }
}

function applyWindowTopmost(config: WidgetConfig) {
  syncDialogTopmost()
  if (!widgetWindow || widgetWindow.isDestroyed()) return

  if (config.placementMode === 'floating') {
    // 플로팅 모드는 Electron의 네이티브 alwaysOnTop 제어
    const isAlwaysTop = config.alwaysOnTop !== false
    if (isAlwaysTop) {
      widgetWindow.setAlwaysOnTop(true, 'floating')
      TaskbarDocker.startStayTop(widgetWindow, config)
    } else {
      widgetWindow.setAlwaysOnTop(false)
      TaskbarDocker.stopStayTop()
    }
  } else {
    // [중요 원칙]: 작업표시줄 child HWND 도킹 모드에서는 setAlwaysOnTop 및 staytop을 일절 사용하지 않음
    TaskbarDocker.stopStayTop()
    widgetWindow.setAlwaysOnTop(false)
  }
}

/**
 * 핀(항상 위)을 켠 창은 '항상 위' 층에 있어서, 보통 창인 설정·정보·통계 창은 겹치면 늘 그 뒤로 숨는다.
 * 핀이 켜져 있으면 이 창들도 같은 층(floating)에 올려, 나중에 띄우거나 누른 창이 위에 오게 한다.
 */
function syncDialogTopmost() {
  const c = accountStore.getConfig(), pinned = c.placementMode === 'floating' && c.alwaysOnTop !== false
  // 위젯은 항상 위에 떠 있으므로, 위젯이 보이는 동안 정보 창도 항상 위로 올려야 위젯에 가리지 않는다.
  const overPopup = !!popupWindow && !popupWindow.isDestroyed() && popupWindow.isVisible()
  for (const w of [settingsWindow, aboutWindow, statsWindow]) {
    if (!w || w.isDestroyed()) continue
    const top = pinned || (w === aboutWindow && overPopup)
    w.setAlwaysOnTop(top, 'floating')
    if (top && w.isFocused()) w.moveTop()
  }
}

// 레이아웃(dock/undock/setBounds)은 동시 실행 시 서로의 HWND 상태를 덮어쓰므로 직렬 큐로 실행
let layoutQueue: Promise<void> = Promise.resolve()
/** 방금 사용자가 작업 표시줄에 붙이라고 했는지. 이때 실패하면 곧바로 창으로 돌려놓는다. */
let dockRequested = false
let dockRepairTimes: number[] = []
let dockRetryTimer: ReturnType<typeof setTimeout> | undefined
let dockRetryCount = 0

function updateWidgetBounds(): Promise<void> {
  layoutQueue = layoutQueue
    .then(layoutWidget)
    .catch((err) => console.error('[Main] Widget layout failed:', err))
  return layoutQueue
}

async function layoutWidget() {
  if (!widgetWindow || widgetWindow.isDestroyed()) return
  const config = accountStore.getConfig()
  const isFloating = config.placementMode === 'floating'

  if (isFloating) {
    clearTimeout(dockRetryTimer)
    TaskbarDocker.stopDockWatcher()
    widgetWindow.setMinimumSize(MIN_WINDOW_SIZE.width, MIN_WINDOW_SIZE.height)
    widgetWindow.setResizable(false)
    const bounds = floatingBounds(config)
    currentWidgetWidth = bounds.width
    currentWidgetHeight = bounds.height
    widgetWindow.setBounds(bounds)
    return
  }

  // 숨겨 둔 동안에는 붙이지 않는다(보조 프로그램이 붙이면서 창을 다시 보이게 한다). 다시 보일 때 붙인다.
  if (widgetHidden) return
  const win = widgetWindow
  widgetWindow.setMinimumSize(1, 1)
  widgetWindow.setResizable(false)

  // Chromium viewport와 HWND 크기를 실제 위젯 크기로 동기화
  widgetWindow.setContentSize(currentWidgetWidth, currentWidgetHeight, false)

  // 네이티브 작업표시줄 도킹 실행 (실제 위젯 높이 currentWidgetHeight 전달)
  const res = await TaskbarDocker.dockWindow(widgetWindow, config, currentWidgetWidth, currentWidgetHeight)
  if (win.isDestroyed() || widgetWindow !== win) return
  if (res.success) {
    dockRetryCount = 0
    clearTimeout(dockRetryTimer)
    if (widgetHidden) { win.hide(); return } // 붙이는 사이에 숨겼다
    TaskbarDocker.startDockWatcher(
      widgetWindow,
      () => handleDockedWidgetClick(),
      () => {
        // 탐색기가 다시 시작되면 다시 붙인다. 붙여도 바로 또 풀리는 상태(작업표시줄 자식이 되지 못함)면 끝없이 반복되므로 5초에 3번까지만.
        const now = Date.now()
        dockRepairTimes = dockRepairTimes.filter(t => now - t < 5000).concat(now)
        if (dockRepairTimes.length > 3) {
          // 붙이자마자 풀리기를 반복하면 잠시 쉬었다가 한 번 더 붙인다(클릭·끌기가 죽은 채로 남지 않게).
          console.warn('[Main] Dock keeps getting lost; retrying in 30s')
          TaskbarDocker.stopDockWatcher()
          clearTimeout(dockRetryTimer)
          dockRetryTimer = setTimeout(() => { dockRepairTimes = []; void updateWidgetBounds() }, 30000)
          return
        }
        console.log('[Main] Explorer restart or dock lost detected, re-docking widget...')
        void updateWidgetBounds()
      },
      () => { void beginWindowInteraction('move') },
      setTaskbarLight
    )
  } else if (!dockRequested && !res.unavailable) {
    // 로그인 직후나 탐색기가 다시 시작될 때는 작업 표시줄이 아직 없을 수 있다. '작업 표시줄에 붙이기' 설정은 그대로 두고
    // 처음 1분은 3초마다, 그 뒤로는 30초마다 다시 붙여 본다(예약은 하나만).
    dockRetryCount++
    clearTimeout(dockRetryTimer)
    dockRetryTimer = setTimeout(() => void updateWidgetBounds(), dockRetryCount <= 20 ? 3000 : 30000)
  } else {
    dockRetryCount = 0
    console.warn('[Window] Dock unavailable, restoring floating window:', res.error)
    await TaskbarDocker.undockWindow(widgetWindow)
    accountStore.patchConfig({ placementMode: 'floating' })
    widgetWindow.setMinimumSize(MIN_WINDOW_SIZE.width, MIN_WINDOW_SIZE.height)
    widgetWindow.setResizable(false)
    widgetWindow.setBounds(floatingBounds(accountStore.getConfig()))
    applyWindowTopmost(accountStore.getConfig())
    broadcastState()
  }
}

function createWidgetWindow() {
  const config = accountStore.getConfig()
  const isFloating = config.placementMode === 'floating'
  const initialBounds = isFloating ? floatingBounds(config) : { ...calculateWidgetPosition(config, currentWidgetWidth, currentWidgetHeight), width: currentWidgetWidth, height: currentWidgetHeight }
  const { x, y } = initialBounds
  currentWidgetWidth = initialBounds.width
  currentWidgetHeight = initialBounds.height

  console.log(`[Widget] Creating widget window at (${x}, ${y}) size ${currentWidgetWidth}x${currentWidgetHeight} mode=${config.placementMode || 'docked'}`)

  const win = widgetWindow = new SurfaceWindow({
    x,
    y,
    width: currentWidgetWidth,
    height: currentWidgetHeight,
    alwaysOnTop: isFloating && (config.alwaysOnTop !== false),
    skipTaskbar: true,
    minimizable: false, // 사용자가 숨길 때만 사라지게: Windows의 '모든 창 최소화'에서 빠진다
    resizable: false, // 투명 HWND의 기본 리사이즈 충돌을 피하고 8방향 사용자 핸들로 조절한다.
    hasShadow: false,
    focusable: true, // 마우스 클릭 이벤트가 정상적으로 DOM에 전달되도록 true 유지
    show: false,
    title: tr('AI 사용량'),
    webPreferences: {
      preload: getPreloadPath(),
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false
    }
  }, currentSurfaceKind())
  keepZoom(win)

  if (isFloating && config.alwaysOnTop !== false) {
    widgetWindow.setAlwaysOnTop(true, 'floating')
  }
  widgetWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  // 작업 표시줄 단추가 없어 최소화되면 되살릴 곳이 없다. 숨기기는 hide()로만 하므로 최소화는 곧바로 되돌린다(포커스는 가져오지 않음).
  win.on('minimize', () => setImmediate(() => {
    if (win.isDestroyed() || !win.isMinimized()) return
    win.showInactive()
    if (win.isMinimized()) win.restore()
  }))

  widgetWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
    console.error('[WidgetWindow] Load failed:', code, desc, url)
  })

  widgetWindow.webContents.on('console-message', (_e, _level, msg) => {
    console.log('[WidgetWindow Console]:', msg)
  })

  win.once('ready-to-show', async () => {
    if (!widgetHidden) win.showInactive()
    await updateWidgetBounds()
    if (win.isDestroyed()) return
    applyWindowTopmost(accountStore.getConfig())
    applySurface()
    applyClickThrough()
    // 첫 드래그·첫 설명에서 창 생성·로드로 끊기지 않도록 유휴 시간에 미리 만든다.
    setTimeout(() => { if (dockSupported && !interacting) showDockPreview(false, undefined, true); void tips.prepare() }, 1500)
  })
  loadView(win, 'widget')

  // Alt+F4 등으로 닫으면 끝내지 않고 숨긴다(트레이에 남아 있고, 창이 사라지면 되살릴 곳이 없다).
  win.on('close', event => { if (!quitting) { event.preventDefault(); hideWidget('user') } })
  win.on('closed', () => {
    if (widgetWindow !== win) return
    widgetWindow = null
    // 탐색기가 죽으면 작업 표시줄에 붙어 있던 창도 함께 없어진다. 앱을 끝내는 중이 아니면 다시 만든다.
    if (!quitting) setTimeout(() => { if (!quitting && !widgetWindow) { createWidgetWindow(); startFullscreenWatch() } }, 1000)
  })
  win.on('session-end', flushAll) // Windows가 꺼질 때는 before-quit이 오지 않는다
  win.on('resized', saveFloatingBounds)
  win.on('moved', saveFloatingBounds)
  win.on('resize', () => applyWindowShape(win))
}
/** 미뤄 둔 저장(설정·사용 기록·알림 기록)을 바로 한다. */
function flushAll() {
  accountStore?.flush()
  history?.flush()
  notifier?.flush()
}

function floatingBounds(config: WidgetConfig) {
  const saved = config.windowBounds
  const area = saved ? screen.getDisplayMatching(saved).workArea : screen.getPrimaryDisplay().workArea
  return fitWindow(saved || { x: area.x + (area.width - DEFAULT_WINDOW_SIZE.width) / 2,
    y: area.y + Math.max(32, (area.height - DEFAULT_WINDOW_SIZE.height) / 2), ...DEFAULT_WINDOW_SIZE }, area)
}

let boundsSaveTimer: NodeJS.Timeout | undefined
let pointerProcess: { stop(): void } | null = null
let interacting = false
let endInteraction: ((p?: {x:number;y:number}) => Promise<void>) | null = null
let dockGhost: BrowserWindow | null = null
let dockPreviewVisible = false

function saveFloatingBounds() {
  clearTimeout(boundsSaveTimer)
  boundsSaveTimer = setTimeout(() => {
    if (!interacting && widgetWindow && !widgetWindow.isDestroyed() && accountStore.getConfig().placementMode === 'floating') {
      accountStore.patchConfig({ windowBounds: widgetWindow.getBounds() })
      rememberLayout()
    }
  }, 180)
}

/** 작업 표시줄에 붙었을 때의 너비(카드 수에 따라). */
const dockWidth = () => Math.max(80, 24 + 136 * cardMetrics(true).count)
/** 작업 표시줄에 붙어 있으면 카드 수에 맞게 자리를 다시 잡는다. */
function relayoutDock() { if (accountStore.getConfig().placementMode === 'docked') void updateWidgetBounds() }

// 모니터마다 작업표시줄에서 쓸 수 있는 오른쪽 끝(알림 영역·시계 왼쪽, DIP). 실제로 붙을 때 보조 프로그램이 그 왼쪽에서 멈추므로
// 미리보기도 같은 자리에서 멈춰야 놓은 뒤 위치가 튀지 않는다. 끌기를 시작할 때마다 새로 읽는다(트레이 아이콘 수가 바뀔 수 있음).
const usableRightByDisplay = new Map<number, number>()
function refreshUsableRight() {
  for (const d of screen.getAllDisplays()) void TaskbarDocker.usableRight(d).then(x => { if (x !== null) usableRightByDisplay.set(d.id, x); else usableRightByDisplay.delete(d.id) }).catch(() => {})
}
function dockRight(display: Electron.Display) {
  const edge = display.bounds.x + display.bounds.width, tray = usableRightByDisplay.get(display.id)
  return tray !== undefined && tray > display.bounds.x && tray <= edge ? tray : edge
}

/** 마우스를 놓으면 위젯이 들어갈 작업표시줄 자리. 미리보기와 실제 도킹이 같은 계산을 쓴다. */
function dockSlot(p: {x:number;y:number}, width = dockWidth()) {
  const display = screen.getDisplayNearestPoint(p)
  const height = getTaskbarInfo(display).taskbarHeight
  const right = dockRight(display)
  const w = Math.min(width, right - display.bounds.x)
  const x = Math.max(display.bounds.x, Math.min(p.x - 100, right - w))
  return { display, rect: { x: Math.round(x), y: display.bounds.y + display.bounds.height - height, width: w, height } }
}

// 도킹 미리보기: 커서 옆 안내 상자 대신 작업표시줄의 실제 들어갈 자리에 위젯 모양을 강조색 윤곽과 함께 보여 준다.
// 드래그 중 매 좌표마다 호출되므로 상태가 그대로면 창 배치를 건너뛴다.
function showDockPreview(visible: boolean, point?: {x:number;y:number}, preload = false, ghostWidth = dockWidth()) {
  if (!visible && !preload) { if (dockPreviewVisible) dockGhost?.hide(); dockPreviewVisible = false; return }
  const cursor = point || screen.getCursorScreenPoint()
  const { rect } = dockSlot(cursor, ghostWidth)
  if (!dockGhost || dockGhost.isDestroyed()) {
    dockGhost = new BrowserWindow({ width: rect.width, height: rect.height, frame: false, transparent: true, show: false, focusable: false, skipTaskbar: true,
      alwaysOnTop: true, hasShadow: false, title: tr('도킹 미리보기'), webPreferences: { preload: getPreloadPath(), nodeIntegration: false, contextIsolation: true } })
    dockGhost.on('page-title-updated', event => event.preventDefault())
    dockGhost.setIgnoreMouseEvents(true)
    dockGhost.setAlwaysOnTop(true, 'screen-saver', 9000)
    dockGhost.webContents.once('did-finish-load', () => {
      dockGhost?.webContents.send(IPC_CHANNELS.STATE_CHANGED, getAppState())
      if (dockPreviewVisible) { dockGhost?.showInactive(); replayDockPreviewEnter() }
    })
    loadView(dockGhost, 'dock-preview', { dockHeight: String(rect.height) })
  }
  dockGhost.setBounds(rect)
  if (visible && !dockPreviewVisible) {
    // 미리보기는 위젯의 실제 도킹 모습을 그리므로 지금 상태(서비스 목록)를 넘겨준다.
    if (!dockGhost.webContents.isLoading()) dockGhost.webContents.send(IPC_CHANNELS.STATE_CHANGED, getAppState())
    dockGhost.showInactive(); replayDockPreviewEnter()
  } else if (!visible) dockGhost.hide()
  // 커서가 작업표시줄 위에 있으면 작업표시줄이 자기 창을 맨 위로 올려 미리보기를 가린다. 갱신할 때마다 다시 맨 위로 올린다.
  if (visible) dockGhost.moveTop()
  dockPreviewVisible = visible
}
/** 미리보기가 새로 나타날 때마다 등장 애니메이션을 처음부터 다시 재생한다. */
function replayDockPreviewEnter() {
  void dockGhost?.webContents.executeJavaScript("document.body.classList.remove('dock-enter');void document.body.offsetWidth;document.body.classList.add('dock-enter')").catch(() => {})
}

/** 놓았을 때 창이 미리보기 자리로 줄어들며 들어가는 애니메이션(약 0.18초). 아크릴을 깨지 않도록 투명도는 보조 프로그램으로 조절한다. */
async function animateIntoSlot(win: SurfaceWindow, to: Electron.Rectangle, ms = 180) {
  const from = win.getBounds(), t0 = Date.now()
  // 투명 창(흐림 없는 반투명)은 Electron 투명도를, 아크릴 창은 보조 프로그램을 쓴다(setOpacity는 아크릴을 지운다).
  const alpha = (a: number) => { if (win.kind === 'backdrop') void TaskbarDocker.setAlpha(win, a); else win.setOpacity(a / 255) }
  win.setMinimumSize(1, 1)
  const ease = (t: number) => 1 - Math.pow(1 - t, 3)
  for (;;) {
    const t = Math.min(1, (Date.now() - t0) / ms), k = ease(t)
    if (win.isDestroyed()) return
    win.setBounds({ x: Math.round(from.x + (to.x - from.x) * k), y: Math.round(from.y + (to.y - from.y) * k),
      width: Math.max(1, Math.round(from.width + (to.width - from.width) * k)), height: Math.max(1, Math.round(from.height + (to.height - from.height) * k)) })
    alpha(Math.round(255 - 150 * k))
    if (t >= 1) break
    await new Promise(r => setTimeout(r, 12))
  }
}

/** floatBounds: 도킹할 때 기억해 둘 자유 창 위치·크기(빨려드는 애니메이션으로 창이 줄어든 상태가 저장되지 않도록). */
async function setPlacement(mode: 'floating' | 'docked', floatBounds?: Electron.Rectangle) {
  const win = widgetWindow
  if (!win || win.isDestroyed() || (mode === 'docked' && !dockSupported) || accountStore.getConfig().placementMode === mode) return
  // 숨겨 둔 채로 바꾸면 결과가 보이게 다시 띄운다.
  if (widgetHidden) { widgetHidden = null; win.showInactive() }
  if (mode === 'floating') {
    clearTimeout(dockRetryTimer)
    TaskbarDocker.stopDockWatcher()
    const detached = await TaskbarDocker.undockWindow(win)
    if (!detached) throw new Error(msg('작업표시줄에서 창을 분리하지 못했습니다.'))
    if (win.isDestroyed()) return
    // 작업표시줄 자식에서 떼어 내면 Chromium이 마우스 입력을 더 받지 못하는 경우가 있다(실측: 위로 끌어 창으로 바꾼 뒤 제목줄·카드가 반응 없음).
    // 창을 한 번 숨겼다 다시 보이면 입력 경로가 되살아난다.
    win.hide()
    win.showInactive()
    accountStore.patchConfig({ placementMode: mode })
  } else {
    clearTimeout(boundsSaveTimer)
    const windowBounds = floatBounds || win.getBounds()
    TaskbarDocker.stopStayTop()
    win.setAlwaysOnTop(false)
    currentWidgetWidth = dockWidth()
    currentWidgetHeight = Math.min(44, getTaskbarInfo(screen.getDisplayMatching(win.getBounds())).taskbarHeight)
    accountStore.patchConfig({ placementMode: mode, windowBounds })
    dockRequested = true
  }
  applyZoom() // 작업 표시줄에 붙으면 1배, 창이 되면 스케일대로
  try { await updateWidgetBounds() } finally { dockRequested = false }
  applyWindowTopmost(accountStore.getConfig())
  applySurface()
  applyClickThrough()
  updateTrayMenu()
  hidePopup(true)
  // 상세 팝업은 작업 표시줄에서 쓰는 창이라 붙인 뒤에 미리 만들어 둔다.
  if (accountStore.getConfig().placementMode === 'docked' && !popupWindow) createPopupWindow()
  broadcastState()
}

// 자유 창 제스처는 렌더러가 보내는 좌표(프레임마다 한 번)와 보조 프로그램의 실제 커서 좌표를 함께 쓴다.
// 버튼 놓음도 둘 다 감시해 먼저 오는 쪽으로 끝낸다. 렌더러만 믿으면 포인터 잡기가 풀리거나 커서가 작업표시줄 위로 갈 때
// 이동·놓음 신호가 끊겨, 미리보기가 안 뜨거나 놓아도 도킹되지 않는 일이 있었다.
let interactionMove: ((p: {x:number;y:number}) => void) | null = null
/** 팝업을 끄는 중에 팝업이 닫히면 처음 크기·배율로 되돌리고 끝낸다. */
let cancelPopupInteraction: (() => void) | null = null
const GESTURES = /^(move|resize-(n|s|e|w|ne|nw|se|sw)|scale-(ne|nw|se|sw))$/
/** 렌더러가 보낸 시작 좌표. 이상하면 지금 커서 자리. */
const gestureOrigin = (p?: { x: number; y: number }) => p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: Math.round(p.x), y: Math.round(p.y) } : screen.getCursorScreenPoint()
/** 크기·스케일 끌기(위젯·팝업 공용). apply에 처음 자리에서 움직인 거리를 주면 창을 그만큼 바꾼다. scale은 지금 배율(%). */
function sizeGesture(win: BrowserWindow, kind: string, start: Electron.Rectangle, minHeight: (width: number) => number) {
  const startScale = Math.round(uiZoom() * 100), edge = kind.slice(kind.indexOf('-') + 1), scaling = kind.startsWith('scale-')
  const g = { startScale, scale: startScale, scaling, apply(dx: number, dy: number) {
    if (!scaling) { win.setBounds(resizeGesture(start, edge, dx, dy, minHeight)); return }
    // 창을 비율 그대로 키우고 줄이며, 같은 비율로 화면 배율을 바꾼다(놓으면 스케일로 저장).
    const next = scaleGesture(start, edge as ScaleCorner, dx, dy, startScale)
    win.setBounds(next.bounds)
    if (next.scale !== g.scale) { g.scale = next.scale; win.webContents.setZoomFactor(next.scale / 100) }
  } }
  return g
}
/** 작업표시줄 안 끌기에서 창으로 바뀌는 높이: 작업표시줄 위쪽 경계에서 이만큼 올라가면 창이 된다. */
const SLIDE_ESCAPE_PX = 40

/** 크기는 그대로 두고 옮긴다. 배율이 100%가 아닌 화면에서 setPosition은 부를 때마다 반올림 오차로 창을 1px씩 키워
 *  끄는 동안 창이 계속 커졌다(Electron, 실측 125%: 150번 옮기면 248×336 → 443×473). */
function moveKeepingSize(win: BrowserWindow, x: number, y: number, size: { width: number; height: number }) {
  win.setBounds({ x: Math.round(x), y: Math.round(y), width: size.width, height: size.height })
}

/** 끄는 동안 옮긴다. 설정이 켜져 있으면 마우스가 있는 모니터의 작업 영역 가장자리에 자석처럼 붙인다(snapToEdges).
 *  끄는 매 순간 계산하므로 붙고 떨어질 때 따로 움직이는 애니메이션 없이 손을 따라간다. displays는 끌기를 시작할 때 한 번 읽는다. */
function dragMove(win: BrowserWindow, x: number, y: number, size: { width: number; height: number }, pointer: { x: number; y: number }, displays: Electron.Display[]) {
  if (accountStore.getConfig().snapEdges !== false && displays.length) {
    const display = screen.getDisplayNearestPoint(pointer)
    const snapped = snapToEdges({ x: Math.round(x), y: Math.round(y), width: size.width, height: size.height }, display.workArea, display.bounds,
      displays.filter(d => d.id !== display.id).map(d => d.bounds))
    x = snapped.x; y = snapped.y
  }
  moveKeepingSize(win, x, y, size)
}

async function beginWindowInteraction(kind: string, pointerOrigin?: {x:number;y:number}, rendererDriven = false) {
  if (interacting || !widgetWindow || widgetWindow.isDestroyed() || !GESTURES.test(kind)) return
  const startedDocked = accountStore.getConfig().placementMode === 'docked'
  // 스케일 끌기는 자유 창에서만(작업 표시줄에 붙은 위젯은 작업 표시줄 높이를 따라야 한다).
  if (startedDocked && kind.startsWith('scale-')) return
  interacting = true
  const win = widgetWindow
  let leftDockArea = !startedDocked
  refreshUsableRight()
  hidePopup(true)
  tips.hide()
  // UIA 클라이언트(접근성 도구 등)가 켜진 PC에서는 활성 창의 접근성 트리를 주기적으로 읽어 UI 스레드가 50~70ms씩 멈춘다.
  // 끌기 위한 클릭으로 위젯이 활성화되면 그 멈춤이 이동 끊김으로 보이므로 제스처 동안 활성 상태를 내려놓는다.
  if (win.isFocused()) win.blur()
  let origin = gestureOrigin(pointerOrigin)
  try {
    const ghostWidth = dockWidth()
    let start = win.getBounds()
    const sizing = kind === 'move' ? null : sizeGesture(win, kind, start, cardMetrics().minHeight)
    let last = origin
    let moved = false
    const displays = screen.getAllDisplays()

    // 작업표시줄 안 끌기: 도킹된 채로 좌우로만 움직이다가 위로 벗어나면 창으로 바뀐다.
    let mode: 'slide' | 'float' | 'converting' = startedDocked ? 'slide' : 'float'
    let slide: { grabDx: number; display: Electron.Display; top: number; width: number; offset: number } | null = null
    let slideBusy = false, slidePending: number | null = null
    if (startedDocked) {
      const r = await TaskbarDocker.getWidgetScreenRect(win)
      const display = screen.getDisplayNearestPoint(origin)
      const rect = r || { x: origin.x - 100, y: 0, width: currentWidgetWidth, height: 0 }
      slide = { grabDx: origin.x - rect.x, display, top: display.bounds.y + display.bounds.height - getTaskbarInfo(display).taskbarHeight, width: rect.width, offset: rect.x - display.bounds.x }
    } else if (kind === 'move' && dockSupported) showDockPreview(false, origin, true, ghostWidth)

    const slideTo = (offset: number) => {
      // 도킹은 수 ms~수십 ms 걸리므로 하나씩, 마지막 위치만 따라간다.
      slidePending = offset
      if (slideBusy) return
      slideBusy = true
      void (async () => {
        while (slidePending !== null && mode === 'slide') {
          const next = slidePending; slidePending = null
          await TaskbarDocker.slideDocked(win, next).catch(() => false)
        }
        slideBusy = false
      })()
    }
    const toFloat = async (p: {x:number;y:number}) => {
      mode = 'converting'
      while (slideBusy) await new Promise(r => setTimeout(r, 5))
      try { await setPlacement('floating') }
      catch (err) {
        // 떼어 내지 못하면 작업표시줄에 붙은 채로 남는다. 끌기는 계속 작업표시줄 안에서 하고, 멈춘 클릭·끌기 감시는 다시 붙여 되살린다.
        mode = 'slide'
        void updateWidgetBounds()
        throw err
      }
      const restored = win.getBounds()
      win.setBounds({ ...restored, x: Math.round(p.x - Math.min(restored.width / 2, 160)), y: Math.round(p.y - 24) })
      start = win.getBounds()
      origin = p
      leftDockArea = true
      mode = 'float'
    }

    const update = (p: { x: number; y: number }) => {
      if (win.isDestroyed()) return
      if (p.x === last.x && p.y === last.y && moved) return
      last = p
      const dx = p.x - origin.x, dy = p.y - origin.y
      moved ||= Math.abs(dx) + Math.abs(dy) > 5
      if (sizing) { sizing.apply(dx, dy); return }
      if (mode === 'converting') return
      if (mode === 'slide' && slide) {
        if (p.y < slide.top - SLIDE_ESCAPE_PX) { void toFloat(p).catch(err => console.error('[Window] Undock during drag failed:', err)); return }
        const maxOffset = Math.max(0, dockRight(slide.display) - slide.display.bounds.x - slide.width)
        slide.offset = Math.round(Math.max(0, Math.min(maxOffset, p.x - slide.grabDx - slide.display.bounds.x)))
        slideTo(slide.offset)
        return
      }
      dragMove(win, start.x + dx, start.y + dy, start, p, displays)
      const display = screen.getDisplayNearestPoint(p)
      const target = dockSupported && isDockTarget(p, display.bounds, display.workArea)
      if (!target) leftDockArea = true
      showDockPreview(leftDockArea && target, p, false, ghostWidth)
    }
    const finish = async (p?: { x: number; y: number }) => {
      if (!interacting) return
      if (p && mode !== 'converting') update(p)
      interacting = false
      endInteraction = null
      interactionMove = null
      pointerProcess?.stop()
      pointerProcess = null
      while (mode === 'converting') await new Promise(r => setTimeout(r, 10))
      if (win.isDestroyed()) return
      if (mode === 'slide' && slide) {
        // 작업표시줄 안에서 놓으면 그 자리를 기억한다.
        while (slideBusy) await new Promise(r => setTimeout(r, 5))
        accountStore.patchConfig({ alignment: 'left', offsetPx: slide.offset, verticalOffsetPx: 0 })
        broadcastState()
        return
      }
      const display = screen.getDisplayNearestPoint(last)
      const willDock = dockSupported && kind === 'move' && moved && leftDockArea && isDockTarget(last, display.bounds, display.workArea)
      if (willDock) {
        const { rect } = dockSlot(last, ghostWidth)
        const safe = fitWindow(win.getBounds(), display.workArea)
        // setPlacement가 저장하는 마지막 자유 창 좌표는 끌기 전처럼 화면 안의 크기·위치로 남긴다.
        accountStore.patchConfig({ windowBounds: safe, alignment: 'left', offsetPx: rect.x - display.bounds.x, verticalOffsetPx: 0 })
        await animateIntoSlot(win, rect)
        // 반투명(layered) 상태로는 작업표시줄 자식이 되지 못하므로 도킹 전에 되돌린다. 그 순간 줄어든 창이 비치지 않게 잠깐 숨긴다
        // (자리는 그대로 두어 도킹할 모니터가 바뀌지 않게 하고, 도킹 명령이 다시 보이게 한다).
        win.hide()
        if (win.kind === 'backdrop') await TaskbarDocker.setAlpha(win, null)
        else win.setOpacity(1)
        await setPlacement('docked', safe)
        // 숨겼던 창을 보조 프로그램이 도킹하며 다시 보이게 했지만 Electron은 여전히 숨김으로 알아 새 프레임을 그리지 않는다
        // (실측: 도킹 모양 대신 줄어든 대시보드가 멈춰 보임). 보임을 알리면 Electron이 자기 좌표로 창을 옮기므로 곧바로 다시 붙인다.
        if (!win.isDestroyed()) { win.showInactive(); await updateWidgetBounds() }
        showDockPreview(false)
      } else {
        showDockPreview(false)
        // 옮기기만 했으면 끄는 동안 반올림으로 1~2px 흔들린 크기를 저장하지 않고 처음 크기로 돌려 둔다.
        const now = win.getBounds()
        const bounds = fitWindow(kind === 'move' ? { ...now, width: start.width, height: start.height } : now, display.workArea)
        win.setBounds(bounds)
        accountStore.patchConfig({ windowBounds: bounds })
        rememberLayout()
        if (sizing?.scaling) commitGestureScale(sizing.scale, sizing.startScale, win)
        // 끄는 동안 내려놓았던 키보드 포커스를 돌려준다(제목줄을 누른 뒤 숫자키·Esc가 다른 창으로 가지 않게).
        if (!win.isDestroyed() && win.isVisible() && !accountStore.getConfig().clickThrough) win.focus()
      }
    }
    endInteraction = finish
    // 렌더러가 좌표를 보내는 자유 창 제스처도 보조 프로그램의 실제 커서 좌표·버튼 놓음을 함께 받는다.
    // 커서가 작업표시줄 위로 들어가면 렌더러는 이동을 더 받지 못해(실측) 도킹 미리보기가 뜨지 않는 일이 있었다.
    if (rendererDriven && !startedDocked) interactionMove = update
    const end = (p?: { x: number; y: number }) => { void finish(p).catch(console.error) }
    // 보조 프로그램이 죽어도 렌더러가 좌표를 보내고 있으면 끌기를 이어 간다. 작업 표시줄에서 시작한 끌기는 놓음을 알 길이 없어 거기서 끝낸다.
    pointerProcess = TaskbarDocker.watchPointer(update, end, () => { if (interactionMove !== update) end() })
  } catch (err) {
    interacting = false
    endInteraction = null
    interactionMove = null
    showDockPreview(false)
    console.error('[Window] Interaction failed:', err)
  }
}

async function positionPopupWindow() {
  if (!popupWindow || popupWindow.isDestroyed()) return
  const config = accountStore.getConfig()

  let widgetX: number
  let widgetY: number
  let widgetW: number

  if (widgetWindow && !widgetWindow.isDestroyed()) {
    if (config.placementMode !== 'floating') {
      // docked 모드에서는 widgetWindow.getBounds()가 taskbar client 상대좌표이므로
      // TaskbarDock.exe getscreenrect로 화면 절대 좌표를 정확히 획득
      const screenRect = await TaskbarDocker.getWidgetScreenRect(widgetWindow)
      if (screenRect) {
        widgetX = screenRect.x
        widgetY = screenRect.y
        widgetW = screenRect.width
      } else {
        const bounds = widgetWindow.getBounds()
        widgetX = bounds.x
        widgetY = bounds.y
        widgetW = bounds.width
      }
    } else {
      const bounds = widgetWindow.getBounds()
      widgetX = bounds.x
      widgetY = bounds.y
      widgetW = bounds.width
    }
  } else {
    const pos = calculateWidgetPosition(config, currentWidgetWidth, currentWidgetHeight)
    widgetX = pos.x
    widgetY = pos.y
    widgetW = currentWidgetWidth
  }

  const saved = config.popupBounds
  if (saved) {
    const area = screen.getDisplayMatching(saved).workArea
    popupPlacing = true
    popupWindow.setBounds(fitWindow({ ...saved, width: Math.min(saved.width, area.width), height: Math.min(saved.height, area.height) }, area))
    popupPlacing = false
    return
  }
  const popupPos = calculatePopupPosition(widgetX, widgetW, Math.round(POPUP_WIDTH * uiZoom()), Math.round(POPUP_HEIGHT * uiZoom()), widgetY)

  popupPlacing = true
  popupWindow.setBounds({
    x: popupPos.x,
    y: popupPos.y,
    width: Math.round(POPUP_WIDTH * uiZoom()),
    height: Math.round(POPUP_HEIGHT * uiZoom())
  })
  popupPlacing = false
}

/** 팝업을 옮기거나 키우면 그 위치·크기를 기억한다(앱이 자리를 잡는 동안의 변경은 빼고). */
let popupPlacing = false
let popupSaveTimer: ReturnType<typeof setTimeout> | undefined
function savePopupBounds(b: Electron.Rectangle) {
  clearTimeout(popupSaveTimer)
  popupSaveTimer = setTimeout(() => accountStore.patchConfig({ popupBounds: { x: b.x, y: b.y, width: b.width, height: b.height } }), 300)
}

/** 팝업 창 옮기기·크기 바꾸기. 위젯 창과 같은 제스처(렌더러가 좌표를 보냄)이고, 작업표시줄 도킹만 없다. */
function beginPopupInteraction(kind: string, pointerOrigin?: {x:number;y:number}) {
  if (interacting || !popupWindow || popupWindow.isDestroyed() || !GESTURES.test(kind)) return
  interacting = true
  const win = popupWindow
  cancelHidePopup()
  tips.hide()
  const origin = gestureOrigin(pointerOrigin), start = win.getBounds(), displays = screen.getAllDisplays()
  const sizing = kind === 'move' ? null : sizeGesture(win, kind, start, cardMetrics().minHeight)
  let last = origin
  const update = (p: { x: number; y: number }) => {
    if (win.isDestroyed()) return
    last = p
    const dx = p.x - origin.x, dy = p.y - origin.y
    if (sizing) sizing.apply(dx, dy)
    else dragMove(win, start.x + dx, start.y + dy, start, p, displays)
  }
  const release = () => { interacting = false; endInteraction = null; interactionMove = null; cancelPopupInteraction = null }
  interactionMove = update
  endInteraction = async (p?: { x: number; y: number }) => {
    if (p) update(p)
    release()
    if (win.isDestroyed()) return
    const now = win.getBounds()
    const bounds = fitWindow(kind === 'move' ? { ...now, width: start.width, height: start.height } : now, screen.getDisplayNearestPoint(last).workArea)
    win.setBounds(bounds)
    savePopupBounds(bounds)
    if (sizing?.scaling) commitGestureScale(sizing.scale, sizing.startScale, win)
  }
  cancelPopupInteraction = () => {
    release()
    if (win.isDestroyed()) return
    win.setBounds(start)
    applyZoom()
  }
}

/** 팝업 화면을 다 읽었는지. 방금 만든 창은 읽고 나서 상태를 보내야 받는다. */
let popupLoaded: Promise<unknown> = Promise.resolve()
function createPopupWindow() {
  const config = accountStore.getConfig()
  const widgetPos = calculateWidgetPosition(config, currentWidgetWidth, currentWidgetHeight)
  const actualWidgetY = (widgetWindow && !widgetWindow.isDestroyed()) ? widgetWindow.getBounds().y : widgetPos.y
  const popupPos = calculatePopupPosition(widgetPos.x, currentWidgetWidth, POPUP_WIDTH, POPUP_HEIGHT, actualWidgetY)

  const win = popupWindow = new SurfaceWindow({
    x: popupPos.x,
    y: popupPos.y,
    width: POPUP_WIDTH,
    height: POPUP_HEIGHT,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false, // 크기는 화면 안 손잡이로 바꾼다(투명 창은 Windows 기본 가장자리 끌기가 안 됨)
    show: false,
    title: tr('AI 사용량 · 상세'),
    webPreferences: {
      preload: getPreloadPath(),
      nodeIntegration: false,
      contextIsolation: true
    }
  }, currentSurfaceKind())
  keepZoom(win)
  popupWindow.on('page-title-updated', event => event.preventDefault())
  popupWindow.on('resize', () => applyWindowShape(win))
  popupWindow.on('moved', () => { if (popupWindow === win && !popupPlacing && win.isVisible()) savePopupBounds(win.getBounds()) })

  popupWindow.setAlwaysOnTop(true, 'screen-saver', 9999)

  popupLoaded = new Promise<void>(resolve => win.webContents.once('did-finish-load', () => resolve()))
  loadView(win, 'popup')

  popupWindow.on('blur', () => {
    if (!isPopupLocked) {
      scheduleHidePopup(600)
    }
  })

  popupWindow.on('closed', () => {
    if (popupWindow === win) popupWindow = null
  })
}

async function showPopup(focus = false, lock = false) {
  cancelHidePopup()
  if (lock) {
    isPopupLocked = true
  }

  if (!popupWindow || popupWindow.isDestroyed()) {
    createPopupWindow()
  }
  if (!popupWindow) return
  const isAlreadyVisible = popupWindow.isVisible()

  if (!isAlreadyVisible) {
    await Promise.race([popupLoaded, new Promise(r => setTimeout(r, 3000))])
    if (!popupWindow || popupWindow.isDestroyed()) return
    // 팝업이 닫혀 있다가 새로 열릴 때만 위젯의 현재 위치를 기준으로 좌표를 결정하여 띄움 (뜬 후에는 자리 고정)
    await positionPopupWindow()

    // 숨긴 창을 다시 show하면 숨기기 직전의 마지막 프레임(완전히 열린 팝업)이 잠깐 보인 뒤
    // 등장 애니메이션이 처음부터 재생되어 두 번 열리는 것처럼 보임. 투명하게 띄워두고
    // 렌더러가 애니메이션 첫 프레임을 그렸다고 알려오면(POPUP_READY) 불투명으로 전환한다.
    // 아크릴 창은 setOpacity를 쓰면 layered 창으로 남아 흐림이 사라지므로 보조 프로그램으로 가렸다가 되돌린다.
    const win = popupWindow
    if (win.kind !== 'backdrop' || !await TaskbarDocker.setFaded(win, true)) win.setOpacity(0)
    if (popupWindow !== win || win.isDestroyed()) return
    if (popupRevealTimer) clearTimeout(popupRevealTimer)
    popupRevealTimer = setTimeout(revealPopup, 300) // 렌더러 응답이 없어도 팝업이 안 보이는 일은 없도록

    if (focus) {
      popupWindow.show()
      popupWindow.moveTop() // 다른 '항상 위' 창보다도 앞으로
      popupWindow.focus()
    } else {
      popupWindow.showInactive()
    }
    popupWindow.webContents.send(IPC_CHANNELS.POPUP_OPENED, getAppState())
  } else if (focus) {
    popupWindow.moveTop()
    popupWindow.focus()
  }
}

function revealPopup() {
  if (popupRevealTimer) {
    clearTimeout(popupRevealTimer)
    popupRevealTimer = null
  }
  if (popupWindow && !popupWindow.isDestroyed()) {
    if (popupWindow.getOpacity() < 1) popupWindow.setOpacity(1)
    if (popupWindow.kind === 'backdrop') { const win = popupWindow; void TaskbarDocker.setFaded(win, false).then(() => win.keepBackdrop()) }
  }
}

function scheduleHidePopup(delayMs = 400) {
  if (isPopupLocked) {
    return
  }
  cancelHidePopup()
  popupHideTimer = setTimeout(() => {
    if (!isPopupLocked) {
      hidePopup(true)
    }
    popupHideTimer = null
  }, delayMs)
}

function cancelHidePopup() {
  if (popupHideTimer) {
    clearTimeout(popupHideTimer)
    popupHideTimer = null
  }
}

function hidePopup(force = false) {
  if (!force && isPopupLocked) {
    return
  }
  isPopupLocked = false
  cancelHidePopup()
  cancelPopupInteraction?.()
  if (popupWindow && !popupWindow.isDestroyed() && popupWindow.isVisible()) {
    // 카드 위에 마우스를 둔 채 닫으면(Esc·닫기) 렌더러가 마우스가 떠난 것을 알 수 없어 설명 창이 남는다.
    tips.hide()
    popupWindow.hide()
    syncDialogTopmost() // 위젯 때문에 올려 둔 정보 창을 원래대로
  }
}

// 도킹 모드 위젯 클릭: 네이티브 워처가 물리 클릭마다 CLICK 한 줄을 보낸다.
// 한 번 누르면 상세 팝업, 두 번 누르면 도킹을 유지한 채 그 카드의 집중 모드를 켜고 끈다.
// 두 번째 클릭을 기다리는 동안(400ms) 팝업을 미룬다.
function handleDockedWidgetClick() {
  const now = Date.now(), point = screen.getCursorScreenPoint()
  if (lastDockedWidgetClickAt > 0 && now - lastDockedWidgetClickAt <= DOUBLE_CLICK_WINDOW_MS) {
    lastDockedWidgetClickAt = 0
    clearTimeout(dockClickTimer)
    void toggleDockedFocus(point)
    return
  }
  lastDockedWidgetClickAt = now
  clearTimeout(dockClickTimer)
  dockClickTimer = setTimeout(() => { lastDockedWidgetClickAt = 0; void togglePopup() }, DOUBLE_CLICK_WINDOW_MS)
}

/** 도킹 화면에서 두 번 누른 자리의 카드로 집중 모드를 켠다. 이미 켜져 있으면 끈다(카드가 한 장뿐이므로). */
async function toggleDockedFocus(point: Electron.Point) {
  if (focusId) { setFocus(null); return }
  if (!widgetWindow || widgetWindow.isDestroyed()) return
  const b = widgetWindow.getBounds()
  const x = Math.round(point.x - b.x), y = Math.round(point.y - b.y)
  try {
    const id = await widgetWindow.webContents.executeJavaScript(`(() => { const el = document.elementFromPoint(${x}, ${y}); return el?.closest('[data-account-id]')?.dataset.accountId || null })()`)
    if (typeof id === 'string' && id) setFocus(id)
  } catch (err) { console.warn('[Main] 도킹 집중 모드 대상 확인 실패', err) } // i18n-ok
}

async function togglePopup() {
  cancelHidePopup()
  if (popupWindow && popupWindow.isVisible()) {
    hidePopup(true)
  } else {
    await showPopup(true, true) // 클릭으로 열 때는 닫기 버튼 누를 때까지 락 유지
  }
}

function getTrayIconImage(): Electron.NativeImage {
  const candidates = [
    path.join(__dirname, '../public/tray-icon.ico'),
    path.join(__dirname, '../public/tray-icon.png'),
    path.join(app.getAppPath(), 'public/tray-icon.ico'),
    path.join(app.getAppPath(), 'public/tray-icon.png'),
    path.join(process.resourcesPath, 'public/tray-icon.ico'),
    path.join(process.resourcesPath, 'public/tray-icon.png')
  ]

  for (const p of candidates) {
    if (fs.existsSync(p)) {
      const img = nativeImage.createFromPath(p)
      if (!img.isEmpty()) return img
    }
  }

  // fallback
  return nativeImage.createFromBuffer(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAA9SURBVDhPY/wPBAwUACZSDaBkwzCgZANiDGDFyAbA5EkaBt0AYgwkGQwDYAYzEaMZZQZgBmgwA9F/IGAAAGXvCflG0g+xAAAAAElFTkSuQmCC',
      'base64'
    )
  )
}

function updateTrayMenu() {
  if (!tray || tray.isDestroyed()) return
  const config = accountStore.getConfig()

  const contextMenu = Menu.buildFromTemplate([
    {
      label: tr('창·작업 표시줄 독 표시/숨김'),
      click: () => { void toggleWidgetVisibility() }
    },
    {
      label: config.shortcuts?.lock ? tr('클릭 통과 잠금 ({key})', { key: config.shortcuts.lock }) : tr('클릭 통과 잠금'),
      type: 'checkbox',
      checked: !!config.clickThrough,
      enabled: config.placementMode !== 'docked',
      click: (item) => setClickThrough(item.checked)
    },
    ...(dockSupported ? [{
      label: tr('위젯 열기'),
      click: () => {
        showPopup(true, true)
      }
    }] : []),
    {
      label: tr('설정'),
      click: () => openSettingsWindow('last')
    },
    { label: tr('사용량 통계'), click: () => openStatsWindow() },
    { label: tr('정보·업데이트'), click: () => openAboutWindow() },
    { type: 'separator' },
    {
      label: tr('컴퓨터를 켤 때 함께 시작'),
      type: 'checkbox',
      checked: config.openAtLogin !== false,
      click: (item) => changeConfig({ openAtLogin: item.checked })
    },
    { label: tr('지금 새로고침'), click: () => { void refreshNow() } },
    // 설치판에서만: 새 버전이 받아져 있으면 바로 설치, 아니면 확인
    ...(updater?.state.status === 'ready' ? [{ label: tr('새 버전 {version} 설치하고 다시 시작', { version: updater.state.version ?? '' }), click: () => { updater?.install() } }] : []),
    { type: 'separator' },
    { label: LANGUAGE_LABEL, submenu: languageMenu() },
    { type: 'separator' },
    {
      label: tr('종료'),
      click: () => {
        app.quit()
      }
    }
  ])

  tray.setContextMenu(contextMenu)
}

/** 언어 하위 메뉴(트레이). ☰ 메뉴는 화면 쪽에서 같은 항목을 만든다. */
function languageMenu(): Electron.MenuItemConstructorOptions[] {
  const setting = accountStore.getConfig().language ?? 'system'
  const pick = (language: LangSetting) => changeConfig({ language })
  return [
    { label: tr('시스템 따라'), type: 'radio', checked: setting === 'system', click: () => pick('system') },
    { type: 'separator' },
    ...(['ko', 'en'] as const).map((l): Electron.MenuItemConstructorOptions => ({ label: LANG_NAMES[l], type: 'radio', checked: setting === l, click: () => pick(l) })),
  ]
}
/** 언어를 바꾼 뒤: 열려 있는 창의 제목과 단축키 오류 목록(단축키 이름)을 새 언어로 다시 정한다. */
function relabelForLanguage() {
  const titles: Array<[BrowserWindow | null | undefined, string]> = [
    [widgetWindow, tr('AI 사용량')], [popupWindow, tr('AI 사용량 · 상세')], [aboutWindow, tr('AI 사용량 정보')],
    [statsWindow, tr('AI 사용량 통계')], [settingsWindow, tr('AI 사용량 설정')], [dockGhost, tr('도킹 미리보기')],
  ]
  for (const [win, title] of titles) if (win && !win.isDestroyed()) win.setTitle(title)
  tips.setTitle(tr('설명'))
  registerShortcuts()
}

function createTray() {
  const iconCanvas = getTrayIconImage()
  tray = new Tray(iconCanvas)
  tray.setToolTip(tr('AI 토큰 사용량 위젯'))

  updateTrayMenu()

  // Linux(AppIndicator)는 대부분 왼쪽 클릭을 메뉴로 보내지만, 클릭이 오는 환경에서는 위젯을 보이고 숨긴다.
  // Windows는 더블 클릭을 클릭 두 번으로도 보낸다. 바로 이어진 두 번째 클릭은 무시해 위젯이 열렸다 곧바로 닫히지 않게 한다.
  let lastTrayClick = 0
  tray.on('click', () => {
    const now = Date.now()
    if (now - lastTrayClick < 500) return
    lastTrayClick = now
    // 트레이로 숨겼으면 다시 보인다. 창 모드는 창을, 독 모드는 위젯을 연다.
    if (widgetHidden || !dockSupported || accountStore.getConfig().placementMode !== 'docked') void showWidgetWindow()
    else { popupToggledByTrayClick = now; void togglePopup() }
  })
  // Windows는 더블 클릭 앞에 클릭을 먼저 보낸다. 독 모드에서 그 클릭이 위젯을 열었으면 도로 닫고 위치만 알린다.
  tray.on('double-click', () => {
    if (Date.now() - popupToggledByTrayClick < 800) { popupToggledByTrayClick = 0; void togglePopup() }
    void locateWidget()
  })
}
let popupToggledByTrayClick = 0

/** 창을 (숨겨 있으면) 다시 보이고, 설정이 켜져 있으면 창 전체를 한 번 은은하게 반짝여 어디 있는지 알린다. */
async function locateWidget() {
  await showWidgetWindow()
  if (accountStore.getConfig().locateOnTrayDoubleClick === false || !widgetWindow || widgetWindow.isDestroyed()) return
  widgetWindow.webContents.send(IPC_CHANNELS.LOCATE_WIDGET)
}

function setupIpcHandlers() {
  ipcMain.handle(IPC_CHANNELS.GET_STATE, () => {
    return getAppState()
  })

  const ctx: IpcContext = { preview: isPreview, store: accountStore, quota: quotaManager, state: getAppState, broadcast: broadcastState, refresh: refreshNow, applyConfigChange, relayoutDock, cardsChanged }
  registerAccountIpc(ctx)
  registerProfileIpc(ctx)
  registerSettingsIoIpc(ctx)

  // 설정을 바꿔도 열려 있는 팝업의 자리는 옮기지 않는다(슬라이더를 만지는 동안 창이 움직이면 안 된다). 자리는 팝업을 열 때만 정한다.
  ipcMain.handle(IPC_CHANNELS.UPDATE_CONFIG, async (_event, rawPatch: unknown) => {
    const { placementMode, ...patch } = sanitizeConfigPatch(rawPatch)
    changeConfig(patch)
    // 창 ↔ 작업 표시줄 전환은 네이티브 부모 창을 바꾸는 일이라 따로 한다.
    if (placementMode) await setPlacement(placementMode)
    return getAppState()
  })
  ipcMain.handle(IPC_CHANNELS.REFRESH_QUOTA, async () => {
    const done = refreshNow()
    broadcastState() // '새로고침 중' 표시
    await done
    return getAppState()
  })
  // 사용 설명서 PDF: 설치본은 실행 파일 옆 '사용 설명서.pdf', 개발 중에는 프로젝트의 docs/user-guide.pdf.
  ipcMain.handle(IPC_CHANNELS.UPDATE_CHECK, async () => { await updater?.check(); return getAppState() })
  ipcMain.handle(IPC_CHANNELS.UPDATE_INSTALL, () => updater?.install() ?? false)
  ipcMain.handle(IPC_CHANNELS.OPEN_GUIDE, async () => {
    const file = guidePath()
    if (!file) return false
    return (await shell.openPath(file)) === ''
  })
  ipcMain.handle(IPC_CHANNELS.BEGIN_INTERACTION, (event, kind: string, origin?: {x:number;y:number}) =>
    popupWindow && !popupWindow.isDestroyed() && event.sender === popupWindow.webContents ? beginPopupInteraction(kind, origin) : beginWindowInteraction(kind, origin, true))
  // 밀린 좌표는 마지막 것만 적용한다(창 이동 호출이 수 ms 걸려 큐가 쌓이는 것을 막음).
  let pendingMove: {x:number;y:number} | null = null
  ipcMain.on(IPC_CHANNELS.MOVE_INTERACTION, (_event, p?: {x:number;y:number}) => {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return
    const scheduled = pendingMove !== null
    pendingMove = { x: Math.round(p.x), y: Math.round(p.y) }
    if (!scheduled) setImmediate(() => { const next = pendingMove; pendingMove = null; if (next) interactionMove?.(next) })
  })
  ipcMain.handle(IPC_CHANNELS.END_INTERACTION, (_event, point?: {x:number;y:number}) => endInteraction?.(point))
  ipcMain.handle(IPC_CHANNELS.HIDE_WIDGET, () => hideWidget('user'))
  ipcMain.handle(IPC_CHANNELS.HIDE_POPUP, () => {
    hidePopup(true)
  })

  ipcMain.handle(IPC_CHANNELS.UNLOCK_POPUP, () => {
    isPopupLocked = false
  })

  ipcMain.handle(IPC_CHANNELS.RESIZE_WIDGET, async (_event, width: number, height: number) => {
    if (accountStore.getConfig().placementMode !== 'docked') return
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      const w = Math.max(80, Math.min(screen.getPrimaryDisplay().bounds.width, Math.round(width))), h = Math.min(44, Math.round(height))
      // 같은 크기면 다시 도킹하지 않는다(도킹 직후 렌더러가 같은 크기를 알려 오는 경우).
      if (w === currentWidgetWidth && h === currentWidgetHeight) return
      currentWidgetWidth = w
      currentWidgetHeight = h
      await updateWidgetBounds()
    }
  })

  ipcMain.handle(IPC_CHANNELS.TEST_NOTIFICATION, () => notifier?.test() ?? false)
  ipcMain.on(IPC_CHANNELS.TIP_SHOW, (event, text: unknown, r?: Partial<Electron.Rectangle>) => {
    const rect = { x: Number(r?.x), y: Number(r?.y), width: Number(r?.width), height: Number(r?.height) }
    if (Object.values(rect).every(Number.isFinite)) void tips.show(event.sender, String(text), rect).catch(() => {})
  })
  ipcMain.on(IPC_CHANNELS.TIP_HIDE, () => tips.hide())
  ipcMain.on(IPC_CHANNELS.WINDOW_CONTROL, (event, action: string) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || (win !== settingsWindow && win !== aboutWindow && win !== statsWindow)) return
    if (action === 'minimize') win.minimize()
    else if (action === 'maximize') { if (win.isMaximized()) win.unmaximize(); else win.maximize() }
    else if (action === 'close') win.close()
  })
  // 위젯 화면이 그린 트레이 아이콘(가장 빠듯한 남은 %). null이면 기본 아이콘으로 되돌린다.
  ipcMain.on(IPC_CHANNELS.SET_TRAY_IMAGE, (event, dataUrl: string | null, tooltip: string) => {
    if (!tray || tray.isDestroyed() || event.sender !== widgetWindow?.webContents) return
    const image = typeof dataUrl === 'string' && dataUrl.startsWith('data:image/png;base64,') ? nativeImage.createFromDataURL(dataUrl) : null
    tray.setImage(image && !image.isEmpty() ? image : getTrayIconImage())
    tray.setToolTip(typeof tooltip === 'string' && tooltip ? tooltip.slice(0, 120) : tr('AI 토큰 사용량 위젯'))
  })
  ipcMain.handle(IPC_CHANNELS.GET_HISTORY, (_event, id: string, from: number, to: number, max: number) =>
    history?.range(String(id), Number(from) || 0, Number(to) || Date.now(), Math.max(10, Math.min(500, Number(max) || 200))) ?? [])
  ipcMain.handle(IPC_CHANNELS.OPEN_SETTINGS, (_event, tab?: SettingsTab) => {
    openSettingsWindow(tab || 'design')
  })
  ipcMain.handle(IPC_CHANNELS.OPEN_ABOUT, () => openAboutWindow())
  ipcMain.handle(IPC_CHANNELS.OPEN_STATS, (_event, id: unknown) => openStatsWindow(typeof id === 'string' ? id : undefined))
  ipcMain.handle(IPC_CHANNELS.GET_DAILY, () => history?.daily() ?? {})
  // API 요금 환산: 새로 덧붙은 기록을 읽기 시작하고(백그라운드) 지금까지의 집계를 바로 돌려준다. 통계 창이 읽는 중이면 다시 묻는다.
  ipcMain.handle(IPC_CHANNELS.GET_COSTS, async () => {
    costScanner ||= new CostScanner(path.join(app.getPath('userData'), 'cost-cache.json'), () => costRoots(accountStore.getAccounts()))
    modelPrices ||= new ModelPrices(path.join(app.getPath('userData'), 'model-prices.json'))
    const first = !Object.keys(modelPrices.table).length
    const pricing = modelPrices.refresh()
    if (first) await pricing // 처음엔 가격표를 받은 뒤에 답한다
    void costScanner.scan()
    return costReport()
  })
  ipcMain.handle(IPC_CHANNELS.QUIT_APP, () => { app.quit() })
  // 웹 페이지 접속 암호: 정하면 해시만 저장하고, null이면 없앤다. 바뀌면 열려 있던 페이지는 다시 암호를 묻는다.
  ipcMain.handle(IPC_CHANNELS.SET_WEB_PASSWORD, (_event, password: unknown) => {
    if (password !== null && (typeof password !== 'string' || password.length < 4 || password.length > 128)) return false
    accountStore.patchConfig({ webPasswordHash: password === null ? undefined : hashPassword(password) })
    applyWeb()
    broadcastState()
    return true
  })
  ipcMain.handle(IPC_CHANNELS.OPEN_WEB, async () => {
    if (web?.status.running) await shell.openExternal(`http://localhost:${accountStore.getConfig().webPort ?? DEFAULT_WEB_PORT}/`)
  })
  // 정보 창의 링크: 이 프로젝트 GitHub 주소만 연다.
  ipcMain.handle(IPC_CHANNELS.OPEN_EXTERNAL, async (_event, url: string) => {
    if (typeof url !== 'string' || !/^https:\/\/github\.com\/(ngnearSINE\/ai-usage-widget|sallyHADEV\/ai-usage-taskbar-widget)(\/[\w./-]*)?$/.test(url)) return false
    await shell.openExternal(url); return true
  })
  ipcMain.handle(IPC_CHANNELS.PICK_FILE, async (event, kind: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender) || undefined
    const filters = process.platform === 'win32'
      ? [{ name: kind === 'cli' ? tr('실행 파일') : tr('프로그램·바로 가기'), extensions: kind === 'cli' ? ['exe', 'cmd', 'bat'] : ['exe', 'lnk', 'url'] }, { name: tr('모든 파일'), extensions: ['*'] }]
      : [{ name: tr('모든 파일'), extensions: ['*'] }]
    const r = await dialog.showOpenDialog(win!, { title: kind === 'cli' ? tr('Ctrl+두 번 클릭으로 실행할 CLI 고르기') : tr('Shift+두 번 클릭으로 실행할 앱 고르기'), properties: ['openFile'], filters })
    return r.canceled ? null : r.filePaths[0] || null
  })
  ipcMain.handle(IPC_CHANNELS.PICK_FOLDER, async (event, title?: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender) || undefined
    const r = await dialog.showOpenDialog(win!, { title: typeof title === 'string' && title ? title.slice(0, 80) : tr('로그인 폴더 고르기'), properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? null : r.filePaths[0] || null
  })
  // Ctrl+1~5 크기: 위젯 창(자유 창)과 작업 표시줄 팝업. 왼쪽 위를 그대로 두고 화면 안으로 맞춘다.
  ipcMain.handle(IPC_CHANNELS.SIZE_PRESET, (event, n: number) => {
    const i = Math.round(Number(n)) - 1
    if (!(i >= 0 && i < 5)) return null
    const win = BrowserWindow.fromWebContents(event.sender)
    const labels = SIZE_NAMES.map(name => trText(name))
    if (win && win === widgetWindow && accountStore.getConfig().placementMode === 'floating') {
      const sizes: Array<[number, number]> = [[220, 0], [320, 240], [480, 360], [700, 560], [980, 700]]
      const [w, h0] = sizes[i], h = Math.max(h0, cardMetrics().minHeight(w))
      const b = win.getBounds(), area = screen.getDisplayMatching(b).workArea
      const next = fitWindow({ x: b.x, y: b.y, width: Math.min(w, area.width), height: Math.min(h, area.height) }, area)
      win.setBounds(next)
      accountStore.patchConfig({ windowBounds: next })
      rememberLayout()
      return labels[i]
    }
    if (win && win === popupWindow) {
      const sizes: Array<[number, number]> = [[300, 240], [360, 380], [420, 500], [520, 640], [640, 820]]
      const b = win.getBounds(), area = screen.getDisplayMatching(b).workArea, [w, h] = sizes[i]
      const next = fitWindow({ x: b.x + b.width - Math.min(w, area.width), y: b.y + b.height - Math.min(h, area.height), width: Math.min(w, area.width), height: Math.min(h, area.height) }, area)
      win.setBounds(next)
      savePopupBounds(next)
      return labels[i]
    }
    return null
  })
  ipcMain.handle(IPC_CHANNELS.SET_FOCUS, (_event, id: unknown) => setFocus(typeof id === 'string' ? id : null))
  ipcMain.handle(IPC_CHANNELS.CARD_MENU, (event, id: string, at?: { x?: unknown; y?: unknown }) => showCardMenu(event.sender, String(id), menuPoint(event.sender, at)))
  // 제목줄 메뉴(☰)·카드 기준(▾): 화면 안에 그리면 작은 창에서 잘리므로 Windows 기본 메뉴로 띄우고 고른 항목만 돌려준다.
  ipcMain.handle(IPC_CHANNELS.POPUP_MENU, (event, items: unknown, at: { x?: unknown; y?: unknown } | undefined) => new Promise<string | null>(resolve => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || !Array.isArray(items) || items.length > 40) { resolve(null); return }
    let chosen: string | null = null
    const build = (list: unknown[], depth: number): Electron.MenuItemConstructorOptions[] => list.slice(0, 40).map((it: any): Electron.MenuItemConstructorOptions => it === '-' || !it || typeof it !== 'object'
      ? { type: 'separator' }
      : Array.isArray(it.sub) && depth < 2
      ? { label: String(it.label).slice(0, 80), submenu: build(it.sub, depth + 1) }
      : {
          label: String(it.label).slice(0, 80),
          ...(typeof it.on === 'boolean' ? { type: 'radio' as const, checked: it.on } : {}),
          ...(typeof it.check === 'boolean' ? { type: 'checkbox' as const, checked: it.check } : {}),
          ...(typeof it.accel === 'string' ? { accelerator: it.accel, registerAccelerator: false } : {}),
          click: () => { chosen = String(it.key) },
        })
    const template = build(items, 0)
    Menu.buildFromTemplate(template).popup({ window: win, ...menuPoint(event.sender, at), callback: () => setImmediate(() => resolve(chosen)) })
  }))
  // Ctrl+두 번 클릭은 CLI, Shift+두 번 클릭은 데스크톱 앱. 못 찾으면 false.
  ipcMain.handle(IPC_CHANNELS.OPEN_SERVICE_TOOL, async (_event, kind: unknown, id: unknown) => {
    const acc = accountStore.getAccounts().find(a => a.id === String(id))
    if (!acc) return false
    return kind === 'cli' ? openCli(acc) : kind === 'app' ? openApp(acc) : false
  })

  ipcMain.handle(IPC_CHANNELS.POPUP_READY, () => {
    revealPopup()
  })
}

app.whenReady().then(() => {
  accountStore = new AccountStore(app.getPath('userData'))
  // 미리보기: 예시 데이터의 계정(같은 서비스 두 번째 계정 등)이 목록에 없으면 넣는다(임시 설정 폴더라 실제 설정과 섞이지 않는다).
  if (isPreview) for (const u of previewUsages()) if (!accountStore.getAccounts().some(a => a.id === u.id)) accountStore.addAccount({ id: u.id, name: u.name, provider: u.provider, enabled: true })
  applyLang(accountStore.getConfig().language)
  // 지난번에 집중 모드로 보던 카드가 아직 있으면 이어서 그 카드만 보여 준다.
  const savedFocus = accountStore.getConfig().focusId
  focusId = savedFocus && accountStore.getAccounts().some(a => a.id === savedFocus) ? savedFocus : null
  quotaManager = new QuotaManager(accountStore, isPreview ? undefined : path.join(app.getPath('userData'), 'last-usage.json'))

  // 미리보기는 합성 기록으로 그래프를 보여 주고 파일에 쓰지 않는다.
  history = new UsageHistory(path.join(app.getPath('userData'), 'usage-history.json'), isPreview ? previewHistory(previewUsages(Date.now(), previewSpread())) : undefined,
    isPreview ? previewDaily(previewUsages(Date.now(), previewSpread()).map(u => u.id)) : undefined)
  const iconFile = process.platform === 'win32' ? 'icon.ico' : 'icon.png'
  const appIcon = [path.join(__dirname, '../public', iconFile), path.join(app.getAppPath(), 'public', iconFile), path.join(process.resourcesPath, 'public', iconFile)].find(p => fs.existsSync(p))
  updater = new Updater({
    preview: isPreview,
    onChange: phase => { broadcastState(); if (phase) updateTrayMenu() },
    // 자리를 비운 사이(10분 넘게 입력 없음)에 설치한다.
    onReady: version => {
      const c = accountStore.getConfig()
      if (c.updateNotified === version) return // 같은 버전은 한 번만 알린다(앱을 다시 켤 때마다 알리지 않게)
      accountStore.patchConfig({ updateNotified: version })
      notifier?.notice(tr('새 버전 {version}이 준비됐어요', { version }), c.autoUpdate === false ? tr('창·위젯 제목줄의 ‘업데이트’를 누르면 설치하고 다시 시작해요.')
        : tr('자리를 비운 사이나 {hour}시에 설치돼요. 제목줄의 ‘업데이트’로 지금 설치할 수도 있어요.', { hour: c.updateHour ?? 3 }), () => openAboutWindow())
    },
  })
  updater.schedule(accountStore.getConfig().autoUpdate !== false, accountStore.getConfig().updateHour ?? 3)
  // 알림을 누르면 위젯을 다시 보여 준다(숨겨 둔 경우 포함).
  notifier = new UsageNotifier(path.join(app.getPath('userData'), 'notify-state.json'), appIcon, () => { void showWidgetWindow() })
  quotaManager.addProgressListener(() => broadcastState())
  quotaManager.addListener((usages) => {
    broadcastState()
    // 미리보기는 합성 데이터라 실제 알림을 만들지 않는다(테스트 알림은 가능).
    if (!isPreview) {
      history?.record(usages)
      notifier?.handle(usages, accountStore.getConfig())
    }
  })

  // 도킹을 못 하는 OS로 설정을 옮겨 왔으면 창 모드로 시작한다.
  if (!dockSupported && accountStore.getConfig().placementMode === 'docked') accountStore.patchConfig({ placementMode: 'floating' })
  TaskbarDocker.warmHelper()
  void TaskbarDocker.taskbarLight().then(light => { if (light !== null) setTaskbarLight(light) }).catch(() => {})
  warmLaunchers()
  void refreshLaunchers()
  refreshUsableRight()
  setupIpcHandlers()
  restoreLayout()
  createWidgetWindow()
  // 상세 팝업은 작업 표시줄에서 쓴다. 창 모드에서는 처음 열 때 만든다.
  if (accountStore.getConfig().placementMode === 'docked') createPopupWindow()
  applySurface()
  web = new WebServer(path.join(__dirname, '../dist'), getAppState, broadcastState)
  applyWeb()
  createTray()
  registerShortcuts()
  // Windows '시작 앱'에서 꺼 두었으면 앱 설정도 꺼짐으로 맞춘다.
  const wanted = accountStore.getConfig().openAtLogin !== false
  if (syncAutoStart(wanted) !== wanted) changeConfig({ openAtLogin: false })
  powerMonitor.on('suspend', flushAll)
  powerMonitor.on('shutdown', flushAll)

  if (!isPreview) {
    // 적응형 조회: 화면이 잠겼거나 10분 넘게 입력이 없으면 느리게, 잠금·절전에서 돌아오면 바로 묻는다.
    let screenLocked = false
    quotaManager.setIdleProbe(() => screenLocked || powerMonitor.getSystemIdleTime() >= 600)
    powerMonitor.on('lock-screen', () => { screenLocked = true })
    powerMonitor.on('unlock-screen', () => { screenLocked = false; quotaManager.wake() })
    // 절전에서 깨면 네트워크가 붙을 때까지 잠깐 기다렸다 묻는다.
    powerMonitor.on('resume', () => { setTimeout(() => quotaManager.wake(), 5000) })
    quotaManager.startPolling(accountStore.getConfig().refreshIntervalSec)
  }

  startFullscreenWatch()

  // 디스플레이 해상도, 작업표시줄 크기 변화 또는 모니터 연결/해제 시 위젯 위치 재배치
  let lastMonitorKey = monitorKey()
  const onScreenChange = () => {
    const key = monitorKey()
    if (key !== lastMonitorKey) { lastMonitorKey = key; if (restoreLayout()) broadcastState() }
    updateWidgetBounds()
  }
  screen.on('display-metrics-changed', onScreenChange)
  screen.on('display-added', onScreenChange)
  screen.on('display-removed', onScreenChange)
})

/**
 * 전체 화면 앱이 뜨면 자유 창 위젯을 숨긴다(설정 '전체 화면 앱이 뜨면 숨기기', 기본 끔). 위젯과 같은 모니터인지 보려고 창 핸들을 넘기므로
 * 위젯 창을 새로 만들면 다시 건다. 감시 프로그램이 뜻밖에 끝나면 숨긴 창부터 되살린다(숨긴 채로 남지 않게, 재시작은 TaskbarDocker가 한다).
 */
function restoreFromFullscreenHide() { if (widgetHidden === 'fullscreen') void showWidgetWindow(false) }
function startFullscreenWatch() {
  if (!widgetWindow || widgetWindow.isDestroyed()) return
  if (accountStore.getConfig().hideOnFullscreen !== true) {
    TaskbarDocker.stopFullscreenWatcher()
    restoreFromFullscreenHide()
    return
  }
  TaskbarDocker.startFullscreenWatcher(widgetWindow, isFullscreen => {
    if (!isFullscreen) restoreFromFullscreenHide()
    else if (!widgetHidden && accountStore.getConfig().placementMode === 'floating') hideWidget('fullscreen')
  }, restoreFromFullscreenHide)
}

app.on('window-all-closed', () => {
  // 트레이에 상주하므로 창이 닫혀도 앱 종료 방지
})

app.on('will-quit', () => { flushAll(); globalShortcut.unregisterAll(); web?.stop(); CodexAppServerClient.close() })

// 작업표시줄에 붙은 채로 끝내면 먼저 떼어 낸다. 예전에는 동기 실행으로 떼어 냈는데, 보조 프로그램이 이 창에 보내는
// 메시지를 창 스레드가 막혀 받지 못해 종료가 수 초 멈췄다(실측 약 6초). 비동기로 떼어 내고 길어도 1.5초 뒤에는 끝낸다.
let quitReady = false, quitPending = false
app.on('before-quit', (event) => {
  quitting = true
  if (!quitReady && widgetWindow && !widgetWindow.isDestroyed() && accountStore?.getConfig().placementMode === 'docked') {
    event.preventDefault()
    if (quitPending) return
    quitPending = true
    clearTimeout(dockRetryTimer)
    TaskbarDocker.stopDockWatcher()
    const win = widgetWindow
    void Promise.race([TaskbarDocker.undockWindow(win), new Promise(r => setTimeout(r, 1500))])
      .finally(() => { quitReady = true; if (!win.isDestroyed()) win.hide(); app.quit() })
    return
  }
  clearTimeout(boundsSaveTimer)
  pointerProcess?.stop()
  tips.destroy()
  dockGhost?.destroy()
  if (widgetWindow && !widgetWindow.isDestroyed() && accountStore?.getConfig().placementMode === 'floating') {
    accountStore.patchConfig({ windowBounds: widgetWindow.getBounds() })
  }
  flushAll()
  cancelHidePopup()
  if (quotaManager) {
    quotaManager.stopPolling()
  }
  TaskbarDocker.stopStayTop()
  TaskbarDocker.stopFullscreenWatcher()
  TaskbarDocker.stopDockWatcher()
  TaskbarDocker.stopHelper()
  CodexAppServerClient.close()
  if (tray) {
    try {
      tray.destroy()
    } catch {}
    tray = null
  }
})

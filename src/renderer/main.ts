import { renderAiIcon } from './components/ai-icons.js'
import type { AccountUsage, AppState, WidgetConfig } from '../common/types.js'
import { detectLang, getLang, setLang, tr, trText } from '../common/i18n.js'
import { renderDashboard, renderDockedUsage, setPopupSurface, setWebSurface } from './components/dashboard.js'
import { applyAppearance } from './components/appearance.js'
import { closeOverlay } from './components/palette.js'
import { initTooltips } from './components/tooltip.js'
import { installWebApi } from './web-api.js'
import { initSettings, renderSettings } from './components/settings-view.js'
import { renderAbout } from './components/about-view.js'
import { renderStats, focusStats } from './components/stats-view.js'
import { focusedUsages, visibleUsages } from '../common/widget-layout.js'
import { hexColor } from '../common/bar-color.js'
import { lowestLeft, serviceModel, thresholds } from '../common/usage-model.js'
import { escapeText } from '../common/html.js'
import { staleTip } from '../common/stale-notice.js'
import './dashboard.css'

/** 트레이 아이콘에 가장 빠듯한 남은 %를 그린다. 메인 프로세스에는 캔버스가 없어 위젯 화면이 그려서 보낸다. */
let lastTrayKey = ''
function updateTrayIcon(state: AppState) {
  const c = state.config
  const list = visibleUsages(state.usages, state.accounts, c).filter(u => ['ready', 'stale'].includes(u.status)).map(u => ({ u, m: serviceModel(u) }))
  const tight = list.sort((a, b) => lowestLeft(a.m) - lowestLeft(b.m))[0]
  const tooltip = list.length ? tr('AI 사용량 · {list}', { list: list.map(({ u, m }) => `${u.name} ${lowestLeft(m)}%`).join(' · ') }) : tr('AI 사용량')
  if (c.trayShowNumber === false || !tight) {
    if (lastTrayKey !== 'default') { lastTrayKey = 'default'; window.api.setTrayImage?.(null, tooltip) }
    return
  }
  const value = lowestLeft(tight.m), { warn, crit } = thresholds(c)
  const bg = value <= crit ? '#ff6b73' : value <= warn ? '#f0b65a' : hexColor(c.accentColor)
  const key = `${value}|${bg}|${tooltip}`
  if (key === lastTrayKey) return
  lastTrayKey = key
  const size = 32, canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const g = canvas.getContext('2d')!
  g.fillStyle = bg
  g.beginPath(); g.roundRect(1, 1, size - 2, size - 2, 7); g.fill()
  const text = value >= 100 ? '100' : String(value)
  g.fillStyle = '#16151d'
  g.font = `700 ${text.length >= 3 ? 14 : 19}px "Segoe UI Variable Display","Segoe UI",sans-serif`
  g.textAlign = 'center'; g.textBaseline = 'middle'
  g.fillText(text, size / 2, size / 2 + 1)
  window.api.setTrayImage?.(canvas.toDataURL('image/png'), tooltip)
}

initTooltips()

// 첫 화면은 브라우저 언어로, 상태가 오면 메인이 정한 언어(설정·시스템)로 맞춘다.
function applyLang(lang: 'ko' | 'en') {
  setLang(lang)
  document.documentElement.lang = lang
}
applyLang(detectLang(navigator.language))
/** 상태의 언어로 맞추고, 바뀌었으면 true. */
function syncLang(state: AppState): boolean {
  const next = state.lang ?? getLang()
  if (next === getLang()) return false
  applyLang(next)
  return true
}

const urlParams = new URLSearchParams(window.location.search)
const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''))
const viewType = urlParams.get('view') || hashParams.get('view') || (window.location.hash.includes('popup') ? 'popup' : 'widget')
const dockPreview = viewType === 'dock-preview'
if (dockPreview) {
  document.body.classList.add('is-dock-preview')
  document.documentElement.style.setProperty('--dock-preview-height',`${Math.max(24,Math.min(160,Number(urlParams.get('dockHeight'))||48))}px`)
}
const appEl = document.getElementById('app')!

if (viewType === 'popup') {
  document.body.classList.add('is-popup-view', 'is-dashboard-view')
  setPopupSurface(true)
} else if (viewType === 'web') {
  document.body.classList.add('is-web-view', 'is-dashboard-view')
  setWebSurface(true)
  installWebApi()
} else if (viewType === 'settings' || viewType === 'about' || viewType === 'stats') {
  document.body.classList.add('is-settings-view')
} else {
  document.body.classList.add('is-widget-view')
}

let lastWidgetHtml = ''

/** 트레이 더블 클릭: 창 전체를 한 번 은은하게 반짝여 위치를 알린다. 연달아 오면 처음부터 다시 반짝인다. */
let locateTimer: ReturnType<typeof setTimeout> | undefined
function flashLocate() {
  const b = document.body
  b.classList.remove('locating')
  void b.offsetWidth // 애니메이션을 처음부터 다시 시작
  b.classList.add('locating')
  clearTimeout(locateTimer)
  locateTimer = setTimeout(() => b.classList.remove('locating'), 1500)
}
let lastSentWidth = 0
let lastSentHeight = 0

function updateRootAlpha(opacity: number) {
  const alpha = Math.max(0, Math.min(1.0, opacity / 100))
  document.documentElement.style.setProperty('--bg-alpha', alpha.toString())
}

function updateVerticalOffset(offsetPx?: number) {
  document.documentElement.style.setProperty('--vertical-offset', `${offsetPx || 0}px`)
}

// 쿼터 숫자 대신 상태만 보여준다 (숫자를 그리면 실패가 "여유 있음"으로 읽힌다)
function renderUnavailable(u: AccountUsage, config: WidgetConfig): string {
  const iconHtml = renderAiIcon(u.provider, u.name, config.iconStyle, 18)
  const loading = u.status === 'loading'
  const tooltip = escapeText(`${u.name}\n${loading ? tr('조회 중') : trText(staleTip(u, Date.now(), false))}`)
  return `
    <div class="account-item is-unavailable ${loading ? 'is-loading' : ''}" data-account-id="${escapeText(u.id)}" title="${tooltip}">
      ${iconHtml}
      <span class="unavailable-mark">${loading ? '···' : '!'}</span>
    </div>
  `
}

function renderWidget(state: AppState) {
  if (dockPreview) state={...state,config:{...state.config,placementMode:'docked'}}
  else updateTrayIcon(state)
  const floating = state.config.placementMode !== 'docked'
  // 독은 작업 표시줄 위에 바로 얹히므로 앱 테마·배경 색이 아니라 작업 표시줄의 밝기에 맞춘다.
  applyAppearance(floating ? state.config : { ...state.config, appearance: state.taskbarLight ? 'light' : 'dark', backgroundColor: '' })
  document.body.classList.toggle('is-dashboard-view', floating)
  if (floating) {
    lastWidgetHtml = ''
    lastSentWidth = 0
    lastSentHeight = 0
    renderDashboard(appEl, state)
    return
  }
  updateRootAlpha(state.config.opacity ?? 70)
  updateVerticalOffset(state.config.verticalOffsetPx)

  const activeUsages = focusedUsages(state) ?? visibleUsages(state.usages, state.accounts, state.config, true)
  const isEmpty = activeUsages.length === 0
  let accountsHtml = ''

  if (isEmpty) {
    // 연결된 계정이 없을 때: 하얀색 작은 동그라미 더미 아이콘 표시
    accountsHtml = `
      <div class="white-circle-dot" title="${tr('연결된 AI 계정 없음 (클릭하여 계정 추가 또는 로컬 앱 감지)')}"></div>
    `
  } else {
    accountsHtml = activeUsages.map((u) => {
      // 테마는 status 를 보지 않으므로, 실측값이 없는 계정을 그대로 넘기면 "100% 남음"이 표시된다.
      // 4개 테마를 각각 고치는 대신 진입점에서 한 번 걸러낸다.
      if (u.status === 'error' || u.status === 'unauthenticated' || u.status === 'loading') {
        return renderUnavailable(u, state.config)
      }
      return renderDockedUsage(u,state.config)
    }).join('')
  }

  const showCard = state.config.showCardBackground ?? false
  const newHtml = `
    <div class="widget-root ${isEmpty ? 'is-empty' : ''} ${showCard ? 'has-card-bg' : 'no-card-bg'}" id="widget-container" title="${tr('한 번 누르면 위젯 열기 · 두 번 누르면 그 카드만 보기(집중 모드)')}">
      <span class="dock-grip" title="${tr('끌어내면 자유 창으로 전환됩니다')}">⠿</span>
      ${accountsHtml}
    </div>
  `

  // 내용 또는 스타일 설정 변경 시에만 DOM 교체하여 깜빡임 방지
  const renderSignature = `${newHtml}_${showCard}_${state.config.theme}_${state.config.iconStyle}`
  if (renderSignature !== lastWidgetHtml) {
    lastWidgetHtml = renderSignature
    appEl.innerHTML = newHtml

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const container = document.getElementById('widget-container')
        if (container) {
          const rect = container.getBoundingClientRect()
          const naturalWidth = Math.max(rect.width, container.scrollWidth)
          const width = Math.ceil(naturalWidth)
          const height = window.innerHeight
          if (width !== lastSentWidth || height !== lastSentHeight) {
            lastSentWidth = width
            lastSentHeight = height
            if (!dockPreview) window.api.resizeWidget(width, height)
          }
        }
      })
    })
  }
}

function renderPopup(state: AppState, animate = false) {
  renderDashboard(appEl, state, animate)
  if (!animate) return
  // 열릴 때마다 아래에서 올라오는 등장 효과
  const root = appEl.querySelector<HTMLElement>('.dashboard')
  root?.classList.remove('popup-enter'); void root?.offsetWidth; root?.classList.add('popup-enter')
}

async function init() {
  // 개발 서버를 브라우저로 연 경우(Electron 밖)에는 가짜 데이터로 그린다.
  if (import.meta.env.DEV && !window.api) (await import('./mock-api.js')).installMockApi()

  const state = await window.api.getState()
  syncLang(state)
  // 설정·정보·통계 창은 처음 한 번 그린 뼈대를 고쳐 쓰므로, 언어가 바뀌면 지금 탭을 유지한 채 다시 연다.
  const reloadOnLang = (next: AppState) => {
    if (!syncLang(next)) return false
    location.reload()
    return true
  }

  if (viewType === 'stats') {
    void renderStats(appEl, state, urlParams.get('id') || undefined)
    window.api.onStateChange(next => { if (!reloadOnLang(next)) void renderStats(appEl, next) })
    window.api.onStatsFocus(focusStats)
    return
  }
  if (viewType === 'about') {
    renderAbout(appEl, state)
    window.api.onStateChange((nextState) => { if (!reloadOnLang(nextState)) renderAbout(appEl, nextState) })
    return
  }
  if (viewType === 'settings') {
    initSettings(appEl, state, urlParams.get('tab') || undefined)
    window.api.onStateChange((nextState) => { if (!reloadOnLang(nextState)) renderSettings(nextState) })
    return
  }

  if (viewType === 'web') {
    renderDashboard(appEl, state)
    window.api.onStateChange(next => { syncLang(next); renderDashboard(appEl, next) })
    return
  }
  if (viewType === 'popup') {
    renderPopup(state)
    window.api.onStateChange((nextState) => {
      syncLang(nextState)
      renderPopup(nextState)
    })
    // 메인이 팝업을 투명하게 띄운 상태: 등장 애니메이션 첫 프레임이 화면에 반영된 뒤 불투명 전환 요청
    window.api.onPopupOpened((nextState) => {
      syncLang(nextState)
      closeOverlay() // 지난번에 열어 둔 명령 찾기가 남아 있지 않게
      renderPopup(nextState, true)
      requestAnimationFrame(() => requestAnimationFrame(() => window.api.popupReady()))
    })
  } else {
    renderWidget(state)
    window.api.onStateChange((nextState) => {
      if (syncLang(nextState)) lastWidgetHtml = ''
      renderWidget(nextState)
    })
    window.api.onLocate(flashLocate)
  }
}

init().catch((err) => {
  console.error('[Renderer] Init error:', err)
})

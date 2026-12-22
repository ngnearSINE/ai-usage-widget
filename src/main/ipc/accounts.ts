import { ipcMain } from 'electron'
import path from 'node:path'
import { ownColor } from '../../common/bar-color.js'
import { tr } from '../../common/i18n.js'
import { IPC_CHANNELS } from '../../common/ipc-events.js'
import type { AccountConfig } from '../../common/types.js'
import { LocalAppDetector } from '../../services/local-app-detector.js'
import { CLI_LOGIN, isCliProvider, isFile, isFolder } from '../cli-folders.js'
import type { IpcContext } from './context.js'

/** 카드(계정) 더하기·빼기·순서·이름·표시 설정. */
export function registerAccountIpc(ctx: IpcContext) {
  const { store } = ctx
  /** 카드를 바꾸는 요청: 바꾸고 알린 뒤 새 상태를 돌려준다. refresh면 값도 다시 조회한다. */
  const change = (channel: string, run: (...args: any[]) => void, refresh = false) => ipcMain.handle(channel, (_event, ...args) => {
    run(...args)
    ctx.cardsChanged()
    ctx.broadcast()
    if (refresh) void ctx.refresh()
    return ctx.state()
  })

  // 직접 입력 계정: id는 항상 새로 만들고(기존 계정과 겹치지 않게) 숫자는 0~100으로 맞춘다.
  change(IPC_CHANNELS.ADD_CUSTOM_ACCOUNT, (acc?: Partial<AccountConfig>) => {
    const pct = (v: unknown, d: number) => typeof v === 'number' && Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v))) : d
    const text = (v: unknown, d: string, max: number) => typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : d
    const m = acc?.customMock, name = text(acc?.name, tr('직접 입력'), 60)
    store.addAccount({
      id: `custom-${Date.now()}`, name, provider: 'custom', enabled: true,
      customMock: {
        primaryPercent: pct(m?.primaryPercent, 50),
        primaryReset: text(m?.primaryReset, m ? '' : '2h 30m', 20),
        weeklyPercent: pct(m?.weeklyPercent, 30),
        weeklyReset: text(m?.weeklyReset, m ? '' : '4d 12h', 20),
        iconLetter: text(m?.iconLetter, m ? 'C' : name.charAt(0), 2).toUpperCase(),
        brandColor: m?.brandColor && /^#[\da-f]{6}$/i.test(m.brandColor) ? m.brandColor : '#3B82F6',
      },
    })
  }, true)
  change(IPC_CHANNELS.RESTORE_DETECTED_APP, app => store.restoreDetectedAccount(app), true)
  change(IPC_CHANNELS.RESET_DEFAULT_ACCOUNTS, () => store.resetToDefaultAccounts(), true)
  change(IPC_CHANNELS.TOGGLE_ACCOUNT, (id: string, enabled: boolean) => store.toggleAccount(id, enabled), true)
  change(IPC_CHANNELS.REMOVE_ACCOUNT, (id: string) => store.removeAccount(id))
  change(IPC_CHANNELS.UNDO_REMOVE_ACCOUNT, (id: string) => store.undoRemove(String(id)), true)
  change(IPC_CHANNELS.REORDER_ACCOUNT, (id: string, direction: 'up' | 'down') => store.reorderAccount(id, direction))
  change(IPC_CHANNELS.MOVE_ACCOUNT, (id: string, beforeId: string | null) => store.moveAccount(id, beforeId))
  change(IPC_CHANNELS.RENAME_ACCOUNT, (id: string, name: string) => store.renameAccount(String(id), String(name)))
  change(IPC_CHANNELS.HIDE_ACCOUNT, (id: string, hidden: boolean) => store.hideAccount(id, hidden))

  // 계정 표시 설정(모델 전용 한도 보기·작업표시줄에서만 숨김·색·실행 대상). 정해진 키만 받고, 빈 값이면 자동으로 되돌린다.
  change(IPC_CHANNELS.ACCOUNT_DISPLAY, (id: string, patch?: Record<string, unknown>) => {
    const clean: Partial<Pick<AccountConfig, 'showScoped' | 'hiddenInDock' | 'barColor' | 'launchCli' | 'launchApp' | 'launchCwd'>> = {}
    for (const [k, exists] of [['launchCli', isFile], ['launchApp', isFile], ['launchCwd', isFolder]] as const) {
      const v = patch?.[k]
      if (v === '') clean[k] = undefined
      else if (exists(v)) clean[k] = v
    }
    for (const k of ['showScoped', 'hiddenInDock'] as const) { const v = patch?.[k]; if (typeof v === 'boolean') clean[k] = v }
    // 평소 색: 'brand'(서비스 색으로 되돌림)·'green'·'#rrggbb'만 받는다.
    const color = patch?.barColor
    if (color === 'brand') clean.barColor = undefined
    else if (typeof color === 'string' && ownColor(color)) clean.barColor = color
    store.patchAccountDisplay(String(id), clean)
    if (clean.hiddenInDock !== undefined) ctx.relayoutDock()
  })

  // 두 번째 계정: Codex·Grok·Claude Code CLI의 다른 로그인 폴더. 그 폴더에 로그인 파일이 있어야 추가한다.
  ipcMain.handle(IPC_CHANNELS.ADD_HOME_ACCOUNT, (_event, provider: unknown, homeDir: unknown, name: unknown) => {
    if (!isCliProvider(provider)) return { ok: false, message: tr('지원하지 않는 서비스예요.') }
    if (!isFolder(homeDir)) return { ok: false, message: tr('폴더를 찾을 수 없어요.') }
    const svc = CLI_LOGIN[provider], cmd = { codex: 'codex login', xai: 'grok login', claude: tr('claude 로그인') }[provider]
    if (!isFile(path.join(homeDir, svc.file))) {
      return { ok: false, message: tr('이 폴더에 로그인 정보가 없어요. 터미널에서 {env}를 이 폴더로 두고 {cmd}을 먼저 해 주세요.', { env: svc.env, cmd }) }
    }
    const same = store.getAccounts().find(a => a.provider === provider && path.resolve(a.homeDir || '') === path.resolve(homeDir))
    if (same) return { ok: false, message: tr("이미 '{name}' 카드로 추가돼 있어요.", { name: same.name }) }
    const label = typeof name === 'string' && name.trim() ? name.trim().slice(0, 60) : `${svc.title} · ${path.basename(homeDir)}`
    store.addAccount({ id: `${provider}-home-${Date.now()}`, name: label, provider, enabled: true, homeDir })
    ctx.broadcast()
    void ctx.refresh()
    return { ok: true, message: tr("'{name}' 카드를 추가했어요.", { name: label }), state: ctx.state() }
  })

  ipcMain.handle(IPC_CHANNELS.DETECT_LOCAL_APPS, () => LocalAppDetector.detectAll())
}

import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import fs from 'node:fs'
import { sanitizeConfigPatch } from '../../common/config-schema.js'
import { locale, tr } from '../../common/i18n.js'
import { IPC_CHANNELS } from '../../common/ipc-events.js'
import { importedAccounts, portableConfig } from '../../common/settings-file.js'
import { isFolder } from '../cli-folders.js'
import type { IpcContext } from './context.js'

/** 설정 백업·복원: 화면·알림 설정과 카드 목록만(로그인 정보는 앱이 갖고 있지 않다). 불러올 때도 같은 검사를 거친다. */
export function registerSettingsIoIpc(ctx: IpcContext) {
  const { store } = ctx
  const windowOf = (event: Electron.IpcMainInvokeEvent) => BrowserWindow.fromWebContents(event.sender)!
  const filters = [{ name: 'JSON', extensions: ['json'] }]

  ipcMain.handle(IPC_CHANNELS.EXPORT_SETTINGS, async event => {
    const exportedAt = new Date().toISOString()
    const r = await dialog.showSaveDialog(windowOf(event), { title: tr('설정 내보내기'), defaultPath: `ai-usage-settings-${exportedAt.slice(0, 10).replace(/-/g, '')}.json`, filters })
    if (r.canceled || !r.filePath) return { ok: false }
    const data = { app: 'ai-usage-widget', version: app.getVersion(), exportedAt, config: portableConfig(store.getConfig()), accounts: store.getAccounts() }
    try { fs.writeFileSync(r.filePath, JSON.stringify(data, null, 2), 'utf-8') } catch (err) {
      console.warn('[Settings] 내보내기 실패:', err) // i18n-ok
      return { ok: false, message: tr('파일을 쓰지 못했어요. 다른 폴더를 골라 주세요.') }
    }
    return { ok: true, message: tr('설정을 파일로 내보냈어요.') }
  })

  /** 불러오기 확인 창의 설명: 언제 내보냈는지와 카드 수에 따라 문장을 고른다. */
  const importDetail = (exportedAt: unknown, cards: number) => {
    const at = typeof exportedAt === 'string' ? new Date(exportedAt) : null
    const time = at && !Number.isNaN(at.getTime()) ? at.toLocaleString(locale()) : ''
    return time
      ? cards ? tr('{time}에 내보낸 설정과 카드 {n}개로 지금 설정을 바꿔요.', { time, n: cards }) : tr('{time}에 내보낸 설정으로 지금 설정을 바꿔요.', { time })
      : cards ? tr('내보낸 설정과 카드 {n}개로 지금 설정을 바꿔요.', { n: cards }) : tr('내보낸 설정으로 지금 설정을 바꿔요.')
  }
  ipcMain.handle(IPC_CHANNELS.IMPORT_SETTINGS, async event => {
    const win = windowOf(event)
    const r = await dialog.showOpenDialog(win, { title: tr('설정 불러오기'), properties: ['openFile'], filters })
    if (r.canceled || !r.filePaths[0]) return { ok: false }
    let data: any
    try { data = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf-8')) } catch { return { ok: false, message: tr('읽을 수 없는 파일이에요.') } }
    if (data?.app !== 'ai-usage-widget' || !data.config || typeof data.config !== 'object') return { ok: false, message: tr('이 앱에서 내보낸 설정 파일이 아니에요.') }
    const accounts = importedAccounts(data.accounts)
    const ok = await dialog.showMessageBox(win, { type: 'question', buttons: [tr('불러오기'), tr('취소')], defaultId: 0, cancelId: 1, title: tr('설정 불러오기'),
      message: tr('이 파일의 설정으로 바꿀까요?'), detail: importDetail(data.exportedAt, accounts.length) })
    if (ok.response !== 0) return { ok: false }

    const prev = store.getConfig(), patch = portableConfig(sanitizeConfigPatch(data.config))
    delete patch.placementMode // 창·작업 표시줄 전환은 창을 옮기는 일이라 불러오기로 하지 않는다
    // 접속 암호는 옮기지 않으므로, 이 PC에 암호가 없으면 다른 기기 접속은 끈 채로 둔다(암호 없이 네트워크에 열리지 않게).
    const closed = patch.webRemote === true && !prev.webPasswordHash
    if (closed) patch.webRemote = false
    // 앱 프로필 폴더는 이 PC에 있는 것만 받는다.
    for (const k of ['profileFolders', 'profileExcluded'] as const) if (Array.isArray(data.config[k])) patch[k] = data.config[k].filter(isFolder).slice(0, 100)
    store.patchConfig(patch)
    if (accounts.length) store.saveAccounts(accounts)
    ctx.applyConfigChange(prev, store.getConfig())
    await ctx.quota.rescanProfiles()
    ctx.broadcast()
    void ctx.refresh()
    return { ok: true, message: closed ? tr('설정을 불러왔어요. 다른 기기에서 접속하기는 이 PC에서 암호를 정한 뒤 다시 켜 주세요.') : tr('설정을 불러왔어요.') }
  })
}

import { ipcMain } from 'electron'
import path from 'node:path'
import { tr } from '../../common/i18n.js'
import { IPC_CHANNELS } from '../../common/ipc-events.js'
import type { FolderInspection } from '../../common/types.js'
import { AppProfiles, inspectProfileFolder, pathKey } from '../../services/app-profiles.js'
import { ClaudeOrgs } from '../../services/claude-orgs.js'
import { cursorUsers } from '../../services/cursor-client.js'
import { cliProvidersIn, isFolder } from '../cli-folders.js'
import type { IpcContext } from './context.js'

/** 앱 프로필(다른 데이터 폴더로 띄운 Claude·Cursor) 찾기·더하기·빼기. */
export function registerProfileIpc(ctx: IpcContext) {
  const { store, quota } = ctx

  // 폴더로 계정 추가: 고른 폴더가 CLI 로그인 폴더인지, 앱 프로필(또는 프로필을 담은 상위 폴더)인지 먼저 알아본다.
  ipcMain.handle(IPC_CHANNELS.INSPECT_FOLDER, async (_event, dir: unknown): Promise<FolderInspection> => {
    if (!isFolder(dir)) return { kind: 'none' }
    const providers = cliProvidersIn(dir)
    return providers.length ? { kind: 'cli', providers } : inspectProfileFolder(dir)
  })

  // 앱 프로필 폴더 추가: 찾으면 설정에 남기고, 그 안의 계정은 예전에 지운 카드여도 다시 넣는다.
  ipcMain.handle(IPC_CHANNELS.ADD_PROFILE_FOLDER, async (_event, dir: unknown) => {
    if (!isFolder(dir)) return { ok: false, message: tr('폴더를 찾을 수 없어요.') }
    const { profileFolders: before = [], profileExcluded = [] } = store.getConfig(), key = pathKey(dir)
    // 직접 고른 폴더는 제외해 둔 것도 다시 조회한다.
    const inFolder = (d: string) => { const k = pathKey(d); return k === key || k.startsWith(key + path.sep) }
    store.patchConfig({ profileFolders: before.some(f => pathKey(f) === key) ? before : [...before, dir], profileExcluded: profileExcluded.filter(d => !inFolder(d)) })
    await quota.rescanProfiles()
    const found = AppProfiles.under(dir).filter(p => !p.excluded)
    if (!found.length) {
      store.patchConfig({ profileFolders: before })
      await quota.rescanProfiles()
      return { ok: false, message: tr('이 폴더에서 로그인된 앱 프로필을 찾지 못했어요. 그 프로필로 앱을 열어 로그인한 뒤 다시 골라 주세요.') }
    }
    // 미리보기는 실제 로그인을 조회하지 않는다(설정과 목록만 바꾼다).
    if (!ctx.preview) {
      const dirs = new Set(found.map(p => pathKey(p.dir)))
      if (found.some(p => p.app === 'claude')) {
        const orgs = await ClaudeOrgs.discover(true)
        store.forgetSeen('claudeOrgsSeen', orgs.filter(o => o.tokens.some(t => t.dir && dirs.has(pathKey(t.dir)))).map(o => o.orgUuid))
      }
      if (found.some(p => p.app === 'cursor')) {
        const users = (await cursorUsers()).filter(u => u.dirs.some(d => dirs.has(pathKey(d))))
        store.forgetSeen('cursorUsersSeen', users.map(u => u.userId))
        // Cursor 카드가 하나도 없으면 하나 넣어 둔다(조회 때 이 폴더의 사용자들로 맞춰진다).
        if (users.length && !store.getAccounts().some(a => a.provider === 'cursor')) {
          store.addAccount({ id: 'local-cursor', name: 'Cursor', provider: 'cursor', enabled: true, cursorUser: users[0].userId })
        }
      }
      await ctx.refresh()
    }
    ctx.broadcast()
    return { ok: true, message: tr('앱 프로필 {n}개를 찾았어요. 로그인한 계정이 카드로 나타나요.', { n: found.length }), state: ctx.state() }
  })

  /** 프로필 설정을 바꾼 뒤: 목록을 다시 만들고 알리고 조회한다. */
  const rescan = async () => {
    await quota.rescanProfiles()
    ctx.broadcast()
    void ctx.refresh()
    return ctx.state()
  }
  ipcMain.handle(IPC_CHANNELS.REMOVE_PROFILE_FOLDER, async (_event, dir: unknown) => {
    if (typeof dir !== 'string') return null
    const key = pathKey(dir)
    store.patchConfig({ profileFolders: (store.getConfig().profileFolders || []).filter(f => pathKey(f) !== key) })
    return rescan()
  })
  // 찾은 프로필을 조회에서 빼거나 다시 넣는다(카드는 그대로 두고, 그 폴더의 로그인만 쓰지 않는다).
  ipcMain.handle(IPC_CHANNELS.EXCLUDE_PROFILE, async (_event, dir: unknown, excluded: unknown) => {
    if (typeof dir !== 'string' || typeof excluded !== 'boolean') return null
    const key = pathKey(dir), rest = (store.getConfig().profileExcluded || []).filter(d => pathKey(d) !== key)
    store.patchConfig({ profileExcluded: excluded ? [...rest, dir] : rest })
    return rescan()
  })
  // 깊게 찾기: 사용자 폴더 전체를 훑어 로그인된 앱 프로필을 찾아 기억한다(몇 초 걸릴 수 있다).
  ipcMain.handle(IPC_CHANNELS.DEEP_SCAN_PROFILES, async () => {
    if (ctx.preview) return { ok: true, message: tr('미리보기에서는 찾지 않아요.') }
    await quota.rescanProfiles()
    const r = await AppProfiles.deepScan()
    store.patchConfig({ profileLearned: r.learned })
    await quota.rescanProfiles()
    await ctx.refresh()
    return { ok: true, message: r.added ? tr('새 앱 프로필 {n}개를 찾았어요.', { n: r.added }) : tr('새로 찾은 앱 프로필이 없어요.'), state: ctx.state() }
  })
}

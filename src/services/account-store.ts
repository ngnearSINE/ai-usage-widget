import { DEFAULT_ACCENT } from '../common/bar-color.js'
import { SHORTCUT_DEFAULTS } from '../common/shortcuts.js'
import fs from 'node:fs'
import path from 'node:path'
import type { AccountConfig, WidgetConfig } from '../common/types.js'
import type { DetectedApp } from './local-app-detector.js'
import { GrokCliClient } from './grok-cli-client.js'
import { mergeClaudeAccounts } from './claude-account-migration.js'
import { moveAccountBefore } from '../common/widget-layout.js'
import { DEFAULT_CRIT_PERCENT, DEFAULT_WARN_PERCENT } from '../common/usage-model.js'
import { syncClaudeOrgAccounts, type ClaudeOrgSeen, type UnresolvedCli } from '../common/claude-org-sync.js'
import { syncIdentityAccounts, type FoundIdentity } from '../common/profile-account-sync.js'
import { writeFileAtomic } from './file-write.js'

const DEFAULT_CONFIG: WidgetConfig = {
  theme: '1a',
  iconStyle: 'color',
  alignment: 'right',
  offsetPx: 20,
  verticalOffsetPx: 0,
  refreshIntervalSec: 60,
  showWeeklyLimit: true,
  colorByUsage: true,
  showCardBackground: true,
  showUsedPercent: false,
  placementMode: 'floating',
  alwaysOnTop: true,
  openAtLogin: true,
  uiVersion: 5,
  appearance: 'light',
  barStyle: 'silk',
  motion: 'subtle',
  accentColor: DEFAULT_ACCENT,
  fontScale: 100,
  cardGap: 6,
  hideDisconnected: true,
  showResetTime: true,
  showServiceName: true,
  opacity: 70,
  useAcrylic: true,
  design: 'rich',
  valueSource: {},
  warnPercent: DEFAULT_WARN_PERCENT,
  critPercent: DEFAULT_CRIT_PERCENT,
  showPace: true,
  sortLowFirst: false,
  notifyEnabled: true,
  notifyLow: true,
  notifyPace: true,
  notifyReset: false,
  notifyMuted: [],
  notifyUnused: true,
  trayShowNumber: true,
  clickThrough: false,
  hideOnFullscreen: false,
  locateOnTrayDoubleClick: true,
  shortcuts: { ...SHORTCUT_DEFAULTS },
  rememberPerMonitor: true,
  layoutsByMonitor: {},
  webEnabled: false,
  webRemote: false,
  webPort: 47100
}

// 쿼터 수치는 전부 실시간 조회로 채운다. 프리셋 숫자를 넣어두면 조회 실패 시 그게 정상값처럼 표시된다.
// (실시간 조회 클라이언트가 없는 provider 는 기본 계정에 두지 않는다 — loadAccounts 도 'google' 계정을 정리한다)
export const DEFAULT_ACCOUNTS: AccountConfig[] = [
  {
    id: 'local-antigravity',
    name: 'Antigravity (Local IDE)',
    provider: 'antigravity',
    enabled: true,
    isLocalIde: true
  },
  {
    id: 'local-claude-code',
    name: 'Claude Code',
    provider: 'claude',
    enabled: true
  },
  {
    id: 'local-codex',
    name: 'Codex CLI',
    provider: 'codex',
    enabled: true
  },
  {
    id: 'local-grok',
    name: 'Grok',
    provider: 'xai',
    enabled: true
  }
]

/** DEFAULT_ACCOUNTS 는 상수다. toggleAccount 등이 원본을 바꾸지 않도록 항상 깊은 복사본을 준다 */
function createDefaultAccounts(): AccountConfig[] {
  return structuredClone(DEFAULT_ACCOUNTS)
}

/** 읽지 못한 설정 파일은 기본값으로 덮어쓰기 전에 옆에 남겨 둔다(직접 되살릴 수 있게). */
function keepCorruptCopy(file: string) {
  try { if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.corrupt`) } catch {}
}

const CONFIG_SAVE_MS = 200

export class AccountStore {
  private configTimer: ReturnType<typeof setTimeout> | undefined
  private configPath: string
  private accountsPath: string
  private config: WidgetConfig
  private accounts: AccountConfig[]

  /** baseDir: 설정·계정 파일을 두는 폴더(앱에서는 사용자 데이터 폴더). */
  constructor(baseDir: string) {
    if (!fs.existsSync(baseDir)) {
      fs.mkdirSync(baseDir, { recursive: true })
    }

    this.configPath = path.join(baseDir, 'config.json')
    this.accountsPath = path.join(baseDir, 'accounts.json')
    fs.rmSync(path.join(baseDir, 'oauth-client.json'), { force: true }) // 제거된 키 가져오기 기능의 잔여 파일

    this.config = this.loadConfig()
    this.accounts = this.loadAccounts()
    // Grok 연동 이전에 계정 목록을 저장한 사용자에게 한 번만 Grok을 추가한다(이 PC에 Grok CLI가 있을 때만, 지운 뒤엔 다시 넣지 않는다).
    if (!this.config.grokOffered) {
      if (GrokCliClient.isInstalled() && !this.accounts.some(a => a.provider === 'xai')) {
        this.saveAccounts([...this.accounts, structuredClone(DEFAULT_ACCOUNTS.find(a => a.id === 'local-grok')!)])
      }
      this.patchConfig({ grokOffered: true })
    }
  }

  private loadConfig(): WidgetConfig {
    try {
      if (fs.existsSync(this.configPath)) {
        const raw = fs.readFileSync(this.configPath, 'utf-8')
        const saved = JSON.parse(raw)
        // 자유 창 도입 시 한 번만 새 기본 배치를 적용하고 기존 외형·계정 설정은 보존한다.
        // 테마를 고른 적 없는 예전 설정은 어둡게 쓰던 것이라 그대로 둔다(새로 설치하면 밝게 시작).
        const config = { ...DEFAULT_CONFIG, appearance: 'dark', ...saved }
        if (!saved.uiVersion || saved.uiVersion < 2) {
          config.placementMode = 'floating'
        }
        // 카드형 대시보드(uiVersion 3)에서 카드 간격 기본값이 12 → 6으로 바뀌었다. 직접 바꾼 값은 보존한다.
        if (!saved.uiVersion || saved.uiVersion < 3) {
          if (saved.cardGap === undefined || saved.cardGap === 12) config.cardGap = DEFAULT_CONFIG.cardGap
        }
        // 배경 소재(아크릴/투명/단색) + 불투명도 두 설정을 Windows Terminal식 '불투명도 + 아크릴' 하나로 합쳤다(uiVersion 4).
        if (!saved.uiVersion || saved.uiVersion < 4) {
          const effect = saved.backgroundEffect || 'acrylic', alpha = Math.max(0, Math.min(100, Number(saved.alphaPercent ?? 85)))
          config.useAcrylic = effect === 'acrylic'
          // 예전 아크릴 틴트는 불투명도에 0.72를 곱해 칠했으므로 보이는 정도가 같게 옮긴다.
          config.opacity = effect === 'solid' ? 100 : effect === 'acrylic' ? Math.round(alpha * .72) : alpha
        }
        // 기본 강조색이 보라(#a99bff) → 파랑(#8cbbff)으로 바뀌었다(uiVersion 5). 예전 기본값 그대로면 새 기본값으로 옮긴다.
        if (!saved.uiVersion || saved.uiVersion < 5) {
          if (saved.accentColor === undefined || String(saved.accentColor).toLowerCase() === '#a99bff') config.accentColor = DEFAULT_CONFIG.accentColor
        }
        delete (config as any).backgroundEffect
        delete (config as any).alphaPercent
        delete (config as any).doubleClickToOpenPopup
        config.uiVersion = DEFAULT_CONFIG.uiVersion
        return config
      }
    } catch (err) {
      console.error('[AccountStore] Failed to load config, using default', err)
      keepCorruptCopy(this.configPath)
    }
    return { ...DEFAULT_CONFIG }
  }

  private loadAccounts(): AccountConfig[] {
    try {
      if (fs.existsSync(this.accountsPath)) {
        const raw = fs.readFileSync(this.accountsPath, 'utf-8')
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) {
          if (!parsed.length) return [] // 사용자가 모두 지운 상태. 기본 카드를 되살리지 않는다
          // 제거된 Google 로그인 기능이 남긴 계정(리프레시 토큰을 함께 저장하던 것)을 디스크에서 삭제. Gemini CLI 카드(google, 토큰 없음)는 남긴다.
          const kept = parsed.filter((a: { tokens?: unknown }) => !a.tokens)
          const merged = mergeClaudeAccounts(kept)
          if (kept.length !== parsed.length || merged !== kept) {
            this.atomicWriteFileSync(this.accountsPath, JSON.stringify(merged, null, 2))
          }
          return merged.length > 0 ? merged : createDefaultAccounts()
        }
      }
    } catch (err) {
      console.error('[AccountStore] Failed to load accounts, using defaults', err)
      keepCorruptCopy(this.accountsPath)
    }
    return createDefaultAccounts()
  }

  private atomicWriteFileSync(filePath: string, content: string): void {
    try {
      writeFileAtomic(filePath, content)
    } catch {
      // 바꿔치기가 끝내 안 되면 설정을 잃지 않도록 직접 쓴다.
      try {
        fs.writeFileSync(filePath, content, 'utf-8')
      } catch (fallbackErr) {
        console.error(`[AccountStore] Failed to write file ${filePath}:`, fallbackErr)
      }
    }
  }

  /**
   * 설정을 바꾼다. 메모리에는 바로, 파일에는 잠깐 모았다 한 번 쓴다(크기 조절 한 번에 네댓 번씩 쓰던 것을 하나로).
   * 앱을 끝내거나 Windows가 꺼질 때는 flush()로 바로 쓴다.
   */
  public saveConfig(config: WidgetConfig): void {
    this.config = { ...config }
    this.configTimer ??= setTimeout(() => this.flush(), CONFIG_SAVE_MS)
  }

  /** 지금 설정에 바뀐 값만 덮는다. 읽어 둔 옛 설정을 통째로 저장해 그사이 바뀐 값을 지우는 일을 막는다. */
  public patchConfig(patch: Partial<WidgetConfig>): void { this.saveConfig({ ...this.config, ...patch }) }

  /** 미뤄 둔 설정 저장을 바로 한다. */
  public flush(): void {
    if (!this.configTimer) return
    clearTimeout(this.configTimer)
    this.configTimer = undefined
    this.atomicWriteFileSync(this.configPath, JSON.stringify(this.config, null, 2))
  }

  public saveAccounts(accounts: AccountConfig[]): void {
    this.accounts = mergeClaudeAccounts([...accounts])
    this.atomicWriteFileSync(this.accountsPath, JSON.stringify(this.accounts, null, 2))
  }

  public getConfig(): WidgetConfig {
    return { ...this.config }
  }

  public getAccounts(): AccountConfig[] {
    return [...this.accounts]
  }

  public addAccount(account: AccountConfig): void {
    if (account.id === 'local-claude-desktop' && account.provider === 'claude') {
      account = { ...account, id: 'local-claude-code', name: 'Claude Code' }
    }
    const existingIndex = this.accounts.findIndex(a => a.id === account.id)
    if (existingIndex >= 0) {
      this.accounts[existingIndex] = { ...this.accounts[existingIndex], ...account, enabled: true }
    } else {
      this.accounts.push(account)
    }
    this.saveAccounts(this.accounts)
  }

  /** 감지된 로컬 앱을 계정으로 등록. 쿼터는 실시간 조회로만 채운다 (프리셋 숫자를 넣지 않는다) */
  public restoreDetectedAccount(app: DetectedApp): void {
    const acc: AccountConfig = {
      id: app.id,
      name: app.name,
      provider: app.provider as any,
      enabled: true,
      isLocalIde: app.id === 'local-antigravity'
    }

    this.addAccount(acc)
  }

  public resetToDefaultAccounts(): void {
    this.accounts = createDefaultAccounts()
    this.saveAccounts(this.accounts)
    // 기본으로 되돌리면 지웠던 Claude 조직·Cursor 사용자 카드도 다시 찾아 넣는다.
    this.patchConfig({ claudeOrgsSeen: [], cursorUsersSeen: [] })
  }

  private removed: { account: AccountConfig; index: number } | null = null

  public removeAccount(id: string): void {
    const index = this.accounts.findIndex(a => a.id === id)
    if (index < 0) return
    this.removed = { account: this.accounts[index], index }
    this.accounts = this.accounts.filter(a => a.id !== id)
    this.saveAccounts(this.accounts)
  }

  /** 방금 뺀 카드를 이름·색·표시 설정까지 그대로 제자리에 되돌린다. */
  public undoRemove(id: string): void {
    const last = this.removed
    if (last?.account.id !== id || this.accounts.some(a => a.id === id)) return
    this.removed = null
    this.accounts = [...this.accounts.slice(0, last.index), last.account, ...this.accounts.slice(last.index)]
    this.saveAccounts(this.accounts)
  }

  public toggleAccount(id: string, enabled: boolean): void {
    const target = this.accounts.find(a => a.id === id)
    if (target) {
      target.enabled = enabled
      this.saveAccounts(this.accounts)
    }
  }

  public reorderAccount(id: string, direction: 'up' | 'down'): void {
    const idx = this.accounts.findIndex(a => a.id === id)
    if (idx < 0) return
    const targetIdx = direction === 'up' ? idx - 1 : idx + 1
    if (targetIdx < 0 || targetIdx >= this.accounts.length) return

    const temp = this.accounts[idx]
    this.accounts[idx] = this.accounts[targetIdx]
    this.accounts[targetIdx] = temp
    this.saveAccounts(this.accounts)
  }

  public moveAccount(id: string, beforeId: string | null): void {
    this.saveAccounts(moveAccountBefore(this.accounts, id, beforeId))
  }

  public renameAccount(id: string, name: string): void {
    const clean = name.trim().slice(0, 60)
    if (!clean) return
    this.saveAccounts(this.accounts.map(a => a.id === id ? { ...a, name: clean } : a))
  }

  /** 발견된 Claude 조직을 계정 목록에 맞춘다(규칙은 syncClaudeOrgAccounts). 바뀌었으면 true. */
  public syncClaudeOrgs(orgs: ClaudeOrgSeen[], unresolvedCli: UnresolvedCli = null): boolean {
    const r = syncClaudeOrgAccounts(this.accounts, this.config.claudeOrgsSeen || [], orgs, unresolvedCli)
    if (!r.changed) return false
    this.saveAccounts(r.accounts)
    this.patchConfig({ claudeOrgsSeen: r.seen })
    return true
  }

  /** 사용자가 폴더를 직접 추가하면 그 폴더의 조직·사용자는 예전에 지웠더라도 다시 카드로 넣는다. */
  public forgetSeen(field: 'claudeOrgsSeen' | 'cursorUsersSeen', keys: string[]): void {
    if (!keys.length) return
    const drop = new Set(keys)
    this.patchConfig({ [field]: (this.config[field] || []).filter(o => !drop.has(o)) })
  }

  /** 앱 프로필 폴더에서 찾은 Cursor 사용자를 계정 목록에 맞춘다(규칙은 syncIdentityAccounts). 바뀌었으면 true. */
  public syncCursorUsers(found: FoundIdentity[]): boolean {
    const r = syncIdentityAccounts(this.accounts, this.config.cursorUsersSeen || [], found, { provider: 'cursor', field: 'cursorUser', idPrefix: 'cursor' })
    if (!r.changed) return false
    this.saveAccounts(r.accounts)
    this.patchConfig({ cursorUsersSeen: r.seen })
    return true
  }

  public patchAccountDisplay(id: string, patch: { showScoped?: boolean; hiddenInDock?: boolean; barColor?: string; launchCli?: string; launchApp?: string; launchCwd?: string }): void {
    this.saveAccounts(this.accounts.map(a => a.id === id ? { ...a, ...patch } : a))
  }

  public hideAccount(id: string, hidden: boolean): void {
    this.accounts = this.accounts.map(a => a.id === id ? { ...a, hidden } : a)
    this.saveAccounts(this.accounts)
  }
}

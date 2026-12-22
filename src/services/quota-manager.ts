import fs from 'node:fs'
import { AntigravityCliClient } from './antigravity-cli-client.js'
import { fetchClaudeUsage } from './claude-usage-client.js'
import { CodexLocalClient } from './codex-local-client.js'
import { CodexAppServerClient } from './codex-app-server-client.js'
import { GrokCliClient } from './grok-cli-client.js'
import { CursorClient, cursorUserLabel, cursorUsers } from './cursor-client.js'
import { AppProfiles } from './app-profiles.js'
import { CopilotClient } from './copilot-client.js'
import { GeminiCliClient } from './gemini-cli-client.js'
import { ClaudeOrgs, unresolvedCli } from './claude-orgs.js'
import { refreshCliTokenIfExpired } from './claude-cli-refresh.js'
import { AccountStore } from './account-store.js'
import type { AccountConfig, AccountUsage } from '../common/types.js'
import { displayUsage, retainedUsage } from '../common/widget-layout.js'
import { nextPollDelay } from '../common/poll-schedule.js'
import { msg } from '../common/i18n.js'
import { writeFileAtomic } from './file-write.js'

export class QuotaManager {
  private usages: Map<string, AccountUsage> = new Map()
  // 마지막 실측값. 파일에도 남겨 재시작 직후 조회가 실패해도(로그인 만료 등) 마지막 값을 '갱신 지연'으로 보여 준다.
  private lastGood: Map<string, AccountUsage> = new Map()
  private lastGoodSaveTimer: NodeJS.Timeout | undefined
  private timer: NodeJS.Timeout | null = null
  private isRefreshing: boolean = false
  private onStateChangeListeners: Array<(usages: AccountUsage[]) => void> = []
  // 서비스 하나를 받을 때마다 부르는 가벼운 알림(화면만 바로 갱신). 기록·알림은 전체 조회가 끝난 뒤 한 번.
  private onProgressListeners: Array<() => void> = []

  // 지난번 Claude 프로필 폴더 목록. 바뀌면(새 프로필 발견·제외) 조직을 바로 다시 찾는다.
  private claudeDirsKey = ''
  private claudeDirsChanged = false
  private current: Promise<AccountUsage[]> | null = null
  private queued: Promise<AccountUsage[]> | null = null

  constructor(private accountStore: AccountStore, private readonly lastGoodFile?: string) {
    if (!lastGoodFile) return
    try {
      const saved = JSON.parse(fs.readFileSync(lastGoodFile, 'utf-8')) as Record<string, AccountUsage>
      for (const [id, u] of Object.entries(saved)) if (u && typeof u === 'object' && u.primaryQuota) this.lastGood.set(id, { ...u, status: 'stale' })
    } catch { /* 처음 실행이거나 파일이 없음 */ }
  }

  private saveLastGood() {
    if (!this.lastGoodFile) return
    clearTimeout(this.lastGoodSaveTimer)
    this.lastGoodSaveTimer = setTimeout(() => {
      try {
        const ids = new Set(this.accountStore.getAccounts().map(a => a.id))
        const out: Record<string, AccountUsage> = {}
        for (const [id, u] of this.lastGood) if (ids.has(id) && !u.isEstimated) out[id] = u
        writeFileAtomic(this.lastGoodFile!, JSON.stringify(out))
      } catch (err) { console.warn('[QuotaManager] 마지막 사용량을 저장하지 못했습니다:', err) } // i18n-ok
    }, 1000)
  }

  public addListener(listener: (usages: AccountUsage[]) => void) {
    this.onStateChangeListeners.push(listener)
  }

  public addProgressListener(listener: () => void) {
    this.onProgressListeners.push(listener)
  }

  private progress() {
    for (const listener of this.onProgressListeners) { try { listener() } catch (err) { console.error('[QuotaManager] Progress listener error', err) } }
  }

  private notify() {
    const list = this.getUsages()
    for (const listener of this.onStateChangeListeners) {
      try {
        listener(list)
      } catch (err) {
        console.error('[QuotaManager] Listener error', err)
      }
    }
  }

  public getUsages(): AccountUsage[] {
    const accounts = this.accountStore.getAccounts().filter(a => a.enabled)
    const result: AccountUsage[] = []

    for (const acc of accounts) {
      // 아직 조회 전이면 기억해 둔 마지막 값부터 '확인 중'으로 보여 준다(켜자마자 카드가 비거나 숨지 않게).
      result.push(displayUsage(this.usages.get(acc.id), this.lastGood.get(acc.id), this.createInitialUsage(acc)))
    }
    return result
  }

  public get refreshing(): boolean { return this.isRefreshing }

  /**
   * customMock 이 정직한 데이터 소스인 계정인지.
   * 사용자가 직접 수치를 입력해 만든 custom 계정에서만 참이고,
   * 실계정(claude/codex/antigravity/google)의 프리셋 숫자는 실측을 대신할 수 없다.
   */
  private static isManualAccount(
    acc: AccountConfig
  ): acc is AccountConfig & { customMock: NonNullable<AccountConfig['customMock']> } {
    return acc.provider === 'custom' && !!acc.customMock
  }

  private createInitialUsage(acc: AccountConfig): AccountUsage {
    if (QuotaManager.isManualAccount(acc)) {
      const isWeeklyOnly = !!acc.customMock.isWeeklyOnly
      const primaryPct = isWeeklyOnly ? acc.customMock.weeklyPercent : acc.customMock.primaryPercent
      const primaryReset = isWeeklyOnly ? acc.customMock.weeklyReset : acc.customMock.primaryReset

      return {
        id: acc.id,
        name: acc.name,
        provider: acc.provider,
        iconLetter: acc.customMock.iconLetter || acc.name.charAt(0).toUpperCase(),
        brandColor: acc.customMock.brandColor || '#3B82F6',
        status: 'ready',
        isEstimated: true, // 사용자가 손으로 넣은 값이지 실측이 아니다
        isWeeklyOnly,
        primaryQuota: {
          remainingFraction: (100 - primaryPct) / 100,
          percentLeft: 100 - primaryPct,
          percentUsed: primaryPct,
          resetCountdown: primaryReset,
          isExhausted: primaryPct >= 100
        },
        weeklyQuota: {
          remainingFraction: (100 - acc.customMock.weeklyPercent) / 100,
          percentLeft: 100 - acc.customMock.weeklyPercent,
          percentUsed: acc.customMock.weeklyPercent,
          resetCountdown: acc.customMock.weeklyReset,
          isExhausted: acc.customMock.weeklyPercent >= 100
        },
        updatedAt: new Date().toISOString()
      }
    }

    return {
      id: acc.id,
      name: acc.name,
      provider: acc.provider,
      iconLetter: acc.name.charAt(0).toUpperCase(),
      brandColor: '#4285F4',
      status: 'loading',
      primaryQuota: {
        remainingFraction: 1.0,
        percentLeft: 100,
        percentUsed: 0,
        resetCountdown: '--',
        isExhausted: false
      },
      updatedAt: new Date().toISOString()
    }
  }

  /**
   * 설정의 프로필 값을 AppProfiles에 맞추고, 실행 중인 앱에서 새 프로필 폴더를 찾아 기억한다.
   * Claude 프로필 폴더 목록이 바뀐 것은 claudeDirsChanged에 적어 둔다(다음 조회가 조직을 바로 다시 찾게).
   */
  private async refreshProfiles(force = false): Promise<void> {
    const c = this.accountStore.getConfig()
    AppProfiles.configure({ added: c.profileFolders || [], excluded: c.profileExcluded || [], learned: c.profileLearned || [], scanProcesses: c.profileScanProcesses !== false })
    const learned = await AppProfiles.refresh(force)
    if (learned) this.accountStore.patchConfig({ profileLearned: learned })
    const key = AppProfiles.dirs('claude').join('|')
    if (key !== this.claudeDirsKey) this.claudeDirsChanged = true
    this.claudeDirsKey = key
  }

  /** 프로필을 지금 다시 찾는다(폴더 추가·제외·다시 찾기). 실행 중인 앱도 바로 다시 살핀다. */
  public async rescanProfiles(): Promise<void> {
    await this.refreshProfiles(true)
  }

  /**
   * 지금 상태로 새로 조회한다. 이미 도는 조회는 바뀌기 전 계정·설정으로 시작했을 수 있으므로 끝난 뒤 한 번 더 한다
   * (여러 번 불러도 한 번으로 모은다). 정해진 간격의 조회는 도는 것이 있으면 그것에 합류한다(poll).
   */
  public refreshAll(): Promise<AccountUsage[]> {
    if (!this.current) return this.poll()
    return this.queued ||= this.current.catch(() => {}).then(() => { this.queued = null; return this.poll() })
  }

  private poll(): Promise<AccountUsage[]> {
    return this.current ||= this.run().finally(() => { this.current = null })
  }

  private async run(): Promise<AccountUsage[]> {
    this.isRefreshing = true
    const enabled = () => this.accountStore.getAccounts().filter(a => a.enabled)
    // Claude·Cursor는 프로필·조직을 먼저 찾아야 하고 그 준비가 몇 초 걸릴 수 있다. 다른 서비스는 기다리지 않고 바로 묻는다.
    const needsProfiles = (a: AccountConfig) => a.provider === 'claude' || a.provider === 'cursor'
    try {
      CodexAppServerClient.keepOnly(enabled().filter(a => a.provider === 'codex').map(a => a.homeDir || ''))
      const others = Promise.all(enabled().filter(a => !needsProfiles(a)).map(a => this.refreshAccount(a)))
      await this.prepareProfiles()
      await Promise.all([others, ...enabled().filter(needsProfiles).map(a => this.refreshAccount(a))])
    } finally {
      // 비활성화되거나 제거된 계정의 값은 버린다.
      const ids = new Set(enabled().map(a => a.id))
      for (const id of this.usages.keys()) if (!ids.has(id)) this.usages.delete(id)
      this.isRefreshing = false
      this.saveLastGood()
      this.notify()
    }
    return this.getUsages()
  }

  /** 앱 프로필 폴더와 그 안의 Claude 조직·Cursor 사용자를 찾아 계정 목록에 맞춘다. 하나가 실패해도 나머지는 계속한다. */
  private async prepareProfiles(): Promise<void> {
    try {
      await this.refreshProfiles()
    } catch (err) {
      console.warn('[QuotaManager] 앱 프로필 찾기 실패', err) // i18n-ok
    }
    try {
      // Claude CLI 토큰이 만료되고 10분이 지나도록 아무도 갱신하지 않았으면 대신 갱신한다(쓰는 중인 토큰은 건드리지 않음).
      const cli = await refreshCliTokenIfExpired().catch(() => 'failed' as const)
      const changed = this.claudeDirsChanged
      this.claudeDirsChanged = false
      const orgs = await ClaudeOrgs.discover(cli === 'refreshed' || changed)
      this.accountStore.syncClaudeOrgs(orgs.map(o => ({ orgUuid: o.orgUuid, label: o.label, fromCli: o.tokens.some(t => t.source === 'cli') })), unresolvedCli(orgs))
    } catch (err) {
      console.warn('[QuotaManager] Claude 조직 확인 실패', err) // i18n-ok
    }
    // Cursor는 카드를 쓰는 사용자만 찾는다(상태 DB가 커서 그때만 읽는다).
    try {
      if (this.accountStore.getAccounts().some(a => a.provider === 'cursor')) this.accountStore.syncCursorUsers((await cursorUsers()).map(u => ({ key: u.userId, label: cursorUserLabel(u), primary: u.primary })))
    } catch (err) {
      console.warn('[QuotaManager] Cursor 사용자 확인 실패', err) // i18n-ok
    }
  }

  /** 이 계정을 맡은 서비스에 묻는다. */
  private ask(acc: AccountConfig): Promise<AccountUsage> | AccountUsage {
    // agy CLI가 기존 로그인 세션으로 조회한다(RPC 포트·CSRF·토큰을 다루지 않음).
    if (acc.provider === 'antigravity' || acc.isLocalIde) return AntigravityCliClient.fetchUsage(acc)
    if (acc.provider === 'claude') return acc.homeDir ? ClaudeOrgs.fetchHomeUsage(acc) : acc.orgUuid ? ClaudeOrgs.fetchUsage(acc) : fetchClaudeUsage(acc)
    if (acc.provider === 'codex') return CodexLocalClient.fetchUsage(acc)
    if (acc.provider === 'xai') return GrokCliClient.fetchUsage(acc)
    if (acc.provider === 'cursor') return CursorClient.fetchUsage(acc)
    if (acc.provider === 'copilot') return CopilotClient.fetchUsage(acc)
    if (acc.provider === 'google' && !acc.customMock) return GeminiCliClient.fetchUsage(acc)
    if (QuotaManager.isManualAccount(acc)) return this.createInitialUsage(acc) // 손으로 넣은 계정: 입력값이 곧 데이터
    // 조회 방법이 없는 서비스. 프리셋 숫자로 채우지 않는다.
    return { ...this.createInitialUsage(acc), status: 'error', errorMessage: msg('{provider} 실시간 쿼터 조회를 지원하지 않습니다', { provider: acc.provider }) }
  }

  /** 계정 하나를 조회해 받는 대로 바로 보여 준다. 실패하면 마지막 실측값을 '갱신 지연'으로 이어 쓴다. */
  private async refreshAccount(acc: AccountConfig): Promise<void> {
    let usage: AccountUsage
    try {
      usage = await this.ask(acc)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.warn(`[QuotaManager] ${acc.provider} 조회 실패:`, message) // i18n-ok
      usage = { ...(this.usages.get(acc.id) || this.createInitialUsage(acc)), status: 'error', errorMessage: message }
    }
    usage = { ...retainedUsage(usage, this.lastGood.get(acc.id)), pending: false }
    if (usage.status === 'ready' || usage.status === 'stale') this.lastGood.set(acc.id, usage)
    this.usages.set(acc.id, usage)
    this.progress()
  }

  private baseIntervalMs = 0
  private idleProbe: () => boolean = () => false

  /** 적응형 조회에 쓸 '지금 안 쓰는 중'(화면 잠김·한동안 입력 없음) 판정을 받는다. */
  public setIdleProbe(probe: () => boolean) { this.idleProbe = probe }

  /** 정한 간격을 기준으로 조회한다. 매번 다음 간격을 새로 정한다(nextPollDelay: 안 쓰는 동안 느리게, 리셋 직후 바로). */
  public startPolling(intervalSec: number, immediate = true) {
    this.stopPolling()
    this.baseIntervalMs = Math.max(10, intervalSec) * 1000
    this.scheduleNext()
    if (immediate) {
      this.poll().catch(e => console.warn('[QuotaManager] Initial refresh error', e))
    }
  }

  /** 잠금 해제·절전 해제처럼 다시 쓰기 시작할 때: 바로 묻고 간격을 처음부터 다시 잰다. */
  public wake() {
    if (!this.baseIntervalMs) return
    this.scheduleNext()
    this.poll().catch(e => console.warn('[QuotaManager] Wake refresh error', e))
  }

  private scheduleNext() {
    if (this.timer) clearTimeout(this.timer)
    const resets = this.getUsages().flatMap(u => [u.primaryQuota?.resetTime, u.weeklyQuota?.resetTime]).map(t => t ? Date.parse(t) : NaN)
    let idle = false
    try { idle = this.idleProbe() } catch { /* 판정 실패는 쓰는 중으로 본다 */ }
    this.timer = setTimeout(() => {
      this.poll().catch(e => console.warn('[QuotaManager] Polling error', e)).finally(() => { if (this.timer) this.scheduleNext() })
    }, nextPollDelay(this.baseIntervalMs, idle, resets))
  }

  public stopPolling() {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }
}

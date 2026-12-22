import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import readline from 'node:readline'
import type { AccountConfig, AccountUsage } from '../common/types.js'
import { codexHome, findExecutable } from './platform-paths.js'
import { msg } from '../common/i18n.js'
import { codexQuotas } from './codex-limits.js'
import { CODEX_CLI_BRAND } from './usage-quota.js'

export const CODEX_NOT_LOGGED_IN = msg('Codex에 로그인되어 있지 않습니다.')
/** app-server가 제때 답하지 않음. 프로세스는 살아 있어도 멈춘 것이므로 연결을 버리고 다음 조회 때 새로 띄운다. */
class CodexTimeout extends Error { constructor() { super(msg('Codex가 제때 답하지 않았어요')) } }

interface PendingRequest {
  resolve: (value: any) => void
  reject: (reason: any) => void
  timer: NodeJS.Timeout
}

class CodexAppServerConn {
  private childProcess: ChildProcess | null = null
  private rl: readline.Interface | null = null
  private nextId = 1
  private pendingRequests = new Map<number, PendingRequest>()
  private isInitialized = false
  private cachedUsage?: AccountUsage
  private lastFetchTime = 0
  private static executablePath: string | null = null

  /**
   * 로컬에 설치된 codex.exe 바이너리 탐색
   * (Codex Desktop, VSCode/Windsurf 확장 프로그램, PATH 등)
   */
  public static findCodexExecutable(): string | null {
    if (this.executablePath && fs.existsSync(this.executablePath)) {
      return this.executablePath
    }

    // 1. 환경변수 우선 확인
    if (process.env.CODEX_EXECUTABLE && fs.existsSync(process.env.CODEX_EXECUTABLE)) {
      this.executablePath = process.env.CODEX_EXECUTABLE
      return this.executablePath
    }

    const candidates: string[] = []

    // 2. Windows LocalAppData의 OpenAI Codex Desktop 바이너리 탐색
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    const codexBinDir = path.join(localAppData, 'OpenAI', 'Codex', 'bin')
    if (fs.existsSync(codexBinDir)) {
      try {
        const subdirs = fs.readdirSync(codexBinDir)
        for (const sub of subdirs) {
          const exePath = path.join(codexBinDir, sub, 'codex.exe')
          if (fs.existsSync(exePath)) {
            candidates.push(exePath)
          }
        }
      } catch {}
    }

    // 2-1. PATH와 사용자 설치 위치의 codex(Linux는 ~/.local/bin 등, Windows는 codex.exe)
    const onPath = findExecutable('codex')
    if (onPath) candidates.push(onPath)

    // 3. VS Code / Windsurf 확장 프로그램 경로 탐색
    const homeDir = os.homedir()
    const extDirs = [
      path.join(homeDir, '.vscode', 'extensions'),
      path.join(homeDir, '.windsurf', 'extensions')
    ]
    for (const extDir of extDirs) {
      if (fs.existsSync(extDir)) {
        try {
          const subdirs = fs.readdirSync(extDir)
          for (const sub of subdirs) {
            if (sub.startsWith('openai.chatgpt-')) {
              for (const exePath of codexExtensionBinaries(path.join(extDir, sub, 'bin'))) {
                if (fs.existsSync(exePath)) candidates.push(exePath)
              }
            }
          }
        } catch {}
      }
    }

    // 4. 가장 최근에 수정된 바이너리 선택
    if (candidates.length > 0) {
      let newestPath = candidates[0]
      let newestMtime = 0
      for (const p of candidates) {
        try {
          const stat = fs.statSync(p)
          if (stat.mtimeMs > newestMtime) {
            newestMtime = stat.mtimeMs
            newestPath = p
          }
        } catch {}
      }
      this.executablePath = newestPath
      return newestPath
    }

    return null
  }

  /**
   * codex app-server 프로세스 실행 및 JSON-RPC 연결
   */
  private connecting: Promise<void> | null = null
  static quitHooked = false

  constructor(private readonly home = '') {}

  // 여러 계정이 동시에 조회해도 프로세스는 하나만 띄운다(둘이 각자 띄우면 나중 것이 앞 것을 끈다).
  private ensureConnected(): Promise<void> {
    if (this.childProcess && this.isInitialized && !this.childProcess.killed) return Promise.resolve()
    this.connecting ||= this.connect().finally(() => { this.connecting = null })
    return this.connecting
  }

  private async connect(): Promise<void> {
    this.close()

    const executable = CodexAppServerConn.findCodexExecutable()
    if (!executable) {
      throw new Error(msg('Codex 실행 파일({exe})을 찾을 수 없습니다.', { exe: process.platform === 'win32' ? 'codex.exe' : 'codex' }))
    }

    return new Promise<void>((resolve, reject) => {
      let settled = false

      try {
        const child = this.childProcess = spawn(executable, ['app-server'], {
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'ignore'],
          // 두 번째 계정: 그 계정의 로그인 폴더를 쓴다(Codex 공식 CODEX_HOME)
          ...(this.home ? { env: { ...process.env, CODEX_HOME: this.home } } : {})
        })

        if (!this.childProcess.stdin || !this.childProcess.stdout) {
          this.close()
          return reject(new Error(msg('Codex app-server stdio 파이프 열기 실패')))
        }
        // 막 끝난 프로세스에 쓰면 EPIPE가 이벤트로 온다. 받지 않으면 앱 전체의 오류 창이 뜬다(실패는 시간 초과·exit가 처리한다).
        child.stdin!.on('error', () => {})

        this.rl = readline.createInterface({
          input: this.childProcess.stdout,
          crlfDelay: Infinity
        })

        this.rl.on('line', (line: string) => {
          this.handleLine(line)
        })

        // 이미 다른 프로세스로 바뀐 뒤 옛 프로세스가 끝나도 새 프로세스를 끄지 않는다.
        child.on('error', (err) => {
          console.warn('[CodexAppServer] Process error:', err)
          if (this.childProcess === child) this.close()
          if (!settled) {
            settled = true
            reject(err)
          }
        })

        child.on('exit', () => {
          if (this.childProcess === child) this.close()
        })

        // 앱 종료 시 프로세스 확실한 정리(다시 띄울 때마다 쌓이지 않게 한 번만 건다)
        if (!CodexAppServerConn.quitHooked) {
          CodexAppServerConn.quitHooked = true
          process.once('exit', () => CodexAppServerClient.close())
        }

        // JSON-RPC 핸드셰이크: initialize -> initialized
        this.sendRequest('initialize', {
          clientInfo: {
            name: 'ai_usage_widget',
            title: 'AI Usage Widget',
            version: '1.0.0'
          },
          capabilities: {
            experimentalApi: true
          }
        }, 5000)
          .then(() => {
            this.sendNotification('initialized', {})
            this.isInitialized = true
            if (!settled) {
              settled = true
              resolve()
            }
          })
          .catch((err) => {
            this.close()
            if (!settled) {
              settled = true
              reject(err)
            }
          })
      } catch (err) {
        this.close()
        if (!settled) {
          settled = true
          reject(err)
        }
      }
    })
  }

  private handleLine(line: string): void {
    const trimmed = line.trim()
    if (!trimmed) return

    try {
      const msg = JSON.parse(trimmed)
      if (msg.id !== undefined && this.pendingRequests.has(msg.id)) {
        const req = this.pendingRequests.get(msg.id)!
        this.pendingRequests.delete(msg.id)
        clearTimeout(req.timer)

        if (msg.error) {
          req.reject(new Error(msg.error.message || 'Codex app-server error'))
        } else {
          req.resolve(msg.result)
        }
      }
    } catch {
      // JSON 파싱 무시 (로그 메시지 등)
    }
  }

  private sendRequest<T = any>(method: string, params: any = {}, timeoutMs = 4000): Promise<T> {
    if (!this.childProcess?.stdin || this.childProcess.killed) {
      return Promise.reject(new Error('Codex app-server is not running'))
    }

    const id = this.nextId++
    const payload = JSON.stringify({ method, id, params }) + '\n'

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id)
        reject(new CodexTimeout())
      }, timeoutMs)

      this.pendingRequests.set(id, { resolve, reject, timer })

      try {
        this.childProcess!.stdin!.write(payload)
      } catch (err) {
        this.pendingRequests.delete(id)
        clearTimeout(timer)
        reject(err)
      }
    })
  }

  private sendNotification(method: string, params: any = {}): void {
    if (!this.childProcess?.stdin || this.childProcess.killed) return
    const payload = JSON.stringify({ method, params }) + '\n'
    try {
      this.childProcess.stdin.write(payload)
    } catch {}
  }

  public close(): void {
    this.isInitialized = false
    this.cachedUsage = undefined
    for (const [, req] of this.pendingRequests) {
      clearTimeout(req.timer)
      req.reject(new Error('Codex app-server closed'))
    }
    this.pendingRequests.clear()

    if (this.rl) {
      try { this.rl.close() } catch {}
      this.rl = null
    }

    if (this.childProcess) {
      try {
        if (!this.childProcess.killed) {
          this.childProcess.kill('SIGTERM')
        }
      } catch {}
      this.childProcess = null
    }
  }

  /**
   * codex app-server를 통해 공식 실시간 사용량 조회
   */
  public async fetchUsage(account: AccountConfig): Promise<AccountUsage> {
    const now = Date.now()
    // 10초 캐시
    if (this.cachedUsage && (now - this.lastFetchTime < 10000)) {
      return { ...this.cachedUsage, id: account.id, name: account.name }
    }

    // 다른 계정으로 다시 로그인했으면(auth.json이 바뀜) 옛 로그인으로 떠 있는 프로세스를 버린다.
    const login = this.loginStamp()
    if (this.lastLogin !== null && login !== this.lastLogin) this.close()
    this.lastLogin = login

    try { return await this.query(account, now) }
    catch (err) { if (err instanceof CodexTimeout) this.close(); throw err }
    // 조회하는 동안 app-server가 토큰을 갱신해 다시 쓴 것은 '다시 로그인'이 아니다.
    finally { this.lastLogin = this.loginStamp() }
  }

  private lastLogin: string | null = null
  private loginStamp() {
    try { return String(fs.statSync(path.join(this.home || codexHome(), 'auth.json')).mtimeMs) } catch { return '' }
  }

  private async query(account: AccountConfig, now: number): Promise<AccountUsage> {
    await this.ensureConnected()

    // 1. 계정 정보 확인
    const accountRes = await this.sendRequest('account/read', { refreshToken: false }, 3500)
    const accountInfo = accountRes?.account
    if (!accountInfo) {
      throw new Error(CODEX_NOT_LOGGED_IN)
    }

    const email = accountInfo.email || ''
    const planTypeRaw = accountInfo.planType || accountInfo.type || 'Plus'
    const planName = this.formatPlanName(planTypeRaw)

    // 2. 실시간 한도(RateLimits) 조회
    const limitsRes = await this.sendRequest('account/rateLimits/read', {}, 3500)
    const rateLimits = limitsRes?.rateLimits || (limitsRes?.rateLimitsByLimitId && Object.values(limitsRes.rateLimitsByLimitId)[0])

    const window = (w: any) => w && { usedPercent: w.usedPercent, minutes: w.windowDurationMins, resetsAtMs: Number(w.resetsAt) * 1000 }
    const quotas = codexQuotas(window(rateLimits?.primary), window(rateLimits?.secondary))
    if (!quotas) throw new Error(msg('Codex 레이트리밋 정보가 비어 있습니다.'))

    const usage: AccountUsage = {
      id: account.id,
      name: account.name || 'Codex CLI',
      provider: 'codex',
      iconLetter: CODEX_CLI_BRAND.letter,
      brandColor: CODEX_CLI_BRAND.color,
      email,
      tier: msg('{plan} (공식 app-server)', { plan: planName }),
      plan: planName,
      status: 'ready',
      ...quotas,
      updatedAt: new Date().toISOString()
    }

    this.cachedUsage = usage
    this.lastFetchTime = now
    return usage
  }

  private formatPlanName(raw: string): string {
    const lower = raw.toLowerCase()
    switch (lower) {
      case 'plus': return 'ChatGPT Plus'
      case 'pro': return 'ChatGPT Pro'
      case 'team': return 'ChatGPT Team'
      case 'enterprise': case 'ent26': return 'ChatGPT Enterprise'
      case 'free': return 'ChatGPT Free'
      default: return raw.charAt(0).toUpperCase() + raw.slice(1)
    }
  }
}

/** VS Code 확장(openai.chatgpt-*)의 bin 아래 이 OS·CPU용 codex 후보 */
function codexExtensionBinaries(binDir: string): string[] {
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
  if (process.platform === 'win32') return [path.join(binDir, `windows-${arch}`, 'codex.exe'), path.join(binDir, 'windows-x86_64', 'codex.exe')]
  if (process.platform === 'darwin') return [path.join(binDir, `macos-${arch}`, 'codex')]
  return [path.join(binDir, `linux-${arch}`, 'codex')]
}

/** 로그인 폴더마다 연결 하나. 기본 계정은 빈 문자열(평소 ~/.codex). */
export class CodexAppServerClient {
  private static conns = new Map<string, CodexAppServerConn>()
  static findCodexExecutable() { return CodexAppServerConn.findCodexExecutable() }
  static fetchUsage(account: AccountConfig) {
    const home = account.homeDir || ''
    let c = this.conns.get(home)
    if (!c) { c = new CodexAppServerConn(home); this.conns.set(home, c) }
    return c.fetchUsage(account)
  }
  /** 지우거나 끈 계정의 프로세스를 정리한다. homes는 지금 조회하는 Codex 계정의 로그인 폴더. */
  static keepOnly(homes: string[]) {
    for (const [home, c] of this.conns) if (!homes.includes(home)) { c.close(); this.conns.delete(home) }
  }
  static close() { for (const c of this.conns.values()) c.close() }
}

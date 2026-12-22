import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { AccountConfig, AccountUsage } from '../common/types.js'
import { failedUsage, quotaFromUsed } from './usage-quota.js'
import { findExecutable } from './platform-paths.js'
import { msg } from '../common/i18n.js'

type AgyErrorCode =
  | 'ANTIGRAVITY_CLI_NOT_FOUND'
  | 'ANTIGRAVITY_NOT_AUTHENTICATED'
  | 'ANTIGRAVITY_CLI_TIMEOUT'
  | 'ANTIGRAVITY_QUOTA_PARSE_ERROR'
  | 'ANTIGRAVITY_QUOTA_UNAVAILABLE'

const ERROR_TEXT: Record<AgyErrorCode, string> = {
  ANTIGRAVITY_CLI_NOT_FOUND: msg('agy CLI를 찾을 수 없습니다'),
  ANTIGRAVITY_NOT_AUTHENTICATED: msg('agy CLI 로그인이 필요합니다'),
  ANTIGRAVITY_CLI_TIMEOUT: msg('agy CLI 응답 시간 초과'),
  ANTIGRAVITY_QUOTA_PARSE_ERROR: msg('agy CLI 응답을 해석하지 못했습니다'),
  ANTIGRAVITY_QUOTA_UNAVAILABLE: msg('사용량 정보를 받지 못했습니다')
}

class AgyError extends Error {
  constructor(public code: AgyErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code)
  }
}

// `agy -p "/usage" --output-format json` 의 실측 구조 (CLI 1.2.7). remaining_fraction/reset_time 은 snake_case
interface AgyBucket {
  id?: string
  name?: string
  window?: string // 'weekly' | '5h'
  remaining_fraction?: number
  reset_time?: string
}
interface AgyGroup {
  name?: string
  buckets?: AgyBucket[]
}
interface AgyUsageResponse {
  status?: string
  response?: string
  command?: { data?: { groups?: AgyGroup[] } }
}

const CLI_TIMEOUT_MS = 15000
// 조회마다 프로그램을 띄우므로 조회 간격을 아주 짧게 정해도 1분에 한 번만 묻는다(실패는 기억하지 않는다).
const MIN_INTERVAL_MS = 55e3

const quotaOf = (x: { b: AgyBucket; f: number }) => quotaFromUsed(100 - Math.round(x.f * 100), x.b.reset_time)

export class AntigravityCliClient {
  private static cachedPath?: string
  private static last?: { at: number; usage: AccountUsage }

  /** PATH(·Linux 사용자 설치 위치) → %LOCALAPPDATA%\agy\bin 순으로 agy 탐색 */
  private static findAgy(): string | null {
    if (this.cachedPath && fs.existsSync(this.cachedPath)) return this.cachedPath
    const found = findExecutable('agy') || (process.env.LOCALAPPDATA ? findExecutable('agy', [path.join(process.env.LOCALAPPDATA, 'agy', 'bin')]) : null)
    if (found) this.cachedPath = found
    return found
  }

  /** 읽기 전용 슬래시 명령: 에이전트 턴/쿼터 소비/대화 생성 없이 JSON만 반환 (CLI >= 1.1.11) */
  private static runUsage(agyPath: string): Promise<AgyUsageResponse> {
    return new Promise((resolve, reject) => {
      // agy 는 조회 중에 자기 자신의 백그라운드 업데이터(`agy --bg-updater` -> `agy --version`)를 띄우는데,
      // 그 자식은 부모의 숨김 콘솔에서 떨어져 나오므로 windowsHide 로는 막을 수 없고 터미널 창이 깜박인다.
      // 이 환경변수는 우리가 띄우는 agy 프로세스에만 적용되고 사용자의 대화형 agy 세션에는 영향이 없다.
      execFile(
        agyPath,
        ['-p', '/usage', '--output-format', 'json'],
        {
          windowsHide: true,
          shell: false,
          timeout: CLI_TIMEOUT_MS,
          maxBuffer: 1024 * 1024,
          env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }
        },
        (error, stdout, stderr) => {
          if (error) {
            const e = error as NodeJS.ErrnoException & { killed?: boolean }
            if (e.code === 'ENOENT') return reject(new AgyError('ANTIGRAVITY_CLI_NOT_FOUND'))
            if (e.killed) return reject(new AgyError('ANTIGRAVITY_CLI_TIMEOUT'))
            const text = `${stdout}\n${stderr}`
            // ponytail: 로그아웃 시 실제 출력은 미확인(세션이 홈 디렉터리 밖에 저장돼 재현 불가) — 문구 기반 추정
            if (/auth|log ?in|sign ?in|credential|unauthenticated/i.test(text)) {
              return reject(new AgyError('ANTIGRAVITY_NOT_AUTHENTICATED'))
            }
            return reject(new AgyError('ANTIGRAVITY_QUOTA_UNAVAILABLE', (stderr || e.message).trim().slice(0, 200)))
          }
          try {
            resolve(JSON.parse(stdout) as AgyUsageResponse)
          } catch (parseErr) {
            reject(new AgyError('ANTIGRAVITY_QUOTA_PARSE_ERROR', (parseErr as Error).message))
          }
        }
      )
    })
  }

  /** 0~1 범위의 유효한 수치일 때만 반환. 필드 누락/스키마 변경을 '100% 남음'으로 해석하지 않는다 */
  private static fracOf(b: AgyBucket): number | null {
    const v = b.remaining_fraction
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? v : null
  }

  /** agy JSON → 기존 내부 AccountUsage (UI는 agy의 원본 구조를 모른다) */
  private static toUsage(account: AccountConfig, res: AgyUsageResponse): AccountUsage {
    if (res.status && res.status !== 'SUCCESS') {
      const text = res.response || ''
      throw new AgyError(/auth|log ?in|sign ?in|credential/i.test(text) ? 'ANTIGRAVITY_NOT_AUTHENTICATED' : 'ANTIGRAVITY_QUOTA_UNAVAILABLE', text.slice(0, 200))
    }
    const groups = res.command?.data?.groups
    if (!Array.isArray(groups) || !groups.some(g => g.buckets?.length)) {
      throw new AgyError('ANTIGRAVITY_QUOTA_UNAVAILABLE')
    }

    // 헤드라인: 모든 그룹의 버킷 중 가장 빠듯한 값 (5시간 / 주간). 수치가 없는 버킷은 건너뛴다
    let primary: { b: AgyBucket; f: number } | undefined
    let weekly: { b: AgyBucket; f: number } | undefined

    for (const g of groups) {
      for (const b of g.buckets ?? []) {
        const f = this.fracOf(b)
        if (f === null) continue
        if (b.window === 'weekly') {
          if (!weekly || f < weekly.f) weekly = { b, f }
        } else if (b.window === '5h') {
          if (!primary || f < primary.f) primary = { b, f }
        }
      }
    }

    // 5h/weekly 중 아무것도 못 읽었으면 스키마가 바뀐 것이다 — 100% 남음으로 보이게 두지 않는다
    if (!primary && !weekly) {
      throw new AgyError('ANTIGRAVITY_QUOTA_PARSE_ERROR', msg('5h/weekly 버킷의 remaining_fraction 을 찾지 못했습니다'))
    }

    // 5h 버킷이 없으면 주간 한도만 있는 계정으로 본다 (가짜 5h 100% 를 만들지 않는다)
    const isWeeklyOnly = !primary
    const head = primary ?? weekly!

    return {
      id: account.id,
      name: account.name || 'Antigravity',
      provider: 'antigravity',
      iconLetter: 'A',
      brandColor: '#2563EB',
      tier: 'Antigravity CLI',
      status: 'ready',
      isWeeklyOnly,
      primaryQuota: quotaOf(head),
      weeklyQuota: weekly && quotaOf(weekly),
      updatedAt: new Date().toISOString()
    }
  }

  public static async fetchUsage(account: AccountConfig): Promise<AccountUsage> {
    if (this.last && Date.now() - this.last.at < MIN_INTERVAL_MS) return { ...this.last.usage, id: account.id, name: account.name || this.last.usage.name }
    try {
      const agyPath = this.findAgy()
      if (!agyPath) throw new AgyError('ANTIGRAVITY_CLI_NOT_FOUND')
      const usage = this.toUsage(account, await this.runUsage(agyPath))
      this.last = { at: Date.now(), usage }
      return usage
    } catch (e) {
      const code: AgyErrorCode = e instanceof AgyError ? e.code : 'ANTIGRAVITY_QUOTA_UNAVAILABLE'
      console.warn('[AntigravityCli]', e instanceof Error ? e.message : e)
      return failedUsage(account, { name: 'Antigravity', letter: 'A', color: '#2563EB' }, 'error', `${ERROR_TEXT[code]} (${code})`)
    }
  }
}

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { AccountConfig, AccountUsage } from '../common/types.js'
import { claudeOAuthHeaders as headers, ClaudeRateLimitError, parseClaudeDesktopLiveUsage, readClaudeDesktopTokens, requestClaudeUsage } from './claude-desktop-oauth.js'
import { cliConfigDir, cliNeedsRelogin, cliOauthExpired, readCliOauth, refreshCliTokenIfExpired } from './claude-cli-refresh.js'
import { msg } from '../common/i18n.js'
import type { UnresolvedCli } from '../common/claude-org-sync.js'

/**
 * Claude 조직(팀/개인)별 사용량. 한 계정(이메일)이 여러 조직에 속할 수 있고 한도와 로그인 토큰은 조직마다 따로다.
 * CLI(~/.claude/.credentials.json)와 데스크톱 앱 캐시에 있는 토큰을 모두 모아 /api/oauth/profile로 조직을 확인하고,
 * 조직마다 카드 하나로 보여 준다. 토큰은 읽기만 하고 갱신하지 않는다(각 앱이 갱신한다).
 */
const API = 'https://api.anthropic.com/api/oauth'
const DISCOVER_TTL_MS = 60e3
// Claude 사용량 API는 요청 제한(429)이 빡빡하고 Claude Code도 같은 주소를 묻는다. 설정 안내대로 2분에 한 번만 묻는다.
const USAGE_MIN_INTERVAL_MS = 2 * 60e3
const MAX_BACKOFF_MS = 10 * 60e3
// 막혀 있어도 마지막 값이 이만큼 새로우면 경고(!) 없이 그 값을 보여 준다.
const QUIET_STALE_MS = 15 * 60e3

/** 429를 연달아 받을수록 오래 쉰다(4·8·10분…). 서비스가 알려 준 시간보다 짧게 쉬지는 않는다. */
export function rateLimitWait(retryAfterMs: number, strikes: number): number {
  return Math.max(retryAfterMs, Math.min(MAX_BACKOFF_MS, USAGE_MIN_INTERVAL_MS * 2 ** strikes))
}

export interface ClaudeToken { token: string; expiresAt: number | null; source: 'cli' | 'desktop'; scopes: string[]; dir?: string } // dir: 데스크톱 앱 프로필 폴더
export interface ClaudeProfile { orgUuid: string; orgName: string; orgType: string; rateTier?: string; email: string }
export interface ClaudeOrg extends ClaudeProfile { label: string; kind: string; tokens: ClaudeToken[] }

const KIND: Record<string, string> = { claude_team: msg('팀'), claude_enterprise: msg('엔터프라이즈') }

/** 플랜 배지. 등급 문자열 예: default_claude_max_20x, default_claude_max_5x. 모르면 조직 종류로. */
export function claudePlan(orgType: string, rateTier?: string): string {
  const t = (rateTier || '').toLowerCase(), mult = /(\d+)x/.exec(t)?.[1]
  if (orgType === 'claude_team') return mult ? `Team ${mult}x` : 'Team'
  if (orgType === 'claude_enterprise') return 'Enterprise'
  if (t.includes('max') || orgType === 'claude_max') return mult ? `Max ${mult}x` : 'Max'
  if (orgType === 'claude_pro' || t.includes('pro')) return 'Pro'
  return orgType ? orgType.replace(/^claude_/, '').replace(/^\w/, c => c.toUpperCase()) : ''
}

/** 카드 기본 이름: 팀은 조직 이름, 개인은 이메일 앞부분. */
export function claudeOrgLabel(p: Pick<ClaudeProfile, 'orgType' | 'orgName' | 'email'>) {
  const kind = KIND[p.orgType] || msg('개인')
  const who = kind === '개인' ? (p.email.split('@')[0] || p.orgName) : p.orgName // i18n-ok
  return { kind, label: `Claude ${kind} · ${who}` }
}

/** 토큰을 조직별로 묶는다. 조직 안에서는 Claude Code 범위가 있는 것, CLI, 만료가 늦은 순으로 먼저 쓴다. */
export function groupClaudeOrgs(found: Array<{ token: ClaudeToken; profile: ClaudeProfile }>): ClaudeOrg[] {
  const byOrg = new Map<string, ClaudeOrg>()
  for (const { token, profile } of found) {
    const org = byOrg.get(profile.orgUuid) || { ...profile, ...claudeOrgLabel(profile), tokens: [] }
    if (!org.tokens.some(t => t.token === token.token)) org.tokens.push(token)
    byOrg.set(profile.orgUuid, org)
  }
  const score = (t: ClaudeToken) => (t.scopes.includes('user:sessions:claude_code') ? 2 : 0) + (t.source === 'cli' ? 1 : 0)
  for (const org of byOrg.values()) org.tokens.sort((a, b) => score(b) - score(a) || (b.expiresAt ?? Infinity) - (a.expiresAt ?? Infinity))
  // 팀·엔터프라이즈를 앞에, 그다음 이름 순.
  return [...byOrg.values()].sort((a, b) => Number(b.kind !== '개인') - Number(a.kind !== '개인') || a.label.localeCompare(b.label)) // i18n-ok
}

/** CLI 설정 파일(~/.claude.json의 oauthAccount)에 적힌 조직. 토큰이 만료돼도 읽을 수 있다. */
function cliOrgUuid(): string | null {
  const file = process.env.CLAUDE_CONFIG_DIR ? path.join(cliConfigDir(), '.claude.json') : path.join(os.homedir(), '.claude.json')
  try { const id = JSON.parse(fs.readFileSync(file, 'utf-8'))?.oauthAccount?.organizationUuid; return typeof id === 'string' && id ? id : null } catch { return null }
}

/**
 * CLI 로그인이 만료된 조직과 만료된 지 몇 시간인지.
 * 만료되고 10분이 지나면 위젯이 대신 갱신한다(claude-cli-refresh). 그 전이나 갱신 토큰까지 끝났을 때 이 안내를 쓴다.
 */
export function cliExpiredOrg(): { orgUuid: string; hours: number } | null {
  const oauth = readCliOauth(), orgUuid = oauth && cliOauthExpired(oauth) ? cliOrgUuid() : null
  return orgUuid ? { orgUuid, hours: (Date.now() - oauth!.expiresAt!) / 3600e3 } : null
}
/** 찾은 조직에 CLI 로그인의 조직이 없을 때: CLI 로그인이 있으면 설정 파일에 적힌 조직, 로그인 자체가 없으면 null. */
export const unresolvedCli = (orgs: ClaudeOrg[]): UnresolvedCli => orgs.some(o => o.tokens.some(t => t.source === 'cli')) || !readCliOauth() ? null : { orgUuid: cliOrgUuid() }
export const cliExpiredMessage = (hours: number) => cliNeedsRelogin()
  ? msg('Claude Code CLI 로그인 기간(약 한 달)이 끝났어요. 터미널에서 claude를 실행해 다시 로그인해 주세요')
  : hours < 1 ? msg('Claude Code CLI 토큰이 방금 만료됐어요. 앱이 곧 자동으로 다시 연결해요(바로 하려면 터미널에서 claude 실행)')
  : hours < 48 ? msg('Claude Code CLI 토큰이 {n}시간 전에 만료됐어요. 앱이 곧 자동으로 다시 연결해요(바로 하려면 터미널에서 claude 실행)', { n: Math.floor(hours) })
  : msg('Claude Code CLI 토큰이 {n}일 전에 만료됐어요. 앱이 곧 자동으로 다시 연결해요(바로 하려면 터미널에서 claude 실행)', { n: Math.floor(hours / 24) })

/** CLI 로그인 파일은 있는데 토큰이 만료된 상태. */
const cliTokenExpired = (dir: string) => { const o = readCliOauth(dir); return !!o && cliOauthExpired(o) }

function readCliToken(dir = cliConfigDir()): ClaudeToken | null {
  const o = readCliOauth(dir)
  if (!o || cliOauthExpired(o)) return null
  return { token: o.accessToken!, expiresAt: o.expiresAt ?? null, source: 'cli', scopes: Array.isArray(o.scopes) ? o.scopes : [] }
}

const fingerprint = (token: string) => createHash('sha256').update(token).digest('hex').slice(0, 16)

export class ClaudeOrgs {
  private static orgs: ClaudeOrg[] = []
  private static discoveredAt = 0
  private static pending: Promise<ClaudeOrg[]> | null = null
  // 토큰마다 조직은 바뀌지 않으므로 지문으로 기억해 profile 호출을 아낀다.
  private static profiles = new Map<string, ClaudeProfile>()
  private static lastUsage = new Map<string, { at: number; usage: AccountUsage }>()
  private static backoffUntil = new Map<string, number>()
  private static strikes = new Map<string, number>()

  static discover(force = false): Promise<ClaudeOrg[]> {
    if (!force && Date.now() - this.discoveredAt < DISCOVER_TTL_MS) return Promise.resolve(this.orgs)
    // 도는 중인 찾기는 바뀌기 전 폴더 목록으로 시작했으므로, 꼭 새로 찾아야 하면 끝난 뒤 한 번 더 찾는다.
    if (this.pending) return force ? this.pending.then(() => this.discover(true)) : this.pending
    this.pending = this.scan().finally(() => { this.pending = null })
    return this.pending
  }

  private static async scan(): Promise<ClaudeOrg[]> {
    const tokens: ClaudeToken[] = []
    const cli = readCliToken()
    if (cli) tokens.push(cli)
    for (const t of await readClaudeDesktopTokens()) tokens.push({ token: t.token, expiresAt: t.expiresAt, source: 'desktop', scopes: t.scopes, dir: t.dir })
    const found: Array<{ token: ClaudeToken; profile: ClaudeProfile }> = []
    const unknown: ClaudeToken[] = []
    await Promise.all(tokens.map(async token => {
      const profile = await this.profileOf(token.token)
      if (profile) found.push({ token, profile })
      else unknown.push(token)
    }))
    // 새 토큰의 조직을 이번에 확인하지 못했으면(네트워크 오류 등) 같은 곳(CLI·그 프로필 폴더)에서 왔던 만료 전 토큰을 이어 쓴다.
    // 하나만 실패해도 그 조직이 목록에서 빠져 '로그인 정보를 찾지 못했어요'로 보이지 않게.
    const now = Date.now(), sameSource = (a: ClaudeToken, b: ClaudeToken) => a.source === b.source && a.dir === b.dir
    for (const org of this.orgs) for (const t of org.tokens) {
      if ((t.expiresAt ?? Infinity) > now && unknown.some(u => sameSource(u, t)) && !found.some(x => x.token.token === t.token)) found.push({ token: t, profile: org })
    }
    // 한 번도 조직을 확인하지 못했으면(네트워크 오류 등) 지난 결과를 유지한다.
    if (found.length || !tokens.length) this.orgs = groupClaudeOrgs(found)
    this.discoveredAt = Date.now()
    return this.orgs
  }

  private static async profileOf(token: string): Promise<ClaudeProfile | null> {
    const key = fingerprint(token), known = this.profiles.get(key)
    if (known) return known
    try {
      const res = await fetch(`${API}/profile`, { headers: headers(token), signal: AbortSignal.timeout(5000), redirect: 'error' })
      if (!res.ok) { await res.body?.cancel().catch(() => {}); return null }
      const j = await res.json() as { account?: { email?: string }; organization?: { uuid?: string; name?: string; organization_type?: string; rate_limit_tier?: string } }
      if (!j.organization?.uuid) return null
      const profile = { orgUuid: j.organization.uuid, orgName: j.organization.name || '', orgType: j.organization.organization_type || '', rateTier: j.organization.rate_limit_tier, email: j.account?.email || '' }
      this.profiles.set(key, profile)
      return profile
    } catch { return null }
  }

  /** 요청 제한으로 쉬는 동안: 마지막 값이 새로우면 경고 없이 그 값을, 오래됐으면 오류(카드에 '잠깐 조회를 막았어요' 안내)를. */
  private static whileLimited(key: string, account: AccountConfig, message: string): AccountUsage {
    const cached = this.lastUsage.get(key)
    if (cached && Date.now() - cached.at < QUIET_STALE_MS) return { ...cached.usage, id: account.id, name: account.name }
    throw new Error(message)
  }

  static async fetchUsage(account: AccountConfig): Promise<AccountUsage> {
    const orgUuid = account.orgUuid!
    const early = this.beforeRequest(orgUuid, account)
    if (early) return early
    const org = (await this.discover()).find(o => o.orgUuid === orgUuid)
    if (!org) {
      const expired = cliExpiredOrg()
      throw new Error(expired?.orgUuid === orgUuid ? cliExpiredMessage(expired.hours)
        : msg('이 조직의 로그인 정보를 찾지 못했어요. Claude 데스크톱 앱에서 이 조직으로 한 번 전환하거나, 터미널에서 claude를 실행해 주세요'))
    }
    const result = await this.requestUsage(orgUuid, account, org.tokens, org)
    if (typeof result !== 'number') return result
    // 토큰이 모두 거절되면 다음 조회 때 다시 찾는다.
    this.discoveredAt = 0
    throw new Error(result ? msg('이 조직의 사용량을 받지 못했어요 (HTTP {status})', { status: result }) : msg('이 조직의 사용량을 받지 못했어요'))
  }

  /**
   * '다른 로그인 폴더' 계정: 그 폴더(CLAUDE_CONFIG_DIR)에 로그인한 Claude Code 토큰 하나로 조회한다.
   * 기본 로그인과 같은 규칙으로 만료되고 10분이 지나면 대신 갱신한다.
   */
  static async fetchHomeUsage(account: AccountConfig): Promise<AccountUsage> {
    const dir = path.resolve(account.homeDir!), key = `home:${dir}`
    const early = this.beforeRequest(key, account)
    if (early) return early
    await refreshCliTokenIfExpired(dir).catch(() => {})
    const token = readCliToken(dir)
    if (!token) {
      throw new Error(cliTokenExpired(dir)
        ? cliNeedsRelogin(dir)
          ? msg('Claude Code CLI 로그인 기간(약 한 달)이 끝났어요. 이 로그인 폴더로 다시 로그인해 주세요')
          : msg('Claude Code CLI 토큰이 만료됐어요. 앱이 곧 자동으로 다시 연결해요')
        : msg('이 로그인 폴더에서 Claude Code 로그인 정보를 찾지 못했어요. 터미널에서 CLAUDE_CONFIG_DIR을 이 폴더로 두고 claude로 로그인해 주세요'))
    }
    const profile = await this.profileOf(token.token)
    const info = profile ? { ...profile, ...claudeOrgLabel(profile) } : null
    const result = await this.requestUsage(key, account, [token], info)
    if (typeof result !== 'number') return result
    throw new Error(result ? msg('이 로그인 폴더의 Claude 사용량을 받지 못했어요 (HTTP {status})', { status: result }) : msg('이 로그인 폴더의 Claude 사용량을 받지 못했어요'))
  }

  /** 막 받은 값이 있거나 요청 제한으로 쉬는 중이면 묻지 않고 답한다. */
  private static beforeRequest(key: string, account: AccountConfig): AccountUsage | null {
    const cached = this.lastUsage.get(key)
    if (cached && Date.now() - cached.at < USAGE_MIN_INTERVAL_MS) return { ...cached.usage, id: account.id, name: account.name }
    if ((this.backoffUntil.get(key) || 0) > Date.now()) return this.whileLimited(key, account, msg('Claude 사용량 API 요청 제한으로 잠시 쉬는 중'))
    return null
  }

  /** 토큰을 차례로 써서 사용량을 묻는다. 모두 거절되면 마지막 HTTP 상태(없으면 0)를 돌려준다. */
  private static async requestUsage(key: string, account: AccountConfig, tokens: ClaudeToken[],
    org: (ClaudeProfile & { kind: string; label: string }) | null): Promise<AccountUsage | number> {
    let lastStatus = 0
    for (const t of tokens) {
      // 한 토큰의 네트워크 오류(시간 초과 등)로 나머지 토큰을 건너뛰지 않는다.
      let res: Response | number
      try { res = await requestClaudeUsage(t.token) }
      catch (err) {
        if (!(err instanceof ClaudeRateLimitError)) continue
        const strikes = (this.strikes.get(key) || 0) + 1
        this.strikes.set(key, strikes)
        this.backoffUntil.set(key, Date.now() + rateLimitWait(err.retryAfterMs, strikes))
        return this.whileLimited(key, account, msg('Claude 사용량 API 요청 제한(HTTP 429)'))
      }
      if (typeof res === 'number') { lastStatus = res; continue }
      const usage = parseClaudeDesktopLiveUsage(await res.json(), account)
      const result: AccountUsage = {
        ...usage, name: account.name || org?.label || 'Claude', dataSource: t.source === 'cli' ? 'claude-cli' : 'claude-desktop-live',
        ...(org ? { email: org.email, plan: claudePlan(org.orgType, org.rateTier) || undefined, tier: `${org.kind} · ${org.kind === '개인' ? org.email : org.orgName}` } : {}), // i18n-ok
      }
      this.lastUsage.set(key, { at: Date.now(), usage: result })
      this.strikes.delete(key)
      return result
    }
    return lastStatus
  }
}

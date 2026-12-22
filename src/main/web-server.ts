import http from 'node:http'
import net from 'node:net'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { pipeline } from 'node:stream'
import { promisify } from 'node:util'
import type { AccountConfig, AppState, WebStatus, WidgetConfig } from '../common/types.js'
import { getLang, msg, tr } from '../common/i18n.js'

/**
 * 사용량을 브라우저로 보여 주는 작은 웹 서버. 페이지는 창과 같은 화면(view=web)이고 보기만 한다:
 * 받는 요청은 화면 파일·상태 읽기·상태 변경 알림(SSE)·암호 입력뿐이고, 앱 설정이나 조회를 바꾸는 길은 없다.
 * - 다른 기기 접속을 끄면 127.0.0.1에만 열고, Host 머리글도 이 PC 주소만 받는다(DNS 리바인딩 방지).
 * - 암호를 정하면 먼저 암호를 묻고, 맞으면 세션 쿠키를 준다. 암호는 scrypt 해시로만 저장한다.
 */
export interface WebOptions { enabled: boolean; remote: boolean; port: number; passwordHash?: string }

export const DEFAULT_WEB_PORT = 47100
const COOKIE = 'aiu_session'
const SESSION_MS = 30 * 86400e3
const MAX_SESSIONS = 100
/** 동시에 열어 둘 수 있는 화면 수와, 받지 않고 밀리면 끊을 양. */
const MAX_CLIENTS = 20
const MAX_BACKLOG = 4 << 20
/** 암호를 잇달아 틀리면 그 주소를 잠깐 막는다. 처음 5번은 그냥, 그 뒤로는 30초부터 두 배씩(최대 15분). */
const FREE_TRIES = 5
const lockMs = (fails: number) => fails < FREE_TRIES ? 0 : Math.min(15 * 60e3, 30e3 * 2 ** (fails - FREE_TRIES))

/**
 * 받아들일 Host 이름: localhost·IP 주소와, 다른 기기 접속을 켰으면 이 PC 이름까지. 악성 웹페이지가 자기 도메인을
 * 이 PC 주소로 바꿔 읽어 가는 것(DNS 리바인딩)을 막는다. 그런 요청의 Host에는 그 도메인 이름이 온다.
 */
export function hostAllowed(header: string | undefined, remote: boolean, pcName = os.hostname()): boolean {
  const host = (header || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase()
  if (['localhost', '127.0.0.1', '::1'].includes(host)) return true
  if (!remote) return false
  const pc = pcName.toLowerCase()
  return net.isIP(host) > 0 || host === pc || host === `${pc}.local`
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16)
  return `${salt.toString('hex')}:${crypto.scryptSync(password, salt, 32).toString('hex')}`
}

const scrypt = promisify(crypto.scrypt) as (password: string, salt: Buffer, len: number) => Promise<Buffer>
/** 계산이 무거우므로 비동기로 한다(동기로 하면 암호를 대입하는 동안 위젯 전체가 멈춘다). */
async function passwordMatches(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(':')
  if (!salt || !hash) return false
  const got = await scrypt(password, Buffer.from(salt, 'hex'), 32), want = Buffer.from(hash, 'hex')
  return got.length === want.length && crypto.timingSafeEqual(got, want)
}

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' }

/** 웹 화면이 읽는 설정. 빼는 방식이면 새 설정(폴더 경로 등)이 그대로 새어 나가므로 필요한 것만 고른다. */
const WEB_CONFIG = ['theme', 'iconStyle', 'showWeeklyLimit', 'colorByUsage', 'colorMode', 'barStops', 'displayByAccount', 'showUsedPercent', 'warnTint', 'warnTintLevel', 'warnTintStrength',
  'warnTintSpread', 'warnTintOrigin', 'warnTintSide', 'showCardBackground', 'appearance', 'language', 'barStyle', 'motion', 'accentColor', 'backgroundColor', 'cardGap', 'hideDisconnected', 'showResetTime',
  'showServiceName', 'opacity', 'useAcrylic', 'design', 'valueSource', 'warnPercent', 'critPercent', 'showPace', 'sortLowFirst', 'groupAccounts', 'refreshIntervalSec', 'hideHeader', 'lockCards', 'alwaysOnTop', 'clickThrough', 'placementMode', 'fontScale'] as const satisfies ReadonlyArray<keyof WidgetConfig>
const WEB_ACCOUNT = ['id', 'name', 'provider', 'enabled', 'hidden', 'showScoped', 'barColor'] as const satisfies ReadonlyArray<keyof AccountConfig>
const pick = <T extends object, K extends keyof T>(o: T, keys: readonly K[]) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]])) as Pick<T, K>

/** 브라우저로 보낼 상태: 화면에 필요한 값만. 이 PC의 경로·창 위치·암호 해시·계정 이메일은 보내지 않는다. */
export function publicState(s: AppState): AppState {
  return {
    preview: s.preview,
    version: s.version,
    config: pick(s.config, WEB_CONFIG) as WidgetConfig,
    accounts: s.accounts.map(a => pick(a, WEB_ACCOUNT)),
    usages: s.usages.map(({ email: _e, ...u }) => u),
    isRefreshing: s.isRefreshing,
    lastRefreshedAt: s.lastRefreshedAt,
    history: s.history,
  }
}

export class WebServer {
  private server: http.Server | null = null
  private opts: WebOptions | null = null
  private readonly clients = new Set<http.ServerResponse>()
  /** 로그인한 세션과 만료 시각. */
  private readonly sessions = new Map<string, number>()
  private readonly fails = new Map<string, { count: number; until: number }>()
  private checking = false
  private keepAlive: ReturnType<typeof setInterval> | undefined
  status: WebStatus = { running: false, urls: [] }

  constructor(private readonly distDir: string, private readonly getState: () => AppState, private readonly onStatus: () => void) {}

  /** 설정이 바뀌면 부른다. 켜기·다른 기기 접속·포트가 바뀌면 다시 열고, 암호가 바뀌면 열려 있던 세션을 끊는다. */
  apply(next: WebOptions) {
    const prev = this.opts
    this.opts = next
    if (prev && prev.passwordHash !== next.passwordHash) { this.sessions.clear(); this.dropClients() }
    if (prev && prev.enabled === next.enabled && prev.remote === next.remote && prev.port === next.port) return
    this.stop()
    if (next.enabled) this.start(next)
  }

  /** 상태가 바뀔 때마다 열려 있는 페이지에 새 상태를 보낸다. */
  push(state?: AppState) {
    if (!this.clients.size) return
    const data = `data: ${JSON.stringify(publicState(state ?? this.getState()))}\n\n`
    for (const res of this.clients) {
      // 받지 않는 화면(절전한 휴대폰 등)에 계속 쌓지 않는다. 다시 켜지면 브라우저가 알아서 다시 잇는다.
      if (res.writableLength > MAX_BACKLOG) { this.clients.delete(res); res.destroy(); continue }
      res.write(data)
    }
  }

  stop() {
    this.dropClients()
    clearInterval(this.keepAlive)
    this.server?.close()
    this.server = null
    if (this.status.running || this.status.error) { this.status = { running: false, urls: [] }; this.onStatus() }
  }

  private start(o: WebOptions) {
    const server = this.server = http.createServer((req, res) => { void this.handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end() }) })
    server.on('error', (err: NodeJS.ErrnoException) => {
      if (this.server !== server) return
      this.server = null
      this.status = { running: false, urls: [], error: err.code === 'EADDRINUSE' ? msg('포트 {port}번을 다른 프로그램이 쓰고 있어요. 다른 포트로 바꿔 주세요.', { port: o.port }) : msg('웹 페이지를 열지 못했어요({reason}).', { reason: err.code || err.message }) }
      this.onStatus()
    })
    server.listen(o.port, o.remote ? '0.0.0.0' : '127.0.0.1', () => {
      if (this.server !== server) return
      this.status = { running: true, urls: this.urls(o) }
      this.onStatus()
    })
    // 프록시·절전이 조용한 연결을 끊지 않게 가끔 빈 줄을 보낸다.
    this.keepAlive = setInterval(() => { for (const res of this.clients) res.write(': keep-alive\n\n') }, 25_000)
  }

  private urls(o: WebOptions): string[] {
    const out = [`http://localhost:${o.port}/`]
    if (o.remote) for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${o.port}/`)
    return out
  }

  private dropClients() {
    for (const res of this.clients) res.end()
    this.clients.clear()
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const o = this.opts
    if (!o) { res.writeHead(503); res.end(); return }
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'no-referrer')
    if (!hostAllowed(req.headers.host, o.remote)) { res.writeHead(403); res.end(); return }
    const url = new URL(req.url || '/', 'http://localhost')

    if (o.passwordHash && !this.signedIn(req)) {
      if (req.method === 'POST' && url.pathname === '/login') return this.login(req, res, o.passwordHash)
      if (url.pathname.startsWith('/api/')) { res.writeHead(401); res.end(); return }
      return this.loginPage(res)
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return }

    if (url.pathname === '/' || url.pathname === '/login') { res.writeHead(302, { Location: '/index.html?view=web' }); res.end(); return }
    if (url.pathname === '/api/state') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(publicState(this.getState())))
      return
    }
    if (url.pathname === '/api/events') {
      if (req.method !== 'GET') { res.writeHead(405); res.end(); return }
      if (this.clients.size >= MAX_CLIENTS) { res.writeHead(503); res.end(); return }
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' })
      res.write('\n')
      this.clients.add(res)
      req.on('close', () => this.clients.delete(res))
      return
    }
    // 화면 파일: 빌드한 dist 폴더 안의 index.html과 assets만 보낸다.
    const rel = url.pathname === '/index.html' ? 'index.html' : url.pathname.startsWith('/assets/') ? url.pathname.slice(1) : ''
    const file = rel && path.resolve(this.distDir, decodeURIComponent(rel))
    if (!file || !file.startsWith(path.resolve(this.distDir) + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': rel === 'index.html' ? 'no-store' : 'max-age=3600' })
    if (req.method === 'HEAD') { res.end(); return }
    pipeline(fs.createReadStream(file), res, () => {}) // 도중에 끊기거나 파일이 바뀌어도 조용히 끝낸다
  }

  private signedIn(req: http.IncomingMessage): boolean {
    const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{64})`).exec(req.headers.cookie || '')
    return !!m && (this.sessions.get(m[1]) ?? 0) > Date.now()
  }

  private async login(req: http.IncomingMessage, res: http.ServerResponse, hash: string) {
    let body = ''
    for await (const chunk of req) { body += chunk; if (body.length > 2048) { res.writeHead(413); res.end(); return } }
    const ip = req.socket.remoteAddress || '', now = Date.now()
    // 한 번에 하나씩만 맞춰 본다. 잠긴 주소나 겹친 요청은 계산하지 않고 돌려보낸다.
    if ((this.fails.get(ip)?.until ?? 0) > now || this.checking) return this.loginPage(res, 'busy')
    this.checking = true
    let ok = false
    try { ok = await passwordMatches(new URLSearchParams(body).get('password') || '', hash) } finally { this.checking = false }
    if (!ok) {
      const count = (this.fails.get(ip)?.count ?? 0) + 1
      if (this.fails.size > 1000) this.fails.clear()
      this.fails.set(ip, { count, until: Date.now() + lockMs(count) })
      return this.loginPage(res, 'wrong')
    }
    this.fails.delete(ip)
    for (const [k, until] of this.sessions) if (until <= now) this.sessions.delete(k)
    if (this.sessions.size >= MAX_SESSIONS) this.sessions.delete(this.sessions.keys().next().value!)
    const id = crypto.randomBytes(32).toString('hex')
    this.sessions.set(id, now + SESSION_MS)
    res.writeHead(303, { Location: '/index.html?view=web', 'Set-Cookie': `${COOKIE}=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}` })
    res.end()
  }

  /** 암호를 묻는 화면. 색은 앱에서 고른 테마를 따른다(기본은 밝게). */
  private loginPage(res: http.ServerResponse, problem?: 'wrong' | 'busy') {
    res.writeHead(problem === 'busy' ? 429 : problem === 'wrong' ? 401 : 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    const title = tr('AI 사용량'), theme = this.getState().config.appearance
    const dark = ':root{color-scheme:dark;--bg:#121212;--panel:#1c1c1c;--line:#3a3a3a;--fg:#ededed;--sub:#a6a6a6;--bad:#ff8a90}'
    const problemText = problem === 'busy' ? tr('여러 번 틀려서 잠시 막혔어요. 조금 뒤에 다시 해 주세요.') : problem === 'wrong' ? tr('암호가 맞지 않아요.') : ''
    res.end(`<!doctype html><html lang="${getLang()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>:root{color-scheme:light;--bg:#f5f5f6;--panel:#fff;--line:#d9d9dc;--fg:#1f1f22;--sub:#5f5f66;--bad:#c62834}
${theme === 'dark' ? dark : theme === 'system' ? `@media (prefers-color-scheme:dark){${dark}}` : ''}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.5 "Segoe UI","Malgun Gothic",system-ui,sans-serif;background:var(--bg);color:var(--fg)}
form{width:min(340px,calc(100vw - 32px));padding:24px;border:1px solid var(--line);border-radius:12px;background:var(--panel);display:grid;gap:12px}
h1{margin:0;font-size:18px}p{margin:0;font-size:13px;color:var(--sub);word-break:keep-all}.bad{color:var(--bad)}
input{width:100%;font:inherit;font-size:16px;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:inherit}
button{font:inherit;padding:10px;border:0;border-radius:8px;background:#1f63c9;color:#fff;font-weight:600;cursor:pointer}
input:focus-visible,button:focus-visible{outline:2px solid #4c8df0;outline-offset:2px}</style></head>
<body><form method="post" action="/login"><h1>${title}</h1><p>${tr('앱 설정에서 정한 접속 암호를 넣어 주세요.')}</p>${problemText ? `<p class="bad" role="alert">${problemText}</p>` : ''}
<input type="password" name="password" autocomplete="current-password" aria-label="${tr('접속 암호')}" required autofocus><button>${tr('보기')}</button></form></body></html>`)
  }
}

import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { CodexAppServerClient } from './codex-app-server-client.js'
import { ClaudeDesktopClient } from './claude-desktop-client.js'
import { findClaudeDataDirs, hasDesktopSession } from './claude-desktop-oauth.js'
import { AppProfiles } from './app-profiles.js'
import { appDataDir, codexHome, findExecutable } from './platform-paths.js'
import { cliConfigDir, readCliOauth } from './claude-cli-refresh.js'
import { GrokCliClient, readGrokAuth } from './grok-cli-client.js'
import { CursorClient } from './cursor-client.js'
import { CopilotClient, findGh } from './copilot-client.js'
import { GeminiCliClient } from './gemini-cli-client.js'
import { msg } from '../common/i18n.js'
import { CODEX_CLI_BRAND } from './usage-quota.js'

const run = promisify(execFile)

/** 그 이름의 프로그램이 켜져 있는지. Windows는 실행 파일 이름(* 가능), 그 밖은 pgrep 인자. */
async function isRunning(image: string, pgrep: string[]): Promise<boolean> {
  try {
    const { stdout } = process.platform === 'win32'
      ? await run('tasklist', ['/FI', `IMAGENAME eq ${image}`, '/FO', 'CSV', '/NH'], { timeout: 2500, windowsHide: true })
      : await run('pgrep', pgrep, { timeout: 2000 })
    // tasklist는 없을 때도 안내 문장을 돌려준다. 찾은 줄만 따옴표로 시작한다.
    return process.platform === 'win32' ? stdout.trimStart().startsWith('"') : !!stdout.trim()
  } catch { return false }
}

export interface DetectedApp {
  id: string
  name: string
  provider: 'antigravity' | 'claude' | 'codex' | 'google' | 'openai' | 'xai' | 'cursor' | 'copilot' | 'custom'
  installed: boolean
  running: boolean
  description: string
  iconLetter: string
  brandColor: string
}

export class LocalAppDetector {
  public static async detectAll(): Promise<DetectedApp[]> {
    const results: DetectedApp[] = []

    // 1. Antigravity IDE 감지
    // 데스크톱 앱(language_server)과 IDE(language_server_windows_x64)가 함께 띄우는 프로그램으로 안다. 이름이 길어 pgrep은 명령줄(-f)로 찾는다.
    const [antigravityRunning, desktopRunning] = await Promise.all([
      isRunning('language_server*', ['-f', 'language_server']),
      isRunning('Claude.exe', ['-x', 'claude-desktop']),
    ])
    results.push({
      id: 'local-antigravity',
      name: 'Google Antigravity',
      provider: 'antigravity',
      installed: true,
      running: antigravityRunning,
      description: antigravityRunning ? msg('현재 실행 중 (무인증 실시간 연동)') : msg('설치됨 (실행 시 자동 연동)'),
      iconLetter: 'A',
      brandColor: '#2563EB'
    })

    // 2. Claude Code CLI 감지
    const claudeLoggedIn = !!readCliOauth()
    const claudeInstalled = claudeLoggedIn || !!findExecutable('claude') || fs.existsSync(path.join(cliConfigDir(), '.credentials.json'))

    // CLI를 우선 사용하고 실패 시 데스크톱 앱 실시간 세션 또는 기록을 사용한다.
    // 기본 폴더와 다른 프로필 폴더(--user-data-dir로 띄운 계정 등)를 모두 본다.
    const desktopDirs = [...new Set([...findClaudeDataDirs(), ...AppProfiles.dirs('claude')])]
    const desktopSessionDetected = desktopDirs.some(dir => hasDesktopSession(dir))
    const desktopHistoryPath = ClaudeDesktopClient.getUsageHistoryPath()
    const desktopDetected = !!desktopHistoryPath && fs.existsSync(desktopHistoryPath)
    const claudeAvailable = claudeInstalled || desktopSessionDetected || desktopDetected || desktopDirs.length > 0
    results.push({
      id: 'local-claude-code',
      name: 'Claude Code',
      provider: 'claude',
      installed: claudeAvailable,
      running: claudeLoggedIn || desktopRunning,
      description: claudeLoggedIn && desktopSessionDetected
        ? msg('CLI 로그인 · 데스크톱 실시간 세션 감지됨')
        : claudeLoggedIn ? msg('CLI 로그인 세션 감지됨')
          : desktopSessionDetected ? msg('데스크톱 앱 실시간 세션 감지됨')
            : desktopDetected ? msg('앱 사용량 기록 감지됨') : (claudeAvailable ? msg('설치됨 (연결 가능)') : msg('미설치')),
      iconLetter: 'C',
      brandColor: '#D97757'
    })

    // 3. Codex CLI / Desktop 감지
    let codexInstalled = !!CodexAppServerClient.findCodexExecutable()
    let codexLoggedIn = false
    if (!codexInstalled && findExecutable('codex')) codexInstalled = true

    const appData = appDataDir()
    const codexAuthPaths = [
      path.join(appData, 'orca', 'codex-runtime-home', 'home', 'auth.json'),
      path.join(codexHome(), 'auth.json')
    ]
    for (const p of codexAuthPaths) {
      if (fs.existsSync(p)) {
        codexInstalled = true
        codexLoggedIn = true
        break
      }
    }

    results.push({
      id: 'local-codex',
      name: 'Codex CLI',
      provider: 'codex',
      installed: codexInstalled,
      running: codexLoggedIn,
      description: codexLoggedIn ? msg('로컬 세션 감지됨 (연결 완료)') : (codexInstalled ? msg('설치됨 (연결 가능)') : msg('미설치 (기본 프리셋 제공)')),
      iconLetter: CODEX_CLI_BRAND.letter,
      brandColor: CODEX_CLI_BRAND.color
    })

    // 4. Grok CLI 감지 (로그인 토큰이 있으면 연결, 만료 여부는 조회 때 안내)
    const grokInstalled = GrokCliClient.isInstalled()
    const grokAuth = readGrokAuth()
    results.push({
      id: 'local-grok',
      name: 'Grok',
      provider: 'xai',
      installed: grokInstalled,
      running: !!grokAuth,
      description: grokAuth ? msg('CLI 로그인 세션 감지됨') : (grokInstalled ? msg('설치됨 (grok login 필요)') : msg('미설치')),
      iconLetter: 'G',
      brandColor: '#A1A1AA'
    })

    // 5. Cursor·GitHub Copilot·Gemini CLI: 로그인 흔적이 있을 때만 목록에 보인다(없으면 목록을 늘리지 않는다).
    if (await CursorClient.isLoggedIn()) results.push({ id: 'local-cursor', name: 'Cursor', provider: 'cursor', installed: true, running: false, description: msg('Cursor 앱 로그인 감지됨'), iconLetter: 'C', brandColor: '#9CA3AF' })
    const copilotPlugin = CopilotClient.hasPluginLogin()
    if (copilotPlugin || findGh()) results.push({ id: 'local-copilot', name: 'GitHub Copilot', provider: 'copilot', installed: true, running: false, description: copilotPlugin ? msg('편집기 Copilot 로그인 감지됨') : msg('GitHub CLI 로그인으로 확인'), iconLetter: 'G', brandColor: '#8B949E' })
    if (GeminiCliClient.isLoggedIn()) results.push({ id: 'local-gemini', name: 'Gemini CLI', provider: 'google', installed: true, running: false, description: msg('Gemini CLI 로그인 감지됨'), iconLetter: 'G', brandColor: '#4E82EE' })

    return results
  }
}

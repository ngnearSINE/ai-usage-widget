import fs from 'node:fs'
import path from 'node:path'
import type { AccountConfig } from '../common/types.js'
import { cliConfigDir } from '../services/claude-cli-refresh.js'
import type { CostSource } from '../services/cost-scanner.js'
import { codexHome } from '../services/platform-paths.js'

/** CLI 로그인 폴더: 어느 파일이 있어야 로그인한 것인지, 그 폴더를 가리키는 환경 변수. */
export type CliProvider = 'codex' | 'xai' | 'claude'
export const CLI_LOGIN: Record<CliProvider, { file: string; env: string; title: string }> = {
  claude: { file: '.credentials.json', env: 'CLAUDE_CONFIG_DIR', title: 'Claude' },
  codex: { file: 'auth.json', env: 'CODEX_HOME', title: 'Codex' },
  xai: { file: 'auth.json', env: 'GROK_HOME', title: 'Grok' },
}
export const isCliProvider = (p: unknown): p is CliProvider => p === 'codex' || p === 'xai' || p === 'claude'

/** 화면에서 받은 값이 있는 폴더의 절대 경로인지. */
export function isFolder(dir: unknown): dir is string {
  try { return typeof dir === 'string' && path.isAbsolute(dir) && fs.statSync(dir).isDirectory() } catch { return false }
}
/** 화면에서 받은 값이 있는 파일의 절대 경로인지. */
export function isFile(file: unknown): file is string {
  try { return typeof file === 'string' && path.isAbsolute(file) && fs.statSync(file).isFile() } catch { return false }
}

/**
 * 이 폴더가 어느 CLI의 로그인 폴더인지(앞쪽이 더 그럴듯한 것). Codex·Grok은 둘 다 auth.json이라
 * 내용(Codex는 tokens·auth_mode 항목)으로 순서를 정한다.
 */
export function cliProvidersIn(dir: string): CliProvider[] {
  const out: CliProvider[] = []
  if (fs.existsSync(path.join(dir, CLI_LOGIN.claude.file))) out.push('claude')
  const auth = path.join(dir, CLI_LOGIN.codex.file)
  if (fs.existsSync(auth)) {
    let codex = false
    try { const j = JSON.parse(fs.readFileSync(auth, 'utf-8')); codex = !!j && typeof j === 'object' && ('tokens' in j || 'auth_mode' in j) } catch { /* 형식을 모름 */ }
    out.push(...(codex ? ['codex', 'xai'] as const : ['xai', 'codex'] as const))
  }
  return out
}

/** 비용 환산에 읽을 기록 폴더: 기본 로그인 폴더와 '다른 로그인 폴더' 계정의 폴더. */
export function costRoots(accounts: AccountConfig[]): Array<{ source: CostSource; dir: string }> {
  const homes = (provider: CliProvider, base: string) =>
    [...new Set([base, ...accounts.filter(a => a.provider === provider && a.homeDir).map(a => a.homeDir!)].map(d => path.resolve(d)))]
  return [
    ...homes('claude', cliConfigDir()).map(d => ({ source: 'claude' as const, dir: path.join(d, 'projects') })),
    ...homes('codex', codexHome()).flatMap(d => ['sessions', 'archived_sessions'].map(s => ({ source: 'codex' as const, dir: path.join(d, s) }))),
  ]
}

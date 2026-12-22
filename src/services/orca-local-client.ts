import net from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { AccountConfig, AccountUsage } from '../common/types.js'
import { codexQuotas } from './codex-limits.js'
import { appDataDir } from './platform-paths.js'
import { msg } from '../common/i18n.js'
import { CODEX_CLI_BRAND } from './usage-quota.js'

interface OrcaRuntimeMetadata {
  runtimeId?: string
  pid?: number
  transports?: Array<{
    kind: string
    endpoint: string
  }>
  authToken?: string
  startedAt?: number
}

interface OrcaRateLimitWindow {
  usedPercent: number
  windowMinutes: number
  resetsAt: number | null
  resetDescription: string | null
}

interface OrcaAccountsListResult {
  codex?: {
    accounts?: Array<any>
    systemDefault?: {
      hasAuth: boolean
      authKind: string
      email: string
      workspaceLabel: string
    }
  }
  rateLimits?: {
    codex?: {
      provider: string
      session?: OrcaRateLimitWindow | null
      weekly?: OrcaRateLimitWindow | null
      rateLimitResetCredits?: {
        availableCount: number
      }
      status: string
      error?: string | null
    }
  }
}

export class OrcaLocalClient {
  private static cachedData?: {
    timestamp: number
    result: OrcaAccountsListResult
  }

  /**
   * Orca 실행 런타임의 네임드 파이프에 직접 연결하여 accounts.list RPC를 호출합니다.
   */
  public static async queryOrcaAccountsList(timeoutMs = 3000): Promise<OrcaAccountsListResult | null> {
    const now = Date.now()
    if (this.cachedData && (now - this.cachedData.timestamp < 10000)) {
      return this.cachedData.result
    }

    const appData = appDataDir()
    const runtimeJsonPath = path.join(appData, 'orca', 'orca-runtime.json')

    if (!fs.existsSync(runtimeJsonPath)) {
      return null
    }

    let metadata: OrcaRuntimeMetadata
    try {
      metadata = JSON.parse(fs.readFileSync(runtimeJsonPath, 'utf-8'))
    } catch {
      return null
    }

    const pipeTransport = metadata.transports?.find(t => t.kind === 'named-pipe')
    if (!pipeTransport || !pipeTransport.endpoint) {
      return null
    }

    return new Promise((resolve) => {
      let isSettled = false
      const socket = net.createConnection(pipeTransport.endpoint)
      const requestId = crypto.randomUUID()
      let buffer = ''

      const timer = setTimeout(() => {
        if (!isSettled) {
          isSettled = true
          socket.destroy()
          resolve(null)
        }
      }, timeoutMs)

      socket.on('connect', () => {
        const payload = JSON.stringify({
          id: requestId,
          authToken: metadata.authToken,
          method: 'accounts.list',
          params: {}
        }) + '\n'
        socket.write(payload)
      })

      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf-8')
        const newlineIdx = buffer.indexOf('\n')
        if (newlineIdx !== -1) {
          const line = buffer.slice(0, newlineIdx).trim()
          if (!isSettled) {
            isSettled = true
            clearTimeout(timer)
            socket.end()

            try {
              const res = JSON.parse(line)
              if (res.ok && res.result) {
                this.cachedData = {
                  timestamp: Date.now(),
                  result: res.result
                }
                resolve(res.result)
                return
              }
            } catch {}
            resolve(null)
          }
        }
      })

      socket.on('error', () => {
        if (!isSettled) {
          isSettled = true
          clearTimeout(timer)
          resolve(null)
        }
      })

      socket.on('close', () => {
        if (!isSettled) {
          isSettled = true
          clearTimeout(timer)
          resolve(null)
        }
      })
    })
  }

  /**
   * Orca 세션으로부터 Codex 실시간 사용량을 추출합니다.
   */
  public static async fetchCodexUsage(account: AccountConfig): Promise<AccountUsage | null> {
    const data = await this.queryOrcaAccountsList()
    if (!data || !data.rateLimits?.codex || data.rateLimits.codex.status !== 'ok') {
      return null
    }

    const codex = data.rateLimits.codex
    const systemDefault = data.codex?.systemDefault
    const email = systemDefault?.email || undefined
    const plan = systemDefault?.workspaceLabel || 'Personal (Plus)'

    const window = (w: OrcaRateLimitWindow | null | undefined) => w && { usedPercent: w.usedPercent, minutes: w.windowMinutes, resetsAtMs: w.resetsAt }
    const quotas = codexQuotas(window(codex.session), window(codex.weekly))
    if (!quotas) return null

    return {
      id: account.id,
      name: account.name || 'Codex',
      provider: 'codex',
      iconLetter: CODEX_CLI_BRAND.letter,
      brandColor: CODEX_CLI_BRAND.color,
      email,
      tier: msg('{plan} (Orca 직결)', { plan }),
      status: 'ready',
      ...quotas,
      updatedAt: new Date().toISOString()
    }
  }
}

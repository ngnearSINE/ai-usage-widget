import fs from 'node:fs'
import path from 'node:path'
import type { AccountUsage, HistoryPoint } from '../common/types.js'
import { addSamples, downsample, samplesOf, type HistoryStore } from '../common/history.js'
import { addUsage, dailyFromHistory, pruneDaily, type DailyStore } from '../common/stats.js'
import { writeFileAtomic } from '../services/file-write.js'

const SAVE_EVERY_MS = 5 * 60e3
const RECENT_KEEP_MS = 60e3

/**
 * 사용 기록 파일(userData/usage-history.json)과 날짜별 사용량 요약(usage-daily.json, 통계 창용 1년). 이 PC에만 남는다.
 * 요약 파일이 없으면 남아 있는 원본 기록(최근 30일)으로 처음 한 번 채운다.
 */
export class UsageHistory {
  /** 카드 추이선(24시간)을 화면 상태를 만들 때마다 다시 줄이지 않게 새 표본이 올 때까지 기억한다. */
  private recentCache: { at: number; out: Record<string, HistoryPoint[]> } | null = null
  private store: HistoryStore = {}
  private dailyStore: DailyStore = {}
  private saveTimer: NodeJS.Timeout | undefined

  private readonly dailyFile: string

  constructor(private readonly file: string, seed?: HistoryStore, dailySeed?: DailyStore) {
    this.dailyFile = path.join(path.dirname(file), 'usage-daily.json')
    if (seed) { this.store = seed; this.dailyStore = dailySeed || dailyFromHistory(seed); return }
    try { if (fs.existsSync(file)) this.store = JSON.parse(fs.readFileSync(file, 'utf-8')) || {} }
    catch (err) { console.warn('[History] 사용 기록을 읽지 못해 새로 시작합니다:', err) } // i18n-ok
    try {
      if (fs.existsSync(this.dailyFile)) this.dailyStore = JSON.parse(fs.readFileSync(this.dailyFile, 'utf-8')) || {}
      else { this.dailyStore = dailyFromHistory(this.store); this.save() }
    } catch (err) { console.warn('[History] 날짜별 사용량을 읽지 못해 새로 시작합니다:', err) } // i18n-ok
  }

  record(usages: AccountUsage[], now = Date.now()) {
    // 날짜별 사용량: 직전 표본과 비교해 줄어든 주간 남은 %를 오늘에 더한다.
    let used = false
    for (const [id, p] of samplesOf(usages, now)) used = addUsage(this.dailyStore, id, this.store[id]?.at(-1), p) || used
    const { store, changed } = addSamples(this.store, usages, now)
    this.store = store
    if (changed) this.recentCache = null
    if (changed || used) this.save()
  }

  /** 통계 창용 날짜별 사용량(1년). */
  daily(now = Date.now()): DailyStore {
    this.dailyStore = pruneDaily(this.dailyStore, now)
    return this.dailyStore
  }

  /** 카드 추이선용: 최근 24시간을 계정당 최대 48점으로. */
  recent(now = Date.now()): Record<string, HistoryPoint[]> {
    if (this.recentCache && now - this.recentCache.at < RECENT_KEEP_MS) return this.recentCache.out
    const out: Record<string, HistoryPoint[]> = {}
    for (const [id, list] of Object.entries(this.store)) out[id] = downsample(list, now - 86400e3, now, 48)
    this.recentCache = { at: now, out }
    return out
  }

  range(id: string, from: number, to: number, max: number) { return downsample(this.store[id] || [], from, to, max) }

  /** 30일치 전체를 다시 쓰는 일이라 표본마다 쓰지 않고 모았다 쓴다. 앱·Windows가 끝날 때와 절전 전에는 flush()로 바로 쓴다. */
  private save() { this.saveTimer ??= setTimeout(() => this.flush(), SAVE_EVERY_MS) }

  /** 미뤄 둔 저장을 바로 한다. */
  flush() {
    if (!this.saveTimer) return
    clearTimeout(this.saveTimer)
    this.saveTimer = undefined
    try {
      writeFileAtomic(this.file, JSON.stringify(this.store))
      writeFileAtomic(this.dailyFile, JSON.stringify(pruneDaily(this.dailyStore)))
    } catch (err) { console.warn('[History] 사용 기록을 저장하지 못했습니다:', err) } // i18n-ok
  }
}

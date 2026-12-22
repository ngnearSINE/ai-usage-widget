export function formatCountdown(targetDateOrMs: string | number | undefined): string {
  if (!targetDateOrMs) return '--'

  const targetMs = typeof targetDateOrMs === 'number' 
    ? targetDateOrMs 
    : new Date(targetDateOrMs).getTime()

  if (isNaN(targetMs)) return '--'

  const diffMs = targetMs - Date.now()
  if (diffMs <= 0) return '0m'

  const totalMinutes = Math.floor(diffMs / 60000)
  const hours = Math.floor(totalMinutes / 60)
  const days = Math.floor(hours / 24)
  const remainingHours = hours % 24
  const minutes = totalMinutes % 60

  if (days > 0) {
    return `${days}d ${remainingHours}h`
  }
  if (hours > 0) {
    const padMin = minutes < 10 ? `0${minutes}` : `${minutes}`
    return `${hours}h ${padMin}m`
  }
  return `${minutes}m`
}

/** 이 PC 시간의 날짜 문자열(YYYY-MM-DD). 날짜로 읽을 수 없으면 빈 문자열. */
export function dayKey(at: number | string | Date): string {
  const d = new Date(at)
  if (!Number.isFinite(d.getTime())) return ''
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 이 PC 시간의 시각(HH:MM, 24시간). 날짜로 읽을 수 없으면 빈 문자열. */
export function clockText(at: number | string | Date): string {
  const d = new Date(at)
  return Number.isFinite(d.getTime()) ? `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : ''
}

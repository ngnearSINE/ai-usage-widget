/** min~max 안으로 맞춘다. 숫자가 아니면 fallback. */
export const clampNumber = (n: number | undefined, min: number, max: number, fallback: number) => Number.isFinite(n) ? Math.min(max, Math.max(min, n!)) : fallback

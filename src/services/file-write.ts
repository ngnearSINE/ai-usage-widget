import fs from 'node:fs'
import path from 'node:path'

/**
 * 임시 파일에 쓴 뒤 바꿔치기한다(쓰는 도중 꺼져도 원래 파일이 남는다). 폴더가 없으면 만든다.
 * Dropbox·백신이 대상 파일을 잠깐 잡고 있으면 바꾸기가 실패하므로(EPERM/EBUSY) 잠시 뒤 몇 번 더 시도한다.
 * 끝내 실패하면 임시 파일을 지우고 오류를 던진다. tries는 바꾸기를 시도할 횟수(기본 5).
 */
export function writeFileAtomic(file: string, text: string, opts: { mode?: number; tries?: number } = {}): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}`
  try {
    // 디스크가 가득 차 쓰다 말아도 아래에서 임시 파일을 지운다(로그인 토큰이 든 조각이 남지 않게).
    fs.writeFileSync(tmp, text, { encoding: 'utf-8', mode: opts.mode })
    for (let i = 0; ; i++) {
      try { fs.renameSync(tmp, file); return }
      catch (e) { if (i + 1 >= (opts.tries ?? 5)) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25) }
    }
  } catch (e) {
    try { fs.unlinkSync(tmp) } catch { /* 이미 없음 */ }
    throw e
  }
}

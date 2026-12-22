/**
 * Linux .desktop 파일의 Exec에 넣을 실행 파일 경로. 따옴표 안에서 특별한 글자(" ` $ \)를 피하고,
 * .desktop 문자열 자체도 \를 한 번 더 풀므로 두 번 쓰며, 필드 코드로 읽히는 %는 %%로 쓴다(Desktop Entry 규격).
 */
export function desktopExecQuote(exe: string): string {
  return `"${exe.replace(/["`$\\]/g, '\\$&').replace(/\\/g, '\\\\').replace(/%/g, '%%')}"`
}

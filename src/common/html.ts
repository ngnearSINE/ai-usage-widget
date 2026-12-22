/** HTML 본문·속성에 넣을 글자를 이스케이프한다. 계정 이름·오류 문구는 외부 프로세스 출력이거나 사용자 입력이다. */
export const escapeText = (value: string) => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

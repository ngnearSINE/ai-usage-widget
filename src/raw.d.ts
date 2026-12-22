// Vite의 '?raw' 가져오기(파일 내용을 문자열로)
declare module '*.md?raw' {
  const content: string
  export default content
}

// Vite가 넣어 주는 값(개발 서버에서만 true)
interface ImportMeta { readonly env: { readonly DEV: boolean } }

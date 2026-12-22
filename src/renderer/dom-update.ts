/** 상태 갱신 시 카드·포커스·스크롤·CSS 전환을 유지하는 작은 DOM 조정기. */
function key(node: Node): string | null {
  if (!(node instanceof Element)) return null
  for (const attr of ['data-card','data-svc','data-for','data-action','data-range','data-toggle','data-enabled']) {
    if (node.hasAttribute(attr)) return `${node.tagName}:${attr}:${node.getAttribute(attr)}`
  }
  return null
}
function sync(old: Node, next: Node): Node {
  if (old.nodeType !== next.nodeType || old.nodeName !== next.nodeName || (key(old) !== key(next))) {
    old.parentNode!.replaceChild(next,old); return next
  }
  if (!(old instanceof Element) || !(next instanceof Element)) {
    if (old.textContent !== next.textContent) old.textContent = next.textContent
    return old
  }
  // 카드 위 마우스 빛의 자리(--mx·--my)는 card-glow가 직접 넣은 값이라 style을 다시 쓸 때 옮겨 준다.
  const glow = old instanceof HTMLElement ? ['--mx','--my'].map(p => [p, old.style.getPropertyValue(p)] as const).filter(([, v]) => v) : []
  for (const attr of Array.from(old.attributes)) if (!next.hasAttribute(attr.name)) old.removeAttribute(attr.name)
  for (const attr of Array.from(next.attributes)) if (old.getAttribute(attr.name) !== attr.value) old.setAttribute(attr.name,attr.value)
  for (const [p, v] of glow) (old as HTMLElement).style.setProperty(p, v)
  if (old instanceof HTMLInputElement && next instanceof HTMLInputElement) {
    // 암호 칸은 새 화면 쪽이 늘 비어 있다. 저장하기 전에 다시 그려도 입력한 글자를 지우지 않는다(지우기는 저장한 쪽이 한다).
    if (old !== document.activeElement && old.type !== 'password') old.value = next.value
    old.checked = next.checked
  }
  // 고른 항목은 selected 속성만 바꿔서는 되돌아오지 않으므로 값을 맞춘다(자식을 옮기기 전에 읽어 둔다).
  const selected = next instanceof HTMLSelectElement ? next.value : null
  // 자식을 따로 그리는 영역(data-keep)은 바깥 틀을 다시 맞출 때 비우지 않는다(카드가 매번 새로 만들어져 전환·애니메이션이 끊기지 않게).
  if (next.hasAttribute('data-keep') && old.firstChild) return old
  let cursor: ChildNode | null = old.firstChild
  for (const child of Array.from(next.childNodes)) {
    const childKey = key(child)
    if (childKey && key(cursor as Node) !== childKey) {
      const match = Array.from(old.childNodes).find(n => key(n) === childKey)
      if (match) { old.insertBefore(match,cursor); cursor=match }
      // 처음 보는 항목이면 끼워 넣기만 한다. 뒤의 항목(카드 등)을 다시 만들지 않아 전환이 끊기지 않는다.
      else if (cursor && key(cursor)) { old.insertBefore(child,cursor); continue }
    }
    if (!cursor) { old.appendChild(child); continue }
    const result = sync(cursor,child)
    cursor = result.nextSibling
  }
  while (cursor) { const after=cursor.nextSibling; old.removeChild(cursor); cursor=after }
  if (selected !== null && old !== document.activeElement) (old as HTMLSelectElement).value = selected
  return old
}
export function updateMarkup(container: HTMLElement, html: string) {
  const template = document.createElement('template')
  template.innerHTML=html.trim()
  const next=template.content.firstChild!
  if (container.firstChild) sync(container.firstChild,next)
  else container.appendChild(next)
  while (container.childNodes.length>1) container.lastChild!.remove()
}

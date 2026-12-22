import { escapeText } from '../../common/html.js'
import { tr } from '../../common/i18n.js'

/** 되돌리기 어려운 일을 하기 전에 앱 안에서 묻는다. Esc·바깥 누르기·취소는 false. */
export function confirmDialog(o: { title: string; text: string; yes: string }): Promise<boolean> {
  return new Promise(resolve => {
    const d = document.createElement('dialog')
    d.className = 'ask'
    d.innerHTML = `<form method="dialog"><h2>${escapeText(o.title)}</h2><p>${escapeText(o.text)}</p><div class="ask-act"><button class="ghost-button" value="" autofocus>${tr('취소')}</button><button class="primary-button danger" value="yes">${escapeText(o.yes)}</button></div></form>`
    d.addEventListener('click', e => { if (e.target === d) d.close('') })
    d.addEventListener('close', () => { d.remove(); resolve(d.returnValue === 'yes') })
    document.body.append(d)
    d.showModal()
  })
}

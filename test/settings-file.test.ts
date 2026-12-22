import assert from 'node:assert/strict'
import test from 'node:test'
import { desktopExecQuote } from '../src/common/desktop-entry.js'
import { importedAccounts, portableConfig } from '../src/common/settings-file.js'

test('내보내는 설정에는 이 PC에서만 뜻이 있는 값과 암호를 넣지 않는다', () => {
  const out = portableConfig({ design: 'rich', opacity: 40, webPasswordHash: 'x', windowBounds: { x: 1, y: 2, width: 3, height: 4 }, popupBounds: { x: 1, y: 2, width: 3, height: 4 }, focusId: 'a', updateNotified: '1.0.0' })
  assert.deepEqual(out, { design: 'rich', opacity: 40 })
})

test('불러온 카드는 아는 항목만 남기고 형식이 틀리면 버린다', () => {
  const [a, ...rest] = importedAccounts([
    { id: 'a', name: 'Cursor', provider: 'cursor', cursorUser: 'user_1', hidden: true, hiddenInDock: 'yes', barColor: '#112233', token: 'secret', launchCwd: 'C:/work' },
    { id: 5, name: 'x', provider: 'claude' }, null, { id: '', name: 'x', provider: 'claude' },
  ])
  assert.deepEqual(a, { id: 'a', name: 'Cursor', provider: 'cursor', enabled: true, cursorUser: 'user_1', hidden: true, barColor: '#112233', launchCwd: 'C:/work' })
  assert.equal(rest.length, 0)
  assert.deepEqual(importedAccounts('nope'), [])
})

test('자동 시작 파일의 실행 경로는 특별한 글자를 피해 적는다', () => {
  assert.equal(desktopExecQuote('/opt/AI Usage/app'), '"/opt/AI Usage/app"')
  assert.equal(desktopExecQuote('/a/$x`"100%'), '"/a/\\\\$x\\\\`\\\\"100%%"')
})

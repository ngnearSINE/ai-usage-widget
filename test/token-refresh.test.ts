import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RefreshTracker, saveLoginFile } from '../src/services/token-refresh.js'

test("'다시 로그인 필요'는 쉬는 동안에도 남고, 새로 로그인하면 풀린다", () => {
  const t = new RefreshTracker()
  t.decided('k', 'relogin')
  t.decided('k', 'wait'); t.decided('k', 'none')
  assert.equal(t.needsRelogin('k'), true)
  t.decided('k', 'fresh')
  assert.equal(t.needsRelogin('k'), false)
})

test('로그인 파일 쓰기: 그사이 CLI가 바꾼 파일은 덮어쓰지 않는다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiu-login-')), file = path.join(dir, 'auth.json')
  try {
    fs.writeFileSync(file, '{"v":1}')
    const base = fs.statSync(file).mtimeMs
    assert.equal(await saveLoginFile(file, { v: 2 }, base), true)
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { v: 2 })
    fs.writeFileSync(file, '{"v":3}'); fs.utimesSync(file, new Date(), new Date(base + 5000))
    assert.equal(await saveLoginFile(file, { v: 4 }, base), false)
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { v: 3 })
    assert.deepEqual(fs.readdirSync(dir), ['auth.json'], '임시 파일이 남지 않는다')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

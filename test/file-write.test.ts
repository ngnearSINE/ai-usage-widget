import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeFileAtomic } from '../src/services/file-write.js'
import { codexHome } from '../src/services/platform-paths.js'

test('writeFileAtomic: 없는 폴더를 만들고, 덮어쓰고, 임시 파일을 남기지 않는다', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiu-write-'))
  try {
    const file = path.join(root, 'a', 'b', 'state.json')
    writeFileAtomic(file, '{"v":1}')
    writeFileAtomic(file, '{"v":2}')
    assert.equal(fs.readFileSync(file, 'utf8'), '{"v":2}')
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['state.json'])
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('writeFileAtomic: 바꿔치기가 끝내 안 되면 오류를 던지고 임시 파일을 지운다', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiu-write-'))
  try {
    const target = path.join(root, 'dir-not-file')
    fs.mkdirSync(path.join(target, 'inside'), { recursive: true }) // 비어 있지 않은 폴더 자리에는 파일로 바꿀 수 없다
    assert.throws(() => writeFileAtomic(target, 'x'))
    assert.deepEqual(fs.readdirSync(root), ['dir-not-file'])
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('codexHome: CODEX_HOME을 따르고, 없으면 ~/.codex', () => {
  assert.equal(codexHome({ CODEX_HOME: '/x/codex' }), '/x/codex')
  assert.equal(codexHome({}), path.join(os.homedir(), '.codex'))
})

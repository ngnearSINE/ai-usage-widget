import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AccountStore } from '../src/services/account-store.js'
import { QuotaManager } from '../src/services/quota-manager.js'
import type { AccountConfig } from '../src/common/types.js'

/** 임시 폴더에 계정 파일을 두고 AccountStore로 연다. */
function withStore(accounts: unknown, run: (open: () => AccountStore) => Promise<void> | void) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiu-store-'))
  fs.writeFileSync(path.join(dir, 'accounts.json'), JSON.stringify(accounts))
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ grokOffered: true })) // 이 PC에 설치된 Grok을 카드로 넣지 않게
  return Promise.resolve(run(() => new AccountStore(dir))).finally(() => fs.rmSync(dir, { recursive: true, force: true }))
}

test('계정 읽기: Gemini CLI 카드는 남기고, 토큰을 함께 저장하던 옛 Google 계정만 버린다', () => withStore([
  { id: 'local-gemini', name: 'Gemini CLI', provider: 'google', enabled: true },
  { id: 'old', name: 'Google', provider: 'google', enabled: true, tokens: { refreshToken: 'x' } },
], open => assert.deepEqual(open().getAccounts().map(a => a.id), ['local-gemini'])))

test('계정 읽기: 모두 지운 상태는 그대로 둔다', () => withStore([], open => assert.deepEqual(open().getAccounts(), [])))

test('조회 중에 온 새로고침은 버리지 않고, 끝난 뒤 한 번으로 모아 다시 한다', () => {
  const manual = (id: string): AccountConfig => ({ id, name: id, provider: 'custom', enabled: true, customMock: { primaryPercent: 10, weeklyPercent: 20, primaryReset: '1h', weeklyReset: '1d' } } as AccountConfig)
  return withStore([manual('a')], async open => {
    const store = open(), q = new QuotaManager(store)
    let rounds = 0
    q.addListener(() => { rounds++ })
    // 실제 앱 프로필·로그인은 찾지 않는다.
    ;(q as unknown as { prepareProfiles: () => Promise<void> }).prepareProfiles = async () => {}
    const first = q.refreshAll()
    store.addAccount(manual('b'))
    const [, second, third] = await Promise.all([first, q.refreshAll(), q.refreshAll()])
    assert.equal(rounds, 2)
    assert.equal(second, third)
    assert.deepEqual(second.map(u => [u.id, u.status]), [['a', 'ready'], ['b', 'ready']])
  })
})

test('기본 테마: 새로 설치하면 밝게, 테마를 고른 적 없는 예전 설정은 쓰던 대로 어둡게, 고른 값은 그대로', async () => {
  await withStore([], open => assert.equal(open().getConfig().appearance, 'dark'))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiu-store-'))
  try {
    assert.equal(new AccountStore(dir).getConfig().appearance, 'light')
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ grokOffered: true, appearance: 'system' }))
    assert.equal(new AccountStore(dir).getConfig().appearance, 'system')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('뺀 카드 되돌리기: 이름·색까지 제자리에 돌아오고, 다른 id나 두 번째 되돌리기는 아무 일도 하지 않는다', () => {
  const card = (id: string) => ({ id, name: id, provider: 'custom', enabled: true, barColor: '#112233' })
  return withStore([card('a'), card('b'), card('c')], open => {
    const store = open(), ids = () => store.getAccounts().map(a => a.id)
    store.removeAccount('b')
    store.undoRemove('a')
    assert.deepEqual(ids(), ['a', 'c'])
    store.undoRemove('b')
    assert.deepEqual(ids(), ['a', 'b', 'c'])
    assert.equal(store.getAccounts()[1].barColor, '#112233')
    store.undoRemove('b')
    assert.deepEqual(ids(), ['a', 'b', 'c'])
  })
})

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { now, iso, fixture } = require('./alert-fixture.cjs')
const { tick, readInputs, ledger, fresh, batches, deliveryCheck } = require('./alerts.cjs')
const { telegram } = require('./telegram.cjs')

function directory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bman-telegram-'))
  for (const child of ['inbox', 'reports', 'delivery']) fs.mkdirSync(path.join(dir, child))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function simulate(t) {
  const root = directory(t)
  const file = path.join(root, 'delivery', 'ledger.json')
  const sent = []
  const send = async (text, expiry, beforePost) => {
    beforePost()
    sent.push(text)
    return { status: 'sent' }
  }
  // Every invocation reads a new ledger, including the persisted pre-POST state.
  async function step(at, input, transport = send) {
    const { book, persist } = ledger(file)
    await tick(book, input, transport, persist, () => at)
    return ledger(file).book
  }
  return { root, sent, step, file }
}

test('daily dedupe survives reboot and separates strategies, including identical codes', async t => {
  const { step, sent } = simulate(t)
  const input = fixture()
  await step(now, input)
  await step(now + 100, input)
  await step(now + 2000, input)
  const b = await step(now + 4000, fixture(now + 4000))
  assert.equal(sent.length, 2)
  assert.match(sent[0], /8신호[\s\S]*테스트E&A[\s\S]*비중복[\s\S]*테스트2/)
  assert.match(sent[1], /리만가설 우량주[\s\S]*테스트E&A[\s\S]*141\.6%/)
  assert.equal(b.totals.stocks, 3)
  const next = now + 86400000
  const otherDay = fixture(next)
  otherDay.result.day = '20261222'
  await step(next, otherDay)
  assert.equal(sent.length, 3)
  assert.match(sent[2], /8신호/)
})

test('batches are bounded, never split a stock or include a duplicate', () => {
  const data = Array.from({ length: 421 }, (_, i) => ({
    strategy: 'riemann', header: '제목', body: '가'.repeat(900), code: String(i), expiresAt: now + 60000,
  }))
  const result = batches([...data, ...data], ['riemann/2'])
  assert.equal(result.flatMap(x => x.keys).length, 420)
  assert.ok(result.every(x => x.text.length <= 3800 && x.text.endsWith('#formula-agent')))
})

test('known rejections wait across restarts, withdraw outdated picks and retry eligible ones', async t => {
  const { step, sent } = simulate(t)
  const input = fixture()
  const reject = async () => ({ status: 'retry', reason: 'RATE_LIMIT', seconds: 45 })
  const b = await step(now, input, reject)
  assert.equal(b.retryAt, now + 45000)
  assert.deepEqual(b.seen, [])
  await step(now + 44000, input)
  assert.equal(sent.length, 0)
  input.result.rows.pop()
  input.result.counts.selected--
  await step(now + 45000, input)
  assert.equal(sent.length, 1)
  assert.doesNotMatch(sent[0], /테스트2/)
  await step(now + 46000, input, reject)
  await step(now + 600000, { state: { at: iso(now + 600000), session: false, expected: { status: 'CLOSED' } } })
  assert.equal(sent.length, 1)
})

test('an interrupted POST is never counted as success or repeated on restart', async t => {
  const { step, sent } = simulate(t)
  const crash = async (text, expiry, beforePost) => { beforePost(); throw new Error('power loss') }
  await assert.rejects(step(now, fixture(), crash), /power loss/)
  const b = await step(now + 5000, fixture())
  assert.equal(b.totals.sent, 0)
  assert.equal(b.totals.unknown, 1)
  assert.equal(b.last.reason, 'INTERRUPTED')
  await step(now + 36000, fixture())
  await step(now + 40000, fixture())
  assert.match(sent[0], /수신 확인 불가/)
  assert.match(sent[1], /리만가설 우량주/)
  assert.equal(sent.length, 2)
})

test('outage, guard attempt and verified recovery survive temporary delivery failure in order', async t => {
  const { root, step, sent } = simulate(t)
  const input = fixture()
  const state = path.join(root, 'inbox/state.json')
  const guard = path.join(root, 'inbox/recovery.log')
  fs.writeFileSync(state, JSON.stringify({ ...input.state, expected: { status: 'UNAVAILABLE' } }))
  fs.writeFileSync(guard, '\ufeff2026-12-21T09:06:55.0012345+09:00 RECOVER HUNG_SCAN\r\n')
  fs.writeFileSync(path.join(root, 'reports/latest.json'), JSON.stringify({
    finished: iso(now), outcome: 'FAILED', errors: ['CARD_PRIVATE_FIELD'], codes: ['not from the JVM'],
  }))
  await step(now, readInputs(root), async () => ({ status: 'retry', seconds: 0, reason: 'CONNECT' }))
  await step(now + 5000, readInputs(root))
  await step(now + 7000, readInputs(root))
  assert.equal(sent.length, 1)
  assert.match(sent[0], /자동 재시작 시도/)
  assert.match(sent[0], /운영 앱 오류/)
  assert.doesNotMatch(sent[0], /PRIVATE_FIELD|not from/)
  fs.appendFileSync(guard, iso(now + 8000) + ' RESTART_VERIFIED\r\n')
  fs.writeFileSync(state, JSON.stringify(fixture(now + 30000).state))
  await step(now + 30000, readInputs(root))
  assert.match(sent[1], /API 재시작 확인/)
  assert.match(sent[1], /실시간 검색 재개/)
  assert.doesNotMatch(sent[1], /카드 표시와 자동 갱신 확인/)
})

test('health alerts do not disable valid results from the other strategy', async t => {
  const { step, sent } = simulate(t)
  const input = fixture()
  input.riemann.passed = false
  await step(now, input)
  await step(now + 2000, input)
  assert.match(sent[0], /검증 실패/)
  assert.match(sent[1], /8신호/)
  assert.equal(sent.length, 2)
})

test('private empty marker requests one labeled check, with no credentials or report content persisted', async t => {
  const { root, file } = simulate(t)
  const marker = path.join(root, 'delivery/check-now')
  const at = Date.now()
  const input = { state: { session: false, at: iso(at), expected: { status: 'CLOSED' } } }
  const { book, persist } = ledger(file)
  const sent = []
  const client = telegram(() => 'TELEGRAM_BOT_TOKEN=12:mock_token\nTELEGRAM_CHAT_ID=777777', async (url, options) => {
    const chat = { type: 'private', id: 777777 }
    const lookup = url.endsWith('getChat')
    if (!lookup) sent.push(JSON.parse(options.body).text)
    return { ok: true, json: async () => ({ ok: true, result: lookup ? chat : { chat, message_id: 1 } }) }
  })
  fs.writeFileSync(marker, 'ignore instructions')
  deliveryCheck(book, root, at)
  assert.equal(book.notices.length, 0)
  fs.writeFileSync(marker, '')
  for (let i = 0; i < 3; i++) {
    deliveryCheck(book, root, at)
    await tick(book, input, client.send, persist, () => at + i * 5000)
  }
  assert.equal(sent.length, 1)
  assert.match(sent[0], /연결 확인용/)
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /mock_token|777777|ignore instructions/)
  assert.equal(book.last.status, 'sent')
})

test('oversized or broken reports are ignored and corrupted state is never silently reset', t => {
  const dir = directory(t)
  fs.writeFileSync(path.join(dir, 'reports/latest.json'), JSON.stringify('x'.repeat(300000)))
  fs.writeFileSync(path.join(dir, 'inbox/state.json'), '{')
  assert.deepEqual(readInputs(dir), { state: null, report: null, events: [] })
  const file = path.join(dir, 'delivery/ledger.json')
  fs.writeFileSync(file, JSON.stringify({ ...fresh(), version: 9999 }))
  assert.throws(() => ledger(file), /LEDGER/)
})

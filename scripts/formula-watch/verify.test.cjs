'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { verify } = require('./verify.cjs')
const now = '2026-12-21T09:07:00+09:00'
const oldest = '2026-12-21T00:05:01.555111Z'
const snapshot = '2026-12-21T00:06:20.764Z'
const clock = 'KIS UN 실전 · 2026-12-21 KST\n가장 이른 조회 09:05:01 · 집계 09:06:20'
const active = mode => `GET /api/analysis/formula-agent/${mode}`
const labels = {
  CLOSED: '정규장 감시 종료 · 09:05–15:30 KST', WAITING: '장중 시세·수정일봉 확인 대기',
  UNAVAILABLE: 'KIS UN 감시 환경 미확인', READY: '장중 UN 감시 결과', PARTIAL: '장중 UN 일부 종목 확인',
}

function fixture(mode, state = 'READY') {
  const eight = mode === 'eight-signal'
  const meta = { day: '20261221', market: 'UN', environment: 'real', attempted: 421,
    snapshot_time: snapshot, oldest_observed_at: oldest }
  const stats = { n: 20, wins: 11, rate: 55, avg: 3 }
  const first = { code: '00001A', name: '테스트1', selected: true, observed_at: oldest,
    recent: { all: { ...stats }, spaced: { n: 1, wins: 1, rate: 100, avg: 3 } }, archive: { all: stats } }
  const second = { ...first, code: '000002', name: '테스트2' }
  const e = { ...meta, input_count: 421, archive_missing: 0, through: '20261218', archive_through: '20260807',
    counts: { original: 10, recent: 5, common: 3, selected: 2 }, rows: [first, second] }
  const conditions = Object.fromEntries([...'ABCDEFGHIJKLMNOPQRST'].map(k => [k, k !== 'M' && k !== 'R']))
  const r = { checked: 421, technical: 5, missing: 0, rows: [{
    code: '000003', name: '테스트3', observed_at: '2026-12-21T00:06:19Z', trade_time: '2026-12-21T00:06:18Z',
    passed: true, close: 5000, strength: 100, pbr: -10, credit_ratio: 10, market_cap: 5e11, fiscal_period: '202512', conditions,
  }] }
  const expected = { status: state, running: false, universe: 421, result: { ...e, riemann: r } }
  const payload = { status: state, running: true, universe: 421, result: eight ? e : { ...r, ...meta } }
  const text = [labels[state] + ' · 421종목 범위 · 조회 중', clock, '당일 조회 시도 421/421종목 · 이번 판정 421종목',
    eight ? '최근 성과 2026-12-18까지\n테스트1 00001A 11/20 · 승률 55.0% · 평균 3.00%\n테스트2 000002 11/20 · 승률 55.0% · 평균 3.00%'
      : '기술 통과 5종목 · 최종 확인 1종목\n테스트3 000003 5,000원 · 체결강도 100%'].join('\n')
  const dom = { text, active: active(mode), times: [oldest, snapshot],
    codes: eight ? ['00001A', '000002'] : ['000003'], counts: eight ? [10, 5, 3, 2] : [] }
  return { payload, dom, expected, run: (at = now) => verify(mode, payload, dom, expected, at) }
}

test('real KST snapshot, independent readiness and a single non-overlapping completed trade', () => {
  const eight = fixture('eight-signal')
  eight.expected.result.riemann.missing = 2
  assert.deepEqual(eight.run(), { status: 'READY', checked: 421, missing: 0, attempted: 421,
    codes: ['00001A', '000002'], snapshot, original: 10, recent: 5, common: 3, selected: 2, liveHit: true })
  const riemann = fixture('riemann')
  riemann.expected.status = 'PARTIAL'
  riemann.expected.result.archive_missing = 1
  assert.equal(riemann.run().liveHit, true)
  Object.assign(riemann.payload.result.rows[0].conditions, { L: false, M: true, Q: false, R: true })
  assert.equal(riemann.run().technical, 5)
})

test('unavailable, waiting and closed without a publication are checked but not hits', () => {
  for (const status of ['UNAVAILABLE', 'WAITING', 'CLOSED']) {
    for (const mode of ['eight-signal', 'riemann']) {
      const expected = { status, universe: 421, running: false, result: null }
      const dom = { text: labels[status] + ' · 421종목 범위', codes: [], counts: [], times: [], active: active(mode) }
      const run = () => verify(mode, expected, dom, expected, now)
      assert.equal(run().status, status)
      assert.equal(run().liveHit, false)
      dom.codes.push('000001')
      assert.throws(run, /UNEXPECTED_CARD_RESULTS/)
    }
  }
})

test('a closed session may show its last same-day report but never verifies a live hit', () => {
  for (const mode of ['eight-signal', 'riemann']) {
    const { run } = fixture(mode, 'CLOSED')
    assert.equal(run('2026-12-21T17:01:01+09:00').liveHit, false)
    assert.throws(() => run('2026-12-22T01:00:00+09:00'), /WRONG_SESSION/)
  }
})

test('complete zero and honest partial observations remain distinct from successful live detection', () => {
  const { payload, dom, run } = fixture('eight-signal')
  payload.result.rows.length = 0
  payload.result.counts.selected = 0
  dom.codes = []
  dom.counts[3] = 0
  dom.text = dom.text.split('테스트')[0] + '선별 조건을 충족한 종목이 없습니다.'
  assert.equal(run().liveHit, false)
  assert.equal(run().status, 'READY')
  const partial = fixture('riemann', 'PARTIAL')
  partial.expected.status = 'READY'
  Object.assign(partial.expected.result.riemann, { checked: 420, missing: 1 })
  Object.assign(partial.payload.result, { checked: 420, missing: 1 })
  partial.dom.text = partial.dom.text.replace('판정 421종목', '판정 420종목') +
    '\n이번 판정에서 1종목은 자료가 부족하거나 조회 대기 중입니다.\n기술 통과 종목 중 1종목은 검증이 미완료입니다.'
  assert.equal(partial.run().status, 'PARTIAL')
  assert.equal(partial.run().liveHit, false)
  assert.equal(partial.run().missing, 1)
})

test('detects mixed strategies, reordered codes, stale clocks, missing scope or endpoint mismatch', () => {
  const cases = [
    [f => { f.dom.active = active('riemann') }, 'WRONG_BUTTON'],
    [f => { f.payload.universe = 420 }, 'UNIVERSE_MISMATCH'],
    [f => f.dom.codes.reverse(), 'CARD_CODES'],
    [f => f.dom.counts.pop(), 'CARD_STAGES'],
    [f => f.dom.times.reverse(), 'CARD_CLOCK'],
    [f => { f.dom.text = f.dom.text.replace('09:06:20', '09:05:20') }, 'CARD_CLOCK'],
    [f => { f.dom.text = f.dom.text.replace('421/421', '420/421') }, 'CARD_COVERAGE'],
    [f => { f.expected.result.snapshot_time = now }, 'SNAPSHOT_MISMATCH'],
    [f => { f.payload.result.input_count = 420 }, 'ENDPOINT_MISMATCH'],
    [f => { f.payload.result.environment = f.expected.result.environment = 'paper' }, 'WRONG_SOURCE'],
    [f => { f.payload.result.market = f.expected.result.market = 'J' }, 'WRONG_SOURCE'],
    [f => { f.payload.result.counts.common = 1 }, 'EIGHT_STAGES'],
    [f => { f.payload.result.rows[0].observed_at = now }, 'ROW_TIME'],
  ]
  for (const [mutate, reason] of cases) {
    const f = fixture('eight-signal')
    mutate(f)
    assert.throws(f.run, { message: reason })
  }
  assert.throws(() => fixture('riemann').run('2026-12-21T09:11:02+09:00'), /STALE_SNAPSHOT/)
})

test('rejects broken performance gates even if the server and app agree on the same result', () => {
  for (const change of [
    row => { row.archive.all.n = 19 },
    row => { row.recent.all.wins = 10 },
    row => { row.recent.spaced.avg = 2.99 },
    row => { row.recent.spaced.n = 0 },
    row => { row.selected = false },
  ]) {
    const { payload, run } = fixture('eight-signal')
    change(payload.result.rows[0])
    assert.throws(run, /EIGHT_PERFORMANCE|UNSELECTED_ROW/)
  }
})

test('rejects any failed mandatory Riemann clause, metric or stale trade', () => {
  for (const key of [...'ABCDEFGHIJKNOPST', 'L', 'Q']) {
    const { payload, run } = fixture('riemann')
    payload.result.rows[0].conditions[key] = false
    assert.throws(run, /RIEMANN_CONDITIONS/)
  }
  for (const change of [
    { market_cap: 5e11 - 1 }, { strength: 1001 }, { pbr: 10.01 }, { credit_ratio: -1 },
    { close: 4999 }, { fiscal_period: '202612' }, { trade_time: '2026-12-21T00:03:00Z' },
  ]) {
    const { payload, run } = fixture('riemann')
    Object.assign(payload.result.rows[0], change)
    assert.throws(run, /RIEMANN_METRICS|RIEMANN_TRADE_TIME/)
  }
})

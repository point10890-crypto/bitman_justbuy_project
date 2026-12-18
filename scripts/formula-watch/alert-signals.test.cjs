'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { signals } = require('./alert-signals.cjs')
const { now, iso, fixture } = require('./alert-fixture.cjs')

test('includes actual 20-bar results and trade evidence, even for the same stock in both strategies', () => {
  const [a, b, c] = fixture().run()
  assert.equal(a.strategy, 'eight-signal')
  assert.equal(c.strategy, 'riemann')
  assert.equal(a.code, c.code)
  assert.equal(a.header, b.header)
  assert.equal(a.day, '20261221')
  assert.equal(a.expiresAt, now - 100000 + 360000)
  assert.equal(c.expiresAt, a.expiresAt)
  assert.match(a.header, /BitMan.*8신호.*\n2026-12-21 09:06:40 KST · KIS UN 실전\n421\/421종목 판정/)
  assert.match(a.body, /테스트E&A \(00001A\) · 09:06:15 조회/)
  assert.match(a.body, /EMA8 2봉 연속 상승/)
  assert.match(a.body, /최근 11승\/20건 · 55\.0% \/ \+3\.00%/)
  assert.match(a.body, /기존 11승\/20건 · 55\.0% \/ \+3\.75%/)
  assert.match(a.body, /최근 비중복 1승\/1건 · 100\.0% \/ \+4\.20%/)
  assert.match(c.header, /리만가설 우량주/)
  assert.match(c.body, /테스트E&A \(00001A\) · 09:06:14 체결/)
  assert.match(c.body, /12,500원 · 체결강도 141\.6% · 시총 5,000억원/)
  assert.match(c.body, /2봉 종가 신고가.*기준선 상승/)
  assert.match(c.body, /결산 PBR 1\.26배 · 신용잔고율 7\.2%/)
})

test('partial status and L/M, Q/R alternatives describe the individual strategy', () => {
  const { state, result, riemann, run } = fixture()
  Object.assign(riemann.conditions, { L: false, M: true, Q: false, R: true })
  Object.assign(result.riemann, { checked: 400, missing: 1 })
  const [a, , c] = run()
  assert.doesNotMatch(a.header, /잠정/)
  assert.match(c.header, /잠정.*\n.*\n400\/421종목 판정 · 최종 검증 미확인 1종목/)
  assert.match(c.body, /최근 7봉 내 저가 기준 5봉 신고가.*선행스팬2 상승/)
  assert.doesNotMatch(c.body, /2봉 종가 신고가|기준선 상승/)
  Object.assign(result.riemann, { checked: 421, missing: 0 })
  result.archive_missing = 1
  state.expected.status = 'PARTIAL'
  assert.match(run()[0].header, /기존 성과 미확인 1종목/)
  assert.doesNotMatch(run()[2].header, /잠정/)
})

test('no notifications for intermediate candidates, zero final matches or non-live data', () => {
  const { result, run } = fixture()
  result.counts.selected = 0
  result.rows.length = result.riemann.rows.length = 0
  assert.deepEqual(run(), [])
  for (const mutate of [
    f => { f.state.session = false },
    ...['WAITING', 'CLOSED', 'UNAVAILABLE', 'REPLAY'].map(status => f => { f.state.expected.status = status }),
    f => { f.result.environment = 'paper' },
    f => { f.result.environment = 'replay' },
    f => { f.result.market = 'J' },
    f => { f.result.day = '20261218' },
    f => { f.result.oldest_observed_at = iso(now - 360000) },
    f => { f.state.at = iso(now - 60001) },
    f => { f.state.at = iso(now + 1) },
  ]) {
    const f = fixture()
    mutate(f)
    assert.deepEqual(f.run(), [])
  }
  const end = Date.parse('2026-12-21T15:30:00+09:00')
  const last = fixture(end - 5000)
  assert.equal(last.run()[0].expiresAt, end)
  assert.deepEqual(last.run(end), [])
})

test('rejects incorrect coverage, stale trades, failed gates, invalid names and duplicate rows with fixed errors', () => {
  for (const [mutate, message] of [
    [f => { f.state.expected.universe = 420 }, 'UNIVERSE_MISMATCH'],
    [f => { f.result.attempted = 400 }, 'INVALID_COVERAGE'],
    [f => { f.result.archive_missing = 1 }, 'STATE_MISMATCH'],
    [f => { f.result.riemann.technical = 0 }, 'RIEMANN_STAGES'],
    [f => { f.result.counts.selected = 1 }, 'EIGHT_STAGES'],
    [f => { f.result.rows[1] = f.eight }, 'CARD_CODES'],
    [f => { f.eight.name = '주식\n임의 문구' }, 'INVALID_STOCK_NAME'],
    [f => { f.eight.recent.spaced.avg = 2.99 }, 'EIGHT_PERFORMANCE'],
    [f => { f.eight.archive.all.n = 19 }, 'EIGHT_PERFORMANCE'],
    [f => { f.eight.selected = false }, 'UNSELECTED_ROW'],
    [f => { f.riemann.strength = 99 }, 'RIEMANN_METRICS'],
    [f => { f.riemann.conditions.C = false }, 'RIEMANN_CONDITIONS'],
    [f => { f.riemann.trade_time = iso(now - 145000) }, 'RIEMANN_TRADE_TIME'],
    [f => { f.result.snapshot_time = iso(now + 1) }, 'WRONG_SESSION'],
    [f => { f.result.riemann = null }, 'MISSING_STRATEGY'],
  ]) {
    const f = fixture()
    mutate(f)
    assert.throws(f.run, { message })
  }
})

test('optional invalid handler isolates a failed strategy and receives only its identifier', () => {
  const { state, eight, riemann } = fixture()
  const invalid = []
  const run = () => signals(state, now, (...args) => invalid.push(args)).map(x => x.strategy)
  eight.recent.spaced.avg = 2
  assert.deepEqual(run(), ['riemann'])
  eight.recent.spaced.avg = 4
  riemann.conditions.C = false
  assert.deepEqual(run(), ['eight-signal', 'eight-signal'])
  assert.deepEqual(invalid, [['eight-signal'], ['riemann']])
})

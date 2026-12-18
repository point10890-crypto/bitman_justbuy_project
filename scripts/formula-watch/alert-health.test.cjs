'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { health } = require('./alert-health.cjs')
const minute = 60000
const start = Date.parse('2026-12-21T10:00:00+09:00')
const iso = ms => new Date(ms).toISOString()

function frame(now = start) {
  const result = {
    day: '20261221', market: 'UN', environment: 'real', snapshot_time: iso(now - 1000),
    oldest_observed_at: iso(now - minute), attempted: 421, input_count: 421, archive_missing: 0, rows: [],
    riemann: { checked: 421, missing: 0, rows: [] },
  }
  const state = {
    at: iso(now), session: true, window: true,
    expected: { status: 'READY', universe: 421, running: false, result },
    diagnostics: { phase: 'PUBLISHED', startedAt: iso(now - minute), finishedAt: iso(now), failures: {} },
  }
  const report = {
    outcome: 'VERIFIED', finished: iso(now), errors: [],
    checks: { 'eight-signal': { status: 'READY' }, riemann: { status: 'READY' } },
    polled: { mode: 'riemann', status: 'READY' },
  }
  return { state, report }
}

// Carry state through a JSON round trip to simulate Task Scheduler restarts.
function run() {
  let previous = {}
  return (input, at = start) => {
    const before = JSON.stringify(previous)
    const { next, messages } = health(previous, input, at)
    assert.equal(JSON.stringify(previous), before)
    previous = JSON.parse(JSON.stringify(next))
    assert.ok(messages.length <= 1)
    return messages.join('')
  }
}

test('normal zero, initial opening wait, holidays and closed checks are quiet', () => {
  const step = run()
  const opening = start - 54 * minute
  const input = frame(opening)
  input.state.expected = { status: 'WAITING' }
  input.state.diagnostics.phase = 'SCANNING'
  input.report = null
  assert.equal(step(input, opening), '')
  assert.equal(step(frame()), '')
  const closed = frame(start + minute)
  Object.assign(closed.state, { session: false, window: false, expected: { status: 'CLOSED' } })
  closed.report = null
  assert.equal(step(closed, start + minute), '')
})

test('a stale closed heartbeat and a missing file alert after grace, even if Java never opened', () => {
  const step = run()
  const lost = frame(start - 70 * minute)
  lost.state.session = false
  lost.state.window = false
  assert.equal(step(lost), '')
  assert.match(step(lost, start + minute), /상태 갱신 중단/)
  assert.equal(step({ state: null }, start + 2 * minute), '')
  assert.equal(step({ state: { at: 'bad' } }, start + 3 * minute), '')
  assert.match(step(frame(start + 4 * minute), start + 4 * minute), /복구 확인 · 미니PC 상태/)
  assert.equal(step(frame(start + 5 * minute), start + 5 * minute), '')
})

test('catch-up is not success, nor are IDLE, CLOSED or a cached healthy snapshot', () => {
  const step = run()
  const failed = frame()
  Object.assign(failed.state.diagnostics, { phase: 'FAILED', failures: { EVALUATOR: 1 } })
  assert.match(step(failed), /검색 실패 · 수식 계산/)
  assert.equal(step(failed), '')
  const waiting = frame(start + minute)
  waiting.state.expected = { status: 'WAITING' }
  waiting.state.diagnostics.phase = 'IDLE'
  waiting.state.recovery = true
  const message = step(waiting, start + minute)
  assert.match(message, /보충 조회 요청/)
  assert.doesNotMatch(message, /복구 확인/)
  assert.equal(step(waiting, start + minute), '')
  const old = frame(start + 2 * minute)
  old.state.expected.result = failed.state.expected.result
  assert.equal(step(old, start + 2 * minute), '')
  old.state.session = false
  old.state.expected.status = 'CLOSED'
  assert.equal(step(old, start + 2 * minute), '')
  assert.match(step(frame(start + 3 * minute), start + 3 * minute), /복구 확인 · 두 전략 실시간 검색/)
})

test('a healthy 8-signal status cannot mask a partial Riemann check or restore coverage early', () => {
  const step = run()
  const input = frame()
  input.state.expected.result.riemann.missing = 1
  assert.match(step(input), /리만가설 421\/421 \(최종 미확인 1\)/)
  const partial = frame(start + minute)
  partial.state.expected.status = 'PARTIAL'
  partial.state.expected.result.archive_missing = 1
  assert.equal(step(partial, start + minute), '')
  assert.match(step(frame(start + 2 * minute), start + 2 * minute), /421종목 판정 완료/)
})

test('detects stalls, missing data, unavailable KIS, bad results and stale snapshots', () => {
  for (const change of [
    input => { input.invalidResult = true },
    ({ state }) => { state.expected.status = 'UNAVAILABLE' },
    ({ state }) => { state.expected.status = 'WAITING' },
    ({ state }) => { state.diagnostics.phase = 'NO_DATA' },
    ({ state }) => { state.expected.result.market = 'J' },
    ({ state }) => { state.expected.result.environment = 'paper' },
    ({ state }) => { state.expected.result.oldest_observed_at = iso(start - 7 * minute) },
    ({ state }) => {
      state.expected.running = true
      state.diagnostics = { phase: 'SCANNING', startedAt: iso(start - 6 * minute) }
    },
  ]) {
    const step = run()
    const input = frame()
    change(input)
    assert.match(step(input), /감시 오류/)
    assert.equal(step(input), '')
  }
})

test('card outage requires a new live check of both cards and poll, no raw report data is sent', () => {
  const step = run()
  const input = frame()
  Object.assign(input.report, { outcome: 'FAILED', errors: ['SECRET', 'AUTH_HTTP_SECRET'] })
  const message = step(input)
  assert.match(message, /운영 앱 오류.*점검 인증/)
  assert.doesNotMatch(message, /SECRET/)
  assert.equal(step(input), '')
  const fresh = frame(start + minute)
  fresh.report.polled = null
  assert.equal(step(fresh, start + minute), '')
  const closed = frame(start + minute)
  closed.report.outcome = 'CLOSED'
  assert.equal(step(closed, start + minute), '')
  const valid = frame(start + 2 * minute)
  valid.report.outcome = 'PARTIAL'
  valid.report.checks.riemann.status = 'PARTIAL'
  assert.match(step(valid, start + 2 * minute), /복구 확인 · 두 전략 카드 표시와 자동 갱신/)
})

test('card heartbeat expires independently of a healthy data feed', () => {
  const step = run()
  assert.equal(step(frame()), '')
  const old = frame(start + 7 * minute)
  old.report = frame().report
  assert.match(step(old, start + 7 * minute), /카드 점검 기록 미확인/)
  old.report = null
  assert.equal(step(old, start + 7 * minute), '')
  assert.match(step(frame(start + 8 * minute), start + 8 * minute), /복구 확인/)
})

test('successful transient retries are summarized and rate-limited by source', () => {
  const step = run()
  function retry(at) {
    const input = frame(at)
    input.report.errors = ['SECRET']
    Object.assign(input.state.diagnostics, { retried: 2, recovered: 2 })
    return step(input, at)
  }
  const message = retry(start)
  assert.match(message, /KIS 조회 2건 재시도 성공/)
  assert.match(message, /카드 재점검 성공/)
  assert.doesNotMatch(message, /SECRET/)
  assert.equal(retry(start + 2 * minute), '')
  assert.match(retry(start + 31 * minute), /일시 오류 복구/)
})

test('guard events allowlisted, deduplicated and separated from actual scan recovery', () => {
  const step = run()
  const input = frame()
  input.state.expected.status = 'WAITING'
  input.events = [
    { at: start - minute, action: 'RECOVER HUNG_API' },
    { at: start - 2000, action: 'RESTART_VERIFIED' },
    { at: start - 1000, action: 'SECRET' },
  ]
  const message = step(input)
  assert.match(message, /자동 재시작 시도/)
  assert.match(message, /API 재시작 확인/)
  assert.doesNotMatch(message, /SECRET|검색 재개/)
  assert.equal(step(input), '')
  input.events.push({ at: start, action: 'RESTART_UNCONFIRMED' })
  assert.match(step(input), /재시작 미확인/)
})

test('a backlog of repeated watchdog starts is coalesced, malformed browser results are not healthy', () => {
  const step = run()
  const input = frame()
  input.events = Array.from({ length: 600 }, (_, i) => ({
    at: start - (600 - i) * minute, action: 'RESUMED_EXISTING_WATCHDOG',
  }))
  assert.equal(step(input).match(/서비스 감시기/g).length, 1)
  input.events.push({ at: start, action: 'RESUMED_EXISTING_WATCHDOG' })
  assert.equal(step(input), '')
  const malformed = frame(start + 8 * minute)
  malformed.report.checks = {}
  assert.match(step(malformed, start + 8 * minute), /카드 점검 기록 미확인/)
})

test('a previous-day scan failure does not trigger a new alert at open, but a warm-up failure does', () => {
  const step = run()
  const beforeOpen = start - 80 * minute
  const input = frame(beforeOpen)
  Object.assign(input.state, { session: false, window: false, expected: { status: 'CLOSED' } })
  input.state.diagnostics = { phase: 'FAILED', startedAt: iso(beforeOpen - 24 * 60 * minute) }
  assert.equal(step(input, beforeOpen), '')
  input.state.diagnostics.startedAt = iso(beforeOpen - minute)
  assert.match(step(input, beforeOpen), /장전 준비 실패/)
  assert.match(step(frame()), /두 전략 실시간 검색 재개/)
})

test('a stuck warm-up is reported only after open and clears only on a new validated publication', () => {
  const step = run()
  const warm = start - 59 * minute
  const stuck = at => {
    const input = frame(at)
    input.state.session = at >= warm + 4 * minute
    input.state.expected = { running: true, status: input.state.session ? 'WAITING' : 'CLOSED' }
    input.state.diagnostics = { phase: 'WARMING', startedAt: iso(warm) }
    return input
  }
  assert.equal(step(stuck(warm), warm), '')
  const limit = warm + 5 * minute
  assert.equal(step(stuck(limit), limit), '')
  assert.match(step(stuck(limit + 1), limit + 1), /감시 오류.*장전 준비.*5분/)
  assert.equal(step(stuck(limit + minute), limit + minute), '')
  const finished = stuck(limit + 2 * minute)
  finished.state.diagnostics.phase = 'WARMED'
  finished.state.expected.running = false
  assert.equal(step(finished, limit + 2 * minute), '')
  assert.match(step(frame()), /복구 확인.*검색 재개/)
})

test('a new but persistently waiting card cannot mask a healthy live scan', () => {
  for (const outcome of ['WAITING', 'UNAVAILABLE']) {
    const step = run()
    const waiting = offset => {
      const input = frame(start + offset * minute)
      input.report = { outcome, finished: iso(start + offset * minute) }
      return input
    }
    const send = offset => step(waiting(offset), start + offset * minute)
    assert.equal(send(0), '')
    assert.equal(send(2), '')
    assert.match(send(4), /운영 앱 오류.*장중 결과/)
    assert.equal(send(6), '')
    const incomplete = frame(start + 7 * minute)
    incomplete.report.polled = null
    assert.equal(step(incomplete, start + 7 * minute), '')
    const restored = frame(start + 8 * minute)
    assert.match(step(restored, start + 8 * minute), /복구 확인.*두 전략 카드/)
    assert.equal(step(restored, start + 8 * minute), '')
  }
})

test('an isolated old waiting card or a matching upstream outage does not trigger a mismatch', () => {
  const step = run()
  const input = frame()
  input.report = { outcome: 'WAITING', finished: iso(start) }
  assert.equal(step(input), '')
  const stale = frame(start + 5 * minute)
  stale.report = input.report
  assert.equal(step(stale, start + 5 * minute), '')
  const outage = frame(start + 6 * minute)
  outage.report = { outcome: 'UNAVAILABLE', finished: iso(start + 6 * minute) }
  outage.state.expected.status = 'UNAVAILABLE'
  const message = step(outage, start + 6 * minute)
  assert.match(message, /감시 오류/)
  assert.doesNotMatch(message, /운영 앱 오류/)
  const fresh = frame(start + 7 * minute)
  fresh.report = { outcome: 'WAITING', finished: iso(start + 7 * minute) }
  assert.doesNotMatch(step(fresh, start + 7 * minute), /운영 앱 오류/)
})

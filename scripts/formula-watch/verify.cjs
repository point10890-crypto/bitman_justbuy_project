'use strict'

const { isDeepStrictEqual: equal } = require('node:util')
const SIZE = 421
const labels = {
  WAITING: '장중 시세·수정일봉 확인 대기',
  UNAVAILABLE: 'KIS UN 감시 환경 미확인',
  CLOSED: '정규장 감시 종료 · 09:05–15:30 KST',
  READY: '장중 UN 감시 결과',
  PARTIAL: '장중 UN 일부 종목 확인',
}
const compact = text => text.replace(/\s+/gu, '')
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x)
const range = (x, min, max) => Number.isFinite(x) && min <= x && x <= max
const count = (x, max = SIZE) => Number.isInteger(x) && range(x, 0, max)
const dateLabel = day => day.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3')
const seoul = ms => new Date(ms + 9 * 3600000).toISOString()
const dayOf = ms => seoul(ms).slice(0, 10).replaceAll('-', '')
const timeOf = ms => seoul(ms).slice(11, 19)
const inSession = ms => timeOf(ms) >= '09:05:00' && timeOf(ms) < '15:30:00'

function check(ok, reason) {
  if (!ok) throw new Error(reason)
}

function instant(value) {
  check(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
    && Number.isFinite(Date.parse(value)), 'INVALID_TIMESTAMP')
  return Date.parse(value)
}

// Project the private monitor's result just as the two public controllers do.
// The worker's independent "running" bit can change between HTTP requests.
function project(combined, eight) {
  const { riemann, ...base } = combined
  if (eight) return base
  check(object(riemann), 'MISSING_STRATEGY')
  const { day, market, environment, snapshot_time, oldest_observed_at, attempted } = base
  return { ...riemann, day, market, environment, snapshot_time, oldest_observed_at, attempted }
}

function verifyEight(row, shown) {
  const all = row.recent?.all
  const spaced = row.recent?.spaced
  check(row.selected === true, 'UNSELECTED_ROW')
  for (const [stats, minimum] of [[all, 20], [row.archive?.all, 20], [spaced, 1]]) {
    check(object(stats) && Number.isSafeInteger(stats.n) && stats.n >= minimum && count(stats.wins, stats.n)
      && range(stats.rate, 55, 100) && Math.abs(stats.rate - stats.wins * 100 / stats.n) < 1e-8
      && Number.isFinite(stats.avg) && stats.avg >= 3, 'EIGHT_PERFORMANCE')
  }
  check(spaced.n <= all.n, 'EIGHT_SPACED_COUNT')
  check(shown(`${all.wins}/${all.n} · 승률 ${all.rate.toFixed(1)}% · 평균 ${all.avg.toFixed(2)}%`), 'CARD_PERFORMANCE')
}

function verifyRiemann(row, shown, observed, snapshot, day) {
  const c = row.conditions
  check(row.passed === true && object(c) && [...'ABCDEFGHIJKLMNOPQRST'].every(k => typeof c[k] === 'boolean')
    && [...'ABCDEFGHIJKNOPST'].every(k => c[k]) && (c.L || c.M) && (c.Q || c.R), 'RIEMANN_CONDITIONS')
  check(Number.isInteger(row.close) && range(row.close, 5000, 99999999)
    && Number.isFinite(row.market_cap) && row.market_cap >= 500000000000
    && range(row.strength, 100, 1000) && range(row.pbr, -10, 10) && range(row.credit_ratio, 0, 10)
    && typeof row.fiscal_period === 'string' && /^\d{4}(0[1-9]|1[0-2])$/.test(row.fiscal_period)
    && row.fiscal_period < day.slice(0, 6), 'RIEMANN_METRICS')
  const trade = instant(row.trade_time)
  check(dayOf(trade) === day && range(trade, observed - 90000, snapshot), 'RIEMANN_TRADE_TIME')
  check(shown(`${row.close.toLocaleString('ko-KR')}원 · 체결강도 ${row.strength}%`), 'CARD_TRADE')
}

function verify(mode, payload, dom, expected, now) {
  const eight = mode === 'eight-signal'
  check(eight || mode === 'riemann', 'INVALID_STRATEGY')
  check(payload?.universe === SIZE && expected?.universe === SIZE, 'UNIVERSE_MISMATCH')
  check(typeof dom?.text === 'string' && typeof dom.active === 'string' && Array.isArray(dom.times)
    && Array.isArray(dom.codes) && Array.isArray(dom.counts), 'INVALID_CARD')
  check(dom.active.trim() === `GET /api/analysis/formula-agent/${mode}`, 'WRONG_BUTTON')
  const text = compact(dom.text)
  const shown = value => text.includes(compact(value))
  const { status, result } = payload
  check(typeof status === 'string' && Object.hasOwn(labels, status) && shown(`${labels[status]} · 421종목 범위`)
    && !shown('저장 시세') && !shown('감시 상태를 불러오지 못했습니다'), 'CARD_STATUS')
  if (expected.result === null) {
    check(result === null && expected.status === status && ['CLOSED', 'WAITING', 'UNAVAILABLE'].includes(status),
      'STATE_MISMATCH')
    check(!dom.codes.length && !dom.counts.length && !dom.times.length && !shown('당일 조회 시도')
      && !shown('기술 통과') && !shown('최근 성과'), 'UNEXPECTED_CARD_RESULTS')
    return { status, checked: 0, missing: 0, attempted: 0, codes: [], snapshot: null, selected: 0, liveHit: false }
  }

  check(object(result) && object(expected.result) && Array.isArray(result.rows), 'MISSING_RESULT')
  check(result.snapshot_time === expected.result.snapshot_time, 'SNAPSHOT_MISMATCH')
  check(equal(result, project(expected.result, eight)), 'ENDPOINT_MISMATCH')
  const checked = eight ? result.input_count : result.checked
  const missing = eight ? result.archive_missing : result.missing
  const { attempted, day, rows } = result
  check(count(attempted) && attempted > 0 && count(checked, attempted) && count(missing, checked), 'INVALID_COVERAGE')
  const live = expected.status !== 'CLOSED'
  const state = checked === SIZE && missing === 0 ? 'READY' : 'PARTIAL'
  check(live ? ['PARTIAL', 'READY'].includes(expected.status) && status === state && (!eight || expected.status === status)
    : status === 'CLOSED', 'STATE_MISMATCH')
  check(result.environment === 'real' && result.market === 'UN', 'WRONG_SOURCE')
  const current = instant(now)
  const snapshot = instant(result.snapshot_time)
  const oldest = instant(result.oldest_observed_at)
  check(day === dayOf(current) && day === dayOf(snapshot) && day === dayOf(oldest)
    && inSession(oldest) && oldest <= snapshot && snapshot <= current, 'WRONG_SESSION')
  check(!live || (inSession(current) && current - oldest <= 360000), 'STALE_SNAPSHOT')
  check(equal(dom.times, [result.oldest_observed_at, result.snapshot_time])
    && shown(`KIS UN 실전 · ${dateLabel(day)} KST`)
    && shown(`가장 이른 조회 ${timeOf(oldest)} · 집계 ${timeOf(snapshot)}`), 'CARD_CLOCK')
  check(shown(`당일 조회 시도 ${attempted}/421종목 · 이번 판정 ${checked}종목`)
    && (checked === SIZE || shown(`이번 판정에서 ${SIZE - checked}종목`)), 'CARD_COVERAGE')

  const codes = rows.map(row => row?.code)
  check(codes.every(code => typeof code === 'string' && /^[A-Z0-9]{6}$/.test(code))
    && new Set(codes).size === codes.length && equal(codes, dom.codes), 'CARD_CODES')
  const selected = rows.length
  let stages
  if (eight) {
    const { original, recent, common } = result.counts ?? {}
    check(count(original, checked) && count(recent, original) && count(common, recent)
      && count(selected, common) && selected === result.counts.selected && common + missing <= original, 'EIGHT_STAGES')
    check(equal(dom.counts, [original, recent, common, selected]) && !shown('기술 통과')
      && (!missing || shown(`기존 성과 자료 미확인 ${missing}종목`)), 'CARD_STAGES')
    check(typeof result.through === 'string' && /^\d{8}$/.test(result.through) && result.through < day
      && typeof result.archive_through === 'string' && /^\d{8}$/.test(result.archive_through)
      && result.archive_through <= result.through && shown(`최근 성과 ${dateLabel(result.through)}까지`), 'EIGHT_HISTORY')
    stages = { original, recent, common }
  } else {
    const { technical } = result
    check(count(technical, checked) && selected + missing <= technical, 'RIEMANN_STAGES')
    check(!dom.counts.length && !shown('최근 성과') && shown(`기술 통과 ${technical}종목 · 최종 확인 ${selected}종목`)
      && (!missing || shown(`기술 통과 종목 중 ${missing}종목`)), 'CARD_STAGES')
    stages = { technical }
  }
  for (const row of rows) {
    check(typeof row.name === 'string' && !!row.name.trim() && shown(row.name), 'CARD_NAME')
    const observed = instant(row.observed_at)
    check(range(observed, oldest, snapshot), 'ROW_TIME')
    if (eight) verifyEight(row, shown)
    else verifyRiemann(row, shown, observed, snapshot, day)
  }
  return { status, checked, missing, attempted, codes, snapshot: result.snapshot_time, ...stages, selected,
    liveHit: status === 'READY' && selected > 0 }
}

module.exports = verify
module.exports.verify = verify

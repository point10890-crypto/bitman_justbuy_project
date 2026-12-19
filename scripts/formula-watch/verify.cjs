'use strict'

const { isDeepStrictEqual: equal } = require('node:util')
const SIZE = 421
const FRESH_MS = 360000
function strategyUrl(strategy) {
  check(['eight-signal', 'riemann'].includes(strategy), 'INVALID_STRATEGY')
  return 'https://bitman-justbuy.pages.dev/?formula=' + strategy + '#formula-agent'
}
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

// Only diagnostics issued by the probe itself may be included in reports.
class ProbeError extends Error {}

function check(ok, reason) {
  if (!ok) throw new ProbeError(reason)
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

function verifyStats(stats, minimum, reason) {
  check(object(stats) && Number.isSafeInteger(stats.n) && stats.n >= minimum && count(stats.wins, stats.n)
    && range(stats.rate, 55, 100) && Math.abs(stats.rate - stats.wins * 100 / stats.n) < 1e-8
    && Number.isFinite(stats.avg) && stats.avg >= 3, reason)
}

function verifyEight(row) {
  const all = row.recent?.all
  const spaced = row.recent?.spaced
  check(row.selected === true, 'UNSELECTED_ROW')
  for (const [stats, minimum] of [[all, 20], [row.archive?.all, 20], [spaced, 1]]) {
    verifyStats(stats, minimum, 'EIGHT_PERFORMANCE')
  }
  check(spaced.n <= all.n, 'EIGHT_SPACED_COUNT')
}

function verifyRiemann(row, observed, snapshot, day) {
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
}

// The card and the private notifier must enforce the same final selection gates.
// This function checks the publication itself without asserting anything about a browser.
function verifySelection(result, eight, current, live = true) {
  check(object(result) && Array.isArray(result.rows), 'MISSING_RESULT')
  const checked = eight ? result.input_count : result.checked
  const missing = eight ? result.archive_missing : result.missing
  const { attempted, day, rows } = result
  check(count(attempted) && attempted > 0 && count(checked, attempted) && count(missing, checked), 'INVALID_COVERAGE')
  const state = checked === SIZE && missing === 0 ? 'READY' : 'PARTIAL'
  check(result.environment === 'real' && result.market === 'UN', 'WRONG_SOURCE')
  const snapshot = instant(result.snapshot_time)
  const oldest = instant(result.oldest_observed_at)
  check(day === dayOf(current) && day === dayOf(snapshot) && day === dayOf(oldest)
    && inSession(oldest) && oldest <= snapshot && snapshot <= current, 'WRONG_SESSION')
  check(!live || (inSession(current) && current - oldest <= FRESH_MS), 'STALE_SNAPSHOT')
  check(rows.length <= checked, 'INVALID_COVERAGE')
  const codes = rows.map(row => row?.code)
  check(codes.every(code => typeof code === 'string' && /^[A-Z0-9]{6}$/.test(code))
    && new Set(codes).size === codes.length, 'CARD_CODES')
  const selected = rows.length
  let stages
  if (eight) {
    const { original, recent, common } = result.counts ?? {}
    check(count(original, checked) && count(recent, original) && count(common, recent)
      && count(selected, common) && selected === result.counts.selected && common + missing <= original, 'EIGHT_STAGES')
    check(typeof result.through === 'string' && /^\d{8}$/.test(result.through) && result.through < day
      && typeof result.archive_through === 'string' && /^\d{8}$/.test(result.archive_through)
      && result.archive_through <= result.through, 'EIGHT_HISTORY')
    stages = { original, recent, common }
  } else {
    const { technical } = result
    check(count(technical, checked) && selected + missing <= technical, 'RIEMANN_STAGES')
    stages = { technical }
  }
  for (const row of rows) {
    check(typeof row.name === 'string' && !!row.name.trim(), 'CARD_NAME')
    const observed = instant(row.observed_at)
    check(range(observed, oldest, snapshot), 'ROW_TIME')
    if (eight) verifyEight(row)
    else verifyRiemann(row, observed, snapshot, day)
  }
  return { state, checked, missing, attempted, codes, oldest, snapshot, stages, selected }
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
  const live = expected.status !== 'CLOSED'
  const { state, checked, missing, attempted, codes, oldest, snapshot, stages, selected } =
    verifySelection(result, eight, instant(now), live)
  check(live ? ['PARTIAL', 'READY'].includes(expected.status) && status === state && (!eight || expected.status === status)
    : status === 'CLOSED', 'STATE_MISMATCH')
  check(equal(dom.times, [result.oldest_observed_at, result.snapshot_time])
    && shown(`KIS UN 실전 · ${dateLabel(result.day)} KST`)
    && shown(`가장 이른 조회 ${timeOf(oldest)} · 집계 ${timeOf(snapshot)}`), 'CARD_CLOCK')
  check(shown(`당일 조회 시도 ${attempted}/421종목 · 이번 판정 ${checked}종목`)
    && (checked === SIZE || shown(`이번 판정에서 ${SIZE - checked}종목`)), 'CARD_COVERAGE')
  check(equal(codes, dom.codes), 'CARD_CODES')
  if (eight) {
    check(equal(dom.counts, [stages.original, stages.recent, stages.common, selected]) && !shown('기술 통과')
      && (!missing || shown(`기존 성과 자료 미확인 ${missing}종목`)), 'CARD_STAGES')
    check(shown(`최근 성과 ${dateLabel(result.through)}까지`), 'EIGHT_HISTORY')
  } else {
    check(!dom.counts.length && !shown('최근 성과') && shown(`기술 통과 ${stages.technical}종목 · 최종 확인 ${selected}종목`)
      && (!missing || shown(`기술 통과 종목 중 ${missing}종목`)), 'CARD_STAGES')
  }
  for (const row of result.rows) {
    check(shown(row.name), 'CARD_NAME')
    if (eight) {
      const all = row.recent.all
      check(shown(`${all.wins}/${all.n} · 승률 ${all.rate.toFixed(1)}% · 평균 ${all.avg.toFixed(2)}%`), 'CARD_PERFORMANCE')
    } else {
      check(shown(`${row.close.toLocaleString('ko-KR')}원 · 체결강도 ${row.strength}%`), 'CARD_TRADE')
    }
  }
  return { status, checked, missing, attempted, codes, snapshot: result.snapshot_time, ...stages, selected,
    liveHit: status === 'READY' && selected > 0 }
}

function verifyReplay(mode, replay, panel, today, filter) {
  if (replay == null) {
    check(panel == null, 'CARD_REPLAY_UNEXPECTED')
    return {}
  }
  check(mode === 'eight-signal' && object(replay) && object(panel), 'CARD_REPLAY_STRATEGY')
  const { date, snapshotTime, through, environment, inputCount, rows } = replay
  const at = instant(snapshotTime)
  check(dateLabel(dayOf(at)) === date && date <= today && (!filter || date === filter)
    && /^\d{4}-\d\d-\d\d$/.test(through) && through < date && panel.date === date, 'CARD_REPLAY_DATE')
  const label = compact(panel.text)
  check(['paper', 'real'].includes(environment) && label.includes('저장자료재현')
    && label.includes(environment === 'paper' ? 'KISUN모의' : 'KISUN실전')
    && label.includes(date + timeOf(at)) && label.includes(through) && label.includes('과거성과'), 'CARD_REPLAY_SOURCE')
  check(Number.isSafeInteger(inputCount) && inputCount > 0 && Array.isArray(rows) && rows.length <= inputCount
    && panel.rows.length === rows.length && (rows.length ? label.includes('승률') && label.includes('20봉평균순수익률')
      : label.includes('통과종목이없습니다')), 'CARD_REPLAY_COUNT')
  const codes = new Set()
  for (const [index, row] of rows.entries()) {
    const line = panel.rows[index]
    check(typeof row?.code === 'string' && /^[A-Z0-9]{6}$/.test(row.code) && !codes.has(row.code)
      && line?.code === row.code && typeof row.name === 'string' && row.name.trim()
      && compact(line.text).includes(compact(row.name) + row.code), 'CARD_REPLAY_CODES')
    codes.add(row.code)
    verifyStats(row, 20, 'CARD_REPLAY_PERFORMANCE')
    check(equal(line.text.match(/[+-]?\d+(?:\.\d+)?%/g), [row.rate.toFixed(1) + '%', '+' + row.avg.toFixed(2) + '%']),
      'CARD_REPLAY_PERFORMANCE')
  }
  return { replayDate: date, replayCount: rows.length, replayCodes: [...codes] }
}

function verifyHistory(mode, payload, dom, now, query = '') {
  check(['eight-signal', 'riemann'].includes(mode) && payload?.strategy === mode && dom?.strategy === mode,
    'CARD_HISTORY_STRATEGY')
  const { today, previousTradingDay, date, marketDay, status, scans, rows } = payload
  const recorded = status === 'RECORDED' || status === 'PARTIAL'
  check(recorded || status === 'NO_RECORD' || status === 'CLOSED', 'CARD_HISTORY_UNAVAILABLE')
  check(today === dateLabel(dayOf(instant(now))) && /^\d{4}-\d\d-\d\d$/.test(previousTradingDay)
    && previousTradingDay < today && (date === today || date === previousTradingDay)
    && marketDay === (status !== 'CLOSED') && dom.date === date && dom.input === date
    && (query === 'today' ? date === today : marketDay && (!query || date === previousTradingDay))
    && (!query || ['today', 'previous', date].includes(query)), 'CARD_HISTORY_DATE')
  check(dom.state === status && dom.controls && dom.historyFirst && typeof dom.text === 'string', 'CARD_HISTORY_DISPLAY')
  const shown = value => compact(dom.text).includes(compact(value))
  check(shown((mode === 'riemann' ? '리만가설' : '8신호') + ' 검출 이력')
    && (recorded ? shown(date + ' · 감시 ' + scans + '회')
      : shown(status === 'CLOSED' ? '휴장일입니다' : '저장된 감시 기록이 없습니다')), 'CARD_HISTORY_DISPLAY')
  check(count(scans, Number.MAX_SAFE_INTEGER) && Array.isArray(rows) && rows.length <= SIZE
    && Array.isArray(dom.rows) && rows.length === dom.rows.length && (recorded || (!scans && !rows.length))
    && (status !== 'RECORDED' || scans > 0), 'CARD_HISTORY_COUNT')
  const priced = verifyDetections(rows, dom.rows, date, scans)
  const summary = { status, date, scans, selected: rows.length, priced }
  const { latest } = payload
  if (latest != null) {
    check(!query && rows.length === 0 && latest.date < date && latest.date === dom.prior?.date
      && dom.prior.text.includes(latest.date) && Array.isArray(latest.rows) && latest.rows.length > 0
      && latest.rows.length <= SIZE && latest.rows.length === dom.prior.rows.length, 'CARD_HISTORY_PRIOR')
    summary.priorDate = latest.date
    summary.priorCount = latest.rows.length
    summary.priorPriced = verifyDetections(latest.rows, dom.prior.rows, latest.date, Number.MAX_SAFE_INTEGER)
  } else check(dom.prior == null, 'CARD_HISTORY_PRIOR')
  return { ...summary, ...verifyReplay(mode, payload.replay, dom.replay, today, query && date) }
}

function verifyDetections(rows, lines, date, scans) {
  const seen = new Set()
  let priced = 0
  for (const [index, row] of rows.entries()) {
    const line = lines[index]
    check(typeof row?.code === 'string' && /^[A-Z0-9]{6}$/.test(row.code) && !seen.has(row.code)
      && line?.code === row.code && typeof line.text === 'string', 'CARD_HISTORY_CODES')
    seen.add(row.code)
    const text = compact(line.text)
    check(typeof row.name === 'string' && row.name.trim() && text.includes(compact(row.name) + row.code)
      && count(row.hits, scans) && row.hits > 0 && dateLabel(dayOf(instant(row.firstAt))) === date
      && text.includes('최초' + timeOf(instant(row.firstAt)) + '·' + row.hits + '회검출'), 'CARD_HISTORY_ROW')
    const { firstPrice, price, returnPct } = row
    check(Number.isSafeInteger(firstPrice) && firstPrice > 0, 'CARD_HISTORY_PRICE')
    let prices = firstPrice.toLocaleString('ko-KR') + '원'
    let change = '시세 대기'
    if (price === null) {
      check(returnPct === null && !line.text.includes('→'), 'CARD_HISTORY_PRICE')
    } else {
      check(Number.isSafeInteger(price) && price > 0 && Number.isFinite(returnPct)
        && Math.abs(returnPct - (price - firstPrice) * 100 / firstPrice) <= 0.00500001, 'CARD_HISTORY_RETURN')
      prices += '→' + price.toLocaleString('ko-KR') + '원'
      change = (returnPct > 0 ? '+' : '') + returnPct.toFixed(2) + '%'
      priced++
    }
    check(text.includes('회검출' + prices) && line.change === change, 'CARD_HISTORY_PRICE')
  }
  return priced
}

// The two requests may straddle a scan. A matching code from an earlier
// observation is insufficient: its hit interval must cover this publication.
function includesSnapshot(live, history) {
  if (!live.snapshot || live.status === 'CLOSED') return true
  const at = instant(live.snapshot)
  if (history.date !== dateLabel(dayOf(at)) || !['RECORDED', 'PARTIAL'].includes(history.status)
    || !history.scans || !history.lastScanAt || instant(history.lastScanAt) < at) return false
  const hits = new Map(history.rows.map(row => [row.code, row]))
  return live.codes.every(code => {
    const row = hits.get(code)
    return !!row && instant(row.firstAt) <= at && instant(row.lastAt) >= at
  })
}

module.exports = verify
module.exports.verify = verify
module.exports.verifyHistory = verifyHistory
module.exports.verifyReplay = verifyReplay
module.exports.includesSnapshot = includesSnapshot
module.exports.ProbeError = ProbeError
module.exports.strategyUrl = strategyUrl
Object.assign(module.exports, { SIZE, FRESH_MS, project, verifySelection, instant, dateLabel, dayOf, timeOf, inSession })

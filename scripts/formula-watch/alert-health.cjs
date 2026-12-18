'use strict'

const { SIZE, FRESH_MS, inSession } = require('./verify.cjs')
const minute = 60000
const kst = ms => new Date(ms + 9 * 3600000).toISOString()
const timestamp = value => typeof value === 'string' ? Date.parse(value) : NaN
const count = value => Number.isInteger(value) && value >= 0 && value <= SIZE
const live = status => status === 'READY' || status === 'PARTIAL'
const guard = new Map([
  ['RECOVER HUNG_API', 'API 응답 중단으로 자동 재시작 시도'],
  ['RECOVER HUNG_SCAN', '장중 검색 지연으로 자동 재시작 시도'],
  ['RECOVER HUNG_SCHEDULER', '감시 상태 갱신 중단으로 자동 재시작 시도'],
  ['RESTART_VERIFIED', 'API 재시작 확인 · 시세와 카드 복구는 별도 확인'],
  ['RESTART_UNCONFIRMED', 'API 재시작 미확인 · 미니PC 점검 필요'],
  ['RESUMED_EXISTING_WATCHDOG', '중단된 서비스 감시기 시작 요청'],
])

function scanReason(d) {
  const reasons = {
    TOKEN_UNAVAILABLE: 'KIS 인증', UNIVERSE: '421종목 목록', EVALUATOR: '수식 계산',
    RIEMANN: '리만가설 추가 검증', CHART: 'KIS 시세 조회', HISTORY: '수정일봉',
    NO_SESSION_BAR: '당일 봉', STALE: '시세 유효시간', RIEMANN_UNVERIFIED: '리만가설 최종 자료',
  }
  const key = Object.keys(reasons).find(k => d.failures?.[k] > 0)
  return key ? ' · ' + reasons[key] : ''
}

// The browser writes its own report. Never forward arbitrary fields, exception
// text, stock data or links from it, even when the report claims success.
function browserReason(report) {
  const last = Array.isArray(report.errors) && report.errors.at(-1)
  if (typeof last !== 'string') return ''
  if (last.startsWith('AUTH_HTTP_') || last === 'UNEXPECTED_SESSION') return ' · 점검 인증'
  if (last.startsWith('STRATEGY_HTTP_')) return ' · 전략 API 응답'
  if (last === 'PAGES_LOAD') return ' · 운영 화면 접속'
  if (last.startsWith('BROWSER_')) return ' · 브라우저 또는 네트워크'
  if (last.startsWith('CARD_')) return ' · 카드 표시 불일치'
  return ''
}

function health(previous = {}, { state, report, events = [], invalidResult }, now) {
  const next = { since: now, ...previous, open: { ...previous.open } }
  const lines = []
  const clock = kst(now)
  const date = clock.slice(0, 10)
  const time = clock.slice(11, 19)
  const problem = (key, detail) => {
    if (next.open[key]) return
    next.open[key] = now
    lines.push('⚠️ ' + detail)
  }
  const restored = (key, proof, detail) => {
    if (!(proof > next.open[key] && proof <= now)) return
    delete next.open[key]
    lines.push('✅ 복구 확인 · ' + detail)
  }
  // Successful in-cycle retries are informative, not a persistent outage.
  const retried = (key, proof, detail) => {
    if (!(proof > (next[key] ?? 0) + 30 * minute && proof <= now && now - proof < 6 * minute)) return
    next[key] = proof
    lines.push('↻ 일시 오류 복구 · ' + detail)
  }
  const done = () => ({
    next,
    messages: lines.length ? [`BitMan 수식 감시 · ${date} ${time} KST\n${lines.join('\n')}`] : [],
  })

  // A first read can contain a full day of guard history. Keep only the
  // newest entry of each allowed type, ordered by its actual event time.
  const actions = new Map()
  for (const event of events) {
    if (!guard.has(event?.action) || !Number.isFinite(event.at) || event.at <= (previous.guardAt ?? 0)
      || event.at > now || now - event.at > 24 * 60 * minute) continue
    next.guardAt = Math.max(event.at, next.guardAt ?? 0)
    actions.set(event.action, Math.max(event.at, actions.get(event.action) ?? 0))
  }
  for (const [action, at] of [...actions].sort((a, b) => a[1] - b[1])) {
    if (action === 'RESUMED_EXISTING_WATCHDOG') {
      if (at - (next.watchdogAt ?? 0) < 30 * minute) continue
      next.watchdogAt = at
    }
    lines.push('🛠 ' + kst(at).slice(5, 19).replace('T', ' ') + ' ' + guard.get(action))
  }

  // The supervisor publishes every ten seconds even outside the market. Allow
  // boot time for Java and a first handoff, then check liveness independently.
  const at = timestamp(state?.at)
  if (!(at <= now && now - at <= minute) || typeof state?.session !== 'boolean' || !state.expected) {
    delete next.cardMismatchSince
    next.missingSince ??= now
    if (now - next.missingSince >= minute) problem('heartbeat', '감시 오류 · 미니PC 상태 갱신 중단')
    return done()
  }
  delete next.missingSince
  restored('heartbeat', at, '미니PC 상태 갱신 재개')
  const { status, result: r, running } = state.expected
  const d = state.diagnostics ?? {}
  const started = timestamp(d.startedAt)
  const finished = timestamp(d.finishedAt)
  const today = Date.parse(date + 'T00:00:00+09:00')
  const session = state.session && inSession(now)
  const window = state.window === true || session
  const warming = started >= today + (8 * 60 + 35) * minute && started < today + (9 * 60 + 3) * minute
    && time < '09:05:00'
  const ready = time >= '09:10:00'
  let validLive = false

  if (window && status === 'UNAVAILABLE') {
    problem('scan', '감시 오류 · KIS 실전 UN 또는 수식 실행 환경 미확인')
  } else if ((session || warming) && started >= today && (d.phase === 'FAILED' || d.phase === 'NO_DATA')) {
    const cause = d.phase === 'NO_DATA' ? '유효 시세 없음' : warming ? '장전 준비 실패' : '검색 실패'
    problem('scan', '감시 오류 · ' + cause + scanReason(d))
  } else if (session && running && ['SCANNING', 'WARMING'].includes(d.phase) && now - started > 5 * minute) {
    problem('scan', d.phase === 'WARMING' ? '감시 오류 · 장전 준비가 5분을 넘어 장중 검색 지연' : '감시 오류 · 한 회차 검색이 5분 초과')
  } else if (session && live(status)) {
    const snapshot = timestamp(r?.snapshot_time)
    const oldest = timestamp(r?.oldest_observed_at)
    const valid = !invalidResult && d.phase !== 'IDLE' && r?.market === 'UN' && r.environment === 'real'
      && r.day === date.replaceAll('-', '') && oldest <= snapshot && snapshot <= now && now - oldest < FRESH_MS
      && [r.input_count, r.archive_missing, r.riemann?.checked, r.riemann?.missing].every(count)
    if (!valid) {
      problem('scan', '감시 오류 · 실시간 결과 또는 시세 유효시간 검증 실패')
    } else {
      validLive = true
      const full = status === 'READY' && r.input_count === 421 && r.archive_missing === 0
        && r.riemann.checked === 421 && r.riemann.missing === 0
      restored('scan', snapshot, full ? '두 전략 실시간 검색 재개' : '실시간 검색 재개 · 일부 종목 미확인')
      if (full) restored('coverage', snapshot, '두 전략 421종목 판정 완료')
      else if (ready || r.attempted === 421) {
        problem('coverage', `일부 자료 미확인 · 8신호 ${r.input_count}/421 (과거 자료 누락 ${r.archive_missing})`
          + ` · 리만가설 ${r.riemann.checked}/421 (최종 미확인 ${r.riemann.missing})` + scanReason(d))
      }
      if (count(d.retried) && d.retried > 0 && d.recovered === d.retried && d.phase === 'PUBLISHED') {
        retried('kisAt', finished, `KIS 조회 ${d.recovered}건 재시도 성공`)
      }
    }
  } else if (session && ready) {
    problem('scan', '감시 오류 · 유효한 장중 결과 대기 중')
  }
  if (state.recovery === true && next.open.scan && next.catchUp !== next.open.scan) {
    next.catchUp = next.open.scan
    lines.push('🛠 보충 조회 요청 · 결과 확인 대기')
  }

  if (!window) {
    delete next.cardMismatchSince
    return done()
  }
  const end = timestamp(report?.finished)
  const fresh = end >= today + 9 * 60 * minute && end <= now && now - end <= 6 * minute
  const pending = fresh && ['WAITING', 'UNAVAILABLE'].includes(report.outcome)
  // The browser can be one publication behind. Only count a disagreement
  // after a newer report confirms it, never by repeatedly reading one file.
  if (validLive && ready && pending) {
    if (!(next.cardMismatchSince >= today && next.cardMismatchSince <= now)) next.cardMismatchSince = now
  } else delete next.cardMismatchSince
  const checked = fresh && ['VERIFIED', 'PARTIAL'].includes(report.outcome)
    && ['eight-signal', 'riemann'].includes(report.polled?.mode)
    && [report.checks?.['eight-signal'], report.checks?.riemann, report.polled].every(x => live(x?.status))
  if (fresh && report.outcome === 'FAILED') {
    problem('card', '운영 앱 오류 · 전략 카드 점검 실패' + browserReason(report))
  } else if (pending && end - next.cardMismatchSince >= 3 * minute) {
    problem('card', '운영 앱 오류 · 장중 결과가 있으나 카드 확인이 3분 이상 대기 중')
  } else if (session && checked) {
    restored('card', end, '두 전략 카드 표시와 자동 갱신 확인')
    if (Array.isArray(report.errors) && report.errors.length) retried('browserAt', end, '카드 재점검 성공')
  } else if (session && ready && now - next.since > 3 * minute && !pending) {
    problem('card', '운영 앱 오류 · 최근 6분간 장중 카드 점검 기록 미확인')
  }
  return done()
}

module.exports = { health }

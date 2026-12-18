'use strict'

const { dayOf, dateLabel, inSession, FRESH_MS, SIZE } = require('./verify.cjs')
const reasons = new Set([
  'WARMUP_HISTORY', 'CHART', 'HISTORY', 'NO_SESSION_BAR', 'STALE', 'TECHNICAL_RECHECK',
  'TOKEN_UNAVAILABLE', 'EVALUATOR', 'UNIVERSE', 'RIEMANN', 'RIEMANN_BUDGET', 'RIEMANN_STALE',
  'RIEMANN_QUOTE', 'RIEMANN_TRADE', 'RIEMANN_PRICE_MISMATCH', 'RIEMANN_BPS', 'RIEMANN_RECHECK',
])
const incidents = ['heartbeat', 'scan', 'coverage', 'card']
const stats = () => ({ detected: 0, sent: 0, unknown: 0, missed: 0, pending: 0 })
const keyOf = hit => hit.strategy + '/' + hit.code
function reason(row, key) { row.causes[key] = (row.causes[key] ?? 0) + 1 }

function rowFor(book, day) {
  const q = book.quality ??= { days: [], picks: {} }
  if (q.days[0]?.day !== day) {
    for (const [key, pick] of Object.entries(q.picks)) {
      if (pick.status === 'pending') transition(q.days[0], q.picks, key, 'missed')
    }
    q.days.unshift({ day, scans: 0, partial: 0, failed: 0, cardChecks: 0, cardFailures: 0,
      incidents: 0, recoveries: 0, retries: 0, eight: stats(), riemann: stats(), causes: {} })
    q.days.length = Math.min(7, q.days.length)
    q.picks = {}
  }
  return q.days[0]
}

// Per trading day and strategy, detected = sent + unknown + missed + pending.
// Only the current day needs private per-symbol state. Re-qualification moves a
// missed hit back into pending without double-counting the original detection.
function transition(row, picks, key, status, expiry) {
  const group = key.startsWith('riemann/') ? row.riemann : row.eight
  const prior = picks[key]
  if (prior) group[prior.status]--
  else group.detected++
  group[status]++
  picks[key] = status === 'pending' ? { status, expiry } : { status }
}

function observe(book, input, hits, next, invalid, at) {
  const q = book.quality ??= { days: [], picks: {} }
  const date = dateLabel(dayOf(at))
  const today = () => rowFor(book, date)
  const { state, report } = input
  const frame = Date.parse(state?.at)
  const current = frame <= at && at - frame <= 60000 && dayOf(frame) === dayOf(at)
  const r = state?.expected?.result
  const d = state?.diagnostics
  const done = Date.parse(d?.finishedAt)
  const publication = Date.parse(r?.snapshot_time)
  const stamp = (value, last) => value <= at && value > (last ?? 0) && dayOf(value) === dayOf(at)

  // Distinct terminal cycles, never supervisor heartbeats or browser polls.
  if (current && stamp(done, q.finished) && ['PUBLISHED', 'NO_DATA', 'FAILED', 'WARMED'].includes(d.phase)) {
    q.finished = done
    const started = Date.parse(d.startedAt)
    const warm = !Number.isFinite(started) || !inSession(started)
    if (!warm && ['FAILED', 'NO_DATA'].includes(d.phase)) {
      today().scans++
      today().failed++
    }
    for (const code of reasons) if (d.failures?.[code] > 0) reason(today(), code)
  }
  const live = current && state.session && inSession(at) && ['READY', 'PARTIAL'].includes(state.expected?.status)
    && r?.market === 'UN' && r.environment === 'real' && r.day === dayOf(at)
    && at - Date.parse(r.oldest_observed_at) < FRESH_MS && publication <= at
  if (live && stamp(publication, q.snapshot)) {
    q.snapshot = publication
    today().scans++
    if (invalid) today().failed++
    else if (state.expected.status === 'PARTIAL' || r.riemann?.checked < SIZE || r.riemann?.missing) today().partial++
  }

  const end = typeof report?.finished === 'string' ? Date.parse(report.finished) : NaN
  if (stamp(end, q.cardAt) && inSession(end) && at - end <= FRESH_MS
      && ['FAILED', 'PARTIAL', 'VERIFIED'].includes(report.outcome)) {
    q.cardAt = end
    today().cardChecks++
    if (report.outcome === 'FAILED') today().cardFailures++
  }
  for (const key of incidents) {
    if (!book.health.open?.[key] && next.open[key]) {
      today().incidents++
      reason(today(), key.toUpperCase())
    } else if (book.health.open?.[key] && !next.open[key]) today().recoveries++
  }
  const keys = new Set(hits.map(keyOf))
  for (const [key, pick] of Object.entries(q.picks)) {
    if (pick.status === 'pending' && (at >= pick.expiry || (live && !invalid && !keys.has(key))
      || (current && state.expected?.status === 'CLOSED'))) {
      transition(q.days[0], q.picks, key, 'missed')
    }
  }
  for (const hit of hits) {
    const key = keyOf(hit)
    if (!book.seen.includes(key)) transition(today(), q.picks, key, 'pending', hit.expiresAt)
  }
}

function recordDelivery(book, result, now) {
  const { kind, keys } = book.inflight
  if (kind === 'check') return
  const q = book.quality ??= { days: [], picks: {} }
  const today = () => rowFor(book, dateLabel(dayOf(now)))
  for (const key of keys) {
    if (q.picks[key] && result.status !== 'retry') {
      transition(q.days[0], q.picks, key, result.status === 'expired' ? 'missed' : result.status)
    }
  }
  if (result.status === 'retry' || result.status === 'unknown') {
    if (!q.transport) {
      q.transport = now
      today().incidents++
      reason(today(), 'TRANSPORT')
    }
    if (kind === 'transport') q.noticeAttempted = true
    if (result.status === 'retry') today().retries++
  } else if (result.status === 'sent' && q.transport) {
    delete q.transport
    delete q.noticeAttempted
    today().recoveries++
  }
}

// This projection has no symbols, Telegram text, access grants or exception strings.
function summary(book) {
  const q = book.quality
  const open = incidents.filter(key => book.health.open?.[key])
  if (q?.transport) open.push('transport')
  const days = (q?.days ?? []).map(({ causes, ...day }) => {
    const counts = { ...causes, RETRY: day.retries, MISSED: day.eight.missed + day.riemann.missed,
      UNCONFIRMED: day.eight.unknown + day.riemann.unknown }
    const issues = Object.entries(counts).filter(([, n]) => n > 0).map(([code, count]) => ({ code, count }))
    return { ...day, issues: issues.sort((a, b) => b.count - a.count || a.code.localeCompare(b.code)) }
  })
  return { updatedAt: book.checkedAt, open, days }
}

module.exports = { observe, recordDelivery, summary, keyOf }

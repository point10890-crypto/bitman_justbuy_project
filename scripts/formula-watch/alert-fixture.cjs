'use strict'

// Synthetic unit-test input only. No Telegram transport.
const { signals } = require('./alert-signals.cjs')

const now = Date.parse('2026-12-21T09:07:00+09:00')
const iso = ms => new Date(ms).toISOString()

function fixture(at = now) {
  const row = { name: '테스트E&A', code: '00001A', observed_at: iso(at - 45000) }
  const stats = { n: 20, wins: 11, rate: 55, avg: 3 }
  const eight = { ...row, selected: true, archive: { all: { ...stats, avg: 3.75 } },
    recent: { all: stats, spaced: { n: 1, wins: 1, rate: 100, avg: 4.2 } } }
  const conditions = Object.fromEntries([...'ABCDEFGHIJKLMNOPQRST'].map(k => [k, k !== 'M' && k !== 'R']))
  const riemann = { ...row, passed: true, trade_time: iso(at - 46000), conditions, close: 12500, strength: 141.6,
    pbr: 1.257, fiscal_period: '202512', credit_ratio: 7.2, market_cap: 500000000000 }
  const result = { market: 'UN', environment: 'real', day: '20261221', snapshot_time: iso(at - 20000),
    oldest_observed_at: iso(at - 100000), through: '20261218', archive_through: '20260807',
    attempted: 421, input_count: 421, archive_missing: 0,
    counts: { original: 5, recent: 4, common: 3, selected: 2 },
    rows: [eight, { ...eight, name: '테스트2', code: '000002' }],
    riemann: { checked: 421, technical: 3, missing: 0, rows: [riemann] } }
  const state = { at: iso(at - 5000), session: true, expected: { status: 'READY', universe: 421, result } }
  return { state, result, eight, riemann, run: (t = at) => signals(state, t) }
}

module.exports = { now, iso, fixture }

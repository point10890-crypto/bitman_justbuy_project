'use strict'

const { SIZE, FRESH_MS, project, verifySelection, instant, dateLabel, dayOf, timeOf, inSession } = require('./verify.cjs')

function performance(label, stats) {
  return `${label} ${stats.wins}승/${stats.n}건 · ${stats.rate.toFixed(1)}% / +${stats.avg.toFixed(2)}%`
}

function eightEvidence(row) {
  return [
    `${row.name} (${row.code}) · ${timeOf(instant(row.observed_at))} 조회`,
    'EMA8 2봉 연속 상승 · 양봉 · 저가/EMA8 99~103%',
    '현재가 > EMA8 > 세력선',
    '과거 20봉 성과 · 승률 / 평균 순수익률',
    performance('최근', row.recent.all),
    performance('기존', row.archive.all),
    performance('최근 비중복', row.recent.spaced),
  ].join('\n')
}

function riemannEvidence(row) {
  const c = row.conditions
  const high = c.L ? '2봉 종가 신고가' : '최근 7봉 내 저가 기준 5봉 신고가'
  const rising = c.Q ? '기준선 상승' : '선행스팬2 상승'
  const cap = Math.floor(row.market_cap / 1e8).toLocaleString('ko-KR')
  return [
    `${row.name} (${row.code}) · ${timeOf(instant(row.trade_time))} 체결`,
    `${row.close.toLocaleString('ko-KR')}원 · 체결강도 ${row.strength}% · 시총 ${cap}억원`,
    'MACD(1,21,9) 신호선 상향돌파 · 양봉 · 전일 대비 1% 이상 상승',
    `${high} · 일목 전환선 상승반전 · ${rising}`,
    `결산 PBR ${row.pbr.toFixed(2)}배 · 신용잔고율 ${row.credit_ratio}%`,
  ].join('\n')
}

// Only the private JVM handoff can supply symbols and prices. The browser report
// is independent, slower, and not an input to stock notifications.
function signals(state, nowMs, onInvalid) {
  const expected = state?.expected
  if (state?.session !== true || !inSession(nowMs) || !['READY', 'PARTIAL'].includes(expected?.status)) return []
  const at = instant(state.at)
  if (at > nowMs || nowMs - at > 60000 || !inSession(at)) return []
  if (expected.universe !== SIZE) throw new Error('UNIVERSE_MISMATCH')
  const result = expected.result
  if (!result || typeof result !== 'object') throw new Error('MISSING_RESULT')
  const { market, environment, day } = result
  if (environment !== 'real' || market !== 'UN' || day !== dayOf(nowMs)) return []
  const expiresAt = Math.min(instant(result.oldest_observed_at) + FRESH_MS, Date.parse(dateLabel(day) + 'T15:30:00+09:00'))
  if (nowMs >= expiresAt) return []

  function forStrategy(strategy) {
    const eight = strategy === 'eight-signal'
    const data = project(result, eight)
    const { state: status, checked, missing, snapshot } = verifySelection(data, eight, nowMs)
    // The combined status follows the 8-signal counts. Riemann has its own coverage.
    if (eight && expected.status !== status) throw new Error('STATE_MISMATCH')
    const title = eight ? '8신호' : '리만가설 우량주'
    const partial = status === 'PARTIAL' ? ' · 일부 판정(잠정)' : ''
    const gap = missing ? ` · ${eight ? '기존 성과' : '최종 검증'} 미확인 ${missing}종목` : ''
    const header = [
      `[BitMan] ${title} 장중 검출${partial}`,
      `${dateLabel(day)} ${timeOf(snapshot)} KST · KIS UN 실전`,
      `${checked}/${SIZE}종목 판정${gap}`,
    ].join('\n')
    return data.rows.map(row => {
      if (!/^[\p{L}\p{N} .&()\-]{1,64}$/u.test(row.name)) throw new Error('INVALID_STOCK_NAME')
      return { strategy, code: row.code, day, expiresAt, header, body: eight ? eightEvidence(row) : riemannEvidence(row) }
    })
  }
  return ['eight-signal', 'riemann'].flatMap(strategy => {
    try {
      return forStrategy(strategy)
    } catch (error) {
      if (!onInvalid) throw error
      onInvalid(strategy)
      return []
    }
  })
}

module.exports = { signals }

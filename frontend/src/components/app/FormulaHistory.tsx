import { useEffect, useState } from 'react'
import { API_BASE } from '../../api/config'
import { failWithApiError } from '../../api/subscriptionGate'
import { getStoredToken } from '../../contexts/AuthContext'
import { formatKstDateKey, isConditionDateOnly } from '../../lib/conditionPresentation'
import type { LiveFormula } from '../../lib/formulaLink'
import './FormulaHistory.css'

type Detection = {
  code: string; name: string; firstAt: string; lastAt: string; observedAt: string
  firstPrice: number; hits: number; evidence: string
  price: number | null; priceAt: string | null; priceDay: string | null
  priceKind: 'LIVE' | 'DAILY' | null; returnPct: number | null
}
type History = {
  strategy: LiveFormula; today: string; previousTradingDay: string; date: string
  marketDay: boolean; status: 'RECORDED' | 'PARTIAL' | 'CLOSED' | 'NO_RECORD' | 'UNAVAILABLE'
  days: string[]; scans: number; lastScanAt: string | null; rows: Detection[]
}
type Props = { strategy: LiveFormula; visible: boolean; refreshRequest: number }

const kst = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Seoul', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit',
})
function clock(value: string) {
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? kst.format(timestamp) : '미확인'
}

function DetectionRow({ row }: { row: Detection }) {
  const price = row.price != null && row.price > 0 && row.priceDay && row.priceKind ? row.price : null
  const change = price != null ? row.returnPct : null
  const quote = row.priceKind === 'DAILY' ? '종가' : '장중'
  return <details data-history-code={row.code}>
    <summary>
      <div className="fh-line">
        <strong>{row.name} <bdi>{row.code}</bdi></strong>
        <b className={change != null && change > 0 ? 'fh-up' : change != null && change < 0 ? 'fh-down' : ''}>
          {change == null ? '시세 대기' : `${change > 0 ? '+' : ''}${change.toFixed(2)}%`}
        </b>
      </div>
      <div className="fh-line">
        <div>최초 {clock(row.firstAt)} · {row.hits}회 검출</div>
        <div className="fh-price">{row.firstPrice.toLocaleString('ko-KR')}원{price != null && ` → ${price.toLocaleString('ko-KR')}원`}</div>
      </div>
      <div className="fh-line">
        <div>{price != null
          ? `${row.priceDay} ${quote}${row.priceKind === 'LIVE' && row.priceAt ? ' ' + clock(row.priceAt) : ''} 기준`
          : '검출 후 시세 확인 전'}</div>
        <div className="fh-reason">검출 근거</div>
      </div>
    </summary>
    <div className="fh-evidence">
      <div>최초 시세 {clock(row.observedAt)} · 마지막 검출 {clock(row.lastAt)}</div>
      {row.evidence || '저장된 검출 근거가 없습니다.'}
    </div>
  </details>
}

export function FormulaHistory({ strategy, visible, refreshRequest }: Props) {
  // An empty query lets the server choose the most recent trading day, including on holidays.
  const [query, setQuery] = useState('')
  const [retry, setRetry] = useState(0)
  const [history, setHistory] = useState<History | null>(null)
  const [pending, setPending] = useState(true)
  const [failed, setFailed] = useState(false)

  function select(next: string) {
    setPending(true)
    setFailed(false)
    setQuery(next)
    if (next === query) setRetry(value => value + 1)
  }

  useEffect(() => {
    if (!visible && (typeof IntersectionObserver !== 'undefined' || !query && !retry)) return
    let current: AbortController | undefined
    async function read() {
      if (current || document.hidden) return
      const controller = new AbortController()
      current = controller
      try {
        const token = getStoredToken()
        const suffix = query ? '?date=' + encodeURIComponent(query) : ''
        const response = await fetch(`${API_BASE}/api/analysis/formula-agent/${strategy}/history${suffix}`, {
          cache: 'no-store',
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
        })
        if (!response.ok) await failWithApiError(response)
        const next: History = await response.json()
        if (controller.signal.aborted) return
        const expected = query === 'today' ? next.today : query === 'previous' ? next.previousTradingDay : query
        if (next.strategy !== strategy || !isConditionDateOnly(next.date) || (expected && next.date !== expected)
          || !Array.isArray(next.rows) || !Array.isArray(next.days)) throw Error('Invalid formula history')
        setHistory(next)
        setFailed(false)
      } catch {
        if (!controller.signal.aborted) {
          setHistory(null)
          setFailed(true)
        }
      } finally {
        if (!controller.signal.aborted) setPending(false)
        current = undefined
      }
    }
    void read()
    const timer = window.setInterval(read, 30_000)
    document.addEventListener('visibilitychange', read)
    return () => {
      current?.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', read)
    }
  }, [visible, strategy, refreshRequest, query, retry])

  const shown = pending ? null : history
  const state = pending ? 'LOADING' : failed ? 'ERROR' : shown?.status
  const today = history?.today ?? formatKstDateKey(new Date())
  const selected = shown?.date ?? (query === 'today' ? today : query === 'previous' ? history?.previousTradingDay : query)
  const recorded = shown && (shown.status === 'RECORDED' || shown.status === 'PARTIAL')
  const showCount = recorded && (shown.rows.length > 0 || shown.status === 'RECORDED')
  return <section className="formula-history" aria-label="검출 이력" aria-busy={pending}
    data-strategy={strategy} data-date={selected ?? ''} data-state={state}>
    <div className="fh-line fh-heading">
      <h3>{strategy === 'riemann' ? '리만가설' : '8신호'} 검출 이력</h3>
      {showCount && <strong aria-live="polite">누적 {shown.rows.length}종목</strong>}
    </div>
    <div className="fh-filters" role="group" aria-label="검출일 선택">
      <button type="button" aria-current={selected === today} onClick={() => select('today')}>오늘 누적</button>
      <button type="button" aria-current={!!selected && selected === history?.previousTradingDay}
        onClick={() => select('previous')}>이전 거래일</button>
      <input type="date" aria-label="조회 날짜" value={selected ?? ''} max={today}
        onChange={event => {
          const input = event.currentTarget
          if (input.value && input.validity.valid) select(input.value)
        }} />
    </div>
    {!!history?.days.length && <div className="fh-days" role="group" aria-label="최근 저장일">
      최근 저장일
      {history.days.slice(0, 4).map(day => <button key={day} type="button" aria-label={day}
        aria-current={day === selected} onClick={() => select(day)}>{day.slice(5).replace('-', '.')}</button>)}
    </div>}
    {pending && <div className="fh-note">검출 이력 확인 중…</div>}
    {(failed || state === 'UNAVAILABLE') && <div className="fh-line fh-note fh-warn" role="alert">
      검출 이력을 불러오지 못했습니다.
      <button type="button" onClick={() => select(query)}>다시 조회</button>
    </div>}
    {state === 'CLOSED' && <div className="fh-note">휴장일입니다. 이전 거래일을 선택해 검출 이력을 확인하세요.</div>}
    {state === 'NO_RECORD' && <div className="fh-note">이날 저장된 감시 기록이 없습니다. 저장 시작 전 결과와 재현 결과는 포함하지 않습니다.</div>}
    {recorded && <>
      <div className="fh-note">{shown.date} · 감시 {shown.scans}회{shown.lastScanAt && ` · 마지막 ${clock(shown.lastScanAt)} KST`}</div>
      {state === 'PARTIAL' && <div className="fh-note fh-warn">일부 기록만 확인돼 누락된 종목이 있을 수 있습니다.</div>}
      {shown.rows.length > 0 ? <>
        <div className="fh-note">수익률은 최초 검출가 대비 최근 저장된 UN 시세의 등락률입니다. 배당·주식분할은 보정하지 않고 세금·수수료는 제외합니다.</div>
        {shown.rows.map(row => <DetectionRow key={shown.date + row.code} row={row} />)}
      </> : state === 'RECORDED' && <div className="fh-note">저장된 감시 회차에서 검출된 종목이 없습니다.</div>}
    </>}
  </section>
}

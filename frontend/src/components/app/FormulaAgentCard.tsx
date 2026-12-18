import { useEffect, useRef, useState } from 'react'
import { API_BASE } from '../../api/config'
import { failWithApiError } from '../../api/subscriptionGate'
import { getStoredToken } from '../../contexts/AuthContext'
import { formatConditionAsOf } from '../../lib/conditionPresentation'

type Stats = { n: number; wins: number; rate: number; avg: number }
type Screening = {
  day: string
  through: string
  archive_through: string
  snapshot_time: string | null
  environment: 'paper' | 'real'
  input_count: number
  archive_missing?: number
  counts: { original: number; recent: number; common: number; selected: number }
  rows: { code: string; name: string; selected: boolean; observed_at?: string; recent: { all: Stats; spaced: Stats }; archive: { all: Stats } }[]
  riemann?: {
    checked: number; technical: number; missing: number
    rows: { code: string; name: string; close: number; strength: number; pbr: number; fiscal_period: string
      market_cap: number; credit_ratio: number; trade_time: string; conditions: Record<string, boolean> }[]
  }
}

type LiveStatus = {
  status: 'WAITING' | 'UNAVAILABLE' | 'CLOSED' | 'READY' | 'PARTIAL'
  universe: number
  running: boolean
  result: Screening | null
}

const liveLabels: Record<LiveStatus['status'], string> = {
  WAITING: '장중 시세·수정일봉 확인 대기',
  UNAVAILABLE: 'KIS UN 감시 환경 미확인',
  CLOSED: '정규장 감시 종료 · 09:05–15:30 KST',
  READY: '장중 UN 감시 결과',
  PARTIAL: '장중 UN 일부 종목 확인',
}

const date = (value: string) => value.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3')
const stats = (value: Stats) => `${value.wins}/${value.n} · 승률 ${value.rate.toFixed(1)}% · 평균 ${value.avg.toFixed(2)}%`

export function FormulaAgentCard({ locked, onSubscribe }: { locked: boolean; onSubscribe: () => void }) {
  const [result, setResult] = useState<Screening | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [mode, setMode] = useState<'live' | 'replay' | 'riemann'>('live')
  const [live, setLive] = useState<LiveStatus | null>(null)
  const [liveError, setLiveError] = useState(false)
  const card = useRef<HTMLElement>(null)
  const [visible, setVisible] = useState(false)
  const [manual, setManual] = useState(false)

  useEffect(() => {
    if (locked || !card.current || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting))
    observer.observe(card.current)
    return () => observer.disconnect()
  }, [locked])

  useEffect(() => {
    if (locked || mode === 'replay' || (!visible && !manual)) return
    let active = true
    let current: AbortController | undefined
    async function refresh() {
      if (current || document.hidden) return
      const controller = new AbortController()
      current = controller
      try {
        const token = getStoredToken()
        const response = await fetch(`${API_BASE}/api/analysis/formula-agent/live`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
          cache: 'no-store',
        })
        if (!response.ok) await failWithApiError(response)
        const next = await response.json() as LiveStatus
        if (active) {
          setLive(next)
          setLiveError(false)
        }
      } catch {
        if (active) setLiveError(true)
      } finally {
        current = undefined
      }
    }
    void refresh()
    const timer = window.setInterval(refresh, 30_000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      active = false
      current?.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [locked, mode, visible, manual])

  async function search() {
    if (locked) {
      onSubscribe()
      return
    }
    setBusy(true)
    setError('')
    try {
      const token = getStoredToken()
      const response = await fetch(`${API_BASE}/api/analysis/formula-agent`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        cache: 'no-store',
        signal: AbortSignal.timeout(55_000),
      })
      if (!response.ok) await failWithApiError(response)
      setResult(await response.json() as Screening)
    } catch (failure) {
      setError(failure instanceof Error && failure.name !== 'TimeoutError'
        ? failure.message : '수식 검색 응답을 받지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  const shown = mode === 'replay' ? result : mode === 'live' && !liveError ? live?.result : null
  const riemann = mode === 'riemann' && !liveError ? live?.result?.riemann : null

  return (
    <section ref={card} id="formula-agent" className="search-rank-card formula-agent-card" aria-labelledby="formula-agent-title" aria-busy={busy}>
      <h2 id="formula-agent-title">수식 에이전트 검색</h2>
      <p>UN 통합 · 원형 8신호 · 20거래일 성과 검증</p>
      {locked ? <button className="section-endpoint-button" type="button" onClick={onSubscribe}>구독 안내</button> : <>
        <div className="formula-mode" role="group" aria-label="수식 검색 모드">
          <button type="button" aria-pressed={mode === 'live'} onClick={() => { setMode('live'); setManual(true) }}>장중 감시</button>
          <button type="button" aria-pressed={mode === 'riemann'} onClick={() => { setMode('riemann'); setManual(true) }}>리만가설 우량주</button>
          <button type="button" aria-pressed={mode === 'replay'} onClick={() => setMode('replay')}>저장 자료</button>
        </div>
        {mode !== 'replay' && <p role="status">{liveError ? '감시 상태를 불러오지 못했습니다.' : live
          ? `${liveLabels[live.status]} · ${live.universe}종목 범위${live.running ? ' · 조회 중' : ''}`
          : '감시 상태 확인 중'}</p>}
        {mode === 'replay' && <>
          <button className="section-endpoint-button" type="button" disabled={busy} onClick={search}>
            {busy ? '저장 자료 검증 중…' : '수식 에이전트 검색 실행'}
          </button>
          {error && <p role="alert">{error}{result ? ' 아래에는 직전 검색 결과를 표시합니다.' : ''}</p>}
        </>}
      </>}
      {mode === 'riemann' && !locked && <details>
        <summary>리만가설 신호 우량주 · 조건식</summary>
        <p>시가총액 5,000억원 이상 · 당일 MACD 상향돌파 · 체결강도 100~1,000% · 최근 결산 BPS 기준 PBR −10~10배 · 신용잔고율 0~10%</p>
        <p>종가 2봉 신고가 또는 최근 7봉 중 저가 5봉 신고가 · 전환선 하락 후 상승 반전과 기준선 또는 선행스팬 2 상승</p>
      </details>}
      {riemann && !locked && <>
        <p role="status">기술 판정 {riemann.checked}종목 · 기술 통과 {riemann.technical}종목 · 자료 미확인 {riemann.missing}종목 · 최종 {riemann.rows.length}종목</p>
        {riemann.rows.length === 0 && <p>검증한 범위에서 최종 후보가 없습니다.</p>}
        {riemann.rows.map(row => <details key={row.code}>
          <summary><strong>{row.name}</strong> <small>{row.code}</small><span>{row.close.toLocaleString('ko-KR')}원 · 체결강도 {row.strength}%</span></summary>
          <p>시가총액 {(row.market_cap / 100_000_000).toLocaleString('ko-KR', { maximumFractionDigits: 1 })}억원 · PBR {row.pbr.toFixed(2)}배 ({row.fiscal_period} 결산) · 신용잔고율 {row.credit_ratio}%</p>
          <p>체결 {formatConditionAsOf(row.trade_time)}</p>
          <p>{Object.entries(row.conditions).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key} ${value ? '충족' : '미충족'}`).join(' · ')}</p>
        </details>)}
      </>}
      {shown && !locked && <>
        <p>{date(shown.day)} · {mode === 'replay' ? '저장 시세' : 'KIS UN 조회'} · 확인 {shown.input_count}종목</p>
        <p>{formatConditionAsOf(shown.snapshot_time ?? undefined) || '기준 시각 미확인'} · 최근 성과 {date(shown.through)}까지</p>
        <dl className="formula-counts">{([
          ['원형', shown.counts.original], ['최근', shown.counts.recent],
          ['공통', shown.counts.common], ['최종', shown.counts.selected],
        ] as const).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        {!!shown.archive_missing && <p>기존 성과 자료 미확인 {shown.archive_missing}종목</p>}
        {shown.counts.selected === 0 && <p>{mode === 'live' && live?.status === 'PARTIAL'
          ? '현재 검증한 범위에서 최종 후보가 없습니다.' : '선별 조건을 충족한 종목이 없습니다.'}</p>}
        {shown.rows.filter(row => row.selected).map(row => (
          <details key={row.code}>
            <summary><strong>{row.name}</strong> <small>{row.code}</small><span>{stats(row.recent.all)}</span></summary>
            {row.observed_at && <p>KIS 조회 {formatConditionAsOf(row.observed_at)}</p>}
            <p>기존 표본 ({date(shown.archive_through)}까지) {stats(row.archive.all)}</p>
            <p>최근 20봉 비중복 {stats(row.recent.spaced)}</p>
          </details>
        ))}
      </>}
    </section>
  )
}

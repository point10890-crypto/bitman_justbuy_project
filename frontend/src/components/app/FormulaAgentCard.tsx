import { useState } from 'react'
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
  counts: { original: number; recent: number; common: number; selected: number }
  rows: { code: string; name: string; selected: boolean; recent: { all: Stats; spaced: Stats }; archive: { all: Stats } }[]
}

const date = (value: string) => value.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3')
const stats = (value: Stats) => `${value.wins}/${value.n} · 승률 ${value.rate.toFixed(1)}% · 평균 ${value.avg.toFixed(2)}%`

export function FormulaAgentCard({ locked, onSubscribe }: { locked: boolean; onSubscribe: () => void }) {
  const [result, setResult] = useState<Screening | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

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

  return (
    <section id="formula-agent" className="search-rank-card formula-agent-card" aria-labelledby="formula-agent-title" aria-busy={busy}>
      <h2 id="formula-agent-title">수식 에이전트 검색</h2>
      <p>저장 UN 통합 수정일봉 · 원형 8신호 · 20거래일 성과 검증</p>
      <button className="section-endpoint-button" type="button" disabled={busy} onClick={search}>
        {busy ? '저장 자료 검증 중…' : locked ? '구독 안내' : '수식 에이전트 검색 실행'}
      </button>
      {error && <p role="alert">{error}{result && !locked ? ' 아래에는 직전 검색 결과를 표시합니다.' : ''}</p>}
      {result && !locked && <>
        <p role="status">{date(result.day)} 저장 시세 · {result.environment === 'paper' ? '모의' : '실전'} 서버 · {result.input_count}종목</p>
        <p>{formatConditionAsOf(result.snapshot_time ?? undefined) || '저장 시각 미확인'} · 최근 성과 {date(result.through)}까지 · 기존 성과 {date(result.archive_through)}까지</p>
        <p>원형 {result.counts.original} → 최근 {result.counts.recent} → 공통 {result.counts.common} → 최종 {result.counts.selected}</p>
        {result.counts.selected === 0 && <p>선별 조건을 충족한 종목이 없습니다.</p>}
        {result.rows.filter(row => row.selected).map(row => (
          <details key={row.code}>
            <summary><strong>{row.name}</strong> ({row.code}) · {stats(row.recent.all)}</summary>
            <p>기존 표본 {stats(row.archive.all)}</p>
            <p>최근 20봉 비중복 {stats(row.recent.spaced)}</p>
          </details>
        ))}
      </>}
    </section>
  )
}

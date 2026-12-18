import { Fragment, useEffect, useEffectEvent, useRef, useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { linkedFormula } from '../lib/formulaLink'
import { useAnalysis, type AnalysisResult } from '../hooks/useAnalysis'
import { getStoredToken, useAuth } from '../contexts/AuthContext'
import { useMainConditions } from '../hooks/useMainConditions'
import type { ConditionSectionResponse, ConditionSignal } from '../api/conditionApi'
import { confirmedPullback, snapshotTime, useHomeSectionRefresh, validPullback } from './useHomeSectionRefresh'
import { memberTierOf, todayKst } from '../lib/memberTier'
import { formatWon, getSubscriptionPlan, subscribePath } from '../lib/subscriptionPlans'
import { guides } from '../discovery/site'
import { DetectionEvidence } from '../components/app/DetectionEvidence'
import { AgentMascot } from '../components/app/AgentMascot'
import { KeywordSearchPanel } from '../components/app/KeywordSearchPanel'
import { FormulaAgentCard } from '../components/app/FormulaAgentCard'
import { useSearchUpgrade } from '../hooks/useSearchUpgrade'
import { ApiError } from '../api/subscriptionGate'
import { searchKeywordStocks, type KeywordSearchResponse } from '../api/keywordSearchApi'
import { formatConditionAsOf, formatKstDateKey, isConditionDateOnly, latestAnalysisPresentation } from '../lib/conditionPresentation'
import './HomePage.css'

type Section = {
  id: string
  icon: 'target' | 'swing' | 'pullback' | 'leader' | 'theme' | 'alert' | 'close'
  title: string
  mode?: string
  query?: string
  scheduleLabel?: string
  columns: string[]
  rows: Array<{ name: string; a: string; b: string; c: string; code?: string; summary?: string; captureTime?: string; signal?: ConditionSignal }>
}

const CANDIDATE_LIMIT = 3

const sections: Section[] = [
  {
    id: 'short-term',
    icon: 'target',
    title: '단타',
    mode: 'BREAKOUT',
    query: '오늘 장중 단타 돌파 후보 분석',
    columns: ['종목명', '포착가', '현재가', '당일 등락률'],
    rows: [],
  },
  {
    id: 'swing',
    icon: 'swing',
    title: '스윙',
    mode: 'REVERSAL_EDGE',
    query: '스윙 눌림목과 반전 후보 분석',
    columns: ['종목명', '포착가', '목표가', '손절가'],
    rows: [],
  },
  {
    id: 'pullback',
    icon: 'pullback',
    title: '눌림목 반등',
    mode: 'PULLBACK_REBOUND',
    columns: ['종목명', '반등 종가', '눌림률', '반등률'],
    rows: [],
  },
  {
    id: 'leaders',
    icon: 'leader',
    title: '주도주',
    mode: 'FLOW_LEADER',
    query: '기관 외국인 수급 주도 종목 분석',
    columns: ['종목명', '포착가', '현재가', '포착 후 등락률'],
    rows: [],
  },
  {
    id: 'themes',
    icon: 'theme',
    title: '테마주',
    mode: 'CATALYST_BURST',
    query: '오늘 시장 이슈와 테마 대장주 분석',
    columns: ['종목명', '포착가', '현재가', '목표 상승 여력'],
    rows: [],
  },
  {
    id: 'closing-bet',
    icon: 'close',
    title: '종가매매',
    mode: 'JONGGA_V2',
    query: '오늘 종가매매 후보 분석',
    columns: ['종목명', '진입가', '목표가', '손절가'],
    rows: [],
  },
  {
    id: 'alerts',
    icon: 'alert',
    title: '종목 알림이',
    columns: ['관심종목', '조건', '현재가', '채널'],
    rows: [],
  },
]

const keywordExamples = [
  '외국인 기관 쌍끌이 매수 종목',
  '급등 후 눌림목 반등 종목',
  '최근 52주 신고가 종목',
  '20일선 돌파, 거래량 1.5배 이상 5개',
  '60일선 위, 거래량 2배 이하 10개',
  '20일선 위, 외국인 순매수 5개',
  '코스피 거래대금 100억원 이상',
]

function CategoryIcon({ type }: { type: Section['icon'] }) {
  if (type === 'pullback') return (
    <span className="category-icon category-icon-pullback" aria-hidden="true">
      <svg width="28" height="28" viewBox="0 0 28 28" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 21 10 8l6 10L25 6m-7 0h7v7" />
      </svg>
    </span>
  )
  return <span className={`category-icon category-icon-${type}`} aria-hidden="true" />
}

function pullbackPresentation(section?: ConditionSectionResponse, previousQuery = false) {
  if (previousQuery && section?.signals.length) {
    return { state: '이전 결과', label: '이전 조회 · KIS 완료 일봉', message: '오늘의 기준일을 확인하지 못했습니다. 이전 조회 결과를 표시합니다.' }
  }
  switch (section?.sourceStatus) {
    case 'PULLBACK_DAILY':
      return { state: '일봉 확인', label: 'KIS 완료 일봉', message: '' }
    case 'PULLBACK_PARTIAL':
      return { state: '일부 확인', label: 'KIS 일봉 일부 확인', message: section.signals.length
        ? '조회 범위가 제한되어 확인된 후보만 표시합니다.'
        : '조회 범위가 제한되어 있습니다. 확인한 후보 중에는 조건을 충족한 종목이 없습니다.' }
    case 'PULLBACK_UNVERIFIED':
      return { state: '미확인', label: '양봉 미확인', message: '반등일의 시가와 종가를 확인할 수 없어 후보를 숨겼습니다. 최신 후보를 다시 불러오세요.' }
    case 'PULLBACK_EMPTY':
      return { state: '0건', label: 'KIS 완료 일봉 · 후보 0건', message: '확인한 후보군에서 눌림과 반등 조건을 모두 충족한 종목이 없습니다.' }
    case 'PULLBACK_WAITING':
      return { state: '준비 중', label: '완료 일봉 준비 중', message: '후보군의 일봉을 확인하고 있습니다. 잠시 후 다시 확인해 주세요.' }
    case undefined:
      return { state: '준비 중', label: '데이터 준비 중', message: '완료 일봉 기준 결과가 준비되면 후보가 표시됩니다.' }
    default:
      return { state: '미확인', label: '일봉 미확인', message: '일봉 자료를 확인하지 못했습니다. 잠시 후 다시 불러오세요.' }
  }
}

function pullbackRate(signal: ConditionSignal, id: 'technical.1' | 'technical.2') {
  const check = signal.conditionChecks?.find(item => item.id === id)
  return check?.status === 'PASS' && check.observedValue ? check.observedValue : '-'
}

function cardState(section: ConditionSectionResponse | undefined, checked: boolean) {
  if (!section) return '준비 중'
  const { asOf, sourceStatus: source, latestAnalysis: latest, signals } = section
  if (checked && latest?.outcome === 'FAILED') return '분석 실패'
  if ((checked && latest && (latest.outcome === 'PARTIAL' || latest.agentsSucceeded < latest.agentsUsed))
    || source === 'CLOSING_PRECLOSE_PARTIAL') return '일부 확인'
  if (source === 'DATA_UNAVAILABLE' || source === 'CLOSING_PRECLOSE_UNAVAILABLE') return '미확인'
  if (source === PRECLOSE_DELAYED_STATUS) return '지연'
  if (source === PRECLOSE_WAITING_STATUS || source === 'REALTIME_WAITING') return '대기'
  if (source === PRECLOSE_REPLAY_STATUS) return '재검증'
  if (!signals?.length) {
    if ((checked && latest?.outcome === 'EMPTY') || source?.endsWith('_EMPTY') || isEngineSection(section)) return '0건'
    return '준비 중'
  }
  if (source === PRECLOSE_RETAINED_STATUS || source === 'STALE_CACHE' || source === 'ENGINE_LAST_SCAN') return '이전 결과'
  const date = snapshotTime(asOf)
  if (!Number.isFinite(date) || date > Date.now() + 60_000) return '시각 미확인'
  if (formatKstDateKey(new Date(date)) !== formatKstDateKey(new Date(Date.now()))) return '이전 결과'
  if (source === 'PRECOMPUTED' || source === 'SERVICE_FALLBACK') return '저장 결과'
  return '오늘 관측'
}

function rowsFromCondition(section: ConditionSectionResponse | undefined, fallbackRows: Section['rows'], preclose: boolean) {
  // API 응답이 없을 때 예시 데이터를 보여주면 PRO 회원이 장애 중에 가짜 수치를
  // 실제 포착으로 오인한다. 빈 목록을 돌려 '데이터 준비 중' 상태를 노출한다.
  void fallbackRows
  if (!section) return []
  if (!section.signals?.length) return []
  const pullback = section.slug === 'pullback'
  const engine = isEngineSection(section)
  const riskPrices = !engine && !preclose && usesRiskPriceColumns(section)
  return section.signals.slice(0, CANDIDATE_LIMIT).map(signal => ({
    name: signal.stockName,
    signal,
    relaxed: section.slug === 'closing-bet' && signal.status === '마감 전 완화 후보',
    watch: section.slug === 'closing-bet' && signal.status === '마감 전 관찰 후보',
    ranking: section.slug === 'closing-bet' && signal.status === '마감 전 순위 후보',
    code: signal.stockCode,
    a: signal.capturePrice || (preclose || pullback ? '-' : signal.currentPrice || '-'),
    b: pullback ? pullbackRate(signal, 'technical.1') : (riskPrices ? signal.highPrice : signal.currentPrice) || '-',
    c: pullback ? pullbackRate(signal, 'technical.2') : engine || preclose ? signal.maxReturnPct || '-'
      : riskPrices ? signal.stopLoss || '-' : signal.maxReturnPct && signal.maxReturnPct !== '-' ? signal.maxReturnPct : signal.status,
    summary: signal.summary,
    captureTime: pullback ? '' : formatKstTime(signal.capturedAt),
  }))
}

function usesRiskPriceColumns(section: ConditionSectionResponse) {
  return section.mode === 'REVERSAL_EDGE' || section.mode === 'JONGGA_V2' || section.slug === 'swing' || section.slug === 'closing-bet'
}

// 정석 검출기(조건검색 엔진) 섹션. 설계: docs/SECTION_DETECTION_DESIGN_2026_10_14.md
const isEngineSection = (section: ConditionSectionResponse | undefined) => !!section?.sourceStatus?.startsWith('ENGINE_')

// 조건검색기 카드: 종목명(포착 시각) | 포착가 | 현재가 | 포착 후
const ENGINE_COLUMNS = ['종목명', '포착가', '현재가', '포착 후']
const PRECLOSE_COLUMNS = ['종목명', '포착가', '현재가', '당일 등락률']
const PRECLOSE_OBSERVATION_COLUMNS = ['종목명', '당시 관측가', '현재가', '당시 등락률']
const PRECLOSE_RETAINED_COLUMNS = ['종목명', '포착가', '당시 시세', '당시 등락률']
const PRECLOSE_WAITING_STATUS = 'CLOSING_PRECLOSE_WAITING'
const PRECLOSE_DELAYED_STATUS = 'CLOSING_PRECLOSE_DELAYED'
const PRECLOSE_RETAINED_STATUS = 'CLOSING_PRECLOSE_RETAINED'
const PRECLOSE_REPLAY_STATUS = 'CLOSING_PRECLOSE_REPLAY'
const PRECLOSE_REPLAY_ORIGINAL_STATUSES = new Set(['CLOSING_PRECLOSE_EMPTY', 'CLOSING_PRECLOSE_LAST_EMPTY', 'CLOSING_PRECLOSE_PARTIAL'])
const PRECLOSE_INCOMPLETE_STATUSES = new Set(['CLOSING_PRECLOSE_PARTIAL', 'CLOSING_PRECLOSE_UNAVAILABLE'])
const PRECLOSE_WATCH_MESSAGE = '관찰 후보는 별도 관찰 기준을 충족한 종목이며, 기존 종가매매 기준의 후보와 다를 수 있습니다.'
const PRECLOSE_RANKING_MESSAGE = '조건을 충족한 후보가 3개 미만이면, 남은 자리에 KIS 순위 후보를 표시합니다.'
const PRECLOSE_PRESENTATION = new Map<string, { label: string; message?: string }>([
  ['CLOSING_PRECLOSE', { label: '장마감 전 포착' }],
  ['CLOSING_PRECLOSE_EMPTY', { label: '장마감 전 포착 0건', message: '확인한 범위에 장마감 전 조건을 충족한 종목이 없습니다.' }],
  ['CLOSING_PRECLOSE_PARTIAL', { label: '장마감 전 일부 확인', message: '일부 종목의 자료를 확인하지 못했습니다.' }],
  ['CLOSING_PRECLOSE_UNAVAILABLE', { label: '장마감 전 자료 미확인', message: '필요한 자료를 확인할 수 없어 후보 표시를 보류했습니다.' }],
  ['CLOSING_PRECLOSE_LAST', { label: '장마감 전 마지막 포착' }],
  ['CLOSING_PRECLOSE_LAST_EMPTY', { label: '장마감 전 마지막 포착 0건', message: '마지막 검색에서 조건을 충족한 종목이 없습니다.' }],
  [PRECLOSE_WAITING_STATUS, { label: '장마감 전 스캔 대기', message: '오늘 스캔 결과가 준비되면 후보를 표시합니다.' }],
  [PRECLOSE_DELAYED_STATUS, { label: '장마감 전 스캔 지연', message: '오늘 예정된 스캔 결과를 아직 확인하지 못했습니다.' }],
  [PRECLOSE_RETAINED_STATUS, { label: '오늘 이전 회차 후보', message: '최신 회차의 자료가 부족하거나 아직 도착하지 않았습니다. 표시된 가격과 등락률은 이전 회차 기준입니다.' }],
  [PRECLOSE_REPLAY_STATUS, { label: '저장 분봉 재검증', message: '14:51 최종 스캔의 공개 후보는 0건이었습니다. 확인된 KIS 저장 분봉만 장 마감 후 다시 판정했습니다.' }],
])

const ENGINE_RULES: Record<string, string> = {
  'short-term': '갭 하락 출발 시 시가 매수 · 당일 종가 청산 · 전날 급등주의 갭 상승 추격 금지',
  swing: '주도주 눌림 · 다음 날 시가 매수 · 10거래일 보유',
  leaders: '다음 날 시가 매수 · 20거래일 보유 · 하락 국면에서는 약함',
  themes: '대장주 추격은 과거 손실 — 같은 테마 후발주는 종가매매 카드',
  'closing-bet': '테마 후발주 · 종가(동시호가) 매수 · 다음 날 종가 청산',
}

function engineEmptyMessage(slug: string) {
  if (slug === 'themes' || slug === 'closing-bet') return '현재 테마가 점화된 업종이 없습니다.'
  if (slug === 'short-term') return '오늘 시가 갭 하락으로 출발한 관찰 종목이 없습니다.'
  return '현재 조건에 편입된 종목이 없습니다.'
}

function sectionSourceStatus(section: ConditionSectionResponse | undefined) {
  if (!section) return '데이터 준비 중'
  if (section.sourceStatus === 'ENGINE_LIVE_SCAN') return '실시간 조건검색 · 3분 갱신'
  if (section.sourceStatus === 'ENGINE_LAST_SCAN') return '최근 장 포착 결과'
  if (section.sourceStatus === 'ENGINE_SIGNAL') return '조건검색 · 종가 기준'
  if (section.sourceStatus === 'ENGINE_WATCHLIST') return '관찰 종목 · 09:00 시가 확인'
  if (section.sourceStatus === 'REALTIME_SCAN') return '실시간 포착'
  if (section.sourceStatus === 'LEADER_SCAN') return '주도주 포착'
  if (section.sourceStatus === 'PRECOMPUTED') return '저장 결과'
  if (section.sourceStatus === 'STALE_CACHE') return '최근 저장 결과'
  if (section.sourceStatus === 'REALTIME_EMPTY') return '실시간 대기'
  if (section.sourceStatus === 'REALTIME_WAITING') return '정규장 대기'
  if (section.sourceStatus === 'READY') return '알림 대기'
  if (section.sourceStatus === 'DATA_UNAVAILABLE') return '데이터 준비 중'
  return '조건검색 준비'
}

function formatKstTime(value: string | null) {
  if (!value || isConditionDateOnly(value)) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('ko-KR', {
    timeZone: 'Asia/Seoul',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function sectionWarning(section: ConditionSectionResponse | undefined) {
  if (!section) return ''
  if (isEngineSection(section)) return ENGINE_RULES[section.slug] ?? ''
  if (section.sourceStatus === 'STALE_CACHE') return '정규장 실시간 결과가 아니며 최근 저장 결과입니다.'
  if (section.sourceStatus === 'REALTIME_WAITING') return '정규장 시작 후 실시간 포착이 자동 갱신됩니다.'
  if (section.sourceStatus === 'REALTIME_EMPTY') return '현재 조건을 통과한 실시간 종목이 없습니다.'
  const hasRisk = section.signals?.some(signal => signal.riskFlags?.length)
  return hasRisk ? '신호별 리스크와 무효화 조건을 반드시 확인하세요.' : ''
}

function ResultPanel({
  query,
  loading,
  error,
  result,
  onClose,
}: {
  query: string
  loading: boolean
  error: string | null
  result: AnalysisResult | null
  onClose: () => void
}) {
  const closeRef = useRef<HTMLButtonElement>(null)
  const backRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const previous = document.activeElement
    closeRef.current?.focus()
    return () => { if (previous instanceof HTMLElement) previous.focus() }
  }, [])
  return (
    <div className="maker-analysis-panel" role="dialog" aria-modal="true" aria-label="AI 종목 분석" onKeyDown={event => {
      if (event.key === 'Escape') onClose()
      if (event.key === 'Tab') {
        event.preventDefault()
        const next = document.activeElement === closeRef.current ? backRef : closeRef
        next.current?.focus()
      }
    }}>
      <div className="maker-analysis-sheet">
        <header>
          <button ref={backRef} type="button" aria-label="돌아가기" onClick={onClose}>←</button>
          <div>
            <strong>AI 종목 분석</strong>
            <span>{query}</span>
          </div>
          <button ref={closeRef} type="button" onClick={onClose}>닫기</button>
        </header>

        <div className="maker-analysis-body">
          {loading && <div className="analysis-loading" role="status">AI 분석 중입니다. 보통 1~3분이 걸립니다. 창을 닫아도 서버에서 분석이 계속될 수 있습니다.</div>}
          {error && <div className="auth-error" role="alert">{error}</div>}
          {result && (
            <>
              <div className="analysis-meta">
                <span>{result.isPrecomputed ? '예약 분석' : '요청 분석'}</span>
                <span>{result.metadata.agentsSucceeded}/{result.metadata.agentsUsed} AI</span>
                <span>{formatConditionAsOf(result.updatedAt) || '분석 시각 미확인'}</span>
              </div>
              {(result.metadata.agentsSucceeded === 0 || result.metadata.agentsSucceeded < result.metadata.agentsUsed) && (
                <p className="condition-warning-strip" role="status">
                  {result.metadata.agentsSucceeded > 0 ? '일부 AI 응답만 반영된 분석입니다.' : '응답을 확인한 AI가 없습니다.'}
                </p>
              )}
              {result.metadata.publicationStatus === 'EMPTY' && (
                <p className="condition-warning-strip" role="status">검증을 마친 포착 종목이 없습니다.</p>
              )}
              {result.stockPicks?.length > 0 && (
                <section className="analysis-pick-list">
                  <h3>포착 종목</h3>
                  {result.stockPicks.slice(0, 5).map((pick, index) => (
                    <article key={`${pick.code}-${index}`}>
                      <b>{index + 1}</b>
                      <div>
                        <strong>{pick.name}</strong>
                        <span>{pick.code}</span>
                        {pick.reason && <p>{pick.reason}</p>}
                        {pick.financialSummary && <p>{pick.financialSummary}</p>}
                        {pick.quoteSource && <p>시세 출처 {pick.quoteSource} · {formatConditionAsOf(pick.quoteCheckedAt ?? undefined) || '시세 확인 시각 미상'}</p>}
                      </div>
                      <em>{pick.action}</em>
                    </article>
                  ))}
                </section>
              )}
              <section className="analysis-report">
                <h3>AI 요약</h3>
                <p>{result.content || '분석 결과 본문이 없습니다.'}</p>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

export default function HomePage() {
  const { user } = useAuth()
  const tier = user ? memberTierOf(user) : 'NONE'
  // Account and entitlement changes must not carry a previous member's search or evidence across.
  return <HomeWorkspace key={user?.id + ':' + tier} hasAccess={tier === 'ACTIVE'} />
}

function HomeWorkspace({ hasAccess }: { hasAccess: boolean }) {
  const [expandedEvidence, setExpandedEvidence] = useState<string | null>(null)
  const navigate = useNavigate()
  const formula = linkedFormula(useLocation())
  const { user } = useAuth()
  const { result, loading, error, analyze, clear } = useAnalysis({ serverOnly: true })
  const { data: mainConditions, loading: conditionsLoading, error: conditionsError, refetch } = useMainConditions(30_000)
  const locked = !hasAccess || mainConditions?.preview === true || !!(mainConditions?.tier && mainConditions.tier !== 'ACTIVE')
  const { cards, refresh } = useHomeSectionRefresh(mainConditions, !locked && !conditionsLoading && !conditionsError)
  const pending = user?.subscription === 'pending' || mainConditions?.tier === 'PENDING'
  const expired = user?.subscriptionExpired || mainConditions?.tier === 'EXPIRED'
  const plans = expired ? subscribePath(user?.subscriptionPlan ?? 'MONTHLY', true) : '/subscribe'
  const upgradeNotice = useRef<HTMLElement>(null)
  const [pastUpgradeNotice, setPastUpgradeNotice] = useState(false)
  useEffect(() => {
    const notice = upgradeNotice.current
    if (!locked || !notice || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(([entry]) => {
      setPastUpgradeNotice(!entry.isIntersecting && entry.boundingClientRect.bottom <= 0)
    })
    observer.observe(notice)
    return () => observer.disconnect()
  }, [locked])
  const openPlans = () => navigate(plans, { state: { from: '/', renewal: !!expired } })
  const [query, setQuery] = useState('')
  const [stockMode, setStockMode] = useState(false)
  const [activeQuery, setActiveQuery] = useState('')
  const [panelOpen, setPanelOpen] = useState(false)
  const [keywordPanelOpen, setKeywordPanelOpen] = useState(false)
  const [keywordRequest, setKeywordRequest] = useState({ query: '', id: 0 })
  const [allowSearchUpgrade, setAllowSearchUpgrade] = useState(false)
  const [keywordResult, setKeywordResult] = useState<KeywordSearchResponse | null>(null)
  const [keywordLoading, setKeywordLoading] = useState(false)
  const [keywordError, setKeywordError] = useState<string | null>(null)
  // 검색 업그레이드: 같은 검색어를 AI 조건검색 엔진에도 보내 결과를 보강하거나 이어받는다.
  const searchUpgrade = useSearchUpgrade(
    !locked && keywordPanelOpen && allowSearchUpgrade ? keywordRequest.query : '',
    { result: keywordResult, loading: keywordLoading, error: keywordError },
    keywordRequest.id,
  )
  const keywordGeneration = useRef(0)
  const keywordController = useRef<AbortController | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const handledActionRef = useRef('')

  useEffect(() => () => {
    keywordGeneration.current++
    keywordController.current?.abort()
  }, [])

  useEffect(() => {
    if (!locked) return
    setExpandedEvidence(null)
    setStockMode(false)
    keywordGeneration.current++
    keywordController.current?.abort()
    setKeywordPanelOpen(false)
    setKeywordResult(null)
    setPanelOpen(false)
    clear()
  }, [locked, clear])

  const runAnalysis = (analysisQuery: string) => {
    if (locked) return openPlans()
    if (loading || panelOpen) return
    setActiveQuery(analysisQuery)
    setPanelOpen(true)
    // Section GETs are category-wide. Only a live query can target the selected stock.
    void analyze(analysisQuery, '분석해줘')
  }

  const runKeywordSearch = async (rawQuery: string) => {
    const searchQuery = rawQuery.trim()
    if (locked) return openPlans()
    if (!searchQuery) return
    const request = ++keywordGeneration.current
    keywordController.current?.abort()
    const controller = new AbortController()
    keywordController.current = controller
    setKeywordRequest({ query: searchQuery, id: request })
    setAllowSearchUpgrade(true)
    setKeywordPanelOpen(true)
    setKeywordLoading(true)
    setKeywordResult(null)
    setKeywordError(null)
    try {
      const data = await searchKeywordStocks(searchQuery, getStoredToken() || undefined, controller.signal)
      if (request === keywordGeneration.current) setKeywordResult(data)
    } catch (err) {
      if (request === keywordGeneration.current && !controller.signal.aborted) {
        // A rejected request is not a signal to retry it through another engine.
        if (err instanceof ApiError && [401, 403, 429].includes(err.status)) setAllowSearchUpgrade(false)
        setKeywordError(err instanceof Error ? err.message : '실데이터를 조회하지 못했습니다. 잠시 후 다시 검색해 주세요.')
      }
    } finally {
      if (request === keywordGeneration.current) setKeywordLoading(false)
    }
  }

  const handleSearch = (event: FormEvent) => {
    event.preventDefault()
    if (locked) return openPlans()
    if (!query.trim()) return searchInputRef.current?.focus()
    if (stockMode) runAnalysis(`${query.trim()} 종목 분석`)
    else void runKeywordSearch(query)
  }

  const closeKeywordPanel = () => {
    keywordGeneration.current++
    keywordController.current?.abort()
    setKeywordPanelOpen(false)
    setKeywordLoading(false)
    setKeywordResult(null)
    setKeywordError(null)
  }

  const editKeywordSearch = () => {
    closeKeywordPanel()
    requestAnimationFrame(() => searchInputRef.current?.focus())
  }

  const closePanel = () => {
    setPanelOpen(false)
    clear()
  }

  const loadConditionEndpoint = (section: Section) => {
    if (locked) return openPlans()
    if (section.id !== 'alerts') void refresh(section.id)
  }

  const runThemeEndpoint = () => {
    const themeSection = sections.find(section => section.id === 'themes')
    if (themeSection) loadConditionEndpoint(themeSection)
  }

  const runStockEndpoint = () => {
    if (locked) return openPlans()
    setStockMode(true)
    searchInputRef.current?.focus()
  }

  const runQuickAction = (action: string) => {
    if (!action) return
    if (action === 'usage') window.location.assign(guides.search.path)
    if (action === 'theme') runThemeEndpoint()
    if (action === 'stock') runStockEndpoint()
  }

  const runQueuedAction = useEffectEvent((action: string) => {
    if (!action || handledActionRef.current === action) return
    handledActionRef.current = action
    runQuickAction(action)
    window.setTimeout(() => {
      if (handledActionRef.current === action) handledActionRef.current = ''
    }, 500)
  })

  useEffect(() => {
    let action = ''
    try {
      action = sessionStorage.getItem('bitman_home_action') || ''
      if (action) sessionStorage.removeItem('bitman_home_action')
    } catch { /* ignore */ }

    if (action) runQueuedAction(action)

    const onHomeAction = (event: Event) => {
      const nextAction = (event as CustomEvent<string>).detail || ''
      runQueuedAction(nextAction)
    }

    window.addEventListener('bitman:home-action', onHomeAction)
    return () => window.removeEventListener('bitman:home-action', onHomeAction)
  }, [])

  const displayedSections = sections.map(section => {
    const incoming =
      section.id === 'short-term' ? mainConditions?.sections.shortTerm :
      section.id === 'swing' ? mainConditions?.sections.swing :
      section.id === 'pullback' ? mainConditions?.sections.pullback :
      section.id === 'leaders' ? mainConditions?.sections.leaders :
      section.id === 'themes' ? mainConditions?.sections.themes :
      section.id === 'closing-bet' ? mainConditions?.sections.closingBet :
      section.id === 'alerts' ? mainConditions?.sections.alerts :
      undefined

    let mainSection = incoming
    if (section.id === 'pullback' && incoming) {
      if (!validPullback(incoming)) mainSection = { ...incoming, asOf: null, sourceStatus: 'DATA_UNAVAILABLE', signals: [] }
      // Preview rows are masked by the server and intentionally have no checks.
      else if (!locked) mainSection = confirmedPullback(incoming)
    }
    const card = cards[section.id]?.feed === mainConditions ? cards[section.id] : undefined
    const manual = card?.data
    const mainTime = snapshotTime(mainSection?.asOf)
    const manualTime = snapshotTime(manual?.asOf)
    const manualClosing = section.id === 'closing-bet' ? manual : undefined
    const mainSession = Number.isFinite(mainTime) ? formatKstDateKey(new Date(mainTime)) : ''
    const today = formatKstDateKey(new Date(Date.now()))
    const waitingOrDelayed = manualClosing?.sourceStatus === PRECLOSE_WAITING_STATUS || manualClosing?.sourceStatus === PRECLOSE_DELAYED_STATUS
    const delayedAfterIncompleteRound = manualClosing?.sourceStatus === PRECLOSE_DELAYED_STATUS
      && mainSession === today && !!mainSection && mainSection.signals.length < CANDIDATE_LIMIT
      && (PRECLOSE_INCOMPLETE_STATUSES.has(mainSection.sourceStatus) || mainSection.sourceStatus === 'CLOSING_PRECLOSE_EMPTY')
    const pendingClosing = waitingOrDelayed && manualClosing.asOf == null && manualClosing.signals.length === 0
      && (mainSession < today || delayedAfterIncompleteRound)
    const retainedClosing = manualClosing?.sourceStatus === PRECLOSE_RETAINED_STATUS
      && manualClosing.signals?.length === CANDIDATE_LIMIT && Number.isFinite(manualTime)
      && mainSection && mainSection.signals?.length < CANDIDATE_LIMIT && PRECLOSE_INCOMPLETE_STATUSES.has(mainSection.sourceStatus)
      && mainSession === today && formatKstDateKey(new Date(manualTime)) === today
    // A replay uses the observation cutoff, which precedes the original publication in the same scan minute.
    const sameScanReplay = section.id === 'closing-bet' && manual?.sourceStatus === PRECLOSE_REPLAY_STATUS
      && manual.signals?.length > 0 && mainSection?.signals?.length === 0
      && PRECLOSE_REPLAY_ORIGINAL_STATUSES.has(mainSection.sourceStatus)
      && Math.floor(manualTime / 60_000) === Math.floor(mainTime / 60_000)
    const usesManual = !!manual
      && (pendingClosing || retainedClosing || sameScanReplay || !mainSection
        || (Number.isFinite(manualTime) && (!Number.isFinite(mainTime) || manualTime >= mainTime)))
    const apiSection = usesManual ? manual : mainSection
    // Compare the request day, not the trading date. Weekends and holidays can share one completed bar.
    const pullback = section.id === 'pullback' ? pullbackPresentation(apiSection, usesManual
      ? card?.dataDay !== todayKst()
      : snapshotTime(mainConditions?.asOf) < snapshotTime(todayKst())) : undefined
    const sourceStatus = apiSection?.sourceStatus
    const preclose = section.id === 'closing-bet' && sourceStatus ? PRECLOSE_PRESENTATION.get(sourceStatus) : undefined
    const precloseReplay = section.id === 'closing-bet' && sourceStatus === PRECLOSE_REPLAY_STATUS
    const precloseRetained = section.id === 'closing-bet' && sourceStatus === PRECLOSE_RETAINED_STATUS
    const closingArchive = section.id === 'closing-bet' && (sourceStatus === 'PRECOMPUTED' || sourceStatus === 'STALE_CACHE')
    const latestAnalysis = preclose || pullback ? null : latestAnalysisPresentation(apiSection)
    const rows = rowsFromCondition(apiSection, section.rows, !!preclose)
    const hasWatch = rows.some(row => row.watch)
    const hasRanking = rows.some(row => row.ranking)
    const referenceOnly = !!preclose && rows.length > 0 && rows.every(row => row.watch || row.ranking)
    const precloseLabel = precloseRetained && rows.length === CANDIDATE_LIMIT ? '오늘 이전 회차 TOP3'
      : referenceOnly && !precloseReplay && !precloseRetained
      ? `마감 전 ${hasWatch && hasRanking ? '관찰·순위' : hasWatch ? '관찰' : '순위'} 후보`
      : preclose?.label
    const latestAnalysisMessage = pullback?.message ?? preclose?.message ?? (isEngineSection(apiSection) && rows.length === 0
      ? engineEmptyMessage(section.id) : latestAnalysis?.message)
    const observedChange = (section.id === 'short-term' && sourceStatus === 'REALTIME_SCAN')
      || (section.id === 'leaders' && sourceStatus === 'LEADER_SCAN')
    const columns = precloseReplay || referenceOnly ? PRECLOSE_OBSERVATION_COLUMNS : precloseRetained ? PRECLOSE_RETAINED_COLUMNS : preclose ? PRECLOSE_COLUMNS
      : isEngineSection(apiSection) ? [...ENGINE_COLUMNS] : [...section.columns]
    if ((section.id === 'short-term' || section.id === 'leaders') && apiSection && !observedChange && !isEngineSection(apiSection)) {
      columns[3] = '목표 상승 여력'
    }

    const failed = !!card?.failed || (!!manual && !usesManual && Number.isFinite(manualTime) && manualTime < mainTime)
    const state = pullback?.state ?? cardState(apiSection, !!latestAnalysis)
    const oldScan = (state === '이전 결과' || !!conditionsError || failed)
      && (sourceStatus === 'REALTIME_SCAN' || sourceStatus === 'LEADER_SCAN' || sourceStatus === 'ENGINE_LIVE_SCAN')
    return {
      ...section,
      failed,
      pending: !!card?.pending,
      state: failed ? '갱신 실패' : state,
      preclose: !!preclose,
      precloseReplay,
      columns,
      rows,
      sourceStatus: pullback ? pullback.label : rows.length === 0 && latestAnalysis
        ? latestAnalysis.label : precloseLabel ?? (closingArchive ? '종가매매 저장 결과'
          : oldScan ? '이전 포착 결과' : sectionSourceStatus(apiSection)),
      asOf: apiSection?.asOf ?? undefined,
      asOfLabel: rows.length === 0 && latestAnalysis ? '' : formatConditionAsOf(apiSection?.asOf ?? undefined),
      latestAnalysisMessage: [latestAnalysisMessage, hasWatch && PRECLOSE_WATCH_MESSAGE, hasRanking && PRECLOSE_RANKING_MESSAGE].filter(Boolean).join(' '),
      warning: precloseReplay || pullback ? '' : sectionWarning(apiSection),
    }
  })

  return (
    <main className="search-home-page agent-home">
      <section className="agent-welcome" aria-labelledby="agent-welcome-title">
        <div className="agent-welcome-copy">
          <span className="agent-identity"><span aria-hidden="true">B</span> 나의 AI 분석 파트너</span>
          <h1 id="agent-welcome-title">오늘의 종목,<br />BitMan과 함께.</h1>
          <p>{locked
            ? '지금은 미리보기입니다. 조건검색과 종목별 분석은 이용권 승인 후 열립니다.'
            : '관심 종목이나 조건을 입력하고, 포착 시각과 실제 검출 근거를 확인하세요.'}</p>
          {!locked && <div className="home-search-modes" role="group" aria-label="검색 방식">
            <button type="button" aria-pressed={!stockMode} onClick={() => setStockMode(false)}>조건으로 찾기</button>
            <button type="button" aria-pressed={stockMode} onClick={runStockEndpoint}>AI 종목 분석</button>
          </div>}
          <form className="maker-search-box" onSubmit={handleSearch} role="search">
            <span className="agent-search-icon" aria-hidden="true" />
            <input
              ref={searchInputRef}
              aria-label="분석할 종목명 또는 조건"
              value={query}
              onChange={event => setQuery(event.target.value)}
              aria-describedby={stockMode ? 'stock-request-note' : undefined}
              placeholder={stockMode ? '종목명과 궁금한 내용' : '종목·조건 검색'}
              maxLength={200}
            />
            <button type="submit" disabled={!locked && (!query.trim() || loading)}>{locked ? '이용권 보기' : stockMode ? '분석 실행' : 'AI 조건검색'}</button>
          </form>
          {stockMode ? <p className="stock-request-note" id="stock-request-note">
            종목명과 궁금한 내용을 입력하세요. 새 분석을 실행하면 일일 분석 횟수가 차감됩니다.
          </p> : <div className="keyword-search-examples" aria-label="조건검색 예시">
            {keywordExamples.map(example => (
              <button key={example} type="button" onClick={() => {
                setQuery(example)
                void runKeywordSearch(example)
              }}>{example}</button>
            ))}
          </div>}
        </div>
        <div className="agent-welcome-art">
          <div className="agent-orbit" aria-hidden="true" />
          <AgentMascot />
          <span className="agent-greeting">눌러서 BitMan과 인사해요.</span>
        </div>
      </section>

      {locked && (
        <aside ref={upgradeNotice} className="home-upgrade" aria-label="이용권 안내">
          <div>
            <strong>{pending ? '구독 승인 대기 중' : expired ? '이용 기간이 끝났습니다' : '무료 미리보기'}</strong>
            <p>{pending ? '승인 전에는 미리보기만 보입니다. 신청 상태를 확인하세요.'
              : '포착 시각과 성과 요약은 지금 볼 수 있습니다. 구독하면 종목명, 가격, 조건별 근거와 위험 요인을 확인할 수 있습니다.'}</p>
          </div>
          <Link to={plans}>{pending ? '신청 상태 확인' : '이용권 비교'}</Link>
        </aside>
      )}

      <div className="home-feed" data-error={!!conditionsError}>
        <div role="status">
          <strong>{conditionsError ? '조회 실패' : conditionsLoading ? '조건검색 갱신 중' : '조건검색 현황'}</strong>
          <span>{conditionsError
            ? mainConditions ? '마지막 조회 결과를 표시합니다.' : '목록을 불러오지 못했습니다.'
            : mainConditions?.asOf ? formatConditionAsOf(mainConditions.asOf) + ' 조회 · 종목별 기준 시각은 다를 수 있습니다.' : '첫 결과를 기다리고 있습니다.'}</span>
        </div>
        <button type="button" disabled={conditionsLoading} onClick={() => void refetch()}>
          {conditionsError ? '전체 다시 불러오기' : '전체 새로고침'}
        </button>
      </div>
      <nav className="agent-mode-nav" aria-label="조건검색 바로가기">
        {displayedSections.filter(section => section.id !== 'alerts').map(section => (
          <Link key={section.id} className={`agent-card-${section.icon}`} to={`/#${section.id}`}>
            <span>{section.title}</span>
            <small data-current={!conditionsError && (section.state === '오늘 관측' || section.state === '일봉 확인')}>
              {section.pending ? '조회 중' : conditionsError ? mainConditions ? '이전 결과' : '미확인' : section.state}
            </small>
          </Link>
        ))}
      </nav>

      <div className="home-track">
        <div className="home-track-title">
          <h2>포착 후 성과</h2>
          <div>
            <Link to={locked ? plans : '/performance'}>{locked ? '구독 후 성적표 보기' : '모드별 성적표'}</Link>
            <Link to={locked ? plans : '/research/events'}>{locked ? '구독 후 연구 보기' : '공개 사건 연구'}</Link>
          </div>
        </div>
        {mainConditions?.trackRecord && (
          <div className="condition-track-summary" aria-label="조건검색 성과 요약">
            <span>측정 완료 {mainConditions.trackRecord.totalSignals}건</span>
            <span>5거래일 평균 {mainConditions.trackRecord.avgMaxReturnPct === '-' ? '자료 없음' : mainConditions.trackRecord.avgMaxReturnPct}</span>
            <span>5거래일 승률 {mainConditions.trackRecord.winRate5d === '-' ? '자료 없음' : mainConditions.trackRecord.winRate5d}</span>
          </div>
        )}
        <p>{mainConditions?.trackRecord
          ? '포착 당시와 5거래일 후의 가격을 비교한 기록입니다. 모드별 성적표는 별도 기간을 사용합니다.'
          : '성과 자료를 확인한 뒤 표시합니다.'}</p>
      </div>

      <div className="agent-section-heading">
        <div><h2>조건별 관심 종목</h2><p>{locked
          ? '구독 후 개별 종목의 검출 근거를 펼쳐 볼 수 있습니다.'
          : '종목을 누르면 저장된 근거를 확인할 수 있습니다. 추가 AI 분석 실행 시 일일 분석 횟수가 차감될 수 있습니다.'}</p></div>
        <a href={guides.evidence.path}>근거 읽는 법</a>
      </div>
      <div className="agent-condition-grid">
      {displayedSections.map(section => (
        <Fragment key={section.id}>
        {section.id === 'alerts' && <FormulaAgentCard key={formula} initial={formula} locked={locked} onSubscribe={() => navigate('/subscribe')} />}
        <section id={section.id} className={`search-rank-card agent-card-${section.icon}`} aria-labelledby={`${section.id}-title`}>
          <div className="rank-card-title-row">
            <CategoryIcon type={section.icon} />
            <div className="rank-title-copy">
              <h2 id={`${section.id}-title`}>{section.title}</h2>
              <span>
                {section.pending ? '최신 후보 불러오는 중' : conditionsLoading && !mainConditions ? '조건검색 갱신 중' : section.sourceStatus}
                {section.asOfLabel ? ` · ${section.asOfLabel} 기준` : ''}
              </span>
              {section.scheduleLabel && <em className="rank-schedule-label">{section.scheduleLabel}</em>}
              {section.preclose && section.rows.length > 0 && section.rows.length < CANDIDATE_LIMIT && (
                <em className="rank-schedule-label">확인된 후보 {section.rows.length}개 · 빈자리 {CANDIDATE_LIMIT - section.rows.length}개</em>
              )}
            </div>
            <button
              className="top3-badge"
              type="button"
              disabled={section.pending || conditionsLoading}
              aria-label={locked ? section.title + ' 이용권 보기' : section.id === 'alerts' ? '종목 알림이 보기' : `${section.title} 상위 후보 새로고침`}
              onClick={() => locked ? openPlans() : section.id === 'alerts' ? document.getElementById('alerts')?.scrollIntoView({ behavior: 'smooth' }) : loadConditionEndpoint(section)}
            >
              {locked ? '미리보기' : 'TOP3'}
            </button>
          </div>

          {section.id === 'pullback' && (
            <details className="pullback-rules">
              <summary>
                <span>급등 <b>8% 이상</b></span>
                <span>눌림 <b>3~10%</b></span>
                <span>반등 <b>1% 이상</b></span>
                <span>양봉 <b>종가 &gt; 시가</b></span>
              </summary>
              <p>전 거래일을 기준일로 삼아 후보군의 KIS 완료 일봉만 확인합니다. 새로고침은 AI 분석 횟수에 포함되지 않습니다.</p>
              <p>기준일 2~20거래일 전 하루 8% 이상 오른 날 중 가장 높은 종가를 찾습니다. 직전 거래일 종가가 이보다 3~10% 낮아야 합니다.</p>
              <p>기준일 종가가 직전 종가보다 1% 이상 오르고, 기준일 시가보다 높아야 합니다. 시가와 종가가 같은 도지와 갭 상승 후 음봉으로 마감한 종목은 제외합니다.</p>
              <p>직전 20거래일 평균 거래대금이 50억 원 이상인 종목 중 기준일 거래대금 순으로 최대 3개를 표시합니다.</p>
            </details>
          )}

          {section.failed && (
            <div className="condition-warning-strip" role="alert">
              {section.rows.length ? '새 결과를 확인하지 못해 기존 결과를 유지합니다.' : '최신 결과를 확인하지 못했습니다. 다시 불러오세요.'}
            </div>
          )}

          {section.warning && (
            <div className="condition-warning-strip">
              {section.warning}
            </div>
          )}

          {section.preclose && !section.precloseReplay && <div className="condition-warning-strip">정규장 14:41~14:51 스캔 · 15시 전 공개 · 완료 분봉 기준</div>}

          {!section.precloseReplay && section.rows.some(row => row.relaxed) && (
            <div className="condition-warning-strip">별도로 적용한 완화 기준은 표시된 종목의 검출 근거에서 확인할 수 있습니다.</div>
          )}

          {section.rows.length > 0 && section.latestAnalysisMessage && (
            <div className="condition-warning-strip" role="status">{section.latestAnalysisMessage}</div>
          )}

          <div className="rank-table" style={{ ['--rank-cols' as string]: '1.1fr .75fr .75fr .75fr' }}>
            <div className="rank-table-head">
              {section.columns.map(column => <span key={column}>{column}</span>)}
            </div>
            {section.rows.map((row, index) => {
              const observation = section.id === 'pullback' || section.precloseReplay || row.watch || row.ranking
              const badge = row.ranking ? '순위 후보' : row.watch ? '관찰 후보' : row.relaxed ? '완화 기준' : ''
              return (
              <Fragment key={`${section.id}-${row.code || index}`}>
              <button
                className="rank-table-row"
                type="button"
                aria-expanded={!locked && expandedEvidence === `${section.id}-${row.code || row.name}`}
                onClick={() => locked
                  ? openPlans()
                  : setExpandedEvidence(previous => previous === `${section.id}-${row.code || row.name}` ? null : `${section.id}-${row.code || row.name}`)}
              >
                <span className="rank-name">
                  <strong>{index + 1}</strong>
                  <span className="rank-name-copy">
                    <span>{locked ? '종목 비공개' : row.name}</span>
                    {badge && <small className="rank-candidate-label">{badge}</small>}
                    {!observation && row.captureTime && <em>포착 {row.captureTime}</em>}
                    <span className="rank-evidence-hint">{locked ? '구독 후 확인' : expandedEvidence === `${section.id}-${row.code || row.name}` ? '검출 근거 접기' : '검출 근거 펼치기'}</span>
                  </span>
                </span>
                <span data-mobile-label={section.columns[1]}>{locked ? '•••' : row.a}</span>
                <span data-mobile-label={section.columns[2]}>{locked ? '•••' : row.b}</span>
                <span data-mobile-label={section.columns[3]} className={!locked && row.c.startsWith('+') ? 'profit-text' : ''}>{locked ? '•••' : row.c}</span>
              </button>
              {!locked && row.signal && expandedEvidence === `${section.id}-${row.code || row.name}` &&
                <DetectionEvidence signal={row.signal} basisAt={observation ? section.asOf : undefined}
                  onAnalyze={() => {
                    const stock = /^\d{6}$/.test(row.code) ? `${row.name} (${row.code})` : row.name
                    runAnalysis(`${stock} ${section.title} 상세 분석`)
                  }} />}
              </Fragment>
              )
            })}
            {section.rows.length === 0 && (
              <div className="rank-table-empty">
                {section.latestAnalysisMessage || '조건검색 데이터가 준비되면 최신 후보가 표시됩니다.'}
              </div>
            )}
          </div>

          {!locked && section.mode && section.id !== 'alerts' && (
            <button
              className="section-endpoint-button"
              type="button"
              disabled={section.pending || conditionsLoading}
              onClick={() => loadConditionEndpoint(section)}
            >
              {section.pending ? '최신 후보 불러오는 중...' : section.failed ? section.title + ' 다시 불러오기' : `${section.title} 최신 후보 새로고침`}
            </button>
          )}

          {section.id === 'short-term' && !locked && (
            <button
              className="section-endpoint-button section-history-button"
              type="button"
              onClick={() => navigate('/performance')}
            >
              모드별 성적표 보기 (승률 · 시장 대비)
            </button>
          )}

          {section.id === 'closing-bet' && (
            <button
              className="section-endpoint-button section-history-button"
              type="button"
              onClick={() => locked ? openPlans() : navigate('/history/closing-bet')}
            >
              {section.preclose ? '기존 종가매매 성과 보기' : '종가매매 추천종목 히스토리 보기'}
            </button>
          )}
        </section>
        </Fragment>
      ))}
      </div>

      <div className="home-action-grid">
        <a href={guides.search.path}>앱 이용방법</a>
        <a className="contact-tile" href="https://open.kakao.com/o/sJVLbWUe" target="_blank" rel="noreferrer">
          <span className="kakao-mark kakao-mark-small">톡</span>
          <span>문의하기</span>
        </a>
        <button type="button" onClick={runThemeEndpoint}>테마분석</button>
        <button type="button" onClick={runStockEndpoint}>종목분석</button>
      </div>

      <a className="community-cta contact-cta" href="https://open.kakao.com/o/sJVLbWUe" target="_blank" rel="noreferrer">
        <span className="kakao-mark">톡</span>
        <strong>카카오톡으로 문의하기</strong>
        <span className="circle-arrow">→</span>
      </a>

      <p className="investment-notice">
        조건검색과 AI 분석은 투자 참고용 정보입니다. 수익을 보장하지 않으며 최종 투자 판단과 책임은 이용자 본인에게 있습니다.
      </p>

      {locked && pastUpgradeNotice && (
        <button
          className="subscribe-sticky-cta"
          type="button"
          onClick={openPlans}
        >
          {pending ? '구독 신청 상태 확인' : expired
            ? '재구독하고 전체 종목 보기'
            : '전체 종목과 검출 근거 보기 · 1개월 ' + formatWon(getSubscriptionPlan('MONTHLY').price)}
        </button>
      )}

      {!locked && panelOpen && (
        <ResultPanel query={activeQuery} loading={loading} error={error} result={result} onClose={closePanel} />
      )}
      {!locked && keywordPanelOpen && (
        <KeywordSearchPanel query={keywordRequest.query} loading={keywordLoading} error={keywordError} result={keywordResult} onClose={closeKeywordPanel} onEdit={editKeywordSearch} upgrade={searchUpgrade} />
      )}
    </main>
  )
}

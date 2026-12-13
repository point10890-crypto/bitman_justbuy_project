import { Fragment, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAnalysis, type AnalysisResult } from '../hooks/useAnalysis'
import { getStoredToken, useAuth } from '../contexts/AuthContext'
import { useMainConditions } from '../hooks/useMainConditions'
import { fetchConditionSection, type ConditionSectionResponse, type ConditionSignal } from '../api/conditionApi'
import { DetectionEvidence } from '../components/app/DetectionEvidence'
import { AgentMascot } from '../components/app/AgentMascot'
import { KeywordSearchPanel } from '../components/app/KeywordSearchPanel'
import { useSearchUpgrade } from '../hooks/useSearchUpgrade'
import { searchKeywordStocks, type KeywordSearchResponse } from '../api/keywordSearchApi'
import { formatConditionAsOf, formatKstDateKey, isConditionDateOnly, latestAnalysisPresentation } from '../lib/conditionPresentation'
import './HomePage.css'

type Section = {
  id: string
  icon: 'target' | 'swing' | 'leader' | 'theme' | 'alert' | 'close'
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
    columns: ['관심종목', '조건', '상태', '채널'],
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
  return <span className={`category-icon category-icon-${type}`} aria-hidden="true" />
}

function maskValue(value: string) {
  if (/^[+-]/.test(value)) return value
  if (/^[0-9,]+/.test(value)) return value.replace(/[0-9]/g, 'X')
  if (value.length <= 2) return value
  return `${value[0]}${value.slice(1).replace(/[가-힣A-Za-z0-9]/g, 'X')}`
}

function rowsFromCondition(section: ConditionSectionResponse | undefined, fallbackRows: Section['rows'], preclose: boolean) {
  // API 응답이 없을 때 예시 데이터를 보여주면 PRO 회원이 장애 중에 가짜 수치를
  // 실제 포착으로 오인한다. 빈 목록을 돌려 '데이터 준비 중' 상태를 노출한다.
  void fallbackRows
  if (!section) return []
  if (!section.signals?.length) return []
  const engine = isEngineSection(section)
  const riskPrices = !engine && !preclose && usesRiskPriceColumns(section)
  return section.signals.slice(0, CANDIDATE_LIMIT).map(signal => ({
    name: signal.stockName,
    signal,
    relaxed: section.slug === 'closing-bet' && signal.status === '마감 전 완화 후보',
    watch: section.slug === 'closing-bet' && signal.status === '마감 전 관찰 후보',
    ranking: section.slug === 'closing-bet' && signal.status === '마감 전 순위 후보',
    code: signal.stockCode,
    a: signal.capturePrice || (preclose ? '-' : signal.currentPrice || '-'),
    b: (riskPrices ? signal.highPrice : signal.currentPrice) || '-',
    c: engine || preclose ? signal.maxReturnPct || '-'
      : riskPrices ? signal.stopLoss || '-' : signal.maxReturnPct && signal.maxReturnPct !== '-' ? signal.maxReturnPct : signal.status,
    summary: signal.summary,
    captureTime: formatKstTime(signal.capturedAt),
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
  if (section.sourceStatus === 'PRECOMPUTED') return '실시간 캐시'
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

function snapshotTime(value?: string | null) {
  if (!value) return NaN
  return Date.parse(isConditionDateOnly(value) ? `${value}T00:00:00+09:00` : value)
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
  return (
    <div className="maker-analysis-panel">
      <div className="maker-analysis-sheet">
        <header>
          <button type="button" onClick={onClose}>←</button>
          <div>
            <strong>AI 조건검색 분석</strong>
            <span>{query}</span>
          </div>
          <button type="button" onClick={onClose}>닫기</button>
        </header>

        <div className="maker-analysis-body">
          {loading && <div className="analysis-loading">AI 분석을 진행 중입니다. 보통 1~3분 정도 걸립니다.</div>}
          {error && <div className="auth-error">{error}</div>}
          {result && (
            <>
              <div className="analysis-meta">
                <span>{result.isPrecomputed ? '예약 분석' : '실시간 분석'}</span>
                <span>{result.metadata.agentsSucceeded}/{result.metadata.agentsUsed} AI</span>
                <span>{new Date(result.updatedAt).toLocaleString('ko-KR')}</span>
              </div>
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
  const [expandedEvidence, setExpandedEvidence] = useState<string | null>(null)
  const navigate = useNavigate()
  const { user } = useAuth()
  const { result, loading, error, analyze, clear } = useAnalysis()
  const { data: mainConditions, loading: conditionsLoading, error: conditionsError } = useMainConditions(30_000)
  const [query, setQuery] = useState('')
  const [activeQuery, setActiveQuery] = useState('')
  const [panelOpen, setPanelOpen] = useState(false)
  const [keywordPanelOpen, setKeywordPanelOpen] = useState(false)
  const [keywordRequest, setKeywordRequest] = useState({ query: '', id: 0 })
  const [keywordResult, setKeywordResult] = useState<KeywordSearchResponse | null>(null)
  const [keywordLoading, setKeywordLoading] = useState(false)
  const [keywordError, setKeywordError] = useState<string | null>(null)
  // 검색 업그레이드: 같은 검색어를 AI 조건검색 엔진에도 보내 결과를 보강하거나 이어받는다.
  const searchUpgrade = useSearchUpgrade(keywordPanelOpen ? keywordRequest.query : '', { result: keywordResult, loading: keywordLoading, error: keywordError }, keywordRequest.id)
  const keywordGeneration = useRef(0)
  const keywordController = useRef<AbortController | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [endpointSections, setEndpointSections] = useState<Record<string, { data: ConditionSectionResponse; feed: typeof mainConditions }>>({})
  const [endpointStatus, setEndpointStatus] = useState<Record<string, string>>({})
  const [endpointLoading, setEndpointLoading] = useState<string | null>(null)
  const handledActionRef = useRef('')
  const queryRef = useRef('')
  const feedRef = useRef(mainConditions)
  feedRef.current = mainConditions
  const endpointGeneration = useRef(0)
  const locked = user?.role !== 'ADMIN' && user?.subscription !== 'pro'

  useEffect(() => {
    queryRef.current = query
  }, [query])

  useEffect(() => () => {
    keywordGeneration.current++
    keywordController.current?.abort()
  }, [])

  const runAnalysis = (analysisQuery: string, mode?: string) => {
    setActiveQuery(analysisQuery)
    setPanelOpen(true)
    analyze(analysisQuery, mode)
  }

  const runKeywordSearch = async (rawQuery: string) => {
    const searchQuery = rawQuery.trim()
    if (!searchQuery) return
    const request = ++keywordGeneration.current
    keywordController.current?.abort()
    const controller = new AbortController()
    keywordController.current = controller
    setKeywordRequest({ query: searchQuery, id: request })
    setKeywordPanelOpen(true)
    setKeywordLoading(true)
    setKeywordResult(null)
    setKeywordError(null)
    try {
      const data = await searchKeywordStocks(searchQuery, getStoredToken() || undefined, controller.signal)
      if (request === keywordGeneration.current) setKeywordResult(data)
    } catch (err) {
      if (request === keywordGeneration.current && !controller.signal.aborted) {
        setKeywordError(err instanceof Error ? err.message : '실데이터를 조회하지 못했습니다. 잠시 후 다시 검색해 주세요.')
      }
    } finally {
      if (request === keywordGeneration.current) setKeywordLoading(false)
    }
  }

  const handleSearch = (event: FormEvent) => {
    event.preventDefault()
    void runKeywordSearch(query)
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

  const loadConditionEndpoint = async (section: Section) => {
    if (section.id === 'alerts') return
    const request = ++endpointGeneration.current
    const feed = feedRef.current
    setEndpointLoading(section.id)
    setEndpointStatus(prev => ({ ...prev, [section.id]: '최신 후보 불러오는 중' }))

    try {
      const latest = await fetchConditionSection(section.id, getStoredToken() || undefined)
      if (request === endpointGeneration.current && feed === feedRef.current) {
        setEndpointSections(prev => ({ ...prev, [section.id]: { data: latest, feed } }))
        setEndpointStatus(prev => ({ ...prev, [section.id]: latest.signals?.length ? `${latest.title} 최신 후보 반영` : `${latest.title} 결과 없음` }))
      }
    } catch (err) {
      if (request === endpointGeneration.current && feed === feedRef.current) setEndpointStatus(prev => ({ ...prev, [section.id]: err instanceof Error ? err.message : '최신 후보를 불러오지 못했습니다' }))
    }
    if (request === endpointGeneration.current) setEndpointLoading(null)
  }

  const runUsageEndpoint = () => {
    runAnalysis('BitMan 오늘 뭐사 앱 이용방법: 단타, 스윙, 주도주, 테마주, 종목 알림이, 구독 신청 흐름을 처음 쓰는 이용자에게 간단히 안내', '분석해줘')
  }

  const runThemeEndpoint = () => {
    const themeSection = sections.find(section => section.id === 'themes')
    if (themeSection) loadConditionEndpoint(themeSection)
  }

  const runStockEndpoint = () => {
    const nextQuery = queryRef.current.trim()
    runAnalysis(nextQuery ? `${nextQuery} 종목 분석` : '오늘 관심 종목 분석', '분석해줘')
  }

  const runQuickAction = (action: string) => {
    if (!action) return
    if (action === 'usage') runUsageEndpoint()
    if (action === 'theme') runThemeEndpoint()
    if (action === 'stock') runStockEndpoint()
  }

  const runQueuedAction = (action: string) => {
    if (!action || handledActionRef.current === action) return
    handledActionRef.current = action
    runQuickAction(action)
    window.setTimeout(() => {
      if (handledActionRef.current === action) handledActionRef.current = ''
    }, 500)
  }

  useEffect(() => {
    let action = ''
    try {
      action = sessionStorage.getItem('bitman_home_action') || ''
      if (action) sessionStorage.removeItem('bitman_home_action')
    } catch { /* ignore */ }

    if (!action) {
      handledActionRef.current = ''
    } else {
      window.setTimeout(() => runQueuedAction(action), 120)
    }

    const onHomeAction = (event: Event) => {
      const nextAction = (event as CustomEvent<string>).detail || ''
      runQueuedAction(nextAction)
    }

    window.addEventListener('bitman:home-action', onHomeAction)
    return () => window.removeEventListener('bitman:home-action', onHomeAction)
  }, [])

  const displayedSections = sections.map(section => {
    const mainSection =
      section.id === 'short-term' ? mainConditions?.sections.shortTerm :
      section.id === 'swing' ? mainConditions?.sections.swing :
      section.id === 'leaders' ? mainConditions?.sections.leaders :
      section.id === 'themes' ? mainConditions?.sections.themes :
      section.id === 'closing-bet' ? mainConditions?.sections.closingBet :
      section.id === 'alerts' ? mainConditions?.sections.alerts :
      undefined

    const manual = endpointSections[section.id]
    const mainTime = snapshotTime(mainSection?.asOf)
    const manualTime = snapshotTime(manual?.data.asOf)
    const manualClosing = section.id === 'closing-bet' ? manual?.data : undefined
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
    const sameScanReplay = section.id === 'closing-bet' && manual?.data.sourceStatus === PRECLOSE_REPLAY_STATUS
      && manual.data.signals?.length > 0 && mainSection?.signals?.length === 0
      && PRECLOSE_REPLAY_ORIGINAL_STATUSES.has(mainSection.sourceStatus)
      && Math.floor(manualTime / 60_000) === Math.floor(mainTime / 60_000)
    const usesManual = !!manual && manual.feed === mainConditions
      && (pendingClosing || retainedClosing || sameScanReplay || !mainSection
        || (Number.isFinite(manualTime) && (!Number.isFinite(mainTime) || manualTime >= mainTime)))
    const apiSection = manual && usesManual ? manual.data : mainSection
    const sourceStatus = apiSection?.sourceStatus
    const preclose = section.id === 'closing-bet' && sourceStatus ? PRECLOSE_PRESENTATION.get(sourceStatus) : undefined
    const precloseReplay = section.id === 'closing-bet' && sourceStatus === PRECLOSE_REPLAY_STATUS
    const precloseRetained = section.id === 'closing-bet' && sourceStatus === PRECLOSE_RETAINED_STATUS
    const closingArchive = section.id === 'closing-bet' && (sourceStatus === 'PRECOMPUTED' || sourceStatus === 'STALE_CACHE')
    const latestAnalysis = preclose ? null : latestAnalysisPresentation(apiSection)
    const rows = rowsFromCondition(apiSection, section.rows, !!preclose)
    const hasWatch = rows.some(row => row.watch)
    const hasRanking = rows.some(row => row.ranking)
    const referenceOnly = !!preclose && rows.length > 0 && rows.every(row => row.watch || row.ranking)
    const precloseLabel = precloseRetained && rows.length === CANDIDATE_LIMIT ? '오늘 이전 회차 TOP3'
      : referenceOnly && !precloseReplay && !precloseRetained
      ? `마감 전 ${hasWatch && hasRanking ? '관찰·순위' : hasWatch ? '관찰' : '순위'} 후보`
      : preclose?.label
    const latestAnalysisMessage = preclose?.message ?? (isEngineSection(apiSection) && rows.length === 0
      ? engineEmptyMessage(section.id) : latestAnalysis?.message)
    const observedChange = (section.id === 'short-term' && sourceStatus === 'REALTIME_SCAN')
      || (section.id === 'leaders' && sourceStatus === 'LEADER_SCAN')
    const columns = precloseReplay || referenceOnly ? PRECLOSE_OBSERVATION_COLUMNS : precloseRetained ? PRECLOSE_RETAINED_COLUMNS : preclose ? PRECLOSE_COLUMNS
      : isEngineSection(apiSection) ? [...ENGINE_COLUMNS] : [...section.columns]
    if ((section.id === 'short-term' || section.id === 'leaders') && apiSection && !observedChange && !isEngineSection(apiSection)) {
      columns[3] = '목표 상승 여력'
    }

    return {
      ...section,
      preclose: !!preclose,
      precloseReplay,
      columns,
      rows,
      sourceStatus: endpointLoading === section.id ? '최신 후보 불러오는 중' : rows.length === 0 && latestAnalysis
        ? latestAnalysis.label : precloseLabel ?? (closingArchive ? '종가매매 저장 결과'
          : (usesManual ? endpointStatus[section.id] : undefined) || sectionSourceStatus(apiSection)),
      asOf: apiSection?.asOf ?? undefined,
      asOfLabel: rows.length === 0 && latestAnalysis ? '' : formatConditionAsOf(apiSection?.asOf ?? undefined),
      latestAnalysisMessage: [latestAnalysisMessage, hasWatch && PRECLOSE_WATCH_MESSAGE, hasRanking && PRECLOSE_RANKING_MESSAGE].filter(Boolean).join(' '),
      warning: precloseReplay ? '' : sectionWarning(apiSection),
    }
  })

  return (
    <main className="search-home-page agent-home">
      <section className="agent-welcome" aria-labelledby="agent-welcome-title">
        <div className="agent-welcome-copy">
          <span className="agent-identity"><span aria-hidden="true">B</span> 나의 AI 분석 파트너</span>
          <h1 id="agent-welcome-title">오늘의 종목,<br />BitMan과 함께.</h1>
          <p>단타부터 종가매매까지, 조건에 맞는 종목을 한곳에서.</p>
          <form className="maker-search-box" onSubmit={handleSearch} role="search">
            <span className="agent-search-icon" aria-hidden="true" />
            <input
              ref={searchInputRef}
              aria-label="분석할 종목명 또는 조건"
              value={query}
              onChange={event => setQuery(event.target.value)}
              placeholder="종목·조건 검색"
            />
            <button type="submit">AI 조건검색</button>
          </form>
          <div className="keyword-search-examples" aria-label="조건검색 예시">
            {keywordExamples.map(example => (
              <button key={example} type="button" onClick={() => {
                setQuery(example)
                void runKeywordSearch(example)
              }}>{example}</button>
            ))}
          </div>
        </div>
        <div className="agent-welcome-art">
          <div className="agent-orbit" aria-hidden="true" />
          <AgentMascot />
          <span className="agent-greeting">눌러서 BitMan과 인사해요.</span>
        </div>
      </section>

      <nav className="agent-mode-nav" aria-label="조건검색 바로가기">
        {sections.filter(section => section.id !== 'alerts').map(section => (
          <Link key={section.id} className={`agent-card-${section.icon}`} to={`/#${section.id}`}><span className="agent-mode-dot" aria-hidden="true" /><span>{section.title}</span></Link>
        ))}
      </nav>

      <div className="condition-track-summary" aria-label="공개 사건 연구 바로가기">
        <Link to="/research/events">공개 사건 연구</Link>
        <span>공식 공급 계약·자사주 근거와 발행 후 성과 관측</span>
      </div>

      {conditionsError && (
        <div className="condition-feed-status">
          조건검색 결과를 불러오지 못해 기본 화면을 표시합니다.
        </div>
      )}

      {mainConditions?.trackRecord && (
        <div className="condition-track-summary" aria-label="조건검색 성과 요약">
          <span>측정 완료 {mainConditions.trackRecord.totalSignals}건</span>
          <span>5거래일 평균 {mainConditions.trackRecord.avgMaxReturnPct === '-' ? '자료 없음' : mainConditions.trackRecord.avgMaxReturnPct}</span>
          <span>5거래일 승률 {mainConditions.trackRecord.winRate5d === '-' ? '자료 없음' : mainConditions.trackRecord.winRate5d}</span>
          {mainConditions.asOf && <span>{formatConditionAsOf(mainConditions.asOf)} 기준</span>}
        </div>
      )}

      <div className="agent-section-heading">
        <div><h2>조건별 관심 종목</h2><p>카드를 선택해 후보를 확인하고 상세 분석을 받아보세요.</p></div>
        <span>BitMan 조건검색</span>
      </div>
      <div className="agent-condition-grid">
      {displayedSections.map(section => (
        <section id={section.id} className={`search-rank-card agent-card-${section.icon}`} key={section.id} aria-labelledby={`${section.id}-title`}>
          <div className="rank-card-title-row">
            <CategoryIcon type={section.icon} />
            <div className="rank-title-copy">
              <h2 id={`${section.id}-title`}>{section.title}</h2>
              <span>
                {conditionsLoading ? '조건검색 갱신 중' : section.sourceStatus}
                {!conditionsLoading && section.asOfLabel ? ` · ${section.asOfLabel} 기준` : ''}
              </span>
              {section.scheduleLabel && <em className="rank-schedule-label">{section.scheduleLabel}</em>}
              {section.preclose && section.rows.length > 0 && section.rows.length < CANDIDATE_LIMIT && (
                <em className="rank-schedule-label">확인된 후보 {section.rows.length}개 · 빈자리 {CANDIDATE_LIMIT - section.rows.length}개</em>
              )}
            </div>
            <button
              className="top3-badge"
              type="button"
              aria-label={section.id === 'alerts' ? '종목 알림이 보기' : `${section.title} 상위 후보 새로고침`}
              onClick={() => section.id === 'alerts' ? document.getElementById('alerts')?.scrollIntoView({ behavior: 'smooth' }) : loadConditionEndpoint(section)}
            >
              TOP3
            </button>
          </div>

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
              const observation = section.precloseReplay || row.watch || row.ranking
              const badge = row.ranking ? '순위 후보' : row.watch ? '관찰 후보' : row.relaxed ? '완화 기준' : ''
              return (
              <Fragment key={`${section.id}-${row.code || row.name}`}>
              <button
                className="rank-table-row"
                type="button"
                key={`${section.id}-${row.name}`}
                aria-expanded={!locked && expandedEvidence === `${section.id}-${row.code || row.name}`}
                onClick={() => locked
                  ? section.mode && runAnalysis(`${row.name} ${section.title} 상세 분석`, section.mode === 'JONGGA_V2' ? '분석해줘' : section.mode)
                  : setExpandedEvidence(previous => previous === `${section.id}-${row.code || row.name}` ? null : `${section.id}-${row.code || row.name}`)}
              >
                <span className="rank-name">
                  <strong>{index + 1}</strong>
                  <span className="rank-name-copy">
                    <span>{locked ? maskValue(row.name) : row.name}</span>
                    {badge && <small className="rank-candidate-label">{badge}</small>}
                    {!observation && row.captureTime && <em>포착 {row.captureTime}</em>}
                    <span className="rank-evidence-hint">검출 근거 {expandedEvidence === `${section.id}-${row.code || row.name}` ? '접기' : '펼치기'}</span>
                  </span>
                </span>
                <span data-mobile-label={section.columns[1]}>{locked ? maskValue(row.a) : row.a}</span>
                <span data-mobile-label={section.columns[2]}>{locked ? maskValue(row.b) : row.b}</span>
                <span data-mobile-label={section.columns[3]} className={row.c.startsWith('+') ? 'profit-text' : ''}>{locked ? maskValue(row.c) : row.c}</span>
              </button>
              {!locked && row.signal && expandedEvidence === `${section.id}-${row.code || row.name}` &&
                <DetectionEvidence signal={row.signal} basisAt={observation ? section.asOf : undefined}
                  onAnalyze={() => section.mode && runAnalysis(`${row.name} ${section.title} 상세 분석`, section.mode === 'JONGGA_V2' ? '분석해줘' : section.mode)} />}
              </Fragment>
              )
            })}
            {section.rows.length === 0 && (
              <div className="rank-table-empty">
                {section.latestAnalysisMessage || '조건검색 데이터가 준비되면 최신 후보가 표시됩니다.'}
              </div>
            )}
          </div>

          {section.mode && section.id !== 'alerts' && (
            <button
              className="section-endpoint-button"
              type="button"
              disabled={endpointLoading === section.id}
              onClick={() => loadConditionEndpoint(section)}
            >
              {endpointLoading === section.id ? '최신 후보 불러오는 중...' : `${section.title} 최신 후보 새로고침`}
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
              onClick={() => navigate('/history/closing-bet')}
            >
              {section.preclose ? '기존 종가매매 성과 보기' : '종가매매 추천종목 히스토리 보기'}
            </button>
          )}
        </section>
      ))}
      </div>

      <div className="home-action-grid">
        <button type="button" onClick={runUsageEndpoint}>앱 이용방법</button>
        <a className="contact-tile" href="https://open.kakao.com/o/sJVLbWUe" target="_blank" rel="noreferrer">
          <span className="kakao-mark kakao-mark-small">톡</span>
          <span>문의 하기</span>
        </a>
        <button type="button" onClick={runThemeEndpoint}>테마분석</button>
        <button type="button" onClick={runStockEndpoint}>종목분석</button>
      </div>

      <a className="community-cta contact-cta" href="https://open.kakao.com/o/sJVLbWUe" target="_blank" rel="noreferrer">
        <span className="kakao-mark">톡</span>
        <strong>카카오톡 문의 하기(클릭)</strong>
        <span className="circle-arrow">→</span>
      </a>

      <p className="investment-notice">
        투자 유의: 본 서비스의 조건검색 결과와 AI 분석은 투자 참고용 정보이며, 특정 종목의 매수/매도 추천이나 수익 보장을 의미하지 않습니다. 최종 투자 판단과 책임은 이용자 본인에게 있습니다.
      </p>

      {locked && (
        <button
          className="subscribe-sticky-cta"
          type="button"
          onClick={() => navigate('/subscribe', {
            state: {
              from: '/',
              renewal: user?.subscriptionExpired,
              message: user?.subscriptionExpired
                ? '이용권이 만료되었습니다. 재구독 신청을 해주세요.'
                : '구독하면 종목명과 진입가·목표가까지 전부 공개됩니다.',
            },
          })}
        >
          {user?.subscriptionExpired
            ? '재구독하고 전체 종목 보기'
            : '구독 플랜 선택하고 전체 종목 보기'}
        </button>
      )}

      {panelOpen && (
        <ResultPanel query={activeQuery} loading={loading} error={error} result={result} onClose={closePanel} />
      )}
      {keywordPanelOpen && (
        <KeywordSearchPanel query={keywordRequest.query} loading={keywordLoading} error={keywordError} result={keywordResult} onClose={closeKeywordPanel} onEdit={editKeywordSearch} upgrade={searchUpgrade} />
      )}
    </main>
  )
}

/** 분석 API 클라이언트 — Express 백엔드 경유 Multi-Agent */
import { API_BASE } from './config'
import { failWithApiError, notifySubscriptionGate } from './subscriptionGate'
import { withRequestDeadline } from './requestDeadline'

export interface AgentInfo {
  agent: 'chatgpt' | 'grok'
  status: 'success' | 'error' | 'skipped'
  model: string
  durationMs: number
  error?: string
}

export interface StockPick {
  name: string
  code: string
  currentPrice?: string
  targetPrice?: string
  stopLoss?: string
  action: '매수' | '매도' | '관망' | '주목'
  reason?: string
  /** DART 기반 재무 점수 0-100 (없으면 0) */
  financialScore?: number
  /** 재무 요약 (60자 이내) */
  financialSummary?: string
  quoteSource?: string | null
  quoteCheckedAt?: string | null
}

/** 에이전트 간 합의 결과 */
export interface ConsensusStock {
  name: string
  code: string
  consensusAction: string
  consensusScore: number
  mentionCount: number
  agentVotes: Record<string, { action: string; confidence: number; targetPrice?: number; stopLoss?: number }>
  averageConfidence: number
  scenarioConsensus?: {
    bull: { avgProbability: number; avgTarget?: number }
    base: { avgProbability: number; avgTarget?: number }
    bear: { avgProbability: number; avgTarget?: number }
  }
  avgTargetPrice?: number
  avgStopLoss?: number
}

export interface ConsensusResult {
  stocks: ConsensusStock[]
  overallSentiment: 'bullish' | 'neutral' | 'bearish'
  agreementScore: number
  divergences: Array<{
    stockCode: string
    stockName: string
    type: string
    agents: string[]
    details: string
  }>
  agentCount: number
}

export interface AnalysisResponse {
  content: string
  stockPicks: StockPick[]
  agents: AgentInfo[]
  hasSynthesis: boolean
  consensus?: ConsensusResult
  updatedAt: string
  isFresh: boolean
  mode: string
  metadata: {
    totalDurationMs: number
    agentsUsed: number
    agentsSucceeded: number
    publicationStatus?: 'COMPLETE' | 'PARTIAL' | 'EMPTY' | 'FAILED'
  }
}

/** 서버 응답을 프론트엔드 형식으로 변환 */
function transformResponse(data: any): AnalysisResponse {
  return {
    content: data.finalContent || '',
    stockPicks: data.stockPicks || [],
    agents: (data.round1 || []).map((r: any) => ({
      agent: r.agent,
      status: r.status,
      model: r.model,
      durationMs: r.durationMs,
      error: r.error,
    })),
    hasSynthesis: !!data.synthesis && data.synthesis.status === 'success',
    consensus: data.consensus || undefined,
    updatedAt: data.updatedAt || '',
    isFresh: !!data.updatedAt && data.isFresh === true,
    mode: data.mode || '',
    metadata: data.metadata || { totalDurationMs: 0, agentsUsed: 0, agentsSucceeded: 0 },
  }
}

/** 프리컴퓨트 결과 조회 (스케줄에 의해 미리 분석된 결과) */
export async function fetchPrecomputed(mode: string, token?: string): Promise<AnalysisResponse | null> {
  try {
    const headers: HeadersInit = {}
    if (token) headers['Authorization'] = `Bearer ${token}`
    const res = await fetch(`${API_BASE}/api/analysis/${encodeURIComponent(mode)}`, { headers })
    if (res.status === 404) return null
    // 이 함수는 실패를 삼키고 null 을 돌려준다(프리컴퓨트는 없을 수 있으므로).
    // 구독 403 까지 삼키면 만료 회원에게 아무 일도 일어나지 않으므로 먼저 신호를 보낸다.
    if (!res.ok) {
      notifySubscriptionGate(res.status, await res.text().catch(() => ''))
      throw new Error(`API error ${res.status}`)
    }
    const data = await res.json()
    return transformResponse(data)
  } catch {
    return null
  }
}

/** 종목코드 리스트로 실시간 현재가 조회 (인증 불필요) */
export async function fetchStockPrices(codes: string[]): Promise<Record<string, string>> {
  if (codes.length === 0) return {}
  try {
    const res = await fetch(`${API_BASE}/api/market/prices?codes=${codes.join(',')}`)
    if (!res.ok) return {}
    return await res.json()
  } catch {
    return {}
  }
}

function waitForPoll(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const cancel = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, 3000)
    signal.addEventListener('abort', cancel, { once: true })
  })
}

/** The server returns the report directly on a cache hit or a finished job. */
function readReport(data: any): AnalysisResponse {
  if (data.status === 'error') throw new Error(data.error || '분석 중 오류 발생')
  const report = (data.status === 'complete' || data.status === 'partial') && data.result ? data.result : data
  if (report.finalContent !== undefined || (report.mode !== undefined && Array.isArray(report.stockPicks))) {
    return transformResponse(report)
  }
  throw new Error('분석 결과를 확인하지 못했습니다. 잠시 후 다시 확인해 주세요.')
}

/** Only observe an existing job. Closing the report stops all further reads. */
async function pollJob(jobId: string, token: string | undefined, signal: AbortSignal): Promise<AnalysisResponse> {
  const headers: HeadersInit = {}
  if (token) headers.Authorization = `Bearer ${token}`
  while (true) {
    await waitForPoll(signal)
    const res = await fetch(`${API_BASE}/api/analysis/job/${encodeURIComponent(jobId)}`, {
      headers, signal, cache: 'no-store',
    })
    if (res.status === 404) throw new Error('분석 작업을 찾을 수 없습니다.')
    if (!res.ok) await failWithApiError(res)
    const data = await res.json()
    if (data.status === 'pending' || data.status === 'running') continue
    return readReport(data)
  }
}

/** A timeout or disconnect must never retry the quota-consuming POST. */
export async function fetchLiveAnalysis(query: string, mode: string, token?: string, signal?: AbortSignal): Promise<AnalysisResponse> {
  const headers: HeadersInit = { 'Content-Type': 'application/json; charset=utf-8' }
  if (token) headers.Authorization = `Bearer ${token}`
  const data = await withRequestDeadline(async requestSignal => {
    const res = await fetch(`${API_BASE}/api/analysis/live`, {
      method: 'POST', headers, body: JSON.stringify({ query, mode }), signal: requestSignal, cache: 'no-store',
    })
    if (!res.ok) await failWithApiError(res)
    return res.json()
  }, 30_000, '분석 접수 확인 시간이 초과되었습니다. 중복 요청을 피하려면 잠시 기다려 주세요.', signal)

  if (!data.jobId) return readReport(data)
  return withRequestDeadline(
    pollSignal => pollJob(data.jobId, token, pollSignal),
    180_000, '분석 결과 확인 시간이 초과되었습니다. 서버에서는 분석이 계속될 수 있습니다.', signal,
  )
}

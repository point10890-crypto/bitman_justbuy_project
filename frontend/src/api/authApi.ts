/** Auth / Subscription / Admin API 클라이언트 */
import { getSubscriptionPlan } from '../lib/subscriptionPlans'
import { API_BASE } from './config'
import { withRequestDeadline } from './requestDeadline'

export type SubscriptionPlanId = 'MONTHLY' | 'SIX_MONTHS'

export interface SubscriptionPlanDto {
  id: SubscriptionPlanId
  label: string
  months: number
  price: number
}

export interface UserDto {
  id: string
  email: string
  name: string
  role: 'USER' | 'ADMIN'
  subscription: 'FREE' | 'PENDING' | 'PRO'
  depositorName: string | null
  subscriptionRequestedAt: string | null
  lastSubscriptionRequestedAt?: string | null
  subscriptionEndDate: string | null
  subscriptionApprovedAt: string | null  // ⭐ PRO 부여일 (승인일)
  subscriptionPlan?: SubscriptionPlanId | null
  requestedSubscriptionPlan?: SubscriptionPlanId | null
  createdAt: string
  telegramLinked?: boolean
}

export interface SystemEngineStatus {
  name: string
  online: boolean
}

export interface SystemCacheStatus {
  mode: string
  status: 'valid' | 'expired' | 'missing' | string
  lastUpdated?: string | null
  elapsed?: string | null
}

export interface SystemDataSourceStatus {
  id: string
  name: string
  enabled: boolean
  credentialsConfigured: boolean
  state: 'DISABLED' | 'CREDENTIALS_MISSING' | 'RIGHTS_CHECK_REQUIRED' | 'CONFIGURED'
  message: string
}

export type AnalysisPublicationOutcome = 'COMPLETE' | 'PARTIAL' | 'EMPTY' | 'FAILED'

export interface SystemAnalysisLog {
  mode: string
  timestamp: string
  success: boolean
  outcome?: AnalysisPublicationOutcome
  durationMs?: number
  agentsUsed?: number
  agentsSucceeded?: number
  stocksFound?: number
  error?: string
}

export interface SystemAnalysisStats {
  totalAnalyses: number
  completionRate: number | null
  outcomeCounts: Record<AnalysisPublicationOutcome, number>
}

export interface FormulaDeliveryStats {
  detected: number
  sent: number
  unknown: number
  missed: number
  pending: number
}

export interface FormulaQualityDay {
  day: string
  scans: number
  partial: number
  failed: number
  cardChecks: number
  cardFailures: number
  incidents: number
  recoveries: number
  retries: number
  eight: FormulaDeliveryStats
  riemann: FormulaDeliveryStats
  issues: { code: string; count: number }[]
}

export interface FormulaQuality {
  updatedAt: number
  stale: boolean
  open: string[]
  days: FormulaQualityDay[]
}

export interface ConditionRunSummary {
  runId: string
  traceId: string
  trigger: string
  mode: string | null
  query: string | null
  status: string
  attempt: number
  startedAt: string
  updatedAt: string
  finishedAt: string | null
  errorCode: string | null
  errorMessage: string | null
  pickCount: number | null
  agentsUsed: number | null
  agentsSucceeded: number | null
}

export interface SystemStatusResponse {
  status?: string
  timestamp?: string
  engines?: SystemEngineStatus[]
  totalAgents?: number
  availableAgents?: number
  cache?: SystemCacheStatus[]
  kisAvailable?: boolean
  dataSources?: SystemDataSourceStatus[]
  analysisStats?: SystemAnalysisStats
  formulaQuality?: FormulaQuality
  recentAnalyses?: SystemAnalysisLog[]
  schedulerEnabled?: boolean
  conditionRuns?: ConditionRunSummary[]
  responseTime?: number
  error?: string
  pipeline?: unknown
  detectedStockQuality?: {
    status: string
    publishedSlots: number
    uniqueStocks: number
    scope: string
    performanceConclusion: string
    crossModeOverlap: { stockCode: string; occurrences: number }[]
    modes: { mode: string; updatedAt: string | null; counts: Record<string, number>; limitations: string[]; stocks: {
      stockCode: string; stockName: string; evidenceState: string; quoteVerified: boolean; quoteFresh: boolean
      quoteSource: string | null; quoteCheckedAt: string | null; analystCount: number
      financialEvidenceAvailable: boolean; issues: string[]
    }[] }[]
  }
  evidenceJournal?: { status: string; completed?: number; failed?: number; rejected?: number; retentionDays?: number; fileLimit?: number }
  kiwoomReadiness?: {
    status?: string
    runtimeStatus?: string
    environment?: string
    candidateLimit?: number
    maxRequestsPerSecond?: number
    queueStatus?: string
    backgroundRefreshEnabled?: boolean
    queue?: { queueDepth?: number; pendingJobs?: number; workerActive?: boolean; capacity?: number }
  }
}

export interface AuthResponse {
  token: string
  user: UserDto
}

function authHeaders(token: string): HeadersInit {
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${token}`,
  }
}

import { ApiError, notifySubscriptionGate, errorMessageOf } from './subscriptionGate'
export { ApiError } from './subscriptionGate'

// Keep a failed response associated with the session that made its request.
// A late 401 from a previous account must not sign out the current account.
const responseTokens = new WeakMap<Response, string>()

/** 401 발생 시 AuthContext에 전역 신호 전송 (순환 import 회피) */
function emitUnauthorized(token: string) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('auth:unauthorized', { detail: { token } }))
  }
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  const text = await res.text()
  if (!text) return fallback

  try {
    const json = JSON.parse(text)
    return json.error || json.message || fallback
  } catch {
    return text || fallback
  }
}

/**
 * 공통 에러 처리:
 * - 401 → 전역 unauthorized 이벤트 발송 (AuthContext가 logout 처리)
 * - 5xx → "서버에 일시적으로 연결할 수 없습니다..."
 * - 그 외 → 서버 응답 메시지
 * @param silent401 - 인증 만료 이벤트를 보내지 않는 호출에서 true
 */
async function handleError(res: Response, silent401 = false): Promise<never> {
  if (res.status === 401) {
    const token = responseTokens.get(res)
    if (!silent401 && token) emitUnauthorized(token)
    throw new ApiError(401, '인증이 만료되었습니다. 다시 로그인해주세요.')
  }
  if (res.status >= 500) {
    throw new ApiError(res.status, '서버에 일시적으로 연결할 수 없습니다. 잠시 후 다시 시도해주세요.')
  }
  // 구독 만료/대기/미구독 403 은 재구독 흐름으로 넘긴다. 이게 없으면 만료 회원이
  // 오류 문구만 보고 그 화면에 머문다.
  const body = await res.text().catch(() => '')
  const code = notifySubscriptionGate(res.status, body) ?? undefined
  throw new ApiError(res.status, errorMessageOf(body, `HTTP ${res.status}`), code)
}

/** fetch 래퍼: 네트워크 에러(TypeError) → 사용자 친화 메시지로 변환 */
async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
  const token = headers.get('Authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]
  try {
    const response = await fetch(input, init)
    if (token) responseTokens.set(response, token)
    return response
  } catch (err) {
    if (err instanceof TypeError) {
      throw new Error('네트워크 연결을 확인해주세요.')
    }
    throw err
  }
}

// ─── Auth ───

export async function registerUser(name: string, email: string, password: string): Promise<AuthResponse> {
  return withRequestDeadline(async signal => {
  const res = await apiFetch(`${API_BASE}/api/auth/register`, {
    signal,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, email, password }),
  })
  if (!res.ok) await handleError(res)
  return res.json()
  }, 20_000, '가입 응답을 확인하지 못했습니다. 이미 가입됐을 수 있으니 입력한 이메일로 먼저 로그인해 주세요.')
}

export async function loginUser(email: string, password: string, rememberMe?: boolean): Promise<AuthResponse> {
  return withRequestDeadline(async signal => {
  const res = await apiFetch(`${API_BASE}/api/auth/login`, {
    signal,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, rememberMe: !!rememberMe }),
  })
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      const message = await readErrorMessage(
        res,
        '이메일 또는 비밀번호가 올바르지 않습니다. PRO 승인된 계정 이메일로 다시 확인해주세요.',
      )
      throw new Error(
        message.includes('비밀번호')
          ? `${message} PRO 승인된 계정 이메일인지 다시 확인해주세요.`
          : message,
      )
    }
    await handleError(res)
  }
  return res.json()
  }, 20_000, '로그인 응답이 늦어지고 있습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.')
}

export async function fetchCurrentUser(token: string): Promise<UserDto> {
  return withRequestDeadline(async signal => {
  const res = await apiFetch(`${API_BASE}/api/auth/me`, {
    signal,
    headers: authHeaders(token),
  })
  // Deleted members and invalid tokens must clear all cached authentication.
  if (!res.ok) await handleError(res)
  return res.json()
  }, 20_000, '로그인 상태 확인이 지연되고 있습니다. 연결을 확인한 뒤 다시 시도해 주세요.')
}

// ─── Subscription ───

export async function fetchSubscriptionPlans(): Promise<SubscriptionPlanDto[]> {
  return withRequestDeadline(async signal => {
  const res = await apiFetch(`${API_BASE}/api/subscription/plans`, { signal })
  if (!res.ok) await handleError(res)
  return res.json()
  }, 20_000, '이용권 정보 확인이 지연되고 있습니다. 다시 확인해 주세요.')
}

export async function applySubscription(token: string, depositorName: string, plan: SubscriptionPlanId = 'MONTHLY'): Promise<UserDto> {
  return withRequestDeadline(async signal => {
  const res = await apiFetch(`${API_BASE}/api/subscription/apply`, {
    signal,
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({ depositorName, plan }),
  })
  if (!res.ok) await handleError(res)
  const data = await res.json()
  return data.user || data  // API는 { user: UserDto } 형태로 반환
  }, 20_000, '신청 응답을 확인하지 못했습니다. 이미 접수됐을 수 있으니 신청 상태를 확인해 주세요. 다시 입금하지 마세요.')
}

// ─── Admin ───

export async function fetchPendingSubscriptions(token: string): Promise<UserDto[]> {
  const res = await apiFetch(`${API_BASE}/api/admin/subscriptions/pending`, {
    headers: authHeaders(token),
    cache: 'no-store',
  })
  if (!res.ok) await handleError(res)
  return res.json()
}

export interface LedgerMonth {
  month: string
  applications: number
  firstCount: number
  renewalCount: number
  firstKrw: number
  renewalKrw: number
  rejected: number
  unconfirmed: number
}

export interface SubscriptionEntry {
  id: number
  eventType: 'APPLIED' | 'CONFIRMED' | 'APPROVED' | 'REJECTED' | 'ADJUSTED' | 'EXPIRED' | 'REVOKED'
  planId: SubscriptionPlanId | null
  renewal: boolean
  amountKrw: number | null
  recordedAt: string
  accessUntil: string | null
}

async function readJournal<T>(token: string, path: string): Promise<T[]> {
  return withRequestDeadline(async signal => {
    const response = await apiFetch(API_BASE + path, { headers: authHeaders(token), signal, cache: 'no-store' })
    if (!response.ok) await handleError(response)
    const rows = await response.json()
    if (!Array.isArray(rows)) throw new Error('구독 기록을 읽지 못했습니다.')
    return rows
  }, 12_000, '기록 조회가 지연되고 있습니다.')
}

export const fetchSubscriptionLedger = (token: string) => readJournal<LedgerMonth>(token, '/api/admin/subscriptions/ledger')
export const fetchMemberHistory = (token: string, memberId: string) =>
  readJournal<SubscriptionEntry>(token, '/api/admin/subscriptions/' + encodeURIComponent(memberId) + '/history')
export const fetchSubscriptionHistory = (token: string) => readJournal<SubscriptionEntry>(token, '/api/subscription/history')

function decision(snapshot: UserDto, approve: boolean) {
  const plan = getSubscriptionPlan(snapshot.requestedSubscriptionPlan)
  return JSON.stringify({
    requestedAt: snapshot.subscriptionRequestedAt ?? null,
    plan: plan.id,
    confirmedKrw: approve ? plan.price : undefined,
  })
}

export async function approveSubscription(token: string, userId: string, snapshot: UserDto): Promise<UserDto> {
  const res = await apiFetch(`${API_BASE}/api/admin/subscriptions/${userId}/approve`, {
    method: 'POST',
    body: decision(snapshot, true),
    headers: authHeaders(token),
  })
  if (!res.ok) await handleError(res)
  return res.json()
}

export async function rejectSubscription(token: string, userId: string, snapshot: UserDto): Promise<UserDto> {
  const res = await apiFetch(`${API_BASE}/api/admin/subscriptions/${userId}/reject`, {
    method: 'POST',
    body: decision(snapshot, false),
    headers: authHeaders(token),
  })
  if (!res.ok) await handleError(res)
  return res.json()
}

export async function fetchAllUsers(token: string): Promise<UserDto[]> {
  const res = await apiFetch(`${API_BASE}/api/admin/users`, {
    headers: authHeaders(token),
    cache: 'no-store',
  })
  if (!res.ok) await handleError(res)
  return res.json()
}

export async function revokeSubscription(token: string, userId: string): Promise<UserDto> {
  const res = await apiFetch(`${API_BASE}/api/admin/subscriptions/${userId}/revoke`, {
    method: 'POST',
    headers: authHeaders(token),
  })
  if (!res.ok) await handleError(res)
  return res.json()
}

// ─── Profile (self-service) ───

export async function updateProfile(token: string, name: string): Promise<UserDto> {
  const res = await apiFetch(`${API_BASE}/api/auth/me/profile`, {
    method: 'PUT',
    headers: authHeaders(token),
    body: JSON.stringify({ name }),
  })
  if (!res.ok) await handleError(res)
  return res.json()
}

export async function changePassword(token: string, currentPassword: string, newPassword: string): Promise<void> {
  const res = await apiFetch(`${API_BASE}/api/auth/me/password`, {
    method: 'PUT',
    headers: authHeaders(token),
    body: JSON.stringify({ currentPassword, newPassword }),
  })
  if (!res.ok) await handleError(res)
}

// ─── Admin: User Management ───

export async function adminUpdateUser(
  token: string, userId: string,
  data: { name?: string; email?: string; subscription?: string }
): Promise<UserDto> {
  const res = await apiFetch(`${API_BASE}/api/admin/users/${userId}`, {
    method: 'PUT',
    headers: authHeaders(token),
    body: JSON.stringify(data),
  })
  if (!res.ok) await handleError(res)
  return res.json()
}

export async function adminResetPassword(token: string, userId: string, newPassword: string): Promise<void> {
  const res = await apiFetch(`${API_BASE}/api/admin/users/${userId}/password`, {
    method: 'PUT',
    headers: authHeaders(token),
    body: JSON.stringify({ newPassword }),
  })
  if (!res.ok) await handleError(res)
}

// ─── Admin: System ───

export async function fetchSystemStatus(token: string): Promise<SystemStatusResponse> {
  const res = await apiFetch(`${API_BASE}/api/admin/system/status`, {
    headers: authHeaders(token),
  })
  if (!res.ok) await handleError(res)
  return res.json()
}

export interface DartFinancialProbe {
  status: string
  source: string
  evidence?: { status: string; capturedAt: string; stocks: {
    stockCode: string; status: string; issues: string[]
    facts: { businessYear: number; reportCode: string; fsDiv: string; currency: string; receiptNo: string
      period: string; cashFlowPeriod: string; operatingCashFlow: number | null; risks: string[]
      revenue?: number | null; revenueYoYPct?: number | null; operatingMarginPct?: number | null
    } | null
  }[] }
}

export async function fetchDartFinancialEvidence(token: string, stockCode: string): Promise<DartFinancialProbe> {
  if (!/^[0-9]{6}$/.test(stockCode)) throw new Error('6자리 종목코드를 입력해 주세요.')
  const controller = new AbortController()
  const deadline = setTimeout(() => controller.abort(), 20_000)
  try {
    const res = await apiFetch(`${API_BASE}/api/admin/analysis/financial-evidence/${stockCode}`, {
      headers: authHeaders(token), signal: controller.signal,
    })
    if (!res.ok) await handleError(res)
    // Keep the same deadline active until the entire response body has been read.
    return await res.json()
  } finally { clearTimeout(deadline) }
}

export interface SystemRefreshResponse {
  status: 'ok' | 'partial' | 'error' | 'complete' | 'running'
  results?: Record<string, string>
  startedAt?: string
  completedAt?: string
  jobId?: string
  message?: string
  error?: string
}

export async function refreshAllAnalysis(token: string, modes?: readonly string[]): Promise<SystemRefreshResponse> {
  const res = await apiFetch(`${API_BASE}/api/admin/system/refresh-all`, {
    method: 'POST',
    headers: authHeaders(token),
    ...(modes ? { body: JSON.stringify({ modes }) } : {}),
  })
  if (!res.ok) await handleError(res)
  const started = await res.json()
  if (!started.jobId) return started

  const deadline = Date.now() + 8 * 60_000
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 3000))
    const statusRes = await apiFetch(`${API_BASE}/api/admin/system/refresh-all/${started.jobId}`, {
      headers: authHeaders(token),
    })
    if (!statusRes.ok) await handleError(statusRes)
    const status = await statusRes.json()
    if (status.status === 'complete' || status.status === 'ok' || status.status === 'partial'
      || (status.status === 'error' && status.results)) return status
    if (status.status === 'error') throw new Error(status.error || 'Refresh failed')
  }

  return {
    ...started,
    status: 'running',
    message: 'Refresh is still running. Check system status again shortly.',
    results: {},
  }
}

export interface DeepSeekConfigStatus {
  provider: 'deepseek'
  configured: boolean
  source: string
  baseUrl: string
  model: string
  maskedKey: string | null
  updatedAt: string | null
}

export async function fetchDeepSeekConfig(token: string): Promise<DeepSeekConfigStatus> {
  const res = await apiFetch(`${API_BASE}/api/admin/ai/deepseek`, {
    headers: authHeaders(token),
  })
  if (!res.ok) await handleError(res)
  return res.json()
}

export async function saveDeepSeekConfig(
  token: string,
  data: { apiKey: string; baseUrl?: string; model?: string }
): Promise<DeepSeekConfigStatus> {
  const res = await apiFetch(`${API_BASE}/api/admin/ai/deepseek`, {
    method: 'PUT',
    headers: authHeaders(token),
    body: JSON.stringify(data),
  })
  if (!res.ok) await handleError(res)
  return res.json()
}

export async function deleteDeepSeekConfig(token: string): Promise<DeepSeekConfigStatus> {
  const res = await apiFetch(`${API_BASE}/api/admin/ai/deepseek`, {
    method: 'DELETE',
    headers: authHeaders(token),
  })
  if (!res.ok) await handleError(res)
  return res.json()
}

export async function testDeepSeekConfig(token: string, message = 'ping') {
  const res = await apiFetch(`${API_BASE}/api/admin/ai/deepseek/test`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({ message }),
  })
  if (!res.ok) await handleError(res)
  return res.json()
}

export async function expireSubscriptionsNow(token: string): Promise<{
  status: string
  asOf: string
  targetCount: number
  expiredCount: number
  failedCount: number
}> {
  const res = await apiFetch(`${API_BASE}/api/admin/subscriptions/expire-now`, {
    method: 'POST',
    headers: authHeaders(token),
  })
  if (!res.ok) await handleError(res)
  return res.json()
}


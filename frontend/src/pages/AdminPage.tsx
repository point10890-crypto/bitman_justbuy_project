import { MemberHistoryDialog, SubscriptionLedgerPanel } from '../components/app/SubscriptionJournal'
import { Children, cloneElement, isValidElement, useEffect, useMemo, useRef, useState, type FormEvent, type ReactElement, type ReactNode } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { getStoredToken, useAuth } from '../contexts/AuthContext'
import { getSubscriptionPlan } from '../lib/subscriptionPlans'
import { isSixMonthUpgradePending, subscriptionUpgradeEndDate } from '../lib/subscriptionUpgrade'
import { isSubscriptionExpired, memberTierOf, todayKst } from '../lib/memberTier'
import {
  approvalFilters, kstTimestamp, matchesFocus, memberFilters, memberOverview, membershipLabel,
  newestRequestFirst, recentRequests, requestDate, requestTimeLabel, sameSubscriptionRequest, type AdminFocus,
} from '../lib/adminMembers'
import { ApprovalDialog, MemberFilters, MemberOverview, RecentRequests } from './AdminMembership'
import { AdminFormulaQuality } from './AdminFormulaQuality'
import {
  approveSubscription,
  adminResetPassword,
  adminUpdateUser,
  expireSubscriptionsNow,
  fetchAllUsers,
  fetchPendingSubscriptions,
  fetchSystemStatus,
  fetchDartFinancialEvidence,
  refreshAllAnalysis,
  rejectSubscription,
  revokeSubscription,
  type SystemStatusResponse,
  type DartFinancialProbe,
  type UserDto,
} from '../api/authApi'

type AdminView =
  | 'dashboard'
  | 'breakout'
  | 'flow'
  | 'catalyst'
  | 'reversal'
  | 'approvals'
  | 'subscriptions'
  | 'members'
  | 'system'

type AdminMenuEntry = {
  type: 'view' | 'route' | 'external' | 'logout'
  key: string
  label: string
  desc: string
  icon: string
  tone: 'home' | 'cyan' | 'green' | 'orange' | 'violet' | 'profile' | 'blue' | 'shield' | 'purple' | 'tool' | 'chat' | 'logout'
  view?: AdminView
  route?: string
  href?: string
}

const KAKAO_URL = 'https://open.kakao.com/o/sJVLbWUe'

function subscriptionPlanSummary(user: UserDto, pending = false) {
  if (user.role === 'ADMIN') return '관리자 이용권'
  if (!pending && user.subscription === 'PRO' && !user.subscriptionEndDate) return '무기한 이용권'
  if (!pending && user.subscription === 'FREE' && !user.subscriptionApprovedAt && !user.subscriptionEndDate) return '미구독'
  const plan = getSubscriptionPlan(pending ? user.requestedSubscriptionPlan : user.subscriptionPlan)
  return `${plan.label} · ${plan.price.toLocaleString('ko-KR')}원`
}

function PendingSubscriptionPlanDetails({ user }: { user: UserDto }) {
  const summary = subscriptionPlanSummary(user, true)
  if (!isSixMonthUpgradePending(user)) return <span>{summary}</span>
  const expired = isSubscriptionExpired(user.subscriptionEndDate)

  return (
    <div>
      <strong>1개월 → 6개월 업그레이드</strong><br />
      <span>{summary} · 일시 납부</span><br />
      <small>{expired ? '기존' : '현재'} 만료일 {formatDate(user.subscriptionEndDate)}{expired ? ' · 이용 기간 종료' : '까지 이용 유지'}</small><br />
      <small>{expired ? '승인일부터 6개월 이용' : '승인 시 기존 만료일에 6개월 추가'}</small><br />
      <small>오늘 승인 시 만료일 {formatDate(subscriptionUpgradeEndDate(user.subscriptionEndDate))}</small>
    </div>
  )
}

const productMenu: AdminMenuEntry[] = [
  { type: 'route', key: 'home', label: '메인', desc: '오늘의 조건검색 홈', icon: '🏠', tone: 'home', route: '/' },
  { type: 'view', key: 'breakout', label: '단타', desc: '장중 빠른 포착 · 단기 후보', icon: '🚀', tone: 'cyan', view: 'breakout' },
  { type: 'view', key: 'reversal', label: '스윙', desc: '며칠 보유 관점 · 추세 후보', icon: '🔄', tone: 'violet', view: 'reversal' },
  { type: 'view', key: 'flow', label: '주도주', desc: '거래대금 · 시장 중심 종목', icon: '📈', tone: 'green', view: 'flow' },
  { type: 'view', key: 'catalyst', label: '테마주', desc: '공시 · 뉴스 기반 테마 후보', icon: '⚡', tone: 'orange', view: 'catalyst' },
  { type: 'route', key: 'mypage', label: '마이페이지', desc: '프로필 · 구독 관리', icon: '👤', tone: 'profile', route: '/my' },
]

const adminMenu: AdminMenuEntry[] = [
  { type: 'view', key: 'dashboard', label: '관리자 대시보드', desc: '회원 현황 · 통계', icon: '📊', tone: 'blue', view: 'dashboard' },
  { type: 'view', key: 'approvals', label: '구독 승인 / 해제', desc: '대기 승인 · PRO 해제', icon: '🛡', tone: 'shield', view: 'approvals' },
  { type: 'view', key: 'subscriptions', label: '구독 관리', desc: '등급 승인 · 만료 처리', icon: '💳', tone: 'green', view: 'subscriptions' },
  { type: 'view', key: 'members', label: '회원 관리', desc: '전체 회원 목록 · 상태', icon: '👥', tone: 'purple', view: 'members' },
  { type: 'view', key: 'system', label: '시스템 관리', desc: '서버 상태 · 리프레시', icon: '🔧', tone: 'tool', view: 'system' },
  { type: 'external', key: 'contact', label: 'AI 단톡방 입장문의', desc: '카카오톡 오픈채팅', icon: '💬', tone: 'chat', href: KAKAO_URL },
  { type: 'logout', key: 'logout', label: '로그아웃', desc: '계정에서 로그아웃', icon: '🚪', tone: 'logout' },
]

const viewMeta: Record<AdminView, { label: string; kicker: string; desc: string }> = {
  dashboard: { label: '관리자 대시보드', kicker: 'ADMIN HOME', desc: '구독 승인, 회원 상태, 시스템 상태를 한 화면에서 점검합니다.' },
  breakout: { label: '단타', kicker: 'SHORT-TERM', desc: '장중 빠르게 움직이는 단기 후보를 포착하는 메뉴입니다.' },
  reversal: { label: '스윙', kicker: 'SWING', desc: '며칠 보유 관점의 추세 후보를 포착하는 메뉴입니다.' },
  flow: { label: '주도주', kicker: 'LEADER STOCK', desc: '거래대금과 시장 중심 흐름이 강한 종목을 포착하는 메뉴입니다.' },
  catalyst: { label: '테마주', kicker: 'THEME STOCK', desc: '공시, 뉴스, 이벤트 기반의 테마 후보를 포착하는 메뉴입니다.' },
  approvals: { label: '구독 승인 / 해제', kicker: 'SUBSCRIPTION', desc: '입금 확인 후 구독 승인과 PRO 해제를 처리합니다.' },
  subscriptions: { label: '구독 관리', kicker: 'PRO PLAN', desc: '구독 만료일, 입금자명, 상태를 확인합니다.' },
  members: { label: '회원 관리', kicker: 'MEMBERS', desc: '전체 회원 목록과 권한 상태를 검색합니다.' },
  system: { label: '시스템 관리', kicker: 'SYSTEM', desc: 'KIS, 키움 REST, DART, DeepSeek, 분석 캐시 상태를 확인합니다.' },
}

const adminViewSet = new Set<AdminView>(Object.keys(viewMeta) as AdminView[])

function parseAdminView(value: string | null): AdminView {
  return value && adminViewSet.has(value as AdminView) ? value as AdminView : 'dashboard'
}

function parseAdminFocus(value: string | null): AdminFocus {
  return value && (Object.hasOwn(memberFilters, value) || Object.hasOwn(approvalFilters, value)) ? value as AdminFocus : null
}

const strategyViews: Record<Exclude<AdminView, 'dashboard' | 'approvals' | 'subscriptions' | 'members' | 'system'>, {
  mode: string
  section: string
  checks: string[]
}> = {
  breakout: {
    mode: 'BREAKOUT',
    section: 'short-term',
    checks: ['장중 강세', '거래량 증가', '단기 수익률', '단타 후보 TOP3'],
  },
  reversal: {
    mode: 'REVERSAL_EDGE',
    section: 'swing',
    checks: ['눌림목', '추세 회복', '분할 진입', '스윙 후보 TOP3'],
  },
  flow: {
    mode: 'FLOW_LEADER',
    section: 'leaders',
    checks: ['시장 중심', '기관/외국인', '거래대금', '주도주 TOP3'],
  },
  catalyst: {
    mode: 'CATALYST_BURST',
    section: 'themes',
    checks: ['공시 이벤트', '뉴스 모멘텀', '테마 확산', '테마주 TOP3'],
  },
}

function formatDate(value?: string | null) {
  if (!value) return '-'
  return new Date(kstTimestamp(value)).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul' })
}

function formatDateTime(value?: string | null) {
  if (!value) return '-'
  return new Date(kstTimestamp(value)).toLocaleString('ko-KR', {
    timeZone: 'Asia/Seoul',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function formatTime(value?: string | null) {
  if (!value) return '미갱신'
  return new Date(value).toLocaleTimeString('ko-KR', {
    timeZone: 'Asia/Seoul',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function formatRunDuration(startedAt?: string | null, finishedAt?: string | null) {
  if (!startedAt || !finishedAt) return '-'
  const started = new Date(startedAt).getTime()
  const finished = new Date(finishedAt).getTime()
  if (!Number.isFinite(started) || !Number.isFinite(finished) || finished < started) return '-'
  return `${Math.round((finished - started) / 1000)}s`
}

function runStatusTone(status?: string | null) {
  if (status === 'COMPLETE') return 'ok'
  if (status === 'PARTIAL' || status === 'EMPTY') return 'warn'
  if (status === 'FAILED' || status === 'CANCELLED' || status === 'EXPIRED') return 'warn'
  return 'pending'
}

function publicationOutcomeLabel(outcome?: string, success?: boolean) {
  const value = outcome ?? (success ? 'COMPLETE' : 'FAILED')
  const labels: Record<string, string> = { COMPLETE: '완료', PARTIAL: '부분 완료', EMPTY: '추천 없음', FAILED: '실패' }
  return labels[value] ?? value
}

function storedQuoteSourceLabel(source?: string | null) {
  switch (source) {
    case 'NAVER_FINANCE': case 'Naver Finance': return '네이버 금융'
    case 'KIS': case 'KIS OpenAPI': case 'KIS_INTSTOCK_MULTPRICE_KRX': return 'KIS OpenAPI'
    case 'KIWOOM_REST': return '키움 REST'
    case 'KIWOOM_REST_MOCK': return '키움 REST (MOCK 시장조회)'
    default: return '미확인'
  }
}

function marketQueueLabel(status?: string) {
  return ({ COLLECTING: '순차 조회 중', READY: '확인된 근거 준비됨', COOLDOWN: '호출 간격 대기', FULL: '조회 대기열 가득 참',
    DISABLED: '조회 비활성', IDLE: '조회 요청 대기' } as Record<string, string>)[status || ''] || '진행 상태 미확인'
}

function boundedMarketCount(value?: number, maximum = 128) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= maximum ? value : null
}

function runStatusLabel(status?: string | null) {
  if (!status) return '-'
  return status.replaceAll('_', ' ')
}

function runTriggerLabel(trigger?: string | null) {
  if (!trigger) return '-'
  return trigger.replaceAll('_', ' ')
}

function isMemberView(view: AdminView) {
  return view === 'dashboard' || view === 'subscriptions' || view === 'approvals' || view === 'members'
}

function matchesUserSearch(user: UserDto, rawQuery: string) {
  const q = rawQuery.trim().toLowerCase()
  if (!q) return true
  const plan = getSubscriptionPlan(user.subscription === 'PENDING' ? user.requestedSubscriptionPlan : user.subscriptionPlan)
  const fields = [
    user.name, user.email, user.id, user.depositorName, user.subscription, membershipLabel(user),
    requestDate(user), user.subscriptionEndDate,
    user.subscription === 'PENDING' || user.subscription === 'PRO' ? plan.label : null,
    user.subscription === 'PENDING' ? String(plan.price) : null,
  ].join(' ').toLowerCase()
  return q.replaceAll(',', '').split(/ +/).every(term => fields.includes(term))
}

function StatusBadge({ status }: { status: string }) {
  return <span className={`admin-status admin-status-${status.toLowerCase()}`}>{status}</span>
}

export default function AdminPage() {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const { logout } = useAuth()
  const [view, setView] = useState<AdminView>(() => parseAdminView(searchParams.get('view')))
  const [focus, setFocus] = useState<AdminFocus>(() => parseAdminFocus(searchParams.get('focus')))
  const [menuOpen, setMenuOpen] = useState(false)
  const [users, setUsers] = useState<UserDto[]>([])
  const [today, setToday] = useState(todayKst)
  const [historyMember, setHistoryMember] = useState<UserDto | null>(null)
  const [ledgerRevision, setLedgerRevision] = useState(0)
  const [approval, setApproval] = useState<UserDto | null>(null)
  const [memberDataReady, setMemberDataReady] = useState(false)
  const actionLock = useRef(false)
  const requestVersion = useRef(0)
  const systemVersion = useRef(0)
  const [systemStatus, setSystemStatus] = useState<SystemStatusResponse | null>(null)
  const [financialProbeCode, setFinancialProbeCode] = useState('028670')
  const [financialProbe, setFinancialProbe] = useState<DartFinancialProbe | null>(null)
  const [financialProbeBusy, setFinancialProbeBusy] = useState(false)
  const [financialProbeError, setFinancialProbeError] = useState('')
  const [refreshResults, setRefreshResults] = useState<Record<string, string>>({})
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [actionId, setActionId] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const [editingUser, setEditingUser] = useState<UserDto | null>(null)
  const [editForm, setEditForm] = useState({ name: '', email: '', subscription: 'FREE' })
  const [resetPassword, setResetPassword] = useState('')
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null)
  const [lastRefreshLabel, setLastRefreshLabel] = useState('관리자 데이터')

  const markRefreshed = (label: string) => {
    setLastRefreshLabel(label)
    setLastRefreshedAt(new Date().toISOString())
  }

  const loadUsers = async (showSpinner = true) => {
    const token = getStoredToken()
    if (!token) return false
    const version = ++requestVersion.current
    if (showSpinner) setLoading(true)
    try {
      // One snapshot keeps counts and rows together. Recheck pending requests immediately before a decision.
      const all = await fetchAllUsers(token)
      if (version !== requestVersion.current) return false
      setUsers(all)
      setToday(todayKst())
      setMemberDataReady(true)
      return true
    } catch (error) {
      if (version !== requestVersion.current) return false
      setMemberDataReady(false)
      setMessage(error instanceof Error ? error.message : '관리자 데이터를 불러오지 못했습니다.')
      return false
    } finally {
      if (version === requestVersion.current) setLoading(false)
    }
  }

  const loadSystem = async () => {
    const token = getStoredToken()
    if (!token) return false
    const version = ++systemVersion.current
    try {
      const status = await fetchSystemStatus(token)
      if (systemVersion.current !== version) return false
      setSystemStatus(status)
      return true
    } catch (error) {
      if (systemVersion.current !== version) return false
      setSystemStatus({ error: error instanceof Error ? error.message : '시스템 상태 조회 실패' })
      return false
    }
  }

  const checkFinancialSource = async (event: FormEvent) => {
    event.preventDefault()
    const token = getStoredToken()
    if (!token || financialProbeBusy) return
    setFinancialProbeBusy(true); setFinancialProbeError(''); setFinancialProbe(null)
    try { setFinancialProbe(await fetchDartFinancialEvidence(token, financialProbeCode.trim())) }
    catch { setFinancialProbeError('재무 근거를 확인하지 못했습니다. 종목코드와 서버 설정을 확인해 주세요.') }
    finally { setFinancialProbeBusy(false) }
  }
  const financialPeriodLabel = (value: string) => ({ HALF_YEAR_YTD: '반기 누적', QUARTER_1: '1분기', QUARTER_3: '3분기', FULL_YEAR: '연간' }[value]
    || value.replace(/^[0-9]{4} 사업연도 /, '') || '기간 미확인')

  useEffect(() => {
    const bootstrap = async () => {
      const results = await Promise.all([loadUsers(), loadSystem()])
      if (results.every(Boolean)) markRefreshed('관리자 데이터')
    }
    bootstrap()
    const updateDay = () => setToday(todayKst())
    const timer = window.setInterval(updateDay, 60_000)
    window.addEventListener('focus', updateDay)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', updateDay)
    }
  }, [])

  const previousView = useRef(view)
  useEffect(() => {
    if (previousView.current === view) return
    previousView.current = view
    setHistoryMember(null)
    setApproval(null)
    if (view === 'system') loadSystem()
    if (isMemberView(view)) void loadUsers(false).then(ok => {
      if (ok) markRefreshed('회원 및 구독')
    })
  }, [view])

  useEffect(() => {
    if (view !== 'system') return
    const refresh = async () => {
      if (document.hidden || actionLock.current) return
      if (await loadSystem()) markRefreshed('시스템 상태')
    }
    const timer = window.setInterval(refresh, 60_000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [view])

  useEffect(() => {
    if (!isMemberView(view) || approval || editingUser || historyMember || actionId) return
    const refresh = async () => {
      if (document.hidden || actionLock.current) return
      if (await loadUsers(false)) {
        markRefreshed('회원 및 구독')
        if (view === 'dashboard') setLedgerRevision(value => value + 1)
      }
    }
    const timer = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [view, approval, editingUser, historyMember, actionId])

  useEffect(() => {
    const nextView = parseAdminView(searchParams.get('view'))
    const nextFocus = parseAdminFocus(searchParams.get('focus'))
    if (nextView !== view) setView(nextView)
    if (nextFocus !== focus) setFocus(nextFocus)
  }, [focus, searchParams, view])

  useEffect(() => {
    if (!menuOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [menuOpen])

  const stats = useMemo(() => memberOverview(users, today), [users, today])
  const recent = useMemo(() => view === 'dashboard' ? recentRequests(users) : [], [users, view])
  const filteredUsers = useMemo(() => {
    if (!isMemberView(view) || view === 'dashboard') return []
    const rows = users.filter(user => matchesFocus(user, focus, today) && matchesUserSearch(user, search))
    if (view === 'members' && !focus) return rows
    return rows.filter(user => user.role === 'USER' && (view !== 'approvals' || user.subscription === 'PENDING'))
      .sort((a, b) => {
        if (focus === 'expiring' && a.subscriptionEndDate !== b.subscriptionEndDate) {
          return a.subscriptionEndDate!.localeCompare(b.subscriptionEndDate!)
        }
        return newestRequestFirst(a, b)
      })
  }, [users, search, focus, today, view])

  const goAdminView = (nextView: AdminView, nextSearch = '', nextFocus: AdminFocus = null) => {
    setView(nextView)
    setFocus(nextFocus)
    setMenuOpen(false)
    setMessage('')
    setEditingUser(null)
    setApproval(null)
    setSearch(nextSearch)
    const nextParams: Record<string, string> = {}
    if (nextView !== 'dashboard') nextParams.view = nextView
    if (nextFocus) nextParams.focus = nextFocus
    setSearchParams(nextParams)
  }

  const runAction = async (user: UserDto, action: 'approve' | 'reject' | 'revoke') => {
    if (user.role !== 'USER' || !memberDataReady || actionId || actionLock.current) return
    if (action === 'approve' && (approval !== user || !user.depositorName?.trim())) return
    if (action === 'reject' || action === 'revoke') {
      const actionLabel = action === 'reject' ? '구독 신청을 반려' : 'PRO 구독을 해제'
      const ok = window.confirm(
        `${user.name} 회원의 ${actionLabel}할까요?\n\n회원의 앱 접근 권한이 바뀔 수 있습니다.`
      )
      if (!ok) return
    }

    const token = getStoredToken()
    if (!token) return
    actionLock.current = true
    setActionId(user.id)
    setMessage('')
    try {
      const latest = action === 'revoke' ? await fetchAllUsers(token) : await fetchPendingSubscriptions(token)
      if (!sameSubscriptionRequest(user, latest.find(member => member.id === user.id))) {
        await loadUsers(false)
        setMessage('신청 또는 회원 정보가 변경되어 처리를 중단했습니다. 최신 내역을 다시 확인해 주세요.')
        return
      }
      if (action === 'approve') await approveSubscription(token, user.id, user)
      if (action === 'reject') await rejectSubscription(token, user.id, user)
      if (action === 'revoke') await revokeSubscription(token, user.id)
      const label = { approve: '입금 확인 및 승인', reject: '신청 반려', revoke: '구독 해제' }[action]
      const updated = await loadUsers(false)
      if (view === 'dashboard') setLedgerRevision(value => value + 1)
      setMessage(`${user.name} 회원 · ${label} 완료.${updated ? '' : ' 목록을 다시 불러와 주세요.'}`)
      if (updated) markRefreshed('회원/구독 데이터')
    } catch (error) {
      await loadUsers(false)
      setMessage(`${error instanceof Error ? error.message : '처리 결과를 확인할 수 없습니다.'} 재처리 전 현재 구독 상태를 확인해 주세요.`)
    } finally {
      setApproval(null)
      setActionId(null)
      actionLock.current = false
    }
  }

  const startEditUser = (user: UserDto) => {
    setEditingUser(user)
    setEditForm({ name: user.name, email: user.email, subscription: user.role === 'ADMIN' ? 'PRO' : user.subscription })
    setResetPassword('')
    setMessage('')
  }

  const saveEditedUser = async (event: FormEvent) => {
    event.preventDefault()
    const token = getStoredToken()
    if (!token || !editingUser || actionId || !memberDataReady) return
    const changingGrade = editingUser.role !== 'ADMIN' && editForm.subscription !== editingUser.subscription
    if (changingGrade && (editingUser.subscription === 'PENDING' || editForm.subscription === 'PENDING')) return
    if (changingGrade && editForm.subscription === 'FREE'
      && !window.confirm(`${editingUser.name} 회원의 이용권을 해제할까요? 즉시 유료 분석 접근이 중단됩니다.`)) return
    if (changingGrade && editForm.subscription === 'PRO'
      && !window.confirm(`${editingUser.name} 회원에게 수동으로 이용권을 부여할까요? 입금 확인 내역은 기록되지 않습니다.`)) return
    setActionId(editingUser.id)
    setMessage('')
    try {
      if (changingGrade) {
        const latest = (await fetchAllUsers(token)).find(user => user.id === editingUser.id)
        if (!sameSubscriptionRequest(editingUser, latest)) {
          setEditingUser(null)
          await loadUsers(false)
          setMessage('회원 정보가 변경되었습니다. 상태를 다시 확인해 주세요.')
          return
        }
      }
      await adminUpdateUser(token, editingUser.id, {
        name: editForm.name.trim(),
        email: editForm.email.trim().toLowerCase(),
        ...(changingGrade
          ? { subscription: editForm.subscription } : {}),
      })
      setMessage(`${editForm.name} 회원 정보가 저장되었습니다.`)
      setEditingUser(null)
      await loadUsers()
      markRefreshed('회원/구독 데이터')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '회원 정보 저장에 실패했습니다.')
    } finally {
      setActionId(null)
    }
  }

  const resetEditedUserPassword = async () => {
    const token = getStoredToken()
    if (!token || !editingUser || actionId) return
    if (!resetPassword.trim()) {
      setMessage('초기화할 새 비밀번호를 입력해 주세요.')
      return
    }
    setActionId(`${editingUser.id}-password`)
    setMessage('')
    try {
      await adminResetPassword(token, editingUser.id, resetPassword.trim())
      setResetPassword('')
      setMessage(`${editingUser.name} 회원의 비밀번호가 초기화되었습니다.`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '비밀번호 초기화에 실패했습니다.')
    } finally {
      setActionId(null)
    }
  }

  const refreshSystem = async (modes?: readonly string[]) => {
    const token = getStoredToken()
    if (!token) return
    setActionId('system-refresh')
    setMessage('분석 캐시를 갱신하고 있습니다.')
    try {
      const result = await refreshAllAnalysis(token, modes)
      const results = result.results || {}
      setRefreshResults(previous => modes ? { ...previous, ...results } : results)
      const values = Object.values(results)
      const succeeded = values.filter(value => value === 'success' || value === 'empty').length
      const failed = values.length - succeeded
      setMessage(result.status === 'running'
        ? '분석이 계속 실행 중입니다. 시스템 상태를 다시 확인해 주세요.'
        : values.length === 0 ? '분석 갱신 결과를 확인하지 못했습니다. 시스템 상태를 확인해 주세요.'
        : failed === 0 ? `분석 캐시 ${succeeded}개 모드 갱신 완료.`
        : succeeded === 0 ? `분석 캐시 갱신 실패: ${failed}개 모드. 실패 원인을 확인해 주세요.`
        : `분석 캐시 일부 갱신: 성공 ${succeeded}개, 실패 ${failed}개. 실패한 모드만 재시도할 수 있습니다.`)
      await loadSystem()
      markRefreshed('시스템/검색식 캐시')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '시스템 갱신에 실패했습니다.')
    } finally {
      setActionId(null)
    }
  }

  const runExpiryNow = async () => {
    const ok = window.confirm(
      '만료일이 지난 PRO 구독을 즉시 FREE로 전환할까요?\n\n운영 회원 권한이 변경되는 작업입니다.'
    )
    if (!ok) return

    const token = getStoredToken()
    if (!token) return
    setActionId('expire-now')
    setMessage('')
    try {
      const result = await expireSubscriptionsNow(token)
      setMessage(`만료 처리 완료: 대상 ${result.targetCount}명, 전환 ${result.expiredCount}명, 실패 ${result.failedCount}명`)
      await loadUsers()
      await loadSystem()
      markRefreshed('구독 만료 데이터')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '구독 만료 처리에 실패했습니다.')
    } finally {
      setActionId(null)
    }
  }

  const handleMenu = (item: AdminMenuEntry) => {
    setMenuOpen(false)
    if (item.type === 'view' && item.view) {
      goAdminView(item.view)
      return
    }
    if (item.type === 'route' && item.route) {
      navigate(item.route)
      return
    }
    if (item.type === 'external' && item.href) {
      window.open(item.href, '_blank', 'noopener,noreferrer')
      return
    }
    if (item.type === 'logout') {
      logout()
      window.location.replace('/landing')
    }
  }

  const openHomeSection = (section: string) => {
    navigate(`/#${section}`)
  }

  const refreshCurrentView = async () => {
    const label = view === 'system'
      ? '시스템 상태'
      : view === 'dashboard'
        ? '관리자 데이터'
        : '회원/구독 데이터'
    if (view === 'dashboard') setLedgerRevision(value => value + 1)
    setActionId('admin-refresh')
    setMessage(`${label} 새로고침 중입니다...`)
    try {
      const ok = view === 'system'
        ? await loadSystem()
        : view === 'dashboard'
          ? (await Promise.all([loadUsers(false), loadSystem()])).every(Boolean)
          : await loadUsers(false)
      if (ok) {
        markRefreshed(label)
        setMessage(`${label} 새로고침 완료 · ${formatTime(new Date().toISOString())} 기준`)
      } else {
        setMessage(`${label} 새로고침 중 일부 항목을 확인하지 못했습니다.`)
      }
    } finally {
      setActionId(null)
    }
  }

  const meta = viewMeta[view]
  const failedRefreshModes = Object.keys(refreshResults).filter(mode => refreshResults[mode] !== 'success' && refreshResults[mode] !== 'empty')
  const onlineAgents = systemStatus?.engines?.filter(engine => engine.online).length ?? 0
  const totalAgents = systemStatus?.engines?.length ?? systemStatus?.totalAgents ?? 0
  const cacheList = systemStatus?.cache ?? []
  const conditionRuns = systemStatus?.conditionRuns ?? []
  const latestRun = conditionRuns[0]
  const runningRunCount = conditionRuns.filter(run => !['COMPLETE', 'PARTIAL', 'EMPTY', 'FAILED', 'CANCELLED', 'EXPIRED'].includes(run.status)).length
  const staleCacheCount = cacheList.filter(item => item.status !== 'valid').length
  const cacheSummary = cacheList.length
    ? `${cacheList.length - staleCacheCount}/${cacheList.length} valid`
    : 'cache pending'
  const systemCards = [
    {
      name: 'KIS 조건검색',
      value: systemStatus?.kisAvailable ? 'ONLINE' : 'CHECK',
      desc: systemStatus?.kisAvailable ? '실시간/랭킹 API 사용 가능' : 'KIS 키 또는 호출 상태 확인 필요',
      tone: systemStatus?.kisAvailable ? 'ok' : 'warn',
    },
    {
      name: 'AI 엔진',
      value: `${onlineAgents}/${totalAgents || '-'}`,
      desc: systemStatus?.engines?.map(engine => `${engine.name}:${engine.online ? 'on' : 'off'}`).join(' · ') || '엔진 상태 대기',
      tone: onlineAgents > 0 ? 'ok' : 'warn',
    },
    {
      name: '조건검색 캐시',
      value: cacheSummary,
      desc: cacheList.map(item => `${item.mode} ${item.status}${item.elapsed ? ` ${item.elapsed}` : ''}`).join(' · ') || '캐시 상태 대기',
      tone: staleCacheCount === 0 && cacheList.length > 0 ? 'ok' : 'warn',
    },
    {
      name: '스케줄러',
      value: systemStatus?.schedulerEnabled ? 'ACTIVE' : 'OFF',
      desc: systemStatus?.responseTime != null ? `응답 ${systemStatus.responseTime}ms` : '스케줄러 상태 대기',
      tone: systemStatus?.schedulerEnabled ? 'ok' : 'warn',
    },
    {
      name: 'ConditionRun',
      value: latestRun ? runStatusLabel(latestRun.status) : 'READY',
      desc: latestRun
        ? `${latestRun.mode || '-'} · ${runTriggerLabel(latestRun.trigger)} · ${formatTime(latestRun.updatedAt)}`
        : 'No observed condition run yet',
      tone: runningRunCount > 0 ? 'pending' : latestRun?.status === 'FAILED' ? 'warn' : 'ok',
    },
  ]
  const isRefreshing = actionId === 'admin-refresh'
  const refreshSummary = view === 'system'
    ? `${onlineAgents}/${totalAgents || '-'} AI 엔진 · 캐시 ${cacheSummary}`
    : memberDataReady ? `일반 회원 ${stats.total}명 · 승인 대기 ${stats.pending}건 · 이용 중 ${stats.active}명` : '회원 현황 미확인'

  return (
    <main className={`admin-page${menuOpen ? ' admin-menu-open' : ''}`}>
      <header className="admin-mobile-topbar">
        <button
          className="admin-mobile-menu-button"
          type="button"
          aria-label="관리 메뉴 열기"
          aria-controls="admin-menu-drawer"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen(true)}
        >
          <span />
          <span />
          <span />
        </button>
        <div>
          <strong>{meta.label}</strong>
          <span>{meta.kicker}</span>
        </div>
        <AdminRefreshButton busy={isRefreshing} lastRefreshedAt={lastRefreshedAt} onRefresh={refreshCurrentView} />
      </header>

      <button
        className="admin-menu-backdrop"
        type="button"
        aria-label="관리 메뉴 닫기"
        onClick={() => setMenuOpen(false)}
      />

      <aside className="admin-sidebar" id="admin-menu-drawer" aria-label="관리자 메뉴">
        <div className="admin-brand">
          <span className="admin-brand-mark">B</span>
          <div>
            <strong>BitMan 운영센터</strong>
            <span>AI CONDITION ADMIN</span>
          </div>
          <button className="admin-sidebar-close" type="button" aria-label="관리 메뉴 닫기" onClick={() => setMenuOpen(false)}>닫기</button>
        </div>

        <AdminMenuGroup items={productMenu} activeView={view} onSelect={handleMenu} />

        <div className="admin-menu-divider">
          <span>관리</span>
        </div>

        <AdminMenuGroup items={adminMenu} activeView={view} onSelect={handleMenu} />

        <div className="admin-menu-status">
          <span />
          <strong>분석 엔진</strong>
          <em>{totalAgents ? `${onlineAgents}/${totalAgents} 연결` : '상태 미확인'}</em>
        </div>
      </aside>

      <section className="admin-workspace">
        <header className="admin-topbar">
          <div>
            <p>{meta.kicker}</p>
            <h1>{meta.label}</h1>
            <span>{meta.desc}</span>
          </div>
          <AdminRefreshButton busy={isRefreshing} lastRefreshedAt={lastRefreshedAt} onRefresh={refreshCurrentView} />
        </header>

        {historyMember && <MemberHistoryDialog member={historyMember} onClose={() => setHistoryMember(null)} />}
        {approval && <ApprovalDialog user={approval} busy={!!actionId} onCancel={() => setApproval(null)}
          onConfirm={() => runAction(approval, 'approve')} />}
        {message && <div role="status" className="admin-message">{message}</div>}

        <div className={`admin-refresh-status${isRefreshing ? ' is-refreshing' : ''}`}>
          <span />
          <strong>{isRefreshing ? '새로고침 중...' : `${lastRefreshLabel} · ${formatTime(lastRefreshedAt)} 기준`}</strong>
          <em>{refreshSummary}</em>
        </div>

        {view !== 'system' && !memberDataReady && (
          <div role="status" className="admin-message">{loading ? '회원 현황을 불러오는 중입니다.' : '회원 현황을 불러올 수 없습니다. 새로고침해 주세요.'}</div>
        )}

        {view === 'dashboard' && (
          <>
            {memberDataReady && <MemberOverview stats={stats} today={today} onSelect={filter => {
              if (filter === 'pending') goAdminView('approvals')
              else if (filter === 'new' || filter === 'renewal') goAdminView('approvals', '', filter)
              else goAdminView('subscriptions', '', filter)
            }} />}
            {memberDataReady && <RecentRequests users={recent} busy={!!actionId}
              onOpen={() => goAdminView('subscriptions')} onApprove={setApproval} onHistory={setHistoryMember} />}
            <SubscriptionLedgerPanel revision={ledgerRevision} />

            <div className="admin-dashboard-grid">
              {Object.entries(strategyViews).map(([key, strategy]) => (
                <button className="admin-strategy-card" type="button" key={key} onClick={() => goAdminView(key as AdminView)}>
                  <span>{strategy.mode}</span>
                  <strong>{viewMeta[key as AdminView].label}</strong>
                  <p>{viewMeta[key as AdminView].desc}</p>
                </button>
              ))}
            </div>

            <div className="admin-task-list">
              <button type="button" onClick={() => goAdminView('members')}>
                <strong>회원 관리</strong>
                <span>계정 검색 및 프로필 수정</span>
              </button>
              <button type="button" onClick={() => goAdminView('subscriptions', '', 'expiring')}>
                <strong>만료 예정 확인</strong>
                <span>오늘부터 7일 이내, 만료일순</span>
              </button>
              <button type="button" onClick={() => goAdminView('system')}>
                <strong>시스템 점검</strong>
                <span>분석 캐시 {cacheSummary}</span>
              </button>
            </div>
          </>
        )}

        {view in strategyViews && (
            <AdminPanel title={`${meta.label} 관리`} description={meta.desc}>
              <div className="admin-strategy-detail">
                <div>
                <span>조건검색식 엔드포인트</span>
                <strong>/api/analysis/{strategyViews[view as keyof typeof strategyViews].mode}</strong>
                <p>실시간 조건검색 분석 호출: /api/analysis/live</p>
              </div>
              <div>
                <span>검색식 체크리스트</span>
                <ul>
                  {strategyViews[view as keyof typeof strategyViews].checks.map(check => <li key={check}>{check}</li>)}
                </ul>
              </div>
            </div>
            <div className="admin-action-row">
              <button type="button" onClick={() => openHomeSection(strategyViews[view as keyof typeof strategyViews].section)}>
                사용자 화면에서 확인
              </button>
              <button type="button" disabled={actionId === 'system-refresh'} onClick={() => refreshSystem([strategyViews[view as keyof typeof strategyViews].mode])}>
                분석 캐시 새로고침
              </button>
            </div>
          </AdminPanel>
        )}

        {view === 'approvals' && memberDataReady && (
          <>
            <AdminPanel title="입금 확인" description="은행 거래 내역에서 입금자명과 금액을 확인한 후 승인하세요.">
              <div className="admin-approval-total">
                <span>전체 {stats.pending}건 · 입금 확인 필요액</span>
                <strong>{stats.amount.toLocaleString('ko-KR')}원</strong>
              </div>
              <MemberFilters approvals stats={stats} focus={focus} onChange={filter => goAdminView('approvals', search, filter)} />
              <AdminToolbar search={search} onSearch={setSearch} placeholder="회원명, 이메일, 입금자명, 신청액, ID 검색" />
              <div className="admin-result-summary" data-sort="pending-requested-at-desc-v3">
                최근 구독 신청순 (한국 시간) · 승인 대기 검색 결과 {filteredUsers.length}명 / 전체 {stats.pending}명
              </div>
              <AdminTable
                columns={['신청 시각', '회원', '입금자명', '신청 플랜 / 금액', '상태', '액션']} sortColumn="신청 시각" sortOrder="descending"
                emptyText={loading ? '불러오는 중입니다.' : search.trim() ? '검색된 승인 대기 회원이 없습니다.' : '승인 대기 회원이 없습니다.'}
              >
                {filteredUsers.map(user => (
                  <tr key={user.id}>
                    <td className="admin-request-time">{requestTimeLabel(user)}</td>
                    <td><div><strong>{user.name}</strong><small className="admin-ident">{user.email}</small></div></td>
                    <td><b>{user.depositorName || '확인 필요'}</b></td>
                    <td><PendingSubscriptionPlanDetails user={user} /></td>
                    <td><span>{membershipLabel(user)}</span></td>
                    <td className="admin-row-actions">
                      <button className="admin-confirm" disabled={!!actionId} onClick={() => setApproval(user)}>승인</button>
                      <button className="admin-decline" disabled={!!actionId} onClick={() => runAction(user, 'reject')}>반려</button>
                      <button type="button" disabled={!!actionId} onClick={() => setHistoryMember(user)}>처리 내역</button>
                    </td>
                  </tr>
                ))}
              </AdminTable>
            </AdminPanel>

            <button type="button" className="admin-member-link" onClick={() => goAdminView('subscriptions', search, 'active')}>
              이용 중인 회원 조회 및 구독 해제
            </button>
          </>
        )}

        {view === 'subscriptions' && memberDataReady && (
          <AdminPanel title="구독 관리" description="관리자를 제외한 일반 회원입니다. 연장 대기 중에도 만료일 당일까지 이용할 수 있습니다.">
            <MemberFilters stats={stats} focus={focus} onChange={filter => goAdminView('subscriptions', search, filter)} />
            <AdminToolbar search={search} onSearch={setSearch} placeholder="회원명, 이메일, 입금자명, ID 검색" />
            {focus === 'expiring' && <div className="admin-filter-banner">한국 시간 기준 오늘부터 7일 이내에 만료되는 이용권입니다. 만료일이 가까운 순서로 표시합니다.</div>}
            <div className="admin-result-summary admin-subscription-summary" role="status">
              <span>구독 목록 {filteredUsers.length}명 / 일반 회원 {stats.total}명</span>
              <span>{focus === 'expiring' ? '만료일이 가까운 순' : '최근 구독 신청순 · 시각 미기록은 마지막'} (한국 시간)</span>
            </div>
            <div className="admin-action-row admin-subscription-actions">
              <button type="button" disabled={!!actionId} onClick={runExpiryNow}>만료 구독 즉시 처리</button>
              <button type="button" onClick={() => goAdminView('approvals', search)}>승인 대기 보기</button>
            </div>
            <AdminTable columns={['신청 시각', '회원', '입금자명', '이용권', '만료일', '이용 상태', '관리']}
              sortColumn={focus === 'expiring' ? '만료일' : '신청 시각'} sortOrder={focus === 'expiring' ? 'ascending' : 'descending'} emptyText="조건에 맞는 회원이 없습니다.">
              {filteredUsers.map(user => (
                <tr key={user.id}>
                  <td className="admin-request-time">{requestDate(user) || user.subscription === 'PENDING' ? requestTimeLabel(user) : '—'}</td>
                  <td><div><strong>{user.name}</strong><small className="admin-ident">{user.email}</small></div></td>
                  <td>{user.depositorName || '-'}</td>
                  <td><div>
                    {user.subscription === 'PENDING' ? <PendingSubscriptionPlanDetails user={user} /> : subscriptionPlanSummary(user)}
                  </div></td>
                  <td><div>
                    {formatDate(user.subscriptionEndDate)}
                    {user.subscriptionApprovedAt && <small className="admin-ident">승인 {formatDate(user.subscriptionApprovedAt)}</small>}
                  </div></td>
                  <td><span>{membershipLabel(user)}</span></td>
                  <td className="admin-row-actions">
                    <button type="button" disabled={!!actionId} onClick={() => setHistoryMember(user)}>처리 내역</button>
                    {user.subscription === 'PENDING' && <button className="admin-confirm" disabled={!!actionId} onClick={() => setApproval(user)}>입금 확인</button>}
                    {user.subscription === 'PRO' && memberTierOf(user) === 'ACTIVE' && (
                      <button className="admin-decline" disabled={!!actionId} onClick={() => runAction(user, 'revoke')}>구독 해제</button>
                    )}
                    <button disabled={!!actionId} onClick={() => startEditUser(user)}>수정</button>
                  </td>
                </tr>
              ))}
            </AdminTable>
            {editingUser && <AdminUserEditor
              user={editingUser}
              form={editForm}
              password={resetPassword}
              actionId={actionId}
              onFormChange={setEditForm}
              onPasswordChange={setResetPassword}
              onSave={saveEditedUser}
              onResetPassword={resetEditedUserPassword}
              onCancel={() => setEditingUser(null)}
            />}
          </AdminPanel>
        )}

        {view === 'members' && memberDataReady && (
          <AdminPanel title="회원 관리" description="전체 목록에는 관리자가 포함됩니다. 이용 상태별 필터는 일반 회원 기준입니다.">
            <MemberFilters stats={stats} focus={focus} onChange={filter => goAdminView('members', search, filter)} />
            <AdminToolbar search={search} onSearch={setSearch} placeholder="회원명, 이메일, 입금자명, ID 검색" />
            <div className="admin-result-summary">
              {focus === 'expiring' ? '만료일이 가까운 순 · ' : focus ? '최근 구독 신청순 · ' : ''}
              회원 검색 결과 {filteredUsers.length}명 / 전체 {users.length}명
            </div>
            <AdminTable columns={['회원ID', '회원', '이메일', '역할', '구독', '가입일', '액션']} emptyText="회원이 없습니다.">
              {filteredUsers.map(user => (
                <tr key={user.id}>
                  <td className="mono-cell">{user.id.slice(0, 8)}</td>
                  <td>{user.name}</td>
                  <td>{user.email}</td>
                  <td>{user.role}</td>
                  <td><div><StatusBadge status={user.subscription} /><small className="admin-ident">{membershipLabel(user)}</small>
                    {(user.subscription === 'PENDING' || requestDate(user)) && <small className="admin-ident">신청 {requestTimeLabel(user)}</small>}
                  </div></td>
                  <td>{formatDate(user.createdAt)}</td>
                  <td className="admin-row-actions">
                    <button disabled={!!actionId} onClick={() => startEditUser(user)}>수정</button>
                    {user.role === 'ADMIN' ? (
                      <span className="admin-protected-label">관리자 보호</span>
                    ) : user.subscription === 'PENDING' ? (
                      <button className="admin-confirm" disabled={!!actionId} onClick={() => setApproval(user)}>입금 확인</button>
                    ) : user.subscription === 'PRO' && memberTierOf(user) === 'ACTIVE' ? (
                      <button className="admin-decline" disabled={!!actionId} onClick={() => runAction(user, 'revoke')}>해제</button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </AdminTable>
            {editingUser && <AdminUserEditor
              user={editingUser}
              form={editForm}
              password={resetPassword}
              actionId={actionId}
              onFormChange={setEditForm}
              onPasswordChange={setResetPassword}
              onSave={saveEditedUser}
              onResetPassword={resetEditedUserPassword}
              onCancel={() => setEditingUser(null)}
            />}
          </AdminPanel>
        )}

        {view === 'system' && (
          <AdminPanel title="시스템 관리" description="KIS, 키움 REST, DART, DeepSeek, 검색식 캐시 상태를 확인합니다.">
            <div className="system-grid">
              {systemCards.map(card => (
                <div className={`system-card system-card-${card.tone}`} key={card.name}>
                  <span>{card.name}</span>
                  <strong>{systemStatus?.error ? '확인 필요' : card.value}</strong>
                  <p>{systemStatus?.error || card.desc}</p>
                </div>
              ))}
            </div>
            {systemStatus && <AdminFormulaQuality report={systemStatus.formulaQuality} />}
            <section aria-label="신규 데이터 소스 준비 상태">
              <div className="admin-run-summary">
                <strong>신규 데이터 소스 준비 상태</strong>
                <span>실제 조회 결과는 조건검색에서 확인</span>
              </div>
              <AdminTable columns={['데이터 소스', '기능 설정', '자격 정보', '준비 상태', '확인 사항']} emptyText="데이터 소스 준비 상태 대기">
                {(systemStatus?.dataSources ?? []).map(source => <tr key={source.id}>
                  <td>{source.name}</td>
                  <td>{source.enabled ? '활성' : '비활성'}</td>
                  <td>{source.credentialsConfigured ? '설정됨' : '필요'}</td>
                  <td>{{ DISABLED: '사용 안 함', CREDENTIALS_MISSING: '자격 정보 필요', RIGHTS_CHECK_REQUIRED: '이용 권한 확인 필요', CONFIGURED: '설정 확인' }[source.state] || source.state}</td>
                  <td>{source.message}</td>
                </tr>)}
              </AdminTable>
            </section>
            {systemStatus?.kiwoomReadiness && <section aria-label="키움 시장 근거 조회 진행">
              <div className="admin-run-summary"><strong>키움 시장 근거 조회 진행</strong>
                <span>{marketQueueLabel(systemStatus.kiwoomReadiness.queueStatus)}</span></div>
              {boundedMarketCount(systemStatus.kiwoomReadiness.candidateLimit, 20) !== null && <p>
                교차 조회 최대 {systemStatus.kiwoomReadiness.candidateLimit}종목
                {boundedMarketCount(systemStatus.kiwoomReadiness.maxRequestsPerSecond, 5) !== null
                  && ` · 초당 최대 ${systemStatus.kiwoomReadiness.maxRequestsPerSecond}회`}</p>}
              {boundedMarketCount(systemStatus.kiwoomReadiness.queue?.pendingJobs) !== null && <p>
                남은 조회 {systemStatus.kiwoomReadiness.queue?.pendingJobs}건
                {typeof systemStatus.kiwoomReadiness.queue?.workerActive === 'boolean'
                  && ` · ${systemStatus.kiwoomReadiness.queue.workerActive ? '작업 실행 중' : '작업 대기'}`}</p>}
              <p>확인된 근거부터 사용합니다. 대기 중인 값은 조건 판정에 포함하지 않습니다.</p>
            </section>}
            <section aria-label="DART 전체 재무 연결 점검">
              <div className="admin-run-summary"><strong>DART 전체 재무 연결 점검</strong><span>버튼을 눌렀을 때 한 종목만 조회</span></div>
              <form onSubmit={checkFinancialSource} className="admin-run-summary">
                <label>점검할 6자리 종목코드 <input aria-label="재무 점검 종목코드" value={financialProbeCode} onChange={event => setFinancialProbeCode(event.target.value)} maxLength={6} pattern="[0-9]{6}" required /></label>
                <button type="submit" disabled={financialProbeBusy}>{financialProbeBusy ? '재무 근거 확인 중' : 'DART 재무 연결 점검'}</button>
              </form>
              {financialProbeError && <p role="alert">{financialProbeError}</p>}
              {financialProbe && <div role="status">
                <p>{['COMPLETE', 'AVAILABLE', 'PARTIAL'].includes(financialProbe.status) ? '실제 재무 근거 조회 결과' : '재무 근거 미확인'} · {formatDateTime(financialProbe.evidence?.capturedAt)}</p>
                {(financialProbe.evidence?.stocks ?? []).map(stock => <div key={stock.stockCode}>
                  <strong>{stock.stockCode} · {stock.facts ? '원계정 근거 확인' : '원계정 미확인'}</strong>
                  {stock.facts && <><p>{stock.facts.businessYear}년 · {financialPeriodLabel(stock.facts.period)} · {stock.facts.fsDiv === 'CFS' ? '연결' : '별도'} · {stock.facts.currency}</p>
                    <p>영업 현금흐름 {stock.facts.operatingCashFlow != null && Number.isSafeInteger(stock.facts.operatingCashFlow)
                      ? `${stock.facts.operatingCashFlow.toLocaleString('ko-KR')}원` : '미확인 또는 정밀 표시 불가'} · {financialPeriodLabel(stock.facts.cashFlowPeriod)}</p>
                    <p>접수번호 {stock.facts.receiptNo} · 최신 보고서 여부와 실제 접수일은 별도 확인이 필요합니다.</p></>}
                  {stock.issues.length > 0 && <p>확인 필요 항목 {stock.issues.length}개 · 일부 계정·기간·현금흐름은 미확인일 수 있습니다.</p>}
                </div>)}
              </div>}
            </section>
            {systemStatus?.detectedStockQuality && <section aria-label="검출 종목 근거 품질">
              <div className="admin-run-summary"><strong>검출 종목 근거 품질</strong>
                <span>표시 항목 {systemStatus.detectedStockQuality.publishedSlots}개 · 서로 다른 종목 {systemStatus.detectedStockQuality.uniqueStocks}개</span></div>
              <p>{systemStatus.detectedStockQuality.scope}</p>
              <p>{systemStatus.detectedStockQuality.performanceConclusion}</p>
              {systemStatus.detectedStockQuality.crossModeOverlap.length > 0 && <p>
                여러 모드에 반복된 종목: {systemStatus.detectedStockQuality.crossModeOverlap.map(item => `${item.stockCode} (${item.occurrences}회)`).join(' · ')}. 모드가 달라도 독립적인 선택지는 아닐 수 있습니다.
              </p>}
              <AdminTable columns={['모드', '종목', '근거 상태', '시세 검증', '분석 참여', '확인 사항']} emptyText="저장된 검출 종목 없음">
                {systemStatus.detectedStockQuality.modes.flatMap(mode => mode.stocks.map((stock, index) => <tr key={`${mode.mode}-${stock.stockCode}-${index}`}>
                  <td>{{ BREAKOUT: '단타', REVERSAL_EDGE: '스윙', FLOW_LEADER: '주도주', CATALYST_BURST: '테마주' }[mode.mode] || mode.mode}</td>
                  <td>{stock.stockName} ({stock.stockCode})</td>
                  <td>{{ LIMITED_EVIDENCE: '근거 보완 필요', STALE: '오래된 저장 근거', REVIEW_REQUIRED: '검증 필요' }[stock.evidenceState] || stock.evidenceState}</td>
                  <td>{stock.quoteVerified ? '저장 시세 확인' : '출처 확인 필요'}<br /><span>시세 출처 {storedQuoteSourceLabel(stock.quoteSource)}</span><br />{stock.quoteFresh ? '허용시간 이내 조회' : '재조회 필요'}<br />{formatDateTime(stock.quoteCheckedAt)}</td>
                  <td>{stock.analystCount}개 에이전트</td>
                  <td>{stock.issues.map(issue => ({
                    FINANCIAL_EVIDENCE_MISSING: '구조화 재무 근거 없음', CONSENSUS_UNAVAILABLE: '합의 근거 없음',
                    SINGLE_ANALYST_SUPPORT: '복수 분석 참여 부족', PARTIAL_AGENT_FAILURE: '일부 에이전트 실패', AGENT_ACTION_DISAGREEMENT: '에이전트 판단에 이견 있음',
                    STALE_QUOTE_OR_ANALYSIS: '저장 시세·분석 재확인 필요', QUOTE_PROVENANCE_INVALID: '시세 출처·시각 검증 실패',
                    DUPLICATE_STOCK_CODE: '같은 모드 내 중복 종목', TECHNICAL_AND_FLOW_COVERAGE_REQUIRES_REVIEW: '기술·수급 근거 범위 확인 필요',
                    MODEL_PRICE_LEVELS_UNVALIDATED: '목표·손절은 검증 전 AI 제시값', INVALID_TARGET_STOP_DIRECTION: '목표·손절 방향 확인 필요',
                    REWARD_RISK_BELOW_ONE: '목표 상승폭보다 손절 하락폭이 큼',
                  }[issue] || issue)).join(' · ')}</td>
                </tr>))}
              </AdminTable>
              {systemStatus.evidenceJournal && <p>근거 감사 기록 {systemStatus.evidenceJournal.completed ?? 0}건 · 저장 실패 {systemStatus.evidenceJournal.failed ?? 0}건
                {' · '}최대 {systemStatus.evidenceJournal.retentionDays ?? 30}일 · 최대 {systemStatus.evidenceJournal.fileLimit ?? 1000}건 보관</p>}
            </section>}
            <section aria-label="분석 실행 결과">
              <div className="admin-run-summary">
                <strong>분석 실행 결과</strong>
                <span>{systemStatus?.analysisStats && systemStatus.analysisStats.totalAnalyses > 0 && systemStatus.analysisStats.completionRate != null
                  ? `전체 완료율 ${systemStatus.analysisStats.completionRate}%` : '실행 결과 대기'}</span>
              </div>
              {systemStatus?.analysisStats && <p>
                완료 {systemStatus.analysisStats.outcomeCounts.COMPLETE} · 부분 완료 {systemStatus.analysisStats.outcomeCounts.PARTIAL}
                {' · '}추천 없음 {systemStatus.analysisStats.outcomeCounts.EMPTY} · 실패 {systemStatus.analysisStats.outcomeCounts.FAILED}
              </p>}
              <AdminTable columns={['모드', '결과', '추천', '에이전트', '시각', '오류 분류']} emptyText="분석 실행 결과 없음">
                {(systemStatus?.recentAnalyses ?? []).map((analysis, index) => <tr key={`${analysis.timestamp}-${index}`}>
                  <td>{analysis.mode}</td>
                  <td>{publicationOutcomeLabel(analysis.outcome, analysis.success)}</td>
                  <td>{analysis.stocksFound ?? '-'}</td>
                  <td>{analysis.agentsUsed != null ? `${analysis.agentsSucceeded ?? 0}/${analysis.agentsUsed}` : '-'}</td>
                  <td>{formatDateTime(analysis.timestamp)}</td>
                  <td>{analysis.error || '-'}</td>
                </tr>)}
              </AdminTable>
            </section>
            <div className="admin-run-summary">
              <strong>ConditionRun timeline</strong>
              <span>{runningRunCount > 0 ? `${runningRunCount} active` : 'No active run'}</span>
            </div>
            <AdminTable
              columns={['Run', 'Mode', 'Trigger', 'Status', 'Picks', 'Agents', 'Duration', 'Updated', '실패 원인']}
              emptyText="No condition runs observed yet."
            >
              {conditionRuns.map(run => (
                <tr key={run.runId}>
                  <td className="mono-cell">{run.traceId || run.runId.slice(0, 8)}</td>
                  <td>{run.mode || '-'}</td>
                  <td>{runTriggerLabel(run.trigger)}</td>
                  <td><span className={`admin-run-status admin-run-${runStatusTone(run.status)}`}>{runStatusLabel(run.status)}</span></td>
                  <td>{run.pickCount ?? '-'}</td>
                  <td>{run.agentsUsed != null ? `${run.agentsSucceeded ?? 0}/${run.agentsUsed}` : '-'}</td>
                  <td>{formatRunDuration(run.startedAt, run.finishedAt)}</td>
                  <td>{formatDateTime(run.updatedAt)}</td>
                  <td>{run.errorMessage || run.errorCode ? <><strong>{run.errorCode || '실행 실패'}</strong><br /><span>{run.errorMessage}</span></> : '-'}</td>
                </tr>
              ))}
            </AdminTable>
            {Object.keys(refreshResults).length > 0 && <section className="admin-refresh-results" aria-label="분석 캐시 갱신 결과">
              <h3>분석 캐시 갱신 결과</h3>
              <AdminTable columns={['모드', '결과']} emptyText="갱신 결과 없음">
                {Object.entries(refreshResults).map(([mode, result]) => <tr key={mode}>
                  <td>{mode}</td><td>{result === 'success' ? '성공' : result === 'empty' ? '추천 없음' : result}</td>
                </tr>)}
              </AdminTable>
              {failedRefreshModes.length > 0 && <button className="admin-secondary-action" type="button" disabled={actionId === 'system-refresh'}
                onClick={() => refreshSystem(failedRefreshModes)}>실패한 모드만 재시도</button>}
            </section>}
            <button className="admin-primary-action" type="button" disabled={actionId === 'system-refresh'} onClick={() => refreshSystem()}>
              조건검색식 / 분석 캐시 새로고침
            </button>
            <button className="admin-secondary-action" type="button" disabled={actionId === 'expire-now'} onClick={runExpiryNow}>
              구독 만료 배치 즉시 실행
            </button>
          </AdminPanel>
        )}
      </section>
    </main>
  )
}

function AdminUserEditor({
  user,
  form,
  password,
  actionId,
  onFormChange,
  onPasswordChange,
  onSave,
  onResetPassword,
  onCancel,
}: {
  user: UserDto
  form: { name: string; email: string; subscription: string }
  password: string
  actionId: string | null
  onFormChange: (form: { name: string; email: string; subscription: string }) => void
  onPasswordChange: (value: string) => void
  onSave: (event: FormEvent) => void
  onResetPassword: () => void
  onCancel: () => void
}) {
  const editor = useRef<HTMLFormElement>(null)
  useEffect(() => {
    editor.current?.scrollIntoView?.({ block: 'center' })
    editor.current?.querySelector('input')?.focus({ preventScroll: true })
  }, [user.id])

  return (
    <form className="admin-user-editor" ref={editor} onSubmit={onSave}>
      <div className="admin-user-editor-head">
        <div>
          <strong>{user.name}</strong>
          <span>{user.email}</span>
        </div>
        <button type="button" onClick={onCancel}>닫기</button>
      </div>

      <div className="admin-user-editor-grid">
        <label>
          <span>회원명</span>
          <input required value={form.name} onChange={event => onFormChange({ ...form, name: event.target.value })} />
        </label>
        <label>
          <span>이메일</span>
          <input required type="email" value={form.email} onChange={event => onFormChange({ ...form, email: event.target.value })} />
        </label>
        <label>
          <span>등급</span>
          <select
            aria-label="등급"
            value={form.subscription}
            disabled={user.role === 'ADMIN' || user.subscription === 'PENDING'}
            onChange={event => onFormChange({ ...form, subscription: event.target.value })}
          >
            <option value="FREE">FREE</option>
            {user.subscription === 'PENDING' && <option value="PENDING">승인 대기</option>}
            <option value="PRO">PRO</option>
          </select>
          {user.role === 'ADMIN' && <em>관리자 계정은 PRO 상태로 고정됩니다.</em>}
          {user.subscription === 'PENDING' && <em>신청은 입금 확인 화면에서 승인하거나 반려하세요.</em>}
          {user.subscription === 'FREE' && form.subscription === 'PRO' && <em>수동 권한 부여는 입금 확인 내역에 포함되지 않습니다.</em>}
        </label>
      </div>

      <div className="admin-user-editor-actions">
        <button type="submit" disabled={!!actionId}>회원정보 저장</button>
      </div>

      <div className="admin-password-reset">
        <label>
          <span>새 비밀번호</span>
          <input
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={event => onPasswordChange(event.target.value)}
            placeholder="대/소문자+숫자+특수문자 12자 이상"
          />
        </label>
        <button type="button" disabled={!!actionId} onClick={onResetPassword}>
          비밀번호 초기화
        </button>
      </div>
    </form>
  )
}

function AdminMenuGroup({
  items,
  activeView,
  onSelect,
}: {
  items: AdminMenuEntry[]
  activeView: AdminView
  onSelect: (item: AdminMenuEntry) => void
}) {
  return (
    <nav className="admin-menu-list">
      {items.map(item => (
        <button
          className={`admin-menu-item admin-menu-${item.tone}${item.view === activeView ? ' active' : ''}`}
          type="button"
          key={item.key}
          onClick={() => onSelect(item)}
        >
          <span className="admin-menu-icon">{item.icon}</span>
          <span className="admin-menu-copy">
            <strong>{item.label}</strong>
            <em>{item.desc}</em>
          </span>
        </button>
      ))}
    </nav>
  )
}

function AdminPanel({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <section className="admin-panel">
      <div className="admin-panel-header">
        <div>
          <h2>{title}</h2>
          <p>{description}</p>
        </div>
      </div>
      {children}
    </section>
  )
}

function AdminRefreshButton({
  busy,
  lastRefreshedAt,
  onRefresh,
}: {
  busy: boolean
  lastRefreshedAt: string | null
  onRefresh: () => void
}) {
  return (
    <button className={`admin-refresh-button${busy ? ' is-refreshing' : ''}`} type="button" disabled={busy} onClick={onRefresh}>
      <strong>{busy ? '갱신중' : '새로고침'}</strong>
      <span>{busy ? '데이터 확인' : `${formatTime(lastRefreshedAt)} 기준`}</span>
    </button>
  )
}

function AdminToolbar({ search, onSearch, placeholder }: { search: string; onSearch: (value: string) => void; placeholder: string }) {
  return (
    <div className="admin-toolbar">
      <input type="search" aria-label="회원 검색" value={search} onChange={event => onSearch(event.target.value)} placeholder={placeholder} />
      {search && <button type="button" className="admin-member-link" onClick={() => onSearch('')}>검색 지우기</button>}
    </div>
  )
}

function AdminTable({
  columns, sortColumn, sortOrder,
  children,
  emptyText,
}: {
  columns: string[]
  sortColumn?: string
  sortOrder?: 'ascending' | 'descending'
  children: ReactNode
  emptyText: string
}) {
  const hasRows = Array.isArray(children) ? children.length > 0 : !!children
  const labeledRows = hasRows ? labelAdminTableRows(children, columns) : null

  return (
    <div className="admin-table-wrap">
      <table className={sortColumn ? 'admin-table admin-request-table' : 'admin-table'}>
        <thead>
          <tr>{columns.map(column => <th key={column} aria-sort={column === sortColumn ? sortOrder : undefined}>{column}
            {column === sortColumn && <span aria-hidden="true">{sortOrder === 'ascending' ? ' ↑' : ' ↓'}</span>}
          </th>)}</tr>
        </thead>
        <tbody>
          {hasRows ? labeledRows : (
            <tr>
              <td colSpan={columns.length} className="admin-empty">{emptyText}</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}

function labelAdminTableRows(children: ReactNode, columns: string[]) {
  return Children.map(children, row => {
    if (!isValidElement(row)) return row

    const rowElement = row as ReactElement<any>

    return cloneElement(rowElement, {
      children: Children.map(rowElement.props.children, (cell, index) => {
        if (!isValidElement(cell)) return cell

        const cellElement = cell as ReactElement<any>
        const existingLabel = cellElement.props['data-label']

        return cloneElement(cellElement, {
          'data-label': existingLabel || columns[index] || '',
        })
      }),
    })
  })
}

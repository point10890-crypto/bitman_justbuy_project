import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { PWAInstallPrompt } from '../components/app/PWAInstallPrompt'
import { SubscriptionApproval } from '../components/app/SubscriptionApproval'
import { SubscriptionPaymentDetails } from '../components/app/SubscriptionPaymentDetails'
import { SubscriptionExpiredNotice } from '../components/app/SubscriptionExpiredNotice'
import { SubscriptionUpgradeDetails } from '../components/app/SubscriptionUpgradeDetails'
import { useAuth } from '../contexts/AuthContext'
import { isSubscriptionExpired, memberTierOf } from '../lib/memberTier'
import { canUpgradeToSixMonths, isSixMonthUpgradePending } from '../lib/subscriptionUpgrade'
import { SUBSCRIPTION_BANK_ACCOUNT } from '../lib/subscriptionPayment'
import { fetchSubscriptionPlans, type SubscriptionPlanDto, type SubscriptionPlanId } from '../api/authApi'
import {
  authPath, formatWon, getSubscriptionPlan, SUBSCRIPTION_PLANS,
  subscribePath, subscriptionPlanFromSearch, validateSubscriptionPlans,
} from '../lib/subscriptionPlans'
import './SubscribePage.css'

const { accountNumber: BANK_ACCOUNT, bankName: BANK_NAME, accountHolder: ACCOUNT_HOLDER } = SUBSCRIPTION_BANK_ACCOUNT
const KAKAO_URL = 'https://open.kakao.com/o/sJVLbWUe'

function PlanFeature({ children }: { children: React.ReactNode }) {
  return <li><span aria-hidden="true">✓</span><strong>{children}</strong></li>
}

function SubscriptionActions({ onManage, onLogout }: { onManage: () => void; onLogout: () => void }) {
  return (
    <div className="subscription-secondary-actions">
      <PWAInstallPrompt variant="compact" showWhenDismissed label="앱 설치" />
      <button type="button" onClick={onManage}>내 계정 관리</button>
      <button type="button" onClick={onLogout}>로그아웃</button>
    </div>
  )
}

function BankAccountBox({ copied, onCopy }: { copied: boolean; onCopy: () => void }) {
  return (
    <div className="bank-box">
      <div>
        <span>입금 계좌</span>
        <strong>{BANK_NAME} {BANK_ACCOUNT}</strong>
        <small>예금주 {ACCOUNT_HOLDER}</small>
      </div>
      <button type="button" onClick={onCopy}>{copied ? '복사됨' : '계좌 복사'}</button>
    </div>
  )
}

function SubscriptionLogo({ onClick }: { onClick: () => void }) {
  return (
    <button className="bitman-logo-lockup auth-logo" type="button" onClick={onClick}>
      <span className="bitman-logo-mark">B<i /><em /></span>
      <span className="bitman-logo-copy">
        <strong><span>BitMan</span> 오늘 뭐사?</strong>
        <small>AI STOCK ANALYSIS ENGINE</small>
      </span>
    </button>
  )
}

function SubscriptionSteps({ current }: { current: 1 | 2 | 3 }) {
  return (
    <ol className="subscription-steps subscription-flow-steps" aria-label="구독 진행 순서">
      {['플랜 선택', '입금 · 신청', '승인 후 이용'].map((label, index) => (
        <li key={label} aria-current={current === index + 1 ? 'step' : undefined}
          className={current === index + 1 ? 'active' : current > index + 1 ? 'done' : ''}>
          <strong>{index + 1}</strong><span>{label}</span>
        </li>
      ))}
    </ol>
  )
}

export default function SubscribePage() {
  const navigate = useNavigate()
  const location = useLocation()
  const { user, isLoading, applySubscription, refreshUser, logout } = useAuth()
  const [depositorName, setDepositorName] = useState(user?.depositorName || user?.name || '')
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState('')
  const [recovery, setRecovery] = useState<'none' | 'check' | 'retry'>('none')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [catalog, setCatalog] = useState<readonly SubscriptionPlanDto[]>(SUBSCRIPTION_PLANS)
  const [catalogReady, setCatalogReady] = useState(false)
  const [catalogError, setCatalogError] = useState('')
  const [catalogAttempt, setCatalogAttempt] = useState(0)
  const submitting = useRef(false)
  const copyTimeout = useRef<ReturnType<typeof setTimeout> | null>(null)
  const routeState = location.state as { message?: string; renewal?: boolean; renewalPending?: boolean; expiredEndDate?: string } | null
  const params = new URLSearchParams(location.search)
  const tier = user ? memberTierOf(user) : 'NONE'
  const pending = user?.subscription === 'pending' || !!user?.subscriptionRenewalPending
  const [pendingSeen, setPendingSeen] = useState(pending)
  const lastPendingEnd = useRef(pending ? user?.subscriptionEndDate : undefined)
  const unchangedPeriod = pendingSeen && !!lastPendingEnd.current && user?.subscriptionEndDate === lastPendingEnd.current
  const expired = tier === 'EXPIRED' && !pending
  const selectedId = expired && !params.has('plan')
    ? getSubscriptionPlan(user?.subscriptionPlan).id
    : subscriptionPlanFromSearch(location.search)
  const selectedPlan = catalog.find(plan => plan.id === selectedId) || getSubscriptionPlan(selectedId)
  const monthly = getSubscriptionPlan('MONTHLY')
  const activePro = tier === 'ACTIVE'
  // 만료로 자동 이동한 뒤 서버에서 이미 연장된 기한을 받으면 재입금을 안내하지 않는다.
  const renewedAfterRedirect = activePro && !pending && !!routeState?.expiredEndDate
    && !!user?.subscriptionEndDate && user.subscriptionEndDate > routeState.expiredEndDate
  const unlimitedAccess = user?.role === 'ADMIN' || (activePro && !user?.subscriptionEndDate)
  const renewal = !!routeState?.renewal || !!routeState?.renewalPending || params.get('renewal') === '1' || expired
    || (activePro && params.has('plan'))
  const upgrading = selectedId === 'SIX_MONTHS' && canUpgradeToSixMonths(user)

  useEffect(() => {
    if (isLoading || !expired) return
    if (!params.has('plan') || params.get('renewal') !== '1') {
      navigate(subscribePath(selectedId, true), { replace: true, state: location.state })
    }
  }, [isLoading, expired, location.search, location.state, selectedId, navigate])

  useEffect(() => {
    if (pending || unlimitedAccess || renewedAfterRedirect || isLoading) return
    let cancelled = false
    setCatalogReady(false)
    setCatalogError('')
    fetchSubscriptionPlans().then(plans => {
      if (cancelled) return
      if (!validateSubscriptionPlans(plans)) throw new Error('이용권 가격을 확인할 수 없습니다. 다시 확인해 주세요.')
      setCatalog(plans)
      setCatalogReady(true)
    }).catch(err => {
      if (!cancelled) setCatalogError(err instanceof Error ? err.message : '이용권 정보를 불러오지 못했습니다.')
    })
    return () => { cancelled = true }
  }, [catalogAttempt, pending, unlimitedAccess, renewedAfterRedirect, isLoading])

  useLayoutEffect(() => {
    if (pending || pendingSeen) document.scrollingElement?.scrollTo?.({ top: 0, behavior: 'instant' })
  }, [pending, pendingSeen])

  useEffect(() => {
    if (pending) {
      lastPendingEnd.current = user?.subscriptionEndDate
      setPendingSeen(true)
      setRecovery('none')
      setError('')
    }
    if (activePro && !pending && !unchangedPeriod && (pendingSeen || !renewal)) navigate('/', { replace: true })
  }, [activePro, pending, pendingSeen, renewal, navigate, unchangedPeriod, user?.subscriptionEndDate])

  useEffect(() => {
    if (user) setDepositorName(user.depositorName || user.name)
  }, [user?.id])

  useEffect(() => () => {
    if (copyTimeout.current) clearTimeout(copyTimeout.current)
  }, [])

  const handleLogout = () => { logout(); window.location.replace('/landing') }
  const copyAccount = async () => {
    setCopyError('')
    setCopied(false)
    try {
      await navigator.clipboard.writeText(BANK_ACCOUNT)
      setCopied(true)
      if (copyTimeout.current) clearTimeout(copyTimeout.current)
      copyTimeout.current = setTimeout(() => setCopied(false), 1600)
    } catch { setCopyError('계좌를 복사하지 못했습니다. 위 계좌번호를 직접 확인해 주세요.') }
  }
  const selectPlan = (plan: SubscriptionPlanId) => {
    navigate(subscribePath(plan, renewal), { replace: true, state: routeState })
    setError('')
  }
  const recheckApplication = async () => {
    if (submitting.current) return
    if (!navigator.onLine) { setError('인터넷에 연결한 후 신청 상태를 확인해 주세요.'); return }
    submitting.current = true
    setLoading(true)
    try {
      await refreshUser({ requireFresh: true })
      setError('')
      setRecovery('retry')
    } catch {
      setError('신청 상태를 확인하지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.')
    } finally {
      submitting.current = false
      setLoading(false)
    }
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (!user || pending || unlimitedAccess || !catalogReady || submitting.current || recovery === 'check') return
    setError('')
    if (!navigator.onLine) { setError('오프라인입니다. 인터넷에 연결한 후 다시 신청해 주세요.'); return }
    if (!depositorName.trim()) { setError('입금자명을 입력해 주세요.'); return }
    try {
      setRecovery('none')
      submitting.current = true
      setLoading(true)
      await applySubscription(depositorName.trim(), selectedId)
      if (activePro) navigate('/my', { replace: true })
    } catch (err) {
      setError(err instanceof Error ? err.message : '구독 신청에 실패했습니다.')
      // The server may have committed even if its response was lost. Read the
      // current state; never automatically repeat the application POST.
      setRecovery('check')
      try { await refreshUser() } catch { /* The manual status check remains available. */ }
    }
    finally { submitting.current = false; setLoading(false) }
  }

  if (isLoading) return <main className="route-loading"><div /></main>
  if (unlimitedAccess || renewedAfterRedirect) return <Navigate to="/" replace />

  if (!pending && activePro && unchangedPeriod) {
    return (
      <main className="subscription-page subscription-flow-page">
        <section className="subscription-card pending">
          <SubscriptionLogo onClick={() => navigate('/')} />
          <h1>기존 이용 기간이 유지됩니다</h1>
          <p role="status">연장 신청이 종료됐으며 만료일은 {user?.subscriptionEndDate} 그대로입니다. 입금하셨다면 다시 송금하지 말고 처리 내역을 확인해 주세요.</p>
          <Link className="auth-submit" to="/my">내 구독 처리 내역 확인</Link>
          <a className="subscription-contact" href={KAKAO_URL} target="_blank" rel="noreferrer">입금 · 승인 문의</a>
          <Link className="subscription-preview" to="/">현재 이용권으로 분석 계속하기</Link>
        </section>
      </main>
    )
  }

  if (pending && user) {
    const requested = getSubscriptionPlan(user.requestedSubscriptionPlan)
    const upgradePending = isSixMonthUpgradePending(user)
    const expiredRenewal = !!(user.subscriptionApprovedAt || user.subscriptionEndDate) && isSubscriptionExpired(user.subscriptionEndDate)
    return (
      <main className="subscription-page subscription-flow-page">
        <section className="subscription-card pending">
          <SubscriptionLogo onClick={() => navigate(activePro ? '/' : '/landing')} />
          <SubscriptionSteps current={3} />
          <h1>{upgradePending ? '6개월 업그레이드 승인 대기 중' : activePro ? '구독 연장 승인 대기 중' : expiredRenewal ? '재구독 승인 대기 중' : '구독 승인 대기 중'}</h1>
          <p>입금 확인 후 {requested.label} 이용권이 활성화됩니다. {activePro ? '현재 이용권은 남은 기간 동안 계속 이용할 수 있습니다.' : '승인되면 자동으로 앱 홈으로 연결됩니다.'}</p>
          <SubscriptionApproval />
          {activePro && <Link className="subscription-preview" to="/">현재 이용권으로 분석 계속하기</Link>}
          {upgradePending && <SubscriptionUpgradeDetails endDate={user.subscriptionEndDate} pending />}
          <SubscriptionPaymentDetails plan={user.requestedSubscriptionPlan} depositorName={user.depositorName} />
          <a className="subscription-contact" href={KAKAO_URL} target="_blank" rel="noreferrer">입금 · 승인 문의</a>
          <SubscriptionActions onManage={() => navigate('/my')} onLogout={handleLogout} />
        </section>
      </main>
    )
  }

  return (
    <main className="subscription-page subscription-flow-page">
      <section className="subscription-card">
        <SubscriptionLogo onClick={() => navigate(user ? '/' : '/landing')} />
        <SubscriptionSteps current={user ? 2 : 1} />
        <div className="subscription-checkout">
          <div className="subscription-choice">
            <div className="subscription-title">
              <h1>{upgrading ? '6개월 이용권 업그레이드' : expired ? '재구독 신청' : renewal ? '이용권 연장' : 'BitMan 구독'}</h1>
              <p>{upgrading ? '현재 이용 기간을 유지하면서 6개월 이용권을 추가하세요.' : expired ? '이용 기간과 입금자명을 확인하고 재구독을 신청하세요.' : '이용 기간을 선택하고, 입금 후 신청하면 전체 분석 결과를 볼 수 있습니다.'}</p>
            </div>
            {expired && <SubscriptionExpiredNotice plan={user?.subscriptionPlan} endDate={user?.subscriptionEndDate} />}
            {pendingSeen
              ? <div className="subscription-route-message" role="status">현재 승인 대기 중인 신청이 없습니다. 입금하셨다면 다시 송금하지 말고 구독 문의로 확인해 주세요.</div>
              : !expired && routeState?.message && <div className="subscription-route-message">{routeState.message}</div>}
            {activePro && renewal && !upgrading && <p className="subscription-renewal-note">남은 이용 기간에 선택한 기간이 더해집니다. 승인 대기 중에도 현재 이용권은 유지됩니다.</p>}
            <fieldset className="subscription-plan-options" disabled={loading}>
              <legend>이용권 선택</legend>
              {catalog.map(plan => (
                <label key={plan.id} className={`subscription-plan-option${selectedId === plan.id ? ' selected' : ''}`}>
                  <input type="radio" name="subscriptionPlan" value={plan.id} checked={selectedId === plan.id} onChange={() => selectPlan(plan.id)} />
                  <span className="subscription-plan-period">{plan.label}</span>
                  {plan.id === 'SIX_MONTHS' && <span className="subscription-plan-saving">{formatWon(monthly.price * plan.months - plan.price)} 절약</span>}
                  <strong>{formatWon(plan.price)}</strong>
                  <small>{plan.id === 'SIX_MONTHS' ? `월 ${formatWon(plan.price / plan.months)}꼴 · 일시 납부` : '1개월 이용 · 일시 납부'}</small>
                </label>
              ))}
            </fieldset>
            <p className="subscription-terms">두 이용권의 기능은 같습니다. 한 번만 납부하며 자동 결제는 없습니다.</p>
            {upgrading && <SubscriptionUpgradeDetails endDate={user?.subscriptionEndDate} />}
            {!expired && !upgrading && <ul className="subscription-features">
              <PlanFeature>단타·스윙·눌림목 반등·주도주·테마주·종가매매 후보 확인</PlanFeature>
              <PlanFeature>종목별 검출 근거와 위험 요인 확인</PlanFeature>
              <PlanFeature>시세·수급·공시를 활용한 AI 요약</PlanFeature>
            </ul>}
          </div>
          <div className="subscription-checkout-action">
            <div className="subscription-price" aria-live="polite">
              <span>{selectedPlan.label} {user ? '입금 금액' : '이용 금액'}</span>
              <strong>{formatWon(selectedPlan.price)}</strong>
            </div>
            <p className="subscription-start">{activePro
              ? '승인 시점에 유효한 기존 이용권의 만료일에 선택한 기간을 더합니다.'
              : '계좌이체 후 신청하면 관리자가 입금을 확인합니다. 승인일부터 이용 기간이 시작됩니다.'}</p>
            {catalogError ? <div className="subscription-catalog-error" role="alert"><p>{catalogError} 확인 전에는 입금하지 마세요.</p><button type="button" onClick={() => setCatalogAttempt(attempt => attempt + 1)}>이용권 다시 확인</button></div>
              : !catalogReady && <p className="subscription-note" role="status">이용권 정보를 확인하고 있습니다.</p>}
            {!user ? (
              <div className="subscription-guest-actions">
                <p>가입은 무료입니다. 선택한 {selectedPlan.label} 이용권은 가입 후 그대로 이어집니다.</p>
                <Link className="auth-submit" to={authPath('register', selectedId, renewal)}>무료 회원가입 후 구독 신청</Link>
                <Link className="subscription-login-link" to={authPath('login', params.has('plan') ? selectedId : undefined, renewal)}>이미 계정이 있나요? 로그인</Link>
              </div>
            ) : (
              <>
                {catalogReady && <BankAccountBox copied={copied} onCopy={copyAccount} />}
                {copyError && <p className="auth-error" role="alert">{copyError}</p>}
                {error && <div className="auth-error" role="alert">{error}</div>}
                {recovery !== 'none' && <div className="subscription-recover">
                  <p role="status">{recovery === 'check'
                    ? '신청이 이미 접수됐을 수 있습니다. 다시 입금하지 말고 먼저 신청 상태를 확인해 주세요.'
                    : '입금했다면 다시 송금하지 마세요. 접수 여부가 불분명하면 구독 문의로 확인해 주세요.'}</p>
                  <button type="button" disabled={loading} onClick={recheckApplication}>신청 상태 확인</button>
                </div>}
                <form className="auth-form" onSubmit={handleSubmit}>
                  <label><span>입금자명</span><input disabled={loading} value={depositorName} onChange={event => setDepositorName(event.target.value)} autoComplete="name" placeholder="실제 입금자명" /></label>
                  <button className="auth-submit" type="submit" disabled={loading || !catalogReady || recovery === 'check'}>
                    {loading ? recovery !== 'none' ? '상태 확인 중…' : '신청 중...'
                      : recovery === 'retry' ? '신청 다시 시도'
                      : upgrading ? '6개월 업그레이드 신청하기' : expired ? '재구독 신청하기' : '구독 신청하기'}
                  </button>
                </form>
                <p className="subscription-note">선택한 금액을 입금한 뒤 실제 송금한 이름으로 신청해 주세요.</p>
                {tier === 'NONE' && <Link className="subscription-preview" to="/">무료로 홈 미리보기</Link>}
                <SubscriptionActions onManage={() => navigate('/my')} onLogout={handleLogout} />
              </>
            )}
            <a className="subscription-contact" href={KAKAO_URL} target="_blank" rel="noreferrer">구독 문의</a>
          </div>
        </div>
      </section>
    </main>
  )
}

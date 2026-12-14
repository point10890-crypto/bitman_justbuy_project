import './AccountEntry.css'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { PWAInstallPrompt } from '../components/app/PWAInstallPrompt'
import { memberTierOf } from '../lib/memberTier'
import { useAuth } from '../contexts/AuthContext'
import { authPath, formatWon, getSubscriptionPlan, accountEntryPath, subscriptionPlanFromSearch } from '../lib/subscriptionPlans'

const KAKAO_URL = 'https://open.kakao.com/o/sJVLbWUe'

export default function RegisterPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const { register, user, isLoading } = useAuth()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [passwordConfirm, setPasswordConfirm] = useState('')
  const [agreeTerms, setAgreeTerms] = useState(false)
  const [agreePrivacy, setAgreePrivacy] = useState(false)
  const [agreeRisk, setAgreeRisk] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const params = new URLSearchParams(location.search)
  const selectedPlan = params.has('plan') ? subscriptionPlanFromSearch(location.search) : undefined
  const renewal = params.get('renewal') === '1' || !!(location.state as { renewal?: boolean } | null)?.renewal

  useEffect(() => {
    if (isLoading || !user) return

    const tier = memberTierOf(user)
    navigate(user.role === 'ADMIN' ? '/' : accountEntryPath(location.search, tier, renewal, user.subscriptionPlan), { replace: true })
  }, [user, isLoading, navigate, location.search, renewal])

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setError('')

    if (name.trim().length < 2) {
      setError('이름 또는 닉네임을 2자 이상 입력해 주세요.')
      return
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError('올바른 이메일을 입력해 주세요.')
      return
    }
    if (password.length < 12 || !/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password) || !/[^A-Za-z0-9]/.test(password)) {
      setError('비밀번호는 12자 이상이며 대문자, 소문자, 숫자, 특수문자를 각각 1개 이상 포함해야 합니다.')
      return
    }
    if (password !== passwordConfirm) {
      setError('비밀번호가 서로 일치하지 않습니다.')
      return
    }
    if (!agreeTerms || !agreePrivacy || !agreeRisk) {
      setError('필수 동의 항목을 확인해 주세요.')
      return
    }

    try {
      setLoading(true)
      await register(name.trim(), email.trim().toLowerCase(), password)
      navigate(accountEntryPath(location.search, 'NONE', renewal), { replace: true })
    } catch (err) {
      setError(err instanceof Error ? err.message : '회원가입에 실패했습니다.')
    } finally {
      setLoading(false)
    }
  }

  const allChecked = agreeTerms && agreePrivacy && agreeRisk
  const toggleAll = () => {
    const next = !allChecked
    setAgreeTerms(next)
    setAgreePrivacy(next)
    setAgreeRisk(next)
  }

  return (
    <main className="auth-page account-entry">
      <section className="auth-card">
        <button className="bitman-logo-lockup auth-logo" type="button" onClick={() => navigate('/landing')}>
          <span className="bitman-logo-mark">B<i /><em /></span>
          <span className="bitman-logo-copy">
            <strong><span>BitMan</span> 오늘 뭐사?</strong>
            <small>AI STOCK ANALYSIS ENGINE</small>
          </span>
        </button>

        <div className="auth-title">
          <h1>회원가입</h1>
          <p>{selectedPlan ? `가입은 무료입니다. 선택한 ${getSubscriptionPlan(selectedPlan).label} 이용권 (${formatWon(getSubscriptionPlan(selectedPlan).price)}) 신청으로 이어집니다.` : '카드 등록 없이 시작하세요. 가입하면 종목명과 가격이 가려진 홈 화면을 먼저 둘러볼 수 있습니다.'}</p>
        </div>

        <form onSubmit={handleSubmit} className="auth-form">
          <label>
            <span>이름 / 닉네임</span>
            <input value={name} onChange={event => setName(event.target.value)} autoComplete="name" placeholder="홍길동" />
          </label>
          <label>
            <span>이메일</span>
            <input type="text" inputMode="email" value={email} onChange={event => setEmail(event.target.value)} autoComplete="email" placeholder="you@example.com" />
          </label>
          <label>
            <span>비밀번호</span>
            <input type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete="new-password" placeholder="대/소문자+숫자+특수문자 12자 이상" />
          </label>
          <label>
            <span>비밀번호 확인</span>
            <input type="password" value={passwordConfirm} onChange={event => setPasswordConfirm(event.target.value)} autoComplete="new-password" placeholder="비밀번호 재입력" />
          </label>

          <details className="account-notices">
            <summary>가입과 이용에 필요한 정보 보기</summary>
            <p>가입과 홈 미리보기는 무료입니다. 전체 종목과 상세 분석은 계좌이체 후 관리자가 승인하면 열립니다. 자동 결제는 없습니다.</p>
            <p>계정 관리를 위해 이름과 이메일을 저장하고, 비밀번호는 해시로 변환해 저장합니다. 구독 신청 시 입금자명과 신청 정보를 사용하며, 관리자 알림이 설정된 경우 가입·신청 정보가 텔레그램으로 전달됩니다.</p>
            <p>종목 검색과 AI 분석은 투자 참고 정보입니다. 자료의 기준 시점과 출처를 확인하고 투자 여부를 직접 판단하세요.</p>
            <a href={KAKAO_URL} target="_blank" rel="noreferrer">이용 조건·개인정보 처리 문의</a>
          </details>
          <div className="auth-agreement">
            <label><input type="checkbox" checked={allChecked} onChange={toggleAll} /><span>전체 동의</span></label>
            <label><input type="checkbox" checked={agreeTerms} onChange={event => setAgreeTerms(event.target.checked)} /><span>[필수] 이용약관 동의</span></label>
            <label><input type="checkbox" checked={agreePrivacy} onChange={event => setAgreePrivacy(event.target.checked)} /><span>[필수] 개인정보 처리방침 동의</span></label>
            <label><input type="checkbox" checked={agreeRisk} onChange={event => setAgreeRisk(event.target.checked)} /><span>[필수] 투자 판단 책임 안내 확인</span></label>
          </div>

          {error && <div className="auth-error" role="alert">{error} <Link to={authPath('login', selectedPlan, renewal)}>로그인으로 가입 확인</Link></div>}
          <button className="auth-submit" type="submit" disabled={loading}>
            {loading ? '가입 처리 중...' : selectedPlan || renewal ? '회원가입 후 구독 신청' : '무료 가입하고 미리보기'}
          </button>
        </form>

        <p className="auth-link-row">
          이미 계정이 있나요? <Link to={authPath('login', selectedPlan, renewal)}>로그인</Link>
        </p>
        <a className="account-back" href="/guides/stock-screening">가입 전 조건검색 예시 보기</a>
        <div className="auth-install-row">
          <PWAInstallPrompt variant="compact" showWhenDismissed label="앱 설치하기" />
        </div>
        <a className="auth-contact-button" href={KAKAO_URL} target="_blank" rel="noreferrer">
          <span className="kakao-nav-mark">톡</span>
          <strong>카카오톡 문의</strong>
        </a>
      </section>

    </main>
  )
}

import { SubscriptionHistory } from '../components/app/SubscriptionJournal'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { getStoredToken, useAuth } from '../contexts/AuthContext'
import { linkTelegram, unlinkTelegram } from '../api/conditionApi'
import { SubscriptionApproval } from '../components/app/SubscriptionApproval'
import './MyPage.css'
import { getSubscriptionPlan, subscribePath } from '../lib/subscriptionPlans'
import { SubscriptionPaymentDetails } from '../components/app/SubscriptionPaymentDetails'
import { SubscriptionExpiredNotice } from '../components/app/SubscriptionExpiredNotice'
import { daysUntilSubscriptionEnd, memberTierOf, subscriptionExpiresAt, todayKst } from '../lib/memberTier'
import { canUpgradeToSixMonths, isSixMonthUpgradePending } from '../lib/subscriptionUpgrade'
import { SubscriptionUpgradeDetails } from '../components/app/SubscriptionUpgradeDetails'

const KAKAO_URL = 'https://open.kakao.com/o/sJVLbWUe'

function subscriptionLabel(subscription: string, expired?: boolean, renewalPending?: boolean) {
  if (renewalPending) return '연장 승인대기'
  if (expired) return '만료'
  if (subscription === 'pro') return '구독중'
  if (subscription === 'pending') return '승인대기'
  return '미구독'
}

export default function MyPage() {
  const navigate = useNavigate()
  const { user, logout, updateProfile, changePassword, refreshUser } = useAuth()
  const [today, setToday] = useState(todayKst)
  const [name, setName] = useState(user?.name || '')
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [profileMessage, setProfileMessage] = useState('')
  const [passwordMessage, setPasswordMessage] = useState('')
  const [savingProfile, setSavingProfile] = useState(false)
  const [savingPassword, setSavingPassword] = useState(false)
  const [chatId, setChatId] = useState('')
  const [telegramMessage, setTelegramMessage] = useState('')
  const [savingTelegram, setSavingTelegram] = useState(false)
  const pendingPlan = user?.subscription === 'pending' || !!user?.subscriptionRenewalPending

  const [lastRequest, setLastRequest] = useState<{ memberId: string, end?: string | null }>()
  useEffect(() => {
    if (pendingPlan && user) setLastRequest({ memberId: user.id, end: user.subscriptionEndDate })
    else if (lastRequest && lastRequest.memberId !== user?.id) setLastRequest(undefined)
  }, [pendingPlan, user?.id, user?.subscriptionEndDate, lastRequest?.memberId])

  useEffect(() => {
    setName(user?.name || '')
  }, [user?.name])

  useEffect(() => {
    const updateToday = () => setToday(todayKst())
    const nextMidnight = subscriptionExpiresAt(today)
    if (nextMidnight === undefined) return
    const timer = window.setTimeout(updateToday, Math.max(0, nextMidnight - Date.now()))
    window.addEventListener('focus', updateToday)
    document.addEventListener('visibilitychange', updateToday)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', updateToday)
      document.removeEventListener('visibilitychange', updateToday)
    }
  }, [today])

  if (!user) return null

  const currentPlan = getSubscriptionPlan(pendingPlan ? user.requestedSubscriptionPlan : user.subscriptionPlan)
  const tier = memberTierOf(user)
  const expired = tier === 'EXPIRED' && !pendingPlan
  const renewal = expired || (tier === 'ACTIVE' && !pendingPlan)
  const hasPlan = user.subscription !== 'free' || user.subscriptionApprovedAt || user.subscriptionEndDate
  const unlimited = user.role === 'ADMIN' || (user.subscription === 'pro' && !user.subscriptionEndDate)
  const daysRemaining = daysUntilSubscriptionEnd(user.subscriptionEndDate, today)
  const endDate = unlimited || daysRemaining === undefined ? undefined : user.subscriptionEndDate
  let periodStatus = ''
  if (daysRemaining !== undefined && !unlimited) {
    if (tier !== 'ACTIVE' || daysRemaining < 0) periodStatus = '이용 기간 종료'
    else if (daysRemaining === 0) periodStatus = '오늘까지 이용'
    else periodStatus = `${daysRemaining}일 남음`
  }
  const periodWithoutDate = unlimited ? '기간 제한 없음' : user.subscriptionEndDate || tier === 'EXPIRED' ? '만료일 확인 필요'
    : pendingPlan ? '승인 후 표시' : '만료일 없음'
  const expiresSoon = tier === 'ACTIVE' && !unlimited && !pendingPlan
    && daysRemaining !== undefined && daysRemaining >= 0 && daysRemaining <= 7
  const canUpgrade = canUpgradeToSixMonths(user)
  const upgradePending = isSixMonthUpgradePending(user)

  const handleProfile = async (event: FormEvent) => {
    event.preventDefault()
    setProfileMessage('')
    if (name.trim().length < 2) {
      setProfileMessage('이름은 2자 이상 입력해 주세요.')
      return
    }
    try {
      setSavingProfile(true)
      await updateProfile(name.trim())
      setProfileMessage('프로필이 저장되었습니다.')
    } catch (err) {
      setProfileMessage(err instanceof Error ? err.message : '저장에 실패했습니다.')
    } finally {
      setSavingProfile(false)
    }
  }

  const handlePassword = async (event: FormEvent) => {
    event.preventDefault()
    setPasswordMessage('')
    if (!currentPassword || newPassword.length < 12 || !/[A-Z]/.test(newPassword) || !/[a-z]/.test(newPassword) || !/[0-9]/.test(newPassword) || !/[^A-Za-z0-9]/.test(newPassword)) {
      setPasswordMessage('현재 비밀번호와 새 비밀번호 12자 이상, 대문자, 소문자, 숫자, 특수문자를 입력해 주세요.')
      return
    }
    try {
      setSavingPassword(true)
      await changePassword(currentPassword, newPassword)
      setCurrentPassword('')
      setNewPassword('')
      setPasswordMessage('비밀번호가 변경되었습니다.')
    } catch (err) {
      setPasswordMessage(err instanceof Error ? err.message : '변경에 실패했습니다.')
    } finally {
      setSavingPassword(false)
    }
  }

  const telegramLinked = Boolean(user?.telegramLinked)

  const handleTelegram = async (unlink: boolean) => {
    setTelegramMessage('')
    setSavingTelegram(true)
    try {
      const token = getStoredToken() || undefined
      if (unlink) {
        await unlinkTelegram(token)
        setTelegramMessage('텔레그램 알림을 해제했습니다.')
      } else {
        await linkTelegram(chatId.trim(), token)
        setTelegramMessage('연결했습니다. 만료 3일 전과 1일 전에 알림을 보내드립니다.')
        setChatId('')
      }
      await refreshUser()
    } catch (err) {
      setTelegramMessage(err instanceof Error ? err.message : '처리에 실패했습니다.')
    } finally {
      setSavingTelegram(false)
    }
  }

  return (
    <main className="my-page member-account">
      <section className="my-profile-card">
        <div className="my-avatar">{user.name.slice(0, 1).toUpperCase()}</div>
        <div>
          <h1>{user.name}</h1>
          <p>{user.email}</p>
        </div>
        <span className={`my-subscription-badge ${pendingPlan ? 'pending' : expired ? 'expired' : user.subscription}`}>
          {subscriptionLabel(user.subscription, expired, user.subscriptionRenewalPending)}
        </span>
      </section>

      <section className="my-card my-membership" aria-labelledby="membership-heading">
        <div className="my-card-head">
          <h2 id="membership-heading">구독 관리</h2>
          {tier === 'NONE' && !pendingPlan && <p>무료 회원은 종목명과 가격을 가린 홈 화면을 먼저 둘러볼 수 있습니다.</p>}
          {tier === 'ACTIVE' && !unlimited && !pendingPlan && <p>이용권은 자동 결제되지 않습니다. 연장 시 남은 이용 기간이 유지됩니다.</p>}
          {pendingPlan && <p>{tier === 'ACTIVE' ? '승인 대기 중에도 기존 만료일까지 이용할 수 있습니다.' : '입금 확인 후 관리자가 승인하면 전체 분석을 이용할 수 있습니다.'}</p>}
        </div>
        <section className="my-subscription-period" aria-label="이용 기간">
          <h3>{unlimited ? '이용권 기간' : pendingPlan && endDate ? '기존 이용권 만료일' : '이용권 만료일'}</h3>
          <div className="my-subscription-period-value">
            {endDate ? <time dateTime={endDate}>{endDate}</time> : <strong>{periodWithoutDate}</strong>}
            {periodStatus && <span aria-live="polite">{periodStatus}</span>}
          </div>
        </section>
        {!pendingPlan && lastRequest?.memberId === user.id && (
          <p className="member-renewal-hint" role="status">
            {tier === 'ACTIVE' && endDate && lastRequest.end !== endDate
              ? `신청 처리가 끝났습니다. 새 이용권은 ${endDate}까지 유효합니다.`
              : '신청이 종료됐습니다. 입금하셨다면 추가 송금 전에 아래 처리 내역을 확인하고 관리자에게 문의해 주세요.'}
          </p>
        )}
        {expiresSoon && <p className="member-renewal-hint">이용권 만료가 가까워졌습니다. 계속 이용하려면 입금 확인에 걸리는 시간을 고려해 미리 연장을 신청하세요.</p>}
        {pendingPlan && !unlimited && <SubscriptionApproval />}
        <details className="my-subscription-guide">
          <summary>구독 기간 안내</summary>
          <ul>
            <li>한국시간 기준으로 만료일 당일까지 이용할 수 있습니다.</li>
            <li>처음 구독하거나 만료 후 재구독하면 승인일에 선택한 기간(1개월 또는 6개월)을 더합니다.</li>
            <li>이용 중 연장이 승인되면 기존 만료일에 선택한 기간을 더합니다. 승인 대기 중에는 기존 만료일이 표시됩니다.</li>
          </ul>
        </details>
        {expired && <SubscriptionExpiredNotice plan={user.subscriptionPlan} />}
        {upgradePending && <SubscriptionUpgradeDetails endDate={user.subscriptionEndDate} pending />}
        {pendingPlan && !unlimited && (
          <SubscriptionPaymentDetails plan={user.requestedSubscriptionPlan} depositorName={user.depositorName} />
        )}
        {!pendingPlan && hasPlan && user.subscriptionPlan && !unlimited && (
          <div className="my-status-grid">
            <div><span>{expired ? '이전 플랜' : '이용 플랜'}</span><strong>{currentPlan.label}</strong></div>
            <div><span>플랜 금액</span><strong>{currentPlan.price.toLocaleString('ko-KR')}원</strong></div>
            <div><span>입금자명</span><strong>{user.depositorName || '-'}</strong></div>
          </div>
        )}
        {unlimited && <p className="member-unlimited">{user.role === 'ADMIN' ? '관리자 이용권' : '무기한 이용권'}</p>}
        {canUpgrade && <div className="subscription-upgrade-offer">
          <SubscriptionUpgradeDetails endDate={user.subscriptionEndDate} />
          <button className="my-primary-button" type="button" onClick={() => navigate(subscribePath('SIX_MONTHS', true))}>6개월 이용권으로 업그레이드</button>
        </div>}
        {!pendingPlan && (
          <button
            className={`my-primary-button${canUpgrade ? ' subscription-manage-button' : ''}`}
            type="button"
            onClick={() => unlimited ? navigate('/') : navigate(subscribePath(currentPlan.id, renewal))}
          >
            {unlimited ? '전체 분석으로 이동' : expired ? '재구독 신청' : tier === 'ACTIVE' ? '구독 연장 / 관리' : '구독 플랜 선택'}
          </button>
        )}
        {tier === 'NONE' && !pendingPlan && <Link className="member-home-link" to="/">무료로 홈 미리보기</Link>}
        {tier === 'ACTIVE' && !unlimited && <Link className="member-home-link" to="/">전체 분석으로 이동</Link>}
      </section>

      <SubscriptionHistory key={user.id} />

      <section className="my-card">
        <div className="my-card-head">
          <h2>텔레그램 알림</h2>
          <p>이용권 만료 3일 전과 1일 전에 미리 알려드립니다.</p>
        </div>
        {telegramLinked ? (
          <>
            <div className="my-info-grid">
              <div><span>상태</span><strong>연결됨</strong></div>
            </div>
            <button
              className="my-primary-button"
              type="button"
              disabled={savingTelegram}
              onClick={() => handleTelegram(true)}
            >
              {savingTelegram ? '처리 중...' : '알림 해제'}
            </button>
          </>
        ) : (
          <>
            <p className="subscription-note">
              텔레그램에서 <strong>@userinfobot</strong> 에게 말을 걸면 알려주는 숫자 ID를 입력해 주세요.
            </p>
            <label className="my-field">
              <span>텔레그램 chat ID</span>
              <input
                value={chatId}
                onChange={event => setChatId(event.target.value)}
                placeholder="예: 123456789"
                inputMode="numeric"
              />
            </label>
            <button
              className="my-primary-button"
              type="button"
              disabled={savingTelegram || !chatId.trim()}
              onClick={() => handleTelegram(false)}
            >
              {savingTelegram ? '연결 중...' : '알림 받기'}
            </button>
          </>
        )}
        {telegramMessage && <p className="my-form-message" role="status">{telegramMessage}</p>}
      </section>

      <section className="my-card">
        <div className="my-card-head">
          <h2>프로필</h2>
          <p>운영자가 확인할 이름 또는 닉네임입니다.</p>
        </div>
        {profileMessage && <div className="my-message" role="status">{profileMessage}</div>}
        <form className="my-form" onSubmit={handleProfile}>
          <label>
            <span>이름 / 닉네임</span>
            <input value={name} onChange={event => setName(event.target.value)} />
          </label>
          <button type="submit" disabled={savingProfile}>{savingProfile ? '저장 중...' : '저장'}</button>
        </form>
      </section>

      <section className="my-card">
        <div className="my-card-head">
          <h2>비밀번호 변경</h2>
          <p>영문 대소문자, 숫자, 특수문자를 포함해 12자 이상으로 설정하세요.</p>
        </div>
        {passwordMessage && <div className="my-message" role="status">{passwordMessage}</div>}
        <form className="my-form" onSubmit={handlePassword}>
          <label>
            <span>현재 비밀번호</span>
            <input type="password" autoComplete="current-password" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} />
          </label>
          <label>
            <span>새 비밀번호</span>
            <input type="password" autoComplete="new-password" value={newPassword} onChange={event => setNewPassword(event.target.value)} />
          </label>
          <button type="submit" disabled={savingPassword}>{savingPassword ? '변경 중...' : '비밀번호 변경'}</button>
        </form>
      </section>

      <section className="my-action-list">
        <button type="button" onClick={() => window.open(KAKAO_URL, '_blank', 'noopener,noreferrer')}>문의하기</button>
        <button type="button" onClick={() => { logout(); navigate('/landing', { replace: true }) }}>로그아웃</button>
      </section>
    </main>
  )
}

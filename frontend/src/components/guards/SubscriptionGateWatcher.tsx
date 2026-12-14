import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../../contexts/AuthContext'
import { subscribePath, subscriptionPlanFromSearch } from '../../lib/subscriptionPlans'

const SUBSCRIBE_PATH = '/subscribe'

type SubscriptionRequiredDetail = {
  code?: string
  message?: string
}

/**
 * 구독 때문에 API 가 403 을 주면 재구독(또는 구독) 페이지로 즉시 이동시킨다.
 *
 * <p>라우트 가드({@code SubscribedRoute})는 <b>클라이언트가 알고 있는</b> 구독 상태로 판단한다.
 * 그래서 앱을 켜 둔 채 자정을 넘겨 구독이 만료되거나, 저장된 사용자 정보가 낡았을 때는
 * 가드를 통과한 뒤 API 에서 403 이 나고 사용자는 화면에 에러 문구만 보게 된다.
 * 그 순간을 잡아 재구독 흐름으로 넘긴다.
 *
 * <p>이동 전에 서버 기준으로 사용자 정보를 다시 읽어, 구독 페이지가 "연장 / 신규 / 승인대기"
 * 중 맞는 화면을 띄우게 한다.
 */
export default function SubscriptionGateWatcher() {
  const navigate = useNavigate()
  const location = useLocation()
  const { user, refreshUser } = useAuth()

  useEffect(() => {
    if (!user || user.role === 'ADMIN') return
    let current = true
    let redirecting = false
    const onSubscriptionRequired = (event: Event) => {
      const detail = (event as CustomEvent<SubscriptionRequiredDetail>).detail || {}

      if (redirecting || location.pathname === SUBSCRIBE_PATH || location.pathname === '/my') return
      redirecting = true

      const expired = detail.code === 'SUBSCRIPTION_EXPIRED'
      const pending = detail.code === 'SUBSCRIPTION_PENDING'
      const params = new URLSearchParams(location.search)
      const renewal = expired || params.get('renewal') === '1'
      // A cached plan may be stale. Without an explicit choice, let the
      // subscription page restore the plan from the refreshed member.
      const target = params.has('plan')
        ? subscribePath(subscriptionPlanFromSearch(location.search), renewal)
        : `${SUBSCRIBE_PATH}${renewal ? '?renewal=1' : ''}`

      // 서버 상태로 맞춘 뒤 이동. 실패해도 이동은 진행한다.
      void Promise.resolve(refreshUser())
        .catch(() => { /* 갱신 실패는 무시 — 아래 이동이 더 중요하다 */ })
        .finally(() => {
          // 갱신 도중 로그아웃하거나 다른 경로로 이동했다면 이전 요청을 무시한다.
          if (!current) return
          navigate(target, {
            replace: true,
            state: {
              message: detail.message
                || (expired ? '이용권이 만료되었습니다. 재구독 신청을 해주세요.' : undefined),
              renewal,
              renewalPending: pending,
              expiredEndDate: expired && !params.has('plan') ? user.subscriptionEndDate : undefined,
              from: location.pathname,
            },
          })
        })
    }

    window.addEventListener('subscription:required', onSubscriptionRequired)
    return () => {
      current = false
      window.removeEventListener('subscription:required', onSubscriptionRequired)
    }
  }, [navigate, location.pathname, location.search, refreshUser, user?.id, user?.role, user?.subscriptionEndDate])

  return null
}

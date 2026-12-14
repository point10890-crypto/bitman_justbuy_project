import type { UserDto } from '../api/authApi'
import { daysUntilSubscriptionEnd, hasSubscriptionHistory, memberTierOf } from './memberTier'
import { getSubscriptionPlan } from './subscriptionPlans'

export const memberFilters = {
  active: '이용 중', expiring: '7일 이내 만료', pending: '승인 대기', free: '미구독', expired: '만료·해제',
} as const
export const approvalFilters = { new: '신규', renewal: '연장·재구독' } as const
export type AdminFocus = keyof typeof memberFilters | keyof typeof approvalFilters | null

export function matchesFocus(user: UserDto, focus: AdminFocus, today: string) {
  if (!focus) return true
  if (user.role === 'ADMIN') return false
  if (focus === 'pending') return user.subscription === 'PENDING'
  if (focus === 'new' || focus === 'renewal') {
    return user.subscription === 'PENDING' && hasSubscriptionHistory(user) === (focus === 'renewal')
  }
  const tier = memberTierOf(user)
  if (focus === 'expiring') {
    const days = daysUntilSubscriptionEnd(user.subscriptionEndDate, today)
    return tier === 'ACTIVE' && days !== undefined && days >= 0 && days <= 7
  }
  if (focus === 'active') return tier === 'ACTIVE'
  if (focus === 'free') return tier === 'NONE'
  return tier === 'EXPIRED'
}

export function memberOverview(users: UserDto[], today: string) {
  const stats = { total: 0, active: 0, expiring: 0, expired: 0, free: 0, pending: 0, new: 0, renewal: 0, amount: 0, retained: 0 }
  for (const user of users) {
    if (user.role === 'ADMIN') continue
    stats.total++
    const tier = memberTierOf(user)
    if (tier === 'ACTIVE') {
      stats.active++
      if (matchesFocus(user, 'expiring', today)) stats.expiring++
    } else if (tier === 'NONE') stats.free++
    else if (tier === 'EXPIRED') stats.expired++
    if (user.subscription === 'PENDING') {
      stats.pending++
      if (tier === 'ACTIVE') stats.retained++
      if (hasSubscriptionHistory(user)) stats.renewal++
      else stats.new++
      // Legacy requests without a plan use MONTHLY in SubscriptionService.approvePendingPlan.
      stats.amount += getSubscriptionPlan(user.requestedSubscriptionPlan).price
    }
  }
  return stats
}

export function sameSubscriptionRequest(user: UserDto, other?: UserDto) {
  return !!other && user.role === 'USER' && other.role === 'USER'
    && user.id === other.id && user.name === other.name && user.email === other.email
    && user.subscription === other.subscription && user.subscriptionRequestedAt === other.subscriptionRequestedAt
    && user.requestedSubscriptionPlan === other.requestedSubscriptionPlan && user.depositorName === other.depositorName
    && user.subscriptionEndDate === other.subscriptionEndDate && user.subscriptionApprovedAt === other.subscriptionApprovedAt
    && user.subscriptionPlan === other.subscriptionPlan
}

export function membershipLabel(user: UserDto) {
  if (user.role === 'ADMIN') return '관리자'
  switch (memberTierOf(user)) {
    case 'ACTIVE': return user.subscription === 'PENDING' ? '이용 중 · 연장 대기' : '이용 중'
    case 'NONE': return '미구독'
    case 'EXPIRED': return '만료·해제'
    case 'PENDING': return hasSubscriptionHistory(user) ? '재구독 대기' : '신규 대기'
  }
}

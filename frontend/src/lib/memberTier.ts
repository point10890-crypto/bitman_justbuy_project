/**
 * 회원 티어 판정 — 백엔드 `SubscriptionService.tierOf` 의 프론트 대응물.
 *
 * 이 규칙은 AuthContext, SubscribedRoute, PublicOnlyRoute 에 각각 복제돼 있었다.
 * 세 곳이 조금씩 다른 조건을 쓰다 보니 "만료 회원"과 "한 번도 구독 안 한 회원"의
 * 경계가 화면마다 달라졌다. 재구독 유도와 신규 구독 유도가 완전히 다른 흐름이므로
 * 판정은 여기 한 곳에서만 한다.
 */

export type MemberTier = 'ACTIVE' | 'PENDING' | 'EXPIRED' | 'NONE'

export interface MemberInput {
  role: 'USER' | 'ADMIN'
  /** 백엔드 원본(대문자) 또는 정규화된 소문자 모두 받는다. */
  subscription: string
  subscriptionEndDate?: string | null
  subscriptionApprovedAt?: string | null
  subscriptionRenewalPending?: boolean
}

const KST_OFFSET_MS = 9 * 60 * 60 * 1000
const DAY_MS = 86_400_000

/** 한국 표준시 날짜를 기기 언어와 무관하게 YYYY-MM-DD로 반환한다. */
export function todayKst(): string {
  return new Date(Date.now() + KST_OFFSET_MS).toISOString().slice(0, 10)
}

export function parseCalendarDate(value?: string | null): Date | undefined {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined
  const date = new Date(`${value}T00:00:00Z`)
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) return undefined
  return date
}

/** Compare KST calendar dates. Zero means access continues through today. */
export function daysUntilSubscriptionEnd(endDate?: string | null, today = todayKst()): number | undefined {
  const end = parseCalendarDate(endDate)
  const start = parseCalendarDate(today)
  if (!end || !start) return undefined
  return (end.getTime() - start.getTime()) / DAY_MS
}

/** 만료일 다음 날 한국 시각 00:00. 종료일이 없는 PRO는 무기한이다. */
export function subscriptionExpiresAt(endDate?: string | null): number | undefined {
  const end = parseCalendarDate(endDate)
  return end && end.getTime() + DAY_MS - KST_OFFSET_MS
}

export function isSubscriptionExpired(endDate?: string | null): boolean {
  if (endDate == null) return false
  const expiresAt = subscriptionExpiresAt(endDate)
  // 날짜 형식이 깨진 캐시를 무기한 이용권으로 처리하지 않는다.
  return expiresAt === undefined || Date.now() >= expiresAt
}

/**
 * 구독 이력이 있는지 — EXPIRED 와 NONE 을 가르는 단일 기준.
 *
 * 백엔드 `SubscriptionService.hasSubscriptionHistory` 와 같은 조건이다.
 * 관리자가 해제한 회원은 종료일이 오늘로 남으므로 여기서 잡힌다.
 */
export function hasSubscriptionHistory(member: MemberInput): boolean {
  return !!member.subscriptionApprovedAt || member.subscriptionEndDate != null
}

export function memberTierOf(member: MemberInput): MemberTier {
  if (member.role === 'ADMIN') return 'ACTIVE'

  const raw = String(member.subscription || '').toLowerCase()
  const status = raw === 'pro' && member.subscriptionRenewalPending ? 'pending' : raw
  const expired = isSubscriptionExpired(member.subscriptionEndDate)

  if (status === 'pro' && !expired) return 'ACTIVE'
  // 연장 신청 중인 기존 구독자는 남은 기간 동안 접근을 유지한다.
  if (status === 'pending' && member.subscriptionEndDate && !expired) return 'ACTIVE'
  if (status === 'pending') return 'PENDING'
  if (hasSubscriptionHistory(member)) return 'EXPIRED'
  return 'NONE'
}

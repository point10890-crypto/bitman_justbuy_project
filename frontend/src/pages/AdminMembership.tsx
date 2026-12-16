import { useEffect, useRef, useState } from 'react'
import type { UserDto } from '../api/authApi'
import { hasSubscriptionHistory, memberTierOf } from '../lib/memberTier'
import { formatWon, getSubscriptionPlan } from '../lib/subscriptionPlans'
import { approvalFilters, memberFilters, membershipLabel, requestTimeLabel, type AdminFocus, type memberOverview } from '../lib/adminMembers'
import './AdminMembership.css'

type Overview = ReturnType<typeof memberOverview>

export function MemberOverview({ stats, today, onSelect }: {
  stats: Overview
  today: string
  onSelect: (focus: AdminFocus) => void
}) {
  const metrics = [
    ['active', '이용 중', `연장 대기 중 ${stats.retained}명 포함`],
    ['expiring', '7일 이내 만료', '오늘 만료 포함'],
    ['free', '미구독', '구독 이력 없음'],
    ['expired', '만료·해제', '이전 이용 회원'],
  ] as const
  return (
    <section className="admin-overview" aria-label="회원 및 구독 현황">
      <div className="admin-overview-head">
        <button type="button" onClick={() => onSelect(null)}>일반 회원 <b>{stats.total.toLocaleString('ko-KR')}명</b></button>
        <span>{today} · 한국 시간</span>
      </div>
      <div className="admin-overview-grid">
        {metrics.map(([filter, label, note]) => (
          <button key={filter} type="button" onClick={() => onSelect(filter)}>
            <span>{label}</span><strong>{stats[filter].toLocaleString('ko-KR')}<small>명</small></strong><em>{note}</em>
          </button>
        ))}
      </div>
      <div className="admin-pending-bar">
        <div>
          <span>입금 확인 필요액</span>
          <strong>{formatWon(stats.amount)}</strong>
          <small>승인 대기 {stats.pending}건의 신청액 · 입금 미확인</small>
        </div>
        <div className="admin-pending-links">
          <button type="button" onClick={() => onSelect('new')}>신규 {stats.new}건</button>
          <button type="button" onClick={() => onSelect('renewal')}>연장·재구독 {stats.renewal}건</button>
          <button type="button" onClick={() => onSelect('pending')}>입금 확인하기</button>
        </div>
      </div>
    </section>
  )
}

export function RecentRequests({ users, busy, onOpen, onApprove, onHistory }: {
  users: UserDto[]
  busy: boolean
  onOpen: () => void
  onApprove: (user: UserDto) => void
  onHistory: (user: UserDto) => void
}) {
  return (
    <section className="admin-recent" aria-labelledby="admin-recent-title">
      <header>
        <div>
          <h2 id="admin-recent-title">최근 구독 신청</h2>
          <p>회원별 마지막 신청 · 최대 5명 · 한국 시간</p>
        </div>
        <button type="button" onClick={onOpen} disabled={busy}>구독 관리 전체 보기</button>
      </header>
      {users.length === 0 ? <p>신청 시각이 기록된 회원이 없습니다.</p> : (
        <ol>
          {users.map(user => {
            const pending = user.subscription === 'PENDING'
            return (
              <li key={user.id}>
                <span className="admin-recent-time">{requestTimeLabel(user)}</span>
                <div className="admin-recent-member">
                  <strong>{user.name}</strong>
                  <small>{user.email}</small>
                </div>
                <div className="admin-recent-state">
                  <span className={pending ? 'needs-review' : ''}>{membershipLabel(user)}</span>
                  {pending && <small>입금자 {user.depositorName || '미기록'} · {formatWon(getSubscriptionPlan(user.requestedSubscriptionPlan).price)}</small>}
                </div>
                {pending
                  ? <button type="button" disabled={busy} onClick={() => onApprove(user)} className="admin-confirm">입금 확인</button>
                  : <button type="button" disabled={busy} onClick={() => onHistory(user)}>처리 내역</button>}
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}

export function MemberFilters({ stats, focus, approvals = false, onChange }: {
  stats: Overview
  focus: AdminFocus
  approvals?: boolean
  onChange: (focus: AdminFocus) => void
}) {
  const filters = approvals ? approvalFilters : memberFilters
  return (
    <div className="admin-filter-tabs admin-member-filters" role="group" aria-label={approvals ? '신청 유형' : '회원 상태'}>
      <button type="button" aria-pressed={!focus} className={!focus ? 'active' : ''} onClick={() => onChange(null)}>전체</button>
      {Object.entries(filters).map(([key, label]) => {
        const filter = key as NonNullable<AdminFocus>
        return <button type="button" key={filter} aria-pressed={focus === filter}
          className={focus === filter ? 'active' : ''} onClick={() => onChange(filter)}>{label} {stats[filter]}</button>
      })}
    </div>
  )
}

export function ApprovalDialog({ user, busy, onCancel, onConfirm }: {
  user: UserDto
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [checked, setChecked] = useState(false)
  const plan = getSubscriptionPlan(user.requestedSubscriptionPlan)
  const renewal = hasSubscriptionHistory(user)
  const retained = memberTierOf(user) === 'ACTIVE'
  useEffect(() => {
    const element = dialog.current!
    if (element.showModal) element.showModal()
    else element.setAttribute('open', '')
    return () => element.close?.()
  }, [])
  return (
    <dialog className="admin-approval-dialog" aria-labelledby="approval-heading" ref={dialog}
      onCancel={event => { event.preventDefault(); if (!busy) onCancel() }}>
      <h2 id="approval-heading">입금 내역 확인</h2>
      <p>은행 거래 내역과 신청 정보를 대조해 주세요.</p>
      <dl>
        <div><dt>회원</dt><dd>{user.name}<small>{user.email}</small></dd></div>
        <div><dt>신청 시각</dt><dd>{requestTimeLabel(user)}<small>한국 시간</small></dd></div>
        <div><dt>입금자명</dt><dd>{user.depositorName || '등록되지 않음'}</dd></div>
        <div><dt>신청</dt><dd>{renewal ? '연장·재구독' : '신규'} · {plan.label}</dd></div>
        <div><dt>확인할 금액</dt><dd>{formatWon(plan.price)}</dd></div>
      </dl>
      <p>{retained ? `기존 만료일 ${user.subscriptionEndDate}부터 ${plan.label} 연장됩니다.` : `승인일 기준으로 ${plan.label} 이용권이 활성화됩니다.`}</p>
      <label><input type="checkbox" checked={checked} disabled={busy || !user.depositorName?.trim()}
        onChange={event => setChecked(event.target.checked)} />입금자명과 입금액이 일치함을 확인했습니다.</label>
      {!user.depositorName?.trim() && <p role="alert">입금자명이 없어 승인할 수 없습니다. 회원에게 신청 정보를 확인해 주세요.</p>}
      <div className="admin-dialog-actions">
        <button type="button" disabled={busy} onClick={onCancel}>취소</button>
        <button type="button" disabled={!checked || busy} onClick={onConfirm}>{busy ? '처리 중…' : '입금 확인 후 승인'}</button>
      </div>
    </dialog>
  )
}

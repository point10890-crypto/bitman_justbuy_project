import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchMemberHistory, fetchSubscriptionHistory, fetchSubscriptionLedger, type LedgerMonth, type SubscriptionEntry } from '../../api/authApi'
import { getStoredToken } from '../../contexts/AuthContext'
import { formatWon, getSubscriptionPlan } from '../../lib/subscriptionPlans'
import './SubscriptionJournal.css'

function useJournal<T>(read: (token: string) => Promise<T[]>, revision = 0) {
  const [items, setItems] = useState<T[]>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let disposed = false
    const token = getStoredToken()
    setFailed(false)
    setItems(undefined)
    async function load() {
      try {
        if (!token) throw new Error()
        const data = await read(token)
        if (!disposed && getStoredToken() === token) setItems(data)
      } catch {
        if (!disposed) setFailed(true)
      }
    }
    void load()
    return () => { disposed = true }
  }, [attempt, read, revision])
  const reload = () => setAttempt(count => count + 1)
  const status = failed
    ? <p role="alert">기록을 불러오지 못했습니다. <button type="button" onClick={reload}>다시 조회</button></p>
    : !items ? <p role="status">기록을 확인하고 있습니다.</p> : null
  return { items, reload, status }
}

export function SubscriptionLedgerPanel({ revision = 0 }: { revision?: number }) {
  const { items, reload, status } = useJournal<LedgerMonth>(fetchSubscriptionLedger, revision)
  const [period, setPeriod] = useState('')
  const month = items?.find(item => item.month === period) ?? items?.[0]
  const noRecords = month && !(month.applications || month.firstCount || month.renewalCount || month.rejected || month.unconfirmed)
  return (
    <section className="subscription-journal ledger-panel" aria-label="월별 구독 입금 집계">
      <header>
        <h2>구독 입금 확인</h2>
        {month && <div>
          <select aria-label="집계 월" value={month.month} onChange={event => setPeriod(event.target.value)}>
            {items?.map(row => <option key={row.month} value={row.month}>{row.month}</option>)}
          </select>
          <button type="button" onClick={reload}>집계 갱신</button>
        </div>}
      </header>
      {status}
      {noRecords && <p>이 달에 기록된 신청이나 승인·반려가 없습니다. 기록 도입 전 입금은 집계되지 않습니다.</p>}
      {month && !noRecords && <>
        <div className="ledger-total">
          <strong>{formatWon(month.firstKrw + month.renewalKrw)}</strong>
          <span>입금 확인 {month.firstCount + month.renewalCount}건</span>
        </div>
        <dl>
          <div><dt>신규 {month.firstCount}건</dt><dd>{formatWon(month.firstKrw)}</dd></div>
          <div><dt>연장·재구독 {month.renewalCount}건</dt><dd>{formatWon(month.renewalKrw)}</dd></div>
          <div><dt>접수 / 반려</dt><dd>{month.applications}건 / {month.rejected}건</dd></div>
        </dl>
        {month.unconfirmed > 0 && <p className="ledger-notice">입금 확인 기록이 없는 승인 {month.unconfirmed}건은 금액에서 제외했습니다.</p>}
        <p>기록 도입 후 관리자가 입금을 확인한 승인 건만 한국 시간으로 합산합니다. 과거 내역, 수동 권한 변경, 환불과 비용은 반영하지 않습니다. 접수와 승인은 각 처리일 기준입니다.</p>
      </>}
      {items?.length === 0 && <p>집계 기록이 없습니다.</p>}
    </section>
  )
}

const labels = {
  APPLIED: '신청 접수', CONFIRMED: '입금 확인 · 승인', APPROVED: '이용권 승인', REJECTED: '신청 반려',
  REVOKED: '이용권 해제', ADJUSTED: '이용 권한 변경', EXPIRED: '기간 만료',
}

function JournalRows({ memberId }: { memberId?: string }) {
  const read = useCallback((token: string) => memberId
    ? fetchMemberHistory(token, memberId)
    : fetchSubscriptionHistory(token), [memberId])
  const { items, status, reload } = useJournal<SubscriptionEntry>(read)
  if (!items) return status
  return <>
    <p>기록 도입 이후 최근 20건을 한국 시간으로 표시합니다.</p>
    {items.length === 0 && <p>기록된 변경 내역이 없습니다.</p>}
    <ol>
      {items.map(entry => <li key={entry.id}>
        <div>
          <strong>{labels[entry.eventType]}</strong>
          {entry.planId && entry.eventType !== 'ADJUSTED' && <span>{entry.renewal ? '연장·재구독 ' : ''}{getSubscriptionPlan(entry.planId).label}</span>}
        </div>
        <div>
          {entry.eventType === 'CONFIRMED' && entry.amountKrw != null && <b>{formatWon(entry.amountKrw)}</b>}
          {entry.eventType === 'CONFIRMED' && entry.accessUntil && <span>승인 당시 만료일 {entry.accessUntil}</span>}
          <time dateTime={entry.recordedAt}>{entry.recordedAt.slice(0, 16).replace('T', ' ')}</time>
        </div>
      </li>)}
    </ol>
    {!memberId && items[0]?.eventType === 'REJECTED' && <p>입금하셨다면 추가로 입금하기 전에 관리자에게 확인해 주세요.</p>}
    <button type="button" onClick={reload}>내역 갱신</button>
  </>
}

export function MemberHistoryDialog({ member, onClose }: {
  member: { id: string, name: string, email: string }
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = dialog.current!
    if (element.showModal) element.showModal()
    else element.setAttribute('open', '')
    return () => element.close?.()
  }, [])
  return <dialog className="subscription-journal history-dialog" ref={dialog} aria-labelledby="member-history-title"
      onCancel={event => { event.preventDefault(); onClose() }}>
    <header>
      <h2 id="member-history-title">구독 처리 내역</h2>
      <button type="button" onClick={onClose}>닫기</button>
    </header>
    <p><strong>{member.name}</strong> · {member.email}</p>
    <JournalRows key={member.id} memberId={member.id} />
  </dialog>
}

export function SubscriptionHistory() {
  const [open, setOpen] = useState(false)
  return <section className="subscription-journal member-journal">
    <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      내 구독 처리 내역 <span>{open ? '접기' : '보기'}</span>
    </button>
    {open && <JournalRows />}
  </section>
}

// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  approveSubscription, rejectSubscription,
  type LedgerMonth, type SubscriptionEntry, type UserDto,
} from '../../api/authApi'
import { getStoredToken } from '../../contexts/AuthContext'
import { formatWon, getSubscriptionPlan } from '../../lib/subscriptionPlans'
import { MemberHistoryDialog, SubscriptionHistory, SubscriptionLedgerPanel } from './SubscriptionJournal'

vi.mock('../../contexts/AuthContext', () => ({ getStoredToken: vi.fn() }))
vi.mock('../../api/config', () => ({ API_BASE: 'https://fixture.invalid' }))

const monthly = getSubscriptionPlan('MONTHLY')
const six = getSubscriptionPlan('SIX_MONTHS')
const periods: LedgerMonth[] = [
  { month: '2026-12', applications: 9, firstCount: 2, firstKrw: 2 * monthly.price, renewalCount: 1,
    renewalKrw: six.price, rejected: 3, unconfirmed: 2 },
  { month: '2026-11', applications: 1, firstCount: 1, firstKrw: monthly.price, renewalCount: 0,
    renewalKrw: 0, rejected: 0, unconfirmed: 0 },
]
const event: SubscriptionEntry = {
  id: 3, eventType: 'REJECTED', planId: 'MONTHLY', renewal: true, amountKrw: monthly.price,
  recordedAt: '2026-12-03T17:41:15', accessUntil: null,
}
const mockFetch = vi.fn<typeof fetch>()

function assertRead(index: number, path: string) {
  const [url, request] = mockFetch.mock.calls[index]
  expect(url).toBe('https://fixture.invalid' + path)
  expect(request?.method ?? 'GET').toBe('GET')
  expect(request?.cache).toBe('no-store')
  expect(new Headers(request?.headers).get('Authorization')).toBe('Bearer test-session')
}

beforeEach(() => {
  vi.mocked(getStoredToken).mockReturnValue('test-session')
  vi.stubGlobal('fetch', mockFetch.mockReset())
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('subscription journal over the HTTP client', () => {
  it('separates confirmed first and renewal deposits, counts and excluded approvals per month', async () => {
    mockFetch.mockResolvedValueOnce(Response.json(periods))
    render(<SubscriptionLedgerPanel />)
    const select = await screen.findByRole('combobox', { name: '집계 월' })
    assertRead(0, '/api/admin/subscriptions/ledger')
    expect(screen.getByText(formatWon(2 * monthly.price + six.price))).toBeTruthy()
    expect(screen.getByText('입금 확인 3건')).toBeTruthy()
    expect(screen.getByText('신규 2건').nextElementSibling?.textContent).toBe(formatWon(2 * monthly.price))
    expect(screen.getByText('연장·재구독 1건').nextElementSibling?.textContent).toBe(formatWon(six.price))
    expect(screen.getByText('9건 / 3건')).toBeTruthy()
    expect(screen.getByText(/입금 확인 기록이 없는 승인 2건은 금액에서 제외/)).toBeTruthy()
    fireEvent.change(select, { target: { value: '2026-11' } })
    expect(screen.getByText('입금 확인 1건').previousElementSibling?.textContent).toBe(formatWon(monthly.price))
    expect(screen.queryByText(/입금 확인 기록이 없는 승인/)).toBeNull()
    expect(mockFetch).toHaveBeenCalledOnce()
    mockFetch.mockResolvedValueOnce(Response.json(periods))
    fireEvent.click(screen.getByRole('button', { name: '집계 갱신' }))
    expect(await screen.findByText('입금 확인 1건')).toBeTruthy()
    assertRead(1, '/api/admin/subscriptions/ledger')
  })

  it('does not present an unobserved month as zero revenue', async () => {
    mockFetch.mockResolvedValueOnce(Response.json([{ ...periods[1], applications: 0, firstCount: 0, firstKrw: 0 }]))
    render(<SubscriptionLedgerPanel />)
    expect(await screen.findByText(/기록 도입 전 입금은 집계되지 않습니다/)).toBeTruthy()
    expect(screen.queryByText('0원')).toBeNull()
  })

  it('retries a failed ledger read without displaying the error payload as a total', async () => {
    mockFetch.mockResolvedValueOnce(Response.json({ message: 'private-error' }, { status: 503 }))
      .mockResolvedValueOnce(Response.json([]))
    render(<SubscriptionLedgerPanel />)
    const error = await screen.findByRole('alert')
    expect(error.textContent).not.toContain('private-error')
    expect(screen.queryByText('집계 기록이 없습니다.')).toBeNull()
    fireEvent.click(within(error).getByRole('button', { name: '다시 조회' }))
    expect(await screen.findByText('집계 기록이 없습니다.')).toBeTruthy()
    expect(mockFetch).toHaveBeenCalledTimes(2)
    assertRead(1, '/api/admin/subscriptions/ledger')
  })

  it('loads the member history only on expansion and shows amounts exclusively for confirmed deposits', async () => {
    mockFetch.mockResolvedValueOnce(Response.json([
      { ...event, userId: 'private-id', depositorName: 'private-name', email: 'private@example.invalid', adminNote: 'private-note' },
      { ...event, id: 2, eventType: 'APPROVED' },
      { ...event, id: 1, eventType: 'CONFIRMED', planId: 'SIX_MONTHS', amountKrw: six.price },
    ]))
    const { container } = render(<SubscriptionHistory />)
    const button = screen.getByRole('button', { name: /내 구독 처리 내역/ })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(mockFetch).not.toHaveBeenCalled()
    fireEvent.click(button)
    expect(await screen.findByText('신청 반려')).toBeTruthy()
    expect(screen.getByText(/추가로 입금하기 전에 관리자에게 확인/)).toBeTruthy()
    expect(screen.getByText('입금 확인 · 승인')).toBeTruthy()
    expect(screen.getByText(formatWon(six.price))).toBeTruthy()
    expect(screen.queryByText(formatWon(monthly.price))).toBeNull()
    expect(container.innerHTML).not.toMatch(/private-|private@|test-session/)
    expect(mockFetch).toHaveBeenCalledOnce()
    assertRead(0, '/api/subscription/history')
    fireEvent.click(button)
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('loads only the selected member for an administrator and shows the original access period', async () => {
    const onClose = vi.fn()
    const member = { id: 'fixture-1', name: '회원', email: 'test@example.invalid' }
    mockFetch.mockResolvedValueOnce(Response.json([{ ...event, eventType: 'CONFIRMED', accessUntil: '2027-01-03' }]))
    render(<MemberHistoryDialog member={member} onClose={onClose} />)
    expect(await screen.findByText('승인 당시 만료일 2027-01-03')).toBeTruthy()
    assertRead(0, '/api/admin/subscriptions/fixture-1/history')
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('discards a late history result after the session changes', async () => {
    let respond!: (result: Response) => void
    mockFetch.mockImplementationOnce(() => new Promise(resolve => { respond = resolve }))
    render(<SubscriptionHistory />)
    fireEvent.click(screen.getByRole('button', { name: /내 구독 처리 내역/ }))
    assertRead(0, '/api/subscription/history')
    vi.mocked(getStoredToken).mockReturnValue('different-session')
    await act(async () => respond(Response.json([event])))
    expect(screen.queryByText('신청 반려')).toBeNull()
    expect(screen.queryByRole('list')).toBeNull()
  })
})

describe('administrator decisions bind to the displayed subscription request', () => {
  it.each([
    ['approve', monthly.id], ['approve', six.id], ['reject', monthly.id], ['reject', six.id],
  ] as const)('sends the request snapshot for %s / %s', async (action, id) => {
    const plan = getSubscriptionPlan(id)
    const applicant: UserDto = {
      id: 'fixture-member', email: 'member@example.invalid', name: '테스트회원', role: 'USER',
      subscription: 'PENDING', subscriptionRequestedAt: '2026-12-02T09:31:21.123456',
      subscriptionApprovedAt: null, subscriptionEndDate: null, createdAt: '2026-11-20',
      subscriptionPlan: plan.id === 'MONTHLY' ? 'SIX_MONTHS' : 'MONTHLY',
      requestedSubscriptionPlan: plan.id, depositorName: 'fixture-name',
    }
    mockFetch.mockResolvedValueOnce(Response.json(applicant))
    const decide = action === 'approve' ? approveSubscription : rejectSubscription
    await decide('test-session', applicant.id, applicant)
    expect(mockFetch).toHaveBeenCalledOnce()
    const [url, request] = mockFetch.mock.calls[0]
    expect(url).toBe(`https://fixture.invalid/api/admin/subscriptions/${applicant.id}/${action}`)
    expect(request?.method).toBe('POST')
    expect(new Headers(request?.headers).get('Authorization')).toBe('Bearer test-session')
    expect(JSON.parse(String(request?.body))).toStrictEqual({
      requestedAt: applicant.subscriptionRequestedAt, plan: plan.id,
      ...(action === 'approve' ? { confirmedKrw: plan.price } : {}),
    })
  })
})

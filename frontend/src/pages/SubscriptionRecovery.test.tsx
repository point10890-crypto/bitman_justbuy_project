// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchSubscriptionPlans } from '../api/authApi'
import { useAuth, type User } from '../contexts/AuthContext'
import { SUBSCRIPTION_PLANS } from '../lib/subscriptionPlans'
import SubscribePage from './SubscribePage'
import MyPage from './MyPage'

vi.mock('../api/authApi', () => ({ fetchSubscriptionPlans: vi.fn() }))
vi.mock('../contexts/AuthContext', () => ({ useAuth: vi.fn(), getStoredToken: vi.fn() }))
vi.mock('../components/app/PWAInstallPrompt', () => ({ PWAInstallPrompt: () => null }))

const refreshUser = vi.fn<() => Promise<void>>()
const applySubscription = vi.fn<() => Promise<void>>()
const member: User = {
  id: 'test', email: 'test@example.invalid', name: '테스트회원', role: 'USER',
  subscription: 'free', createdAt: '2026-01-01',
}
function show(user: User | null, account = false) {
  vi.mocked(useAuth).mockReturnValue({
    user, refreshUser, applySubscription, isGuest: !user, isLoading: false,
    login: vi.fn(), register: vi.fn(), logout: vi.fn(), updateProfile: vi.fn(), changePassword: vi.fn(),
  })
  return render(<MemoryRouter initialEntries={[account ? '/my' : '/subscribe']}>
    {account ? <MyPage /> : <SubscribePage />}
  </MemoryRouter>)
}
const pending: User = { ...member, subscription: 'pending', requestedSubscriptionPlan: 'MONTHLY' }

describe('subscription checkout recovery', () => {
  beforeEach(() => {
    refreshUser.mockReset().mockResolvedValue(undefined)
    applySubscription.mockReset().mockResolvedValue(undefined)
    vi.mocked(fetchSubscriptionPlans).mockReset().mockResolvedValue([...SUBSCRIPTION_PLANS])
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('marks plan selection as the current step for a guest and withholds transfer details', async () => {
    show(null)
    await waitFor(() => expect(screen.queryByText('이용권 정보를 확인하고 있습니다.')).toBeNull())
    expect(screen.getByText('플랜 선택').closest('li')?.getAttribute('aria-current')).toBe('step')
    expect(screen.queryByText('입금 계좌')).toBeNull()
    expect(screen.getByText(/자동 결제는 없습니다/)).toBeTruthy()
  })

  it('withholds the account until prices can be checked and gives free members a preview', async () => {
    vi.mocked(fetchSubscriptionPlans).mockResolvedValueOnce([])
    show(member)
    const retry = await screen.findByRole('button', { name: '이용권 다시 확인' })
    expect(screen.queryByText('입금 계좌')).toBeNull()
    expect(screen.getByRole('link', { name: '무료로 홈 미리보기' }).getAttribute('href')).toBe('/')
    fireEvent.click(retry)
    expect(await screen.findByText('입금 계좌')).toBeTruthy()
    expect(applySubscription).not.toHaveBeenCalled()
  })

  it('locks plan selection in flight and recovers an ambiguous response using only account reads', async () => {
    let fail!: () => void
    applySubscription.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new Error('응답 지연')) }))
    refreshUser.mockRejectedValueOnce(new Error('확인 실패'))
    show(member)
    await screen.findByText('입금 계좌')
    const submit = screen.getByRole('button', { name: '구독 신청하기' })
    fireEvent.click(submit)
    fireEvent.submit(submit.closest('form')!)
    expect(screen.getByRole('group', { name: '이용권 선택' }).hasAttribute('disabled')).toBe(true)
    await act(async () => fail())
    expect(refreshUser).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: '구독 신청하기' }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '신청 상태 확인' }))
    expect(await screen.findByRole('button', { name: '신청 다시 시도' })).toBeTruthy()
    expect(refreshUser).toHaveBeenCalledTimes(2)
    expect(applySubscription).toHaveBeenCalledOnce()
  })

  it.each([false, true])('stops polling while hidden and offline and resumes after reconnect (account %s)', async account => {
    vi.useFakeTimers()
    const visibility = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    const connectivity = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    const view = show(pending, account)
    await act(() => vi.advanceTimersByTimeAsync(30_000))
    expect(refreshUser).not.toHaveBeenCalled()
    visibility.mockReturnValue(false)
    connectivity.mockReturnValue(false)
    fireEvent(window, new Event('offline'))
    expect(screen.getByText(/인터넷 연결이 끊겼습니다/)).toBeTruthy()
    await act(() => vi.advanceTimersByTimeAsync(30_000))
    expect(refreshUser).not.toHaveBeenCalled()
    connectivity.mockReturnValue(true)
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(refreshUser).toHaveBeenCalledOnce()
    await act(() => vi.advanceTimersByTimeAsync(30_000))
    expect(refreshUser).toHaveBeenCalledTimes(2)
    view.unmount()
    await act(() => vi.advanceTimersByTimeAsync(30_000))
    expect(refreshUser).toHaveBeenCalledTimes(2)
    expect(applySubscription).not.toHaveBeenCalled()
    expect(fetchSubscriptionPlans).not.toHaveBeenCalled()
  })

  it('prevents concurrent checks and lets members retry without sending a new application', async () => {
    vi.useFakeTimers()
    let fail!: () => void
    refreshUser.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new Error('연결 지연')) }))
    show(pending)
    fireEvent.click(screen.getByRole('button', { name: '승인 상태 새로고침' }))
    await act(() => vi.advanceTimersByTimeAsync(30_000))
    expect(refreshUser).toHaveBeenCalledOnce()
    await act(async () => fail())
    expect(screen.getByText(/승인 상태를 불러오지 못했습니다/)).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '승인 상태 새로고침' })) })
    expect(refreshUser).toHaveBeenCalledTimes(2)
    expect(applySubscription).not.toHaveBeenCalled()
  })
})

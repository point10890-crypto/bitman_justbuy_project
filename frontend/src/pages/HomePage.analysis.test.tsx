// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import HomePage from './HomePage'

let subscription = 'pro'
const network = vi.fn<typeof fetch>()
vi.mock('../contexts/AuthContext', () => ({
  getStoredToken: () => 'fixture',
  useAuth: () => ({ user: { id: 'fixture', role: 'USER', subscription } }),
}))
vi.mock('../hooks/useMainConditions', () => ({
  useMainConditions: () => ({ data: null, error: null, loading: false, refetch: vi.fn() }),
}))

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
const tree = () => <MemoryRouter><HomePage /></MemoryRouter>
const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

beforeEach(() => {
  subscription = 'pro'
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-01T01:00:00Z'))
  vi.stubGlobal('fetch', network.mockReset())
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

function submitStock() {
  fireEvent.click(screen.getByRole('button', { name: 'AI 종목 분석' }))
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '테스트전자' } })
  expect(network).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '분석 실행' }))
  return within(screen.getByRole('dialog', { name: 'AI 종목 분석' }))
}

it('shows a real job response shape with partial coverage and a distinct quote timestamp', async () => {
  network.mockResolvedValueOnce(json({ jobId: 'job-1', status: 'pending' }, 202))
    .mockResolvedValueOnce(json({
      mode: '분석해줘', finalContent: '요약 확인', updatedAt: '2026-10-01T00:52:00Z', isFresh: true,
      stockPicks: [{ name: '테스트전자', code: '123456', action: '관망', quoteSource: '테스트 시세',
        quoteCheckedAt: '2026-10-01T00:48:00Z', financialSummary: '재무 근거' }],
      metadata: { agentsUsed: 2, agentsSucceeded: 1, publicationStatus: 'PARTIAL' },
    }))
  render(tree())
  const panel = submitStock()
  expect(panel.getByText(/AI 분석 중/)).toBeTruthy()
  await tick(3000)
  expect(network).toHaveBeenCalledTimes(2)
  expect(String(network.mock.calls[0][0])).toMatch(/\/api\/analysis\/live$/)
  expect(JSON.parse(String(network.mock.calls[0][1]?.body))).toEqual({ query: '테스트전자 종목 분석', mode: '분석해줘' })
  expect(panel.getByText(/일부 AI 응답/)).toBeTruthy()
  expect(panel.getByText('재무 근거')).toBeTruthy()
  expect(panel.getByText(/시세 출처 테스트 시세 · 오늘 09:48/)).toBeTruthy()
  expect(panel.getByText('오늘 09:52')).toBeTruthy()
  expect(panel.getByText('요약 확인')).toBeTruthy()
})

it('stops an existing job check when access changes to preview', async () => {
  network.mockResolvedValueOnce(json({ jobId: 'job-2' }, 202))
  const { rerender } = render(tree())
  submitStock()
  await tick(10)
  subscription = 'free'
  rerender(tree())
  await tick(5000)
  expect(network).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('button', { name: 'AI 종목 분석' })).toBeNull()
})

it('preserves the daily quota message without retrying the submission', async () => {
  network.mockResolvedValueOnce(json({ error: '오늘 라이브 분석을 모두 사용했습니다.' }, 429))
  render(tree())
  const panel = submitStock()
  await tick(10_000)
  expect(panel.getByRole('alert').textContent).toBe('오늘 라이브 분석을 모두 사용했습니다.')
  expect(network).toHaveBeenCalledTimes(1)
})

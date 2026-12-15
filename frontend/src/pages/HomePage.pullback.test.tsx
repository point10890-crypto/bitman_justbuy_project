// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { ConditionSectionResponse, MainConditionResponse } from '../api/conditionApi'
import HomePage from './HomePage'

let subscription = 'pro'
let main: MainConditionResponse
const network = vi.fn<typeof fetch>()
const refetch = vi.fn()
vi.mock('../hooks/useMainConditions', () => ({
  useMainConditions: () => ({ data: main, error: null, loading: false, refetch }),
}))
vi.mock('../contexts/AuthContext', () => ({
  getStoredToken: () => 'test-token',
  useAuth: () => ({ user: { id: 'test', role: 'USER', subscription } }),
}))

const day = '2026-12-14'
const blank = (slug: string): ConditionSectionResponse => ({
  slug, key: slug, title: slug, mode: 'BREAKOUT', endpoint: '', asOf: null, sourceStatus: 'DATA_UNAVAILABLE', signals: [],
})
function daily(sourceStatus = 'PULLBACK_DAILY', count = 1): ConditionSectionResponse {
  return {
    ...blank('pullback'), title: '눌림목 반등', mode: 'PULLBACK_REBOUND', sourceStatus,
    asOf: day,
    signals: Array.from({ length: count }, (_, i) => ({
      stockName: '반등예시' + (i + 1), stockCode: '12345' + i, rank: i + 1,
      section: 'pullback', mode: 'PULLBACK_REBOUND', capturedAt: day, capturePrice: '41,900원',
      currentPrice: '52,000', highPrice: '55,500', maxReturnPct: '+31%', stopLoss: '40,000',
      status: '후보', ruleScore: 0, aiScore: 0, finalScore: 0, summary: '저장 근거',
      riskFlags: [], evidence: [], invalidation: '',
      conditionChecks: [
        ['technical.2', '종가 반등', '+1.50%'],
        ['technical.0', '하루 급등', '+8.71%'],
        ['technical.1', '직전 종가 눌림', '-5.00%'],
        ['technical.3', '반등일 양봉 · 종가 > 시가', '시가 41,500원 → 종가 41,900원'],
      ].map(([id, criterion, observedValue]) => ({
        id, category: 'technical' as const, status: 'PASS' as const, criterion, observedValue,
        source: 'KIS', observedAt: day,
      })),
    })),
  }
}
const tree = () => <MemoryRouter><Routes>
  <Route path="/" element={<HomePage />} />
  <Route path="/subscribe" element={<p>구독 신청</p>} />
</Routes></MemoryRouter>
const card = () => within(screen.getByRole('region', { name: '눌림목 반등' }))
const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const respond = (section: ConditionSectionResponse) => network.mockResolvedValueOnce(new Response(JSON.stringify(section)))

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-15T09:00:00+09:00'))
  vi.stubGlobal('fetch', network.mockReset())
  refetch.mockReset()
  subscription = 'pro'
  main = {
    asOf: '2026-12-15T09:00:00+09:00', notice: '',
    trackRecord: { totalSignals: 0, avgMaxReturnPct: '-', winRate5d: '-' },
    sections: {
      shortTerm: blank('short-term'), swing: blank('swing'), pullback: daily(),
      leaders: blank('leaders'), themes: blank('themes'), closingBet: blank('closing-bet'), alerts: blank('alerts'),
    },
  }
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

it('keeps swing and places the three dated pullback candidates immediately after it', () => {
  main.sections.pullback = daily('PULLBACK_DAILY', 4)
  render(tree())
  const nav = within(screen.getByRole('navigation', { name: '조건검색 바로가기' }))
  expect(nav.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([
    '/#short-term', '/#swing', '/#pullback', '/#leaders', '/#themes', '/#closing-bet',
  ])
  expect(nav.getByRole('link', { name: /눌림목 반등.*일봉 확인/ })).toBeTruthy()
  expect(document.querySelector('#swing + #pullback + #leaders')).toBeTruthy()
  const panel = card()
  expect(panel.getByText(/KIS 완료 일봉 · 2026.12.14 기준/)).toBeTruthy()
  expect(panel.getByText(/직전 20거래일 평균 거래대금이 50억 원 이상/)).toBeTruthy()
  expect(panel.getByText('종가 > 시가').closest('summary')).toBeTruthy()
  expect(panel.getByText(/같은 도지와 갭 상승 후 음봉/)).toBeTruthy()
  expect(panel.getByText('반등 종가')).toBeTruthy()
  expect(panel.getByText('눌림률')).toBeTruthy()
  expect(panel.getByText('반등률')).toBeTruthy()
  expect(panel.getAllByRole('button', { name: /반등예시/ })).toHaveLength(3)
  expect(panel.getAllByText('41,900원')).toHaveLength(3)
  expect(panel.getAllByText('-5.00%')).toHaveLength(3)
  expect(panel.getAllByText('+1.50%')).toHaveLength(3)
  expect(panel.queryByText(/실시간|포착|52,000|31%|00:00|반등예시4/)).toBeNull()
  fireEvent.click(panel.getByText('반등예시1'))
  const evidence = within(panel.getByRole('region', { name: '반등예시1 검출 근거' }))
  expect(evidence.getByText(/일봉 기준 2026.12.14/)).toBeTruthy()
  expect(evidence.getByText('하루 급등').closest('details')?.open).toBe(true)
  expect(evidence.getByText('+8.71%')).toBeTruthy()
  expect(evidence.getByText('반등일 양봉 · 종가 > 시가')).toBeTruthy()
  expect(evidence.getByText('시가 41,500원 → 종가 41,900원')).toBeTruthy()
  expect(evidence.queryByText(/포착|00:00/)).toBeNull()
  expect(network).not.toHaveBeenCalled()
})

it('never substitutes live quotes, gain targets or unconfirmed checks for missing values', () => {
  const signal = main.sections.pullback!.signals[0]
  signal.capturePrice = ''
  signal.conditionChecks = [{ ...signal.conditionChecks![0], status: 'UNKNOWN' }, signal.conditionChecks![3]]
  render(tree())
  expect(card().getAllByText('-')).toHaveLength(3)
  expect(card().queryByText(/52,000|31%|1.50%/)).toBeNull()
})

it.each([
  ['PULLBACK_EMPTY', '0건', /모두 충족한 종목이 없습니다/],
  ['PULLBACK_PARTIAL', '일부 확인', /조회 범위가 제한되어/],
  ['DATA_UNAVAILABLE', '미확인', /일봉 자료를 확인하지 못했습니다/],
] as const)('distinguishes %s without background endpoint retries', async (status, state, message) => {
  main.sections.pullback = daily(status, 0)
  render(tree())
  expect(card().getByText(message)).toBeTruthy()
  expect(document.querySelector('a[href="/#pullback"] small')?.textContent).toBe(state)
  await tick(60_000)
  expect(network).not.toHaveBeenCalled()
})

it('recovers a legacy snapshot with a single authenticated GET and keeps good rows on a mismatched date', async () => {
  delete main.sections.pullback
  respond(daily('PULLBACK_PARTIAL'))
  const wrongDate = daily()
  wrongDate.signals[0].capturedAt = '2026-12-11'
  respond(wrongDate)
  render(tree())
  expect(card().getByText('데이터 준비 중')).toBeTruthy()
  await act(async () => { fireEvent.click(card().getByRole('button', { name: '눌림목 반등 최신 후보 새로고침' })) })
  expect(card().getByText('반등예시1')).toBeTruthy()
  expect(card().getByText(/확인된 후보만 표시합니다/)).toBeTruthy()
  await act(async () => { fireEvent.click(card().getByRole('button', { name: '눌림목 반등 상위 후보 새로고침' })) })
  expect(card().getByText(/기존 결과를 유지합니다/)).toBeTruthy()
  expect(card().getByText('반등예시1')).toBeTruthy()
  expect(network).toHaveBeenCalledTimes(2)
  for (const [url, init] of network.mock.calls) {
    expect(String(url)).toMatch(/\/api\/conditions\/pullback$/)
    expect(init?.method ?? 'GET').toBe('GET')
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer test-token' })
  }
  expect(refetch).not.toHaveBeenCalled()
})

it('rechecks only a cold daily scan twice, then leaves further checks to manual and main refreshes', async () => {
  main.sections.pullback = daily('PULLBACK_WAITING', 0)
  respond(daily('PULLBACK_WAITING', 0))
  respond(daily('PULLBACK_WAITING', 0))
  respond(daily())
  render(tree())
  expect(card().getByText(/완료 일봉 준비 중/)).toBeTruthy()
  await tick(5000)
  await tick(10_000)
  await tick(60_000)
  expect(network).toHaveBeenCalledTimes(2)
  await act(async () => { fireEvent.click(card().getByRole('button', { name: /최신 후보 새로고침/ })) })
  expect(card().getByText('반등예시1')).toBeTruthy()
  expect(network).toHaveBeenCalledTimes(3)
  expect(network.mock.calls.every(([url]) => String(url).endsWith('/api/conditions/pullback'))).toBe(true)
})

it.each(['member', 'server'] as const)('masks all pullback details and never fetches in %s preview', async kind => {
  if (kind === 'member') subscription = 'free'
  else {
    main.preview = true
    main.sections.pullback!.signals[0].conditionChecks = []
  }
  const { rerender } = render(tree())
  expect(card().queryByText(/41,900|41,500|반등예시|123450|5.00%|1.50%|8.71%/)).toBeNull()
  expect(card().getAllByText('•••')).toHaveLength(3)
  main = { ...main, sections: { ...main.sections, pullback: daily('PULLBACK_WAITING', 0) } }
  rerender(tree())
  await tick(60_000)
  fireEvent.click(card().getByRole('button', { name: '눌림목 반등 이용권 보기' }))
  expect(screen.getByText('구독 신청')).toBeTruthy()
  expect(network).not.toHaveBeenCalled()
})

it('stops retrying once the scan completes and retains completed rows during a same-day restart', async () => {
  main.sections.pullback = daily('PULLBACK_WAITING', 0)
  respond(daily())
  respond(daily('PULLBACK_WAITING', 0))
  render(tree())
  await tick(5000)
  expect(card().getByText('반등예시1')).toBeTruthy()
  await tick(60_000)
  expect(network).toHaveBeenCalledOnce()
  await act(async () => { fireEvent.click(card().getByRole('button', { name: /최신 후보 새로고침/ })) })
  expect(card().getByText(/기존 결과를 유지합니다/)).toBeTruthy()
  expect(card().getByText('반등예시1')).toBeTruthy()
})

it.each([
  ['absent check', undefined],
  ['unknown candle', { status: 'UNKNOWN' }],
  ['wrong category', { category: 'liquidity' }],
  ['wrong day', { observedAt: '2026-12-11' }],
  ['missing prices', { observedValue: '' }],
  ['doji', { status: 'FAIL', observedValue: '시가 41,900원 → 종가 41,900원' }],
  ['gap-up bearish candle', { status: 'FAIL', observedValue: '시가 42,000원 → 종가 41,900원' }],
] as const)('withholds a stale or contradictory pullback result with %s', (_reason, override) => {
  const checks = main.sections.pullback!.signals[0].conditionChecks!
  if (override) Object.assign(checks[3], override)
  else checks.pop()
  render(tree())
  expect(card().getByText(/반등일의 시가와 종가를 확인할 수 없어/)).toBeTruthy()
  expect(card().queryByText('반등예시1')).toBeNull()
  expect(card().queryByText('+1.50%')).toBeNull()
  expect(document.querySelector('a[href="/#pullback"] small')?.textContent).toBe('미확인')
})

it('shows only verified rows in mixed snapshots and rejects a stale manual response', async () => {
  main.sections.pullback = daily('PULLBACK_DAILY', 2)
  main.sections.pullback.signals[0].conditionChecks = undefined
  const stale = daily()
  stale.signals[0].conditionChecks!.pop()
  respond(stale)
  render(tree())
  expect(card().getByText('반등예시2')).toBeTruthy()
  expect(card().queryByText('반등예시1')).toBeNull()
  expect(card().getByText(/확인된 후보만 표시/)).toBeTruthy()
  await act(async () => { fireEvent.click(card().getByRole('button', { name: /최신 후보 새로고침/ })) })
  expect(card().getByText(/기존 결과를 유지합니다/)).toBeTruthy()
  expect(card().queryByText('반등예시1')).toBeNull()
  expect(card().getByText('반등예시2')).toBeTruthy()
})

it.each(['2026-12-15', '2026-12-16'])('rejects a current or future KST daily bar from main and manual responses (%s)', async date => {
  const unclosed = daily()
  unclosed.asOf = date
  unclosed.signals[0].capturedAt = date
  unclosed.signals[0].conditionChecks![3].observedAt = date
  main.sections.pullback = unclosed
  respond(unclosed)
  render(tree())
  expect(card().queryByText('반등예시1')).toBeNull()
  await act(async () => { fireEvent.click(card().getByRole('button', { name: /최신 후보 새로고침/ })) })
  expect(card().queryByText('반등예시1')).toBeNull()
  expect(card().getByText(/최신 결과를 확인하지 못했습니다/)).toBeTruthy()
})

it('rechecks a new completed trading date after the previous day exhausted its two attempts', async () => {
  const waiting = daily('PULLBACK_WAITING', 0)
  main.sections.pullback = waiting
  respond(waiting)
  respond(waiting)
  const { rerender } = render(tree())
  await tick(5000)
  await tick(10_000)
  expect(network).toHaveBeenCalledTimes(2)
  vi.setSystemTime(new Date('2026-12-16T09:00:00+09:00'))
  const next = { ...waiting, asOf: '2026-12-15' }
  main = { ...main, asOf: '2026-12-16T09:00:00+09:00', sections: { ...main.sections, pullback: next } }
  respond({ ...next, sourceStatus: 'PULLBACK_EMPTY' })
  rerender(tree())
  await tick(5000)
  expect(network).toHaveBeenCalledTimes(3)
  expect(card().getByText(/후보 0건 · 2026.12.15 기준/)).toBeTruthy()
})

it('keeps a confirmed manual scan against a delayed waiting poll, never across trading dates', async () => {
  const waiting = daily('PULLBACK_WAITING', 0)
  main.sections.pullback = waiting
  respond(daily())
  const { rerender } = render(tree())
  await act(async () => { fireEvent.click(card().getByRole('button', { name: /최신 후보 새로고침/ })) })
  expect(card().getByText('반등예시1')).toBeTruthy()
  main = { ...main, asOf: '2026-12-15T09:00:30+09:00' }
  rerender(tree())
  expect(card().getByText('반등예시1')).toBeTruthy()
  expect(card().getByText(/기존 결과를 유지합니다/)).toBeTruthy()
  vi.setSystemTime(new Date('2026-12-16T09:00:00+09:00'))
  main = { ...main, asOf: '2026-12-16T09:00:00+09:00', sections: { ...main.sections, pullback: { ...waiting, asOf: '2026-12-15' } } }
  rerender(tree())
  expect(card().queryByText('반등예시1')).toBeNull()
  expect(card().getByText(/완료 일봉 준비 중/)).toBeTruthy()
})

it('labels the old feed while a new Korean day awaits reconciliation', () => {
  const { rerender } = render(tree())
  vi.setSystemTime(new Date('2026-12-16T00:00:01+09:00'))
  rerender(tree())
  expect(card().getByText(/이전 조회.*2026.12.14 기준/)).toBeTruthy()
  expect(document.querySelector('a[href="/#pullback"] small')?.textContent).toBe('이전 결과')
})

it('trusts a fresh Monday query with Friday as the previous completed trading day', () => {
  vi.setSystemTime(new Date('2026-12-14T08:50:00+09:00'))
  main.asOf = '2026-12-14T08:50:00+09:00'
  const friday = daily()
  friday.asOf = '2026-12-11'
  friday.signals[0].capturedAt = friday.asOf
  friday.signals[0].conditionChecks![3].observedAt = friday.asOf
  main.sections.pullback = friday
  render(tree())
  expect(card().getByText(/KIS 완료 일봉 · 2026.12.11 기준/)).toBeTruthy()
  expect(document.querySelector('a[href="/#pullback"] small')?.textContent).toBe('일봉 확인')
})

it('drops a manually verified snapshot when the next feed switches to preview', async () => {
  main.sections.pullback = daily('PULLBACK_WAITING', 0)
  respond(daily())
  const { rerender } = render(tree())
  await act(async () => { fireEvent.click(card().getByRole('button', { name: /최신 후보 새로고침/ })) })
  expect(card().getByText('반등예시1')).toBeTruthy()
  main = { ...main, preview: true, tier: 'NONE' }
  rerender(tree())
  expect(card().queryByText('반등예시1')).toBeNull()
  expect(card().queryByText('종목 비공개')).toBeNull()
  expect(card().getByText(/완료 일봉 준비 중/)).toBeTruthy()
})

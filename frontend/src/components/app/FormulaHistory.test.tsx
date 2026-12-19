// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FormulaAgentCard } from './FormulaAgentCard'

vi.mock('../../contexts/AuthContext', () => ({ getStoredToken: () => 'pro' }))

const friday = '2026-10-16'
const saturday = '2026-10-17'
const thursday = '2026-10-15'
const detection = {
  code: '000001', name: '첫검출', firstAt: friday + 'T00:30:20Z', observedAt: friday + 'T00:29:50Z',
  lastAt: friday + 'T06:03:00Z', hits: 3, evidence: '원형 8신호 통과',
  firstPrice: 10000, price: 10500, priceAt: saturday + 'T00:01:00Z', priceDay: friday,
  priceKind: 'DAILY', returnPct: 5,
}
const record = {
  strategy: 'eight-signal', date: friday, today: saturday, previousTradingDay: friday,
  marketDay: true, days: [friday, thursday], status: 'RECORDED',
  lastScanAt: friday + 'T06:29:00Z', scans: 8, rows: [detection],
}
function show(history: (url: string, init: RequestInit) => unknown, locked = false) {
  let intersect!: (isIntersecting: boolean) => void
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      intersect = isIntersecting => callback([{ isIntersecting }])
    }
    observe() {}
    disconnect() {}
  })
  const fetch = vi.fn((url: string, options: RequestInit) => url.includes('/history')
    ? history(url, options)
    : Promise.resolve(Response.json({ status: 'CLOSED', result: null, universe: 421, running: false })))
  vi.stubGlobal('fetch', fetch)
  const view = render(<FormulaAgentCard locked={locked} onSubscribe={vi.fn()} />)
  return {
    ...view, fetch,
    visibility: (visible: boolean) => act(async () => { intersect(visible) }),
  }
}
const click = (name: string | RegExp) => act(async () => {
  fireEvent.click(screen.getByRole('button', { name }))
})
const region = () => screen.getByRole('region', { name: '검출 이력' })

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('retains first detection, pending prices and dated return sources after close, separate from live', async () => {
  const history = vi.fn().mockResolvedValue(Response.json({ ...record, rows: [
    detection,
    { ...detection, code: '000002', name: '장중가', priceKind: 'LIVE', priceAt: friday + 'T06:15:00Z',
      price: 9850, returnPct: -1.5 },
    { ...detection, code: '000003', name: '대기중', price: null, priceKind: null, priceDay: null, priceAt: null, returnPct: null },
  ] }))
  const { visibility } = show(history)
  await visibility(true)
  expect(history).toHaveBeenCalledWith(expect.stringMatching(/\/eight-signal\/history$/),
    expect.objectContaining({ cache: 'no-store', headers: { Authorization: 'Bearer pro' } }))
  expect(screen.getByText(/정규장 감시 종료/)).toBeTruthy()
  expect(screen.getByText('누적 3종목')).toBeTruthy()
  expect(region().dataset).toMatchObject({ strategy: 'eight-signal', date: friday, state: 'RECORDED' })
  expect(region().querySelectorAll('[data-history-code]')).toHaveLength(3)
  expect(region().querySelector('summary small, time, [aria-pressed]')).toBeNull()
  const first = region().querySelector<HTMLElement>('[data-history-code="000001"]')!
  expect(first.textContent).toContain('최초 09:30:20 · 3회 검출')
  expect(first.textContent).toContain('10,000원 → 10,500원')
  expect(first.textContent).toContain(friday + ' 종가 기준')
  expect(first.textContent).toContain('+5.00%')
  fireEvent.click(within(first).getByText('검출 근거'))
  expect(first.textContent).toContain('최초 시세 09:29:50 · 마지막 검출 15:03:00')
  expect(first.textContent).toContain('원형 8신호 통과')
  expect(screen.getByText(friday + ' 장중 15:15:00 기준')).toBeTruthy()
  expect(screen.getByText('-1.50%')).toBeTruthy()
  expect(screen.getByText('시세 대기')).toBeTruthy()
  expect(screen.queryByText('0.00%')).toBeNull()
})

it('resolves today, previous and custom dates against server dates and distinguishes empty from missing', async () => {
  const history = vi.fn()
    .mockResolvedValueOnce(Response.json(record))
    .mockResolvedValueOnce(Response.json({ ...record, date: saturday, status: 'CLOSED', marketDay: false, rows: [] }))
    .mockResolvedValueOnce(Response.json({ ...record, rows: [] }))
    .mockResolvedValueOnce(Response.json({ ...record, date: thursday, status: 'PARTIAL', rows: [] }))
    .mockResolvedValueOnce(Response.json({ ...record, date: '2026-01-08', status: 'NO_RECORD', rows: [] }))
  const { visibility } = show(history)
  await visibility(true)
  const input = screen.getByLabelText('조회 날짜') as HTMLInputElement
  expect(input.value).toBe(friday)
  expect(input.max).toBe(saturday)
  await click('오늘 누적')
  expect(input.value).toBe(saturday)
  expect(screen.getByText(/휴장일입니다/)).toBeTruthy()
  expect(screen.queryByText('누적 0종목')).toBeNull()
  await click('이전 거래일')
  expect(screen.getByText(/저장된 감시 회차에서 검출된 종목이 없습니다/)).toBeTruthy()
  await click(thursday)
  expect(screen.getByText(/일부 기록만/)).toBeTruthy()
  expect(screen.queryByText('누적 0종목')).toBeNull()
  await act(async () => { fireEvent.change(input, { target: { value: '2026-01-08' } }) })
  expect(screen.getByText(/이날 저장된 감시 기록이 없습니다/)).toBeTruthy()
  expect(screen.queryByText('누적 0종목')).toBeNull()
  expect(history.mock.calls.map(([url]) => url.split('/history')[1])).toEqual([
    '', '?date=today', '?date=previous', '?date=' + thursday, '?date=2026-01-08',
  ])
})

it('drops delayed responses when selecting another date or strategy, never leaks history into replay or locked views', async () => {
  let finish!: (response: Response) => void
  const history = vi.fn()
    .mockResolvedValueOnce(Response.json(record))
    .mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve }))
    .mockResolvedValueOnce(Response.json({ ...record, strategy: 'riemann', rows: [{ ...detection, name: '리만선정' }] }))
  const { visibility, rerender } = show(history)
  await visibility(true)
  await click(thursday)
  expect(region().textContent).not.toContain('첫검출')
  await click(/리만가설 신호 우량주/)
  expect(history.mock.calls[2][0]).toMatch(/\/riemann\/history$/)
  expect(history.mock.calls[1][1].signal.aborted).toBe(true)
  await act(async () => { finish(Response.json({ ...record, date: thursday })) })
  expect(region().textContent).toContain('리만선정')
  expect(region().textContent).not.toContain('첫검출')
  await click(/8신호 저장 자료 재현/)
  expect(screen.queryByRole('region', { name: '검출 이력' })).toBeNull()
  rerender(<FormulaAgentCard locked onSubscribe={vi.fn()} />)
  expect(screen.queryByRole('region', { name: '검출 이력' })).toBeNull()
  expect(history).toHaveBeenCalledTimes(3)
})

it('skips requests while offscreen, in a hidden tab or locked, and rechecks the selected period on return', async () => {
  vi.useFakeTimers()
  const history = vi.fn().mockImplementation(async () => Response.json(record))
  const { visibility, fetch, rerender } = show(history)
  expect(fetch).not.toHaveBeenCalled()
  await visibility(true)
  await click('이전 거래일')
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
  expect(history).toHaveBeenCalledTimes(3)
  expect(history.mock.calls[2][0]).toMatch(/history\?date=previous$/)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
  expect(history).toHaveBeenCalledTimes(3)
  vi.restoreAllMocks()
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(history).toHaveBeenCalledTimes(4)
  await visibility(false)
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
  expect(history).toHaveBeenCalledTimes(4)
  rerender(<FormulaAgentCard locked onSubscribe={vi.fn()} />)
  expect(screen.queryByRole('region', { name: '검출 이력' })).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
  expect(history).toHaveBeenCalledTimes(4)
})

it('allows recovery from a missing service or wrong strategy payload without presenting a false zero', async () => {
  const history = vi.fn()
    .mockResolvedValueOnce(Response.json({ ...record, status: 'UNAVAILABLE', rows: [] }))
    .mockResolvedValueOnce(Response.json({ ...record, strategy: 'riemann' }))
    .mockResolvedValueOnce(Response.json(record))
  const { visibility } = show(history)
  await visibility(true)
  expect(region().dataset.state).toBe('UNAVAILABLE')
  expect(screen.queryByText('누적 0종목')).toBeNull()
  await click('다시 조회')
  expect(region().dataset.state).toBe('ERROR')
  expect(region().textContent).not.toContain('첫검출')
  await click('다시 조회')
  expect(region().dataset.state).toBe('RECORDED')
  expect(region().textContent).toContain('첫검출')
})

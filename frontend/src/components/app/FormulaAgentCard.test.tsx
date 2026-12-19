// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FormulaAgentCard } from './FormulaAgentCard'

vi.mock('../../contexts/AuthContext', () => ({ getStoredToken: () => 'test' }))

const snapshot = {
  day: '20261012', market: 'UN', environment: 'real', attempted: 421,
  oldest_observed_at: '2026-10-12T00:06:19Z', snapshot_time: '2026-10-12T00:07:42Z',
}
const eight = {
  ...snapshot, through: '20261009', input_count: 421, archive_missing: 0, rows: [],
  counts: { original: 15, recent: 3, common: 1, selected: 0 },
}
const riemann = { ...snapshot, checked: 421, technical: 2, missing: 0, rows: [] }
const response = (result: unknown, status = 'READY') =>
  Response.json({ result, status, universe: 421, running: false })
const choose = (name: RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const show = (fetch: (url: string, init: RequestInit) => unknown) => {
  // History has an independent request and must not consume the live fixtures.
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => url.endsWith('/history')
    ? Promise.resolve(new Response(null, { status: 503 })) : fetch(url, init))
  return render(<FormulaAgentCard locked={false} onSubscribe={vi.fn()} />)
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('FormulaAgentCard live strategies', () => {
  it('displays only the selected strategy’s verified rows, evidence and endpoint', async () => {
    const stats = { wins: 14, n: 22, rate: 63.63, avg: 3.6 }
    const fetch = vi.fn()
      .mockResolvedValueOnce(response({ ...eight, counts: { ...eight.counts, selected: 1 }, archive_through: '20260930',
        rows: [{ code: '000001', name: '표본검증', selected: true, observed_at: snapshot.oldest_observed_at,
          recent: { all: stats, spaced: stats }, archive: { all: stats } }] }))
      .mockResolvedValueOnce(response({ ...riemann, rows: [{ code: '000002', name: '기술검증', close: 9000,
        strength: 131, pbr: 1.25, market_cap: 600_000_000_000, credit_ratio: 1, fiscal_period: '202512',
        trade_time: snapshot.snapshot_time, conditions: { A: true, S: true } }] }))
    const { rerender } = show(fetch)
    choose(/8신호 20봉/)
    expect(await screen.findByText('표본검증')).toBeTruthy()
    choose(/최근 감시 보기/)
    expect(document.activeElement?.id).toBe('formula-current')
    expect(screen.getByText(/최근 20봉 비중복 14\/22/)).toBeTruthy()
    choose(/리만가설 신호 우량주/)
    expect(await screen.findByText('기술검증')).toBeTruthy()
    expect(screen.queryByText('표본검증')).toBeNull()
    expect(screen.getByText(/9,000원 · 체결강도 131%/)).toBeTruthy()
    expect(screen.getByText(/PBR 1.25배/)).toBeTruthy()
    expect(screen.getByText('A 충족 · S 충족')).toBeTruthy()
    expect(screen.getByRole('button', { pressed: true }).textContent).toContain('GET /api/analysis/formula-agent/riemann')
    rerender(<FormulaAgentCard locked onSubscribe={vi.fn()} />)
    expect(screen.getByRole('button', { name: '구독 안내' })).toBeTruthy()
    expect(screen.queryByText('기술검증')).toBeNull()
    expect(screen.queryByText(/당일 조회 시도/)).toBeNull()
    expect(screen.queryByText('09:07:42')).toBeNull()
  })

  it('shows KIS times and separates unmeasured stocks from failed technical candidate verification', async () => {
    const fetch = vi.fn().mockResolvedValue(response({ ...riemann, checked: 415, missing: 2 }, 'PARTIAL'))
    show(fetch)
    choose(/리만가설 신호 우량주/)
    expect(await screen.findByText('KIS UN 실전 · 2026-10-12 KST')).toBeTruthy()
    expect(screen.getByText('09:06:19').getAttribute('datetime')).toBe(snapshot.oldest_observed_at)
    expect(screen.getByText('09:07:42').getAttribute('datetime')).toBe(snapshot.snapshot_time)
    expect(screen.getByText(/당일 조회 시도 421\/421종목 · 이번 판정 415종목/)).toBeTruthy()
    expect(screen.getByText(/이번 판정에서 6종목/)).toBeTruthy()
    expect(screen.getByText(/기술 통과 종목 중 2종목/)).toBeTruthy()
    expect(screen.queryByText(/조건을 충족한 종목이 없습니다/)).toBeNull()
    expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/\/formula-agent\/riemann$/),
      expect.objectContaining({ cache: 'no-store', headers: { Authorization: 'Bearer test' } }))
  })

  it('updates the eight-signal scan time after 30 seconds and distinguishes missing history from a complete zero', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn()
      .mockResolvedValueOnce(response({ ...eight, archive_missing: 1 }, 'PARTIAL'))
      .mockResolvedValueOnce(response({ ...eight, snapshot_time: '2026-10-12T00:09:42Z' }))
    show(fetch)
    await act(async () => { choose(/8신호 20봉/) })
    expect(screen.getByText('09:07:42')).toBeTruthy()
    expect(screen.getByText(/기존 성과 자료 미확인 1종목/)).toBeTruthy()
    expect(screen.queryByText(/선별 조건을 충족한 종목이 없습니다/)).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch).toHaveBeenLastCalledWith(expect.stringMatching(/\/formula-agent\/eight-signal$/), expect.anything())
    expect(screen.queryByText('09:07:42')).toBeNull()
    expect(screen.getByText('09:09:42')).toBeTruthy()
    expect(screen.getByText(/선별 조건을 충족한 종목이 없습니다/)).toBeTruthy()
  })

  it('clears live evidence across replay and prevents a delayed response from replacing the selected strategy', async () => {
    let finish!: (value: Response) => void
    const fetch = vi.fn()
      .mockResolvedValueOnce(response(riemann))
      .mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve }))
      .mockResolvedValueOnce(response(eight))
    show(fetch)
    choose(/리만가설 신호 우량주/)
    expect(await screen.findByText(/전체 종목을 판정한 결과/)).toBeTruthy()
    choose(/8신호 저장 자료 재현/)
    expect(screen.queryByText('09:07:42')).toBeNull()
    choose(/리만가설 신호 우량주/)
    expect(screen.queryByText('09:07:42')).toBeNull()
    choose(/8신호 20봉/)
    expect(await screen.findByText(/최근 성과 2026-10-09까지/)).toBeTruthy()
    await act(async () => { finish(response(riemann)) })
    expect(screen.queryByText(/전체 종목을 판정한 결과/)).toBeNull()
    expect(screen.getByText(/최근 성과 2026-10-09까지/)).toBeTruthy()
  })
})

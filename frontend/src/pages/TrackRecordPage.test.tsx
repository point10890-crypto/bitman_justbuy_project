// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { MemberTrackRecordResponse, TrackRecordMode } from '../api/conditionApi'
import TrackRecordPage from './TrackRecordPage'

vi.mock('../contexts/AuthContext', () => ({ getStoredToken: () => 'fixture-session' }))
vi.mock('../api/config', () => ({ API_BASE: 'https://fixture.invalid' }))

const fetchMock = vi.fn<typeof fetch>()
const pending: TrackRecordMode = {
  mode: 'BREAKOUT', title: '단타', returnBasis: '장중 포착가 → 당일 종가', hitRateBasis: '추적 기간 중 도달',
  totalSignals: 2, verifiedCount: 0, wins: 0, losses: 0, winRate: '-', avgReturnPct: '-', avgMaxReturnPct: '-',
  targetHitRate: '-', stopHitRate: '-', avgBenchmarkReturnPct: '-', avgExcessReturnPct: '-', marketBeatRate: '-',
}

function result(record: TrackRecordMode, days = 30): MemberTrackRecordResponse {
  return {
    from: days === 30 ? '2026-11-15' : '2026-09-16', to: '2026-12-14', days,
    modes: [record], overall: { ...record, mode: 'ALL', title: '전체' }, benchmarkLabel: null, note: '',
  }
}

function show() {
  render(<MemoryRouter><TrackRecordPage /></MemoryRouter>)
}

describe('member performance', () => {
  beforeEach(() => { vi.stubGlobal('fetch', fetchMock.mockReset()) })
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('distinguishes captures with no verified outcome from a period with no captures', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(result(pending)))
      .mockResolvedValueOnce(Response.json(result({ ...pending, totalSignals: 0 }, 90)))
    show()
    const card = within(await screen.findByRole('region', { name: '단타' }))
    expect(card.getByText('장중 포착가 → 당일 종가')).toBeTruthy()
    expect(card.getByText('포착 2건')).toBeTruthy()
    expect(card.getByText('미검증 2건')).toBeTruthy()
    expect(screen.queryByText(/포착 기록이 없습니다/)).toBeNull()
    expect(screen.queryByText(/다음 거래일 결과|승률 0%/)).toBeNull()
    const [url, request] = fetchMock.mock.calls[0]
    expect(url).toBe('https://fixture.invalid/api/performance/track-record?days=30')
    expect(new Headers(request?.headers).get('Authorization')).toBe('Bearer fixture-session')
    fireEvent.click(screen.getByRole('button', { name: '최근 90일' }))
    expect(await screen.findByText('조회 기간에 포착 기록이 없습니다.')).toBeTruthy()
    expect(fetchMock.mock.calls[1][0]).toBe('https://fixture.invalid/api/performance/track-record?days=90')
    expect(screen.queryByText('미검증 2건')).toBeNull()
  })

  it('shows the measured sample, flats and the stop-only observation period without invented maxima', async () => {
    const measured = { ...pending, totalSignals: 4, verifiedCount: 3, wins: 1, losses: 1,
      winRate: '33%', avgReturnPct: '-0.50%', stopHitRate: '33%' }
    fetchMock.mockResolvedValueOnce(Response.json(result(measured)))
    show()
    const card = within(await screen.findByRole('region', { name: '단타' }))
    expect(card.getByText('검증 3건')).toBeTruthy()
    expect(card.getByText('미검증 1건')).toBeTruthy()
    expect(card.getByText('1승 1패 · 보합 1건')).toBeTruthy()
    expect(card.getByText('승률 33%')).toBeTruthy()
    expect(card.getByText('평균 -0.50%').classList.contains('loss-text')).toBe(true)
    expect(card.getByText(/추적 기간 중 도달/)).toBeTruthy()
    expect(card.queryByText(/평균 최대|목표가 도달|시장 대비/)).toBeNull()
  })

  it('retries the selected range and ignores a delayed response from the previous selection', async () => {
    let finish!: (response: Response) => void
    fetchMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(Response.json(result(pending, 90)))
    show()
    fireEvent.click(screen.getByRole('button', { name: '최근 90일' }))
    fireEvent.click(await screen.findByRole('button', { name: '다시 조회' }))
    expect(await screen.findByText('2026-09-16 ~ 2026-12-14')).toBeTruthy()
    await act(async () => finish(Response.json(result(pending))))
    expect(screen.queryByText('2026-11-15 ~ 2026-12-14')).toBeNull()
    expect(screen.getByRole('button', { name: '최근 90일', pressed: true })).toBeTruthy()
    expect(fetchMock.mock.calls[2][0]).toBe(fetchMock.mock.calls[1][0])
  })
})

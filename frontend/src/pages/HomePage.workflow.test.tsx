// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { ConditionSectionResponse, MainConditionResponse } from '../api/conditionApi'
import { fetchConditionSection } from '../api/conditionApi'
import HomePage from './HomePage'

let subscription = 'pro'
let main: MainConditionResponse
let feedError: string | null
const { analyze, refetch } = vi.hoisted(() => ({ analyze: vi.fn(), refetch: vi.fn() }))
vi.mock('../hooks/useMainConditions', () => ({ useMainConditions: () => ({ data: main, error: feedError, loading: false, refetch }) }))
vi.mock('../hooks/useAnalysis', () => ({ useAnalysis: () => ({ result: null, loading: false, error: null, analyze, clear: vi.fn() }) }))
vi.mock('../contexts/AuthContext', () => ({ getStoredToken: () => undefined, useAuth: () => ({ user: { role: 'USER', id: 'fixture', subscription } }) }))
vi.mock('../api/conditionApi', () => ({ fetchConditionSection: vi.fn() }))

const moment = '2026-10-12T09:00:00+09:00'
const section = (slug: string, stockName: string, asOf = moment): ConditionSectionResponse => ({
  slug, key: slug, title: slug, mode: 'BREAKOUT', endpoint: '', sourceStatus: 'REALTIME_SCAN', asOf,
  signals: [{ stockName, stockCode: slug, capturePrice: '42,210', currentPrice: '42,000', highPrice: '-', stopLoss: '-',
    section: slug, mode: 'BREAKOUT', rank: 1, maxReturnPct: '-', status: '포착',
    ruleScore: 0, aiScore: 0, finalScore: 0, summary: '근거', evidence: [], riskFlags: [], invalidation: '', capturedAt: asOf,
  }],
})
const tree = () => <MemoryRouter><Routes>
  <Route path="/" element={<HomePage />} />
  <Route path="/subscribe" element={<div>신청 화면</div>} />
</Routes></MemoryRouter>
const refresh = (name: string) => screen.getByRole('button', { name: name + ' 상위 후보 새로고침' })

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-12T10:32:00+09:00'))
  subscription = 'pro'
  feedError = null
  main = { asOf: moment, notice: '', trackRecord: { totalSignals: 0, avgMaxReturnPct: '-', winRate5d: '-' },
    sections: {
      shortTerm: section('short-term', '비밀'), swing: section('swing', '두번째'),
      leaders: section('leaders', '주도'), themes: section('themes', '테마'),
      closingBet: section('closing-bet', '종가'), alerts: section('alerts', '알림'),
    },
  }
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it.each(['riemann', 'eight-signal'])('opens the linked live strategy %s directly and lets a failed lookup retry immediately', async mode => {
  const fetch = vi.fn().mockRejectedValueOnce(Error('offline'))
    .mockResolvedValueOnce(Response.json({ result: null, status: 'WAITING', universe: 421, running: true }))
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => url.endsWith('/history')
    ? Promise.resolve(Response.json({ strategy: mode, date: '2026-10-12', status: 'NO_RECORD', rows: [], days: [] }))
    : fetch(url, init))
  render(<MemoryRouter initialEntries={['/?formula=' + mode + '#formula-agent']}><HomePage /></MemoryRouter>)
  const card = within(screen.getByRole('region', { name: '수식 에이전트 검색' }))
  expect(await card.findByText('감시 상태를 불러오지 못했습니다.')).toBeTruthy()
  const selected = card.getByRole('button', { pressed: true })
  expect(selected.textContent).toContain('GET /api/analysis/formula-agent/' + mode)
  fireEvent.click(selected)
  expect(await card.findByText(/장중 시세·수정일봉 확인 대기/)).toBeTruthy()
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(fetch.mock.calls.every(([url]) => url.endsWith('/formula-agent/' + mode))).toBe(true)
})

it('never activates a replay or grants access based on the URL', () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const view = render(<MemoryRouter initialEntries={['/?formula=replay#formula-agent']}><HomePage /></MemoryRouter>)
  expect(within(screen.getByRole('region', { name: '수식 에이전트 검색' })).getByRole('button', { pressed: true }).textContent).toContain('GET /api/analysis/formula-agent/eight-signal')
  view.unmount()
  subscription = 'free'
  render(<MemoryRouter initialEntries={['/?formula=riemann#formula-agent']}><HomePage /></MemoryRouter>)
  expect(within(screen.getByRole('region', { name: '수식 에이전트 검색' })).getByRole('button', { name: '구독 안내' })).toBeTruthy()
  expect(fetch).not.toHaveBeenCalled()
})

it('only shows the mobile upgrade shortcut after the inline offer has scrolled away', () => {
  subscription = 'free'
  let observe!: (visible: boolean, bottom: number) => void
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: { isIntersecting: boolean, boundingClientRect: { bottom: number } }[]) => void) {
      observe = (visible, bottom) => callback([{ isIntersecting: visible, boundingClientRect: { bottom } }])
    }
    observe() {}
    disconnect() {}
  })
  render(tree())
  const shortcut = () => screen.queryByRole('button', { name: /전체 종목과 검출 근거 보기/ })
  expect(shortcut()).toBeNull()
  act(() => observe(false, 1200))
  expect(shortcut()).toBeNull()
  act(() => observe(false, -20))
  expect(shortcut()).toBeTruthy()
  act(() => observe(true, 200))
  expect(shortcut()).toBeNull()
})

it('allows independent section requests and ignores double taps during each request', async () => {
  let finish!: (value: ConditionSectionResponse) => void
  const slow = new Promise<ConditionSectionResponse>(resolve => { finish = resolve })
  vi.mocked(fetchConditionSection).mockReturnValueOnce(slow).mockResolvedValueOnce(section('swing', '새 스윙'))
  render(tree())
  fireEvent.click(refresh('단타'))
  fireEvent.click(refresh('단타'))
  fireEvent.click(refresh('스윙'))
  expect(fetchConditionSection).toHaveBeenCalledTimes(2)
  expect(await screen.findByText('새 스윙')).toBeTruthy()
  await act(async () => { finish(section('short-term', '새 단타')); await slow })
  expect(screen.getByText('새 단타')).toBeTruthy()
  expect(screen.getByText('새 스윙')).toBeTruthy()
})

it('keeps the last good data when refreshing one card fails and retries only that card', async () => {
  vi.mocked(fetchConditionSection).mockResolvedValueOnce(section('short-term', '확인한 종목'))
    .mockRejectedValueOnce(Error('raw backend error')).mockResolvedValueOnce(section('short-term', '복구한 종목'))
  render(tree())
  fireEvent.click(refresh('단타'))
  expect(await screen.findByText('확인한 종목')).toBeTruthy()
  fireEvent.click(refresh('단타'))
  const card = within(screen.getByRole('region', { name: '단타' }))
  expect(await card.findByText(/기존 결과를 유지합니다/)).toBeTruthy()
  expect(card.getByText('확인한 종목')).toBeTruthy()
  expect(card.queryByText(/raw backend error/)).toBeNull()
  fireEvent.click(card.getByRole('button', { name: '단타 다시 불러오기' }))
  expect(await card.findByText('복구한 종목')).toBeTruthy()
  expect(card.queryByText(/기존 결과/)).toBeNull()
  expect(refetch).not.toHaveBeenCalled()
  expect(analyze).not.toHaveBeenCalled()
})

it('does not let a second older or mismatched result replace an accepted manual snapshot', async () => {
  vi.mocked(fetchConditionSection).mockResolvedValueOnce(section('short-term', '새로운 결과', '2026-10-12T10:20:00+09:00'))
    .mockResolvedValueOnce(section('short-term', '느린 결과', '2026-10-12T09:30:00+09:00'))
    .mockResolvedValueOnce(section('themes', '엉뚱한 결과', '2026-10-12T10:30:00+09:00'))
  render(tree())
  fireEvent.click(refresh('단타'))
  expect(await screen.findByText('새로운 결과')).toBeTruthy()
  for (let attempt = 0; attempt < 2; attempt++) {
    await act(async () => { fireEvent.click(refresh('단타')) })
    expect(screen.getByText('새로운 결과')).toBeTruthy()
    expect(screen.queryByText('느린 결과')).toBeNull()
    expect(screen.queryByText('엉뚱한 결과')).toBeNull()
  }
})

it('separates the feed fetch time from saved and partial results, and enables recovery after a polling error', () => {
  main.sections.swing = section('swing', '지난 관측', '2026-10-09T12:03:00+09:00')
  main.sections.closingBet.sourceStatus = 'CLOSING_PRECLOSE_PARTIAL'
  const { rerender } = render(tree())
  const nav = within(screen.getByRole('navigation', { name: '조건검색 바로가기' }))
  expect(nav.getByRole('link', { name: /스윙.*이전/ })).toBeTruthy()
  expect(nav.getByRole('link', { name: /종가매매.*일부/ })).toBeTruthy()
  feedError = 'internal error'
  rerender(tree())
  expect(screen.getByText(/마지막 조회 결과/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '전체 다시 불러오기' }))
  expect(refetch).toHaveBeenCalledTimes(1)
  expect(fetchConditionSection).not.toHaveBeenCalled()
})

it.each(['account', 'server'])('keeps the %s preview masked and routes a click to plans without starting AI', type => {
  if (type === 'account') subscription = 'free'
  else main.preview = true
  render(tree())
  expect(screen.queryByText('비밀')).toBeNull()
  expect(screen.queryByText('42,210')).toBeNull()
  const card = within(screen.getByRole('region', { name: '단타' }))
  fireEvent.click(card.getByRole('button', { name: /구독 후/ }))
  expect(screen.getByText('신청 화면')).toBeTruthy()
  expect(analyze).not.toHaveBeenCalled()
  expect(fetchConditionSection).not.toHaveBeenCalled()
})

it('does not submit a paid search from a free preview', () => {
  subscription = 'free'
  const network = vi.fn()
  vi.stubGlobal('fetch', network)
  render(tree())
  fireEvent.click(screen.getByRole('button', { name: '급등 후 눌림목 반등 종목' }))
  expect(screen.getByText('신청 화면')).toBeTruthy()
  expect(network).not.toHaveBeenCalled()
})

it('uses live access when handling menu events and removes open evidence on preview downgrade', () => {
  const { rerender } = render(tree())
  fireEvent.click(screen.getByRole('button', { name: /비밀/ }))
  expect(screen.getByRole('region', { name: '비밀 검출 근거' })).toBeTruthy()
  main = { ...main, tier: 'NONE', preview: true }
  rerender(tree())
  expect(screen.queryByRole('region', { name: '비밀 검출 근거' })).toBeNull()
  fireEvent(window, new CustomEvent('bitman:home-action', { detail: 'stock' }))
  expect(screen.getByText('신청 화면')).toBeTruthy()
  expect(analyze).not.toHaveBeenCalled()
})

it('labels alert prices correctly and only starts extra analysis after a separate click', () => {
  render(tree())
  const card = within(screen.getByRole('region', { name: '종목 알림이' }))
  expect(card.getByText('현재가')).toBeTruthy()
  fireEvent.click(card.getByRole('button', { name: /검출 근거 펼치기/ }))
  expect(analyze).not.toHaveBeenCalled()
  fireEvent.click(card.getByRole('button', { name: '추가 AI 분석' }))
  expect(analyze).toHaveBeenCalledWith('알림 종목 알림이 상세 분석', '분석해줘')
})

it('opens stock analysis from the menu without spending quota and submits only an explicit question', () => {
  render(tree())
  fireEvent(window, new CustomEvent('bitman:home-action', { detail: 'stock' }))
  const input = screen.getByRole('textbox', { name: '분석할 종목명 또는 조건' })
  expect(document.activeElement).toBe(input)
  expect(screen.getByText(/새 분석을 실행하면 일일 분석 횟수/)).toBeTruthy()
  fireEvent.submit(screen.getByRole('search'))
  expect(analyze).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: '  테스트전자 수급  ' } })
  fireEvent.click(screen.getByRole('button', { name: '분석 실행' }))
  expect(analyze).toHaveBeenCalledTimes(1)
  expect(analyze).toHaveBeenCalledWith('테스트전자 수급 종목 분석', '분석해줘')
  const dialog = screen.getByRole('dialog', { name: 'AI 종목 분석' })
  fireEvent.keyDown(dialog, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps instructions free and separates a selected stock analysis from the category results', () => {
  render(tree())
  expect(screen.getByRole('link', { name: '앱 이용방법' }).getAttribute('href')).toMatch(/^\/guide/)
  for (const name of ['단타', '스윙', '주도주', '테마주']) {
    const panel = within(screen.getByRole('region', { name }))
    fireEvent.click(panel.getByRole('button', { name: /검출 근거 펼치기/ }))
    fireEvent.click(panel.getByRole('button', { name: '추가 AI 분석' }))
    expect(analyze).toHaveBeenLastCalledWith(expect.stringContaining(name + ' 상세 분석'), '분석해줘')
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))
  }
  expect(analyze).toHaveBeenCalledTimes(4)
})

it.each([401, 403, 429])('does not submit a fallback engine request on a denied search (%i)', async status => {
  const network = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: '다시 로그인하세요.' }), { status }))
  vi.stubGlobal('fetch', network)
  render(tree())
  fireEvent.click(screen.getByRole('button', { name: '급등 후 눌림목 반등 종목' }))
  expect(await screen.findByText('다시 로그인하세요.')).toBeTruthy()
  expect(network).toHaveBeenCalledTimes(1)
})

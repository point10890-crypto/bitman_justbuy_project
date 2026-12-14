// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ScreenResult, Strategy, Translation } from '../api/engineApi'
import type { KeywordSearchResponse } from '../api/keywordSearchApi'
import { useSearchUpgrade, type SearchUpgrade } from './useSearchUpgrade'

const now = new Date('2026-10-14T03:00:00Z')
const strategy: Strategy = {
  title: '20일선 위', when: { f: 'gap_ma20', op: '>', v: 0 }, rank_by: { f: 'quality_score', desc: true }, top_n: 2,
}
const translation: Translation = {
  strategy, source: 'rules', conditions: ['20일선 위'], assumptions: [], warnings: [], unsupported: [], unparsed: [],
  error: null, fallback_reason: null, realtime_query: '최근 1거래일 외국인 순매수',
}
const screen: ScreenResult = {
  strategy, conditions: ['20일선 위'], as_of: '2026-10-13', regime: { code: 'UP_TREND', label: '상승' },
  regime_blocked: false, counts: { universe: 20, passing: 4, guard_excluded: 0, eligible: 4, published: 2 },
  results: ['000001', '000002'].map((code, index) => ({
    code, name: code, market: 'KOSPI', sector: null, stage: 'PUBLISHED', excluded_by: [], rank: index + 1,
    snapshot: { close: 1000 }, explanation: ['20일선 위'], risk: { flags: [], score: 0, grade: '낮음' },
  })), below_top_n: ['000003', '000004'], excluded: [], excluded_codes: {}, data_version: 'frozen-v1',
}
const progress = { id: 'owned-progress-id', expiresAt: '2026-10-14T03:02:00Z', retryAfterMs: 10_000 }
const response = (codes: string[], extra: Record<string, unknown> = {}): KeywordSearchResponse => ({
  query: translation.realtime_query!, outcome: 'PARTIAL', appliedConditions: ['최근 실제 1거래일 수급 합산', '외국인 순매수'],
  unsupportedTerms: [], scope: { label: '고정 후보 4종목', examinedCount: 4, eligibleCount: 4, matchedCount: codes.length, truncated: true },
  fetchedAt: now.toISOString(), sourceStatus: 'VERIFIED_QUOTES', warnings: ['일부 자료 미확인'],
  matches: codes.map(code => ({
    code, name: code, market: 'KOSPI', currentPrice: 1000, changePct: 1, volume: 10, tradingValueKrw: 10000,
    quoteSource: 'KIS OpenAPI', quoteCheckedAt: now.toISOString(), observedAt: now.toISOString(),
    evidence: [{ condition: '외국인 순매수', observedValue: '10', unit: '주', source: 'KIS OpenAPI', observedAt: '2026-10-13 ~ 2026-10-13' }],
  })), ...extra,
})
const pending = (codes = ['000003'], extra: Record<string, unknown> = {}) => response(codes, {
  flowCoverage: { requestedCount: 4, availableCount: 1, pendingCount: 3, unavailableCount: 0 }, progress, ...extra,
})
const complete = (codes = ['000003', '000002', '000001']) => response(codes, {
  flowCoverage: { requestedCount: 4, availableCount: 4, pendingCount: 0, unavailableCount: 0 }, progress,
})
const refused = response([], { outcome: 'UNSUPPORTED', unsupportedTerms: ['일봉 조건'], warnings: [] })
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
type Followup = (attempt: number, init?: RequestInit) => KeywordSearchResponse | Response | Promise<Response>
function routes(initial: KeywordSearchResponse, followup: Followup) {
  let attempt = 0
  return vi.fn((url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    if (url.endsWith('/api/engine/translate')) return Promise.resolve(json(translation))
    if (url.endsWith('/api/engine/screen')) return Promise.resolve(json(screen))
    if (url.endsWith('/api/engine/backtest')) return Promise.resolve(json(null))
    if (url.endsWith('/api/engine/risk')) return Promise.resolve(json({ as_of: '2026-10-13', items: body.codes.map((code: string) => ({
      code, found: true, explanation: ['확인된 일봉 근거'], risk: { flags: [], score: 0, grade: '낮음' },
    })) }))
    if (url.endsWith('/api/analysis/keyword-search/progress')) {
      const value = followup(++attempt, init)
      return Promise.resolve(value).then(value => value instanceof Response ? value : json(value))
    }
    if (url.endsWith('/api/analysis/keyword-search')) return Promise.resolve(json(initial))
    throw new Error(`Unexpected URL: ${url}`)
  })
}
const tick = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
function engineState(value: SearchUpgrade) {
  if (value.status !== 'done' || value.mode !== 'engine') throw new Error('Expected engine result')
  return value
}
const requestPaths = (fetchMock: ReturnType<typeof routes>) => fetchMock.mock.calls.map(([url]) => url)
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now) })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('does not reinterpret an exact stock-name lookup as an unrelated daily strategy', async () => {
  const lookup = response(['005930'])
  const keyword = { ...lookup, query: '삼성전자', outcome: 'COMPLETE' as const,
    appliedConditions: ['종목명에 삼성전자 포함', '결과 최대 10종목'],
    matches: [{ ...lookup.matches[0], name: '삼성전자' }],
  }
  const fetchMock = routes(complete(), () => complete())
  vi.stubGlobal('fetch', fetchMock)
  const { result } = renderHook(() => useSearchUpgrade('삼성전자', { result: keyword, loading: false, error: null }))
  await tick()
  expect(result.current).toMatchObject({ status: 'done', mode: 'keyword', backtest: null })
  expect(requestPaths(fetchMock)).not.toContain('/api/engine/translate')
  expect(requestPaths(fetchMock)).not.toContain('/api/engine/screen')
  expect(requestPaths(fetchMock)).not.toContain('/api/engine/backtest')
})

it('runs supported daily conditions when the name fallback found no listed name', async () => {
  const query = '급등후 눌림목 반등'
  const keyword = response([], {
    query, outcome: 'EMPTY', appliedConditions: [`종목명에 ${query} 포함`, '결과 최대 10종목'],
  })
  const fetchMock = routes(complete(), () => complete())
  vi.stubGlobal('fetch', fetchMock)
  const { result } = renderHook(() => useSearchUpgrade(query, { result: keyword, loading: false, error: null }))
  await tick()
  expect(result.current).toMatchObject({ status: 'done', mode: 'engine' })
  expect(requestPaths(fetchMock)).toContain('/api/engine/screen')
})

it.each(['PARTIAL', 'UNAVAILABLE'] as const)('keeps %s KIS evidence independent of the daily engine', async outcome => {
  const query = '최근 52주 신고가 종목'
  const keyword = response(outcome === 'PARTIAL' ? ['000003'] : [], {
    query, outcome, verificationMode: 'KIS_RULES', appliedConditions: ['최근 5거래일 52주 신고가'],
  })
  const fetchMock = routes(complete(), () => complete())
  vi.stubGlobal('fetch', fetchMock)
  const { result } = renderHook(() => useSearchUpgrade(query, { result: keyword, loading: false, error: null }))
  await tick()
  expect(result.current).toMatchObject({ status: 'done', mode: 'keyword', translation: null, backtest: null })
  expect(requestPaths(fetchMock).filter(url => url.includes('/api/engine/'))).toEqual([])
})

it.each(['engine', 'keyword'] as const)('shows %s results while historical analysis is pending and enriches them later', async mode => {
  const base = routes(complete(), () => complete())
  let finish!: (value: Response) => void
  let signal: AbortSignal | null | undefined
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    if (url.endsWith('/api/engine/backtest')) {
      signal = init?.signal
      return new Promise<Response>(resolve => { finish = resolve })
    }
    return base(url, init)
  }))
  const initial = mode === 'engine' ? refused : complete()
  const { result, unmount } = renderHook(() => useSearchUpgrade('20일선 위', {
    result: initial, loading: false, error: null,
  }))
  await tick()
  expect(result.current.status).toBe('done')
  if (result.current.status !== 'done') throw new Error('Expected completed search')
  expect(result.current.mode).toBe(mode)
  expect(result.current.backtest).toBeNull()
  const historical = { data_version: 'historical-result' }
  finish(json(historical))
  await tick()
  expect(result.current.status === 'done' && result.current.backtest).toEqual(historical)
  unmount()
  // Completed requests release their abort listener; in-flight cancellation is
  // covered separately by the mobile request recovery tests.
  expect(signal?.aborted).toBe(false)
})

it('replaces a pending flow intersection with final ranked matches without rerunning engine stages', async () => {
  const fetchMock = routes(pending(), () => complete())
  vi.stubGlobal('fetch', fetchMock)
  const { result } = renderHook(() => useSearchUpgrade('최근 1거래일 외국인 순매수 20일선 위 2개', { result: refused, loading: false, error: null }))
  await tick()
  expect(engineState(result.current).combined?.map(row => row.code)).toEqual(['000003'])
  await tick(10_000)
  const final = engineState(result.current)
  expect(final.combined?.map(row => row.code)).toEqual(['000001', '000002'])
  expect(final.screen.data_version).toBe('frozen-v1')
  expect(final.combined?.[0].daily?.explanation).toEqual(['확인된 일봉 근거'])
  expect(requestPaths(fetchMock).filter(url => url.endsWith('/api/engine/translate'))).toHaveLength(1)
  expect(requestPaths(fetchMock).filter(url => url.endsWith('/api/engine/screen'))).toHaveLength(1)
  expect(requestPaths(fetchMock).filter(url => url.endsWith('/api/engine/backtest'))).toHaveLength(1)
  const call = fetchMock.mock.calls.find(([url]) => url.endsWith('/keyword-search/progress'))!
  expect(JSON.parse(String(call[1]?.body))).toEqual({ progressId: 'owned-progress-id' })
  await tick(120_000)
  expect(requestPaths(fetchMock).filter(url => url.endsWith('/keyword-search/progress'))).toHaveLength(1)
})

it('stops after three additional progress requests when the frozen flow work remains pending', async () => {
  const fetchMock = routes(pending(), () => pending())
  vi.stubGlobal('fetch', fetchMock)
  const { result } = renderHook(() => useSearchUpgrade('외국인 순매수 20일선 위', { result: refused, loading: false, error: null }))
  await tick()
  await tick(120_000)
  expect(requestPaths(fetchMock).filter(url => url.endsWith('/keyword-search/progress'))).toHaveLength(3)
  expect(engineState(result.current).realtime?.trackingExhausted).toBe(true)
  expect(engineState(result.current).combined?.map(row => row.code)).toEqual(['000003'])
})

it.each([
  { retryAfterMs: 10_000, readyAfterMs: 40_000, finishAtMs: 60_000, requestTimes: [10_000, 30_000, 60_000] },
  { retryAfterMs: 25_000, readyAfterMs: 65_000, finishAtMs: 80_000, requestTimes: [25_000, 50_000, 80_000] },
])('captures late completed flow evidence with three bounded progress checks and provider minimum $retryAfterMs', async ({ retryAfterMs, readyAfterMs, finishAtMs, requestTimes }) => {
  const initial = pending(['000003'], {
    flowCoverage: { requestedCount: 20, availableCount: 2, pendingCount: 18, unavailableCount: 0 },
    progress: { ...progress, retryAfterMs },
  })
  const observedTimes: number[] = []
  const fetchMock = routes(initial, () => {
    const elapsed = Date.now() - now.getTime()
    observedTimes.push(elapsed)
    return elapsed >= readyAfterMs ? response(['000001'], {
      flowCoverage: { requestedCount: 20, availableCount: 20, pendingCount: 0, unavailableCount: 0 }, progress: null,
    }) : initial
  })
  vi.stubGlobal('fetch', fetchMock)
  const { result } = renderHook(() => useSearchUpgrade('최근 1거래일 외국인 순매수 20일선 위', { result: refused, loading: false, error: null }))
  await tick()
  expect(engineState(result.current).combined?.map(row => row.code)).toEqual(['000003'])
  await tick(finishAtMs)
  expect(engineState(result.current).combined?.map(row => row.code)).toEqual(['000001'])
  expect(engineState(result.current).realtime?.result?.flowCoverage?.pendingCount).toBe(0)
  expect(engineState(result.current).realtime?.trackingExhausted).not.toBe(true)
  expect(observedTimes).toEqual(requestTimes)
  for (const path of ['/api/engine/translate', '/api/engine/screen', '/api/engine/backtest', '/api/analysis/keyword-search']) {
    expect(requestPaths(fetchMock).filter(url => url.endsWith(path))).toHaveLength(1)
  }
  expect(requestPaths(fetchMock).filter(url => url.endsWith('/keyword-search/progress'))).toHaveLength(3)
})

it.each(['transport', 'UNAVAILABLE', 'UNSUPPORTED'] as const)('keeps confirmed intersection and daily evidence after a %s progress failure', async kind => {
  const fetchMock = routes(pending(), () => {
    if (kind === 'transport') throw new Error('진행 확인 연결 실패')
    return response([], { outcome: kind })
  })
  vi.stubGlobal('fetch', fetchMock)
  const { result } = renderHook(() => useSearchUpgrade('외국인 순매수 20일선 위', { result: refused, loading: false, error: null }))
  await tick()
  const daily = engineState(result.current).combined?.[0].daily
  await tick(10_000)
  expect(engineState(result.current).combined?.map(row => row.code)).toEqual(['000003'])
  expect(engineState(result.current).combined?.[0].daily).toEqual(daily)
  expect(engineState(result.current).realtime?.error).toBeNull()
  expect(engineState(result.current).realtime?.trackingError).toBeTruthy()
  await tick(120_000)
  expect(requestPaths(fetchMock).filter(url => url.endsWith('/keyword-search/progress'))).toHaveLength(1)
})

it.each(['engine', 'keyword'] as const)('finishes %s flow tracking when the required pending source completes as unavailable', async mode => {
  const initial = pending([], {
    flowCoverage: { requestedCount: 1, availableCount: 0, pendingCount: 1, unavailableCount: 0 },
  })
  const terminal = response([], {
    outcome: 'UNAVAILABLE',
    flowCoverage: { requestedCount: 1, availableCount: 0, pendingCount: 0, unavailableCount: 1 },
    progress: null,
    providers: [{ source: 'KIWOOM_REST_MOCK', environment: 'MOCK', status: 'PARTIAL', checkedAt: now.toISOString(),
      scope: '추가 시세 교차 조회', requestedCount: 1, availableCount: 0, pendingCount: 1 }],
  })
  const fetchMock = routes(initial, () => terminal)
  vi.stubGlobal('fetch', fetchMock)
  const { result } = renderHook(() => useSearchUpgrade('최근 1거래일 외국인 순매수 20일선 위', {
    result: mode === 'engine' ? refused : initial, loading: false, error: null,
  }))
  await tick()
  await tick(10_000)
  const final = result.current
  expect(final.status).toBe('done')
  if (final.status !== 'done') throw new Error('Expected completed search')
  const flowResult = final.mode === 'engine' ? final.realtime?.result : final.updatedResult
  const trackingError = final.mode === 'engine' ? final.realtime?.trackingError : final.trackingError
  expect(flowResult?.flowCoverage).toEqual({ requestedCount: 1, availableCount: 0, pendingCount: 0, unavailableCount: 1 })
  expect(flowResult?.outcome).toBe('UNAVAILABLE')
  expect(trackingError).not.toBeTruthy()
  if (final.mode === 'engine') expect(final.combined).toEqual([])
  await tick(120_000)
  expect(requestPaths(fetchMock).filter(url => url.endsWith('/keyword-search/progress'))).toHaveLength(1)
})

it('retains confirmed flow evidence when an unavailable progress response has inconsistent coverage counts', async () => {
  const fetchMock = routes(pending(), () => response([], {
    outcome: 'UNAVAILABLE',
    flowCoverage: { requestedCount: 1, availableCount: 0, pendingCount: 0, unavailableCount: 2 },
    progress,
  }))
  vi.stubGlobal('fetch', fetchMock)
  const { result } = renderHook(() => useSearchUpgrade('외국인 순매수 20일선 위', { result: refused, loading: false, error: null }))
  await tick()
  await tick(10_000)
  expect(engineState(result.current).combined?.map(row => row.code)).toEqual(['000003'])
  expect(engineState(result.current).realtime?.result?.flowCoverage?.pendingCount).toBe(3)
  expect(engineState(result.current).realtime?.trackingError).toBeTruthy()
  await tick(120_000)
  expect(requestPaths(fetchMock).filter(url => url.endsWith('/keyword-search/progress'))).toHaveLength(1)
})

it.each([
  { flowCoverage: null },
  { flowCoverage: { requestedCount: 4, availableCount: 1, pendingCount: 4, unavailableCount: 0 } },
  { flowCoverage: { requestedCount: 4, availableCount: -1, pendingCount: 4, unavailableCount: 1 } },
  { flowCoverage: { requestedCount: 4, availableCount: 1.5, pendingCount: 2.5, unavailableCount: 0 } },
  { flowCoverage: { requestedCount: 601, availableCount: 1, pendingCount: 600, unavailableCount: 0 } },
  { progress: null },
  { progress: { ...progress, expiresAt: 'invalid' } },
])('does not poll old or invalid progress metadata: %j', async extra => {
  const fetchMock = routes(pending(['000003'], extra), () => complete())
  vi.stubGlobal('fetch', fetchMock)
  const { result } = renderHook(() => useSearchUpgrade('외국인 순매수 20일선 위', { result: refused, loading: false, error: null }))
  await tick()
  await tick(120_000)
  expect(requestPaths(fetchMock).filter(url => url.endsWith('/keyword-search/progress'))).toHaveLength(0)
  expect(engineState(result.current).combined?.map(row => row.code)).toEqual(['000003'])
})

it('refreshes keyword-led flow results through progress without rerunning translation or backtest', async () => {
  const initial = pending()
  const fetchMock = routes(initial, () => complete(['000001']))
  vi.stubGlobal('fetch', fetchMock)
  const { result } = renderHook(() => useSearchUpgrade('최근 1거래일 외국인 순매수', { result: initial, loading: false, error: null }))
  await tick()
  await tick(10_000)
  const final = result.current
  expect(final.status === 'done' && final.mode === 'keyword' && final.updatedResult?.matches.map(row => row.code)).toEqual(['000001'])
  expect(final.status === 'done' && final.mode === 'keyword' && final.risk['000001']?.explanation).toEqual(['확인된 일봉 근거'])
  expect(requestPaths(fetchMock).filter(url => url.endsWith('/api/engine/translate'))).toHaveLength(1)
  expect(requestPaths(fetchMock).filter(url => url.endsWith('/api/engine/backtest'))).toHaveLength(1)
})

it.each(['engine', 'keyword'] as const)('pins %s risk enrichment to the original daily date when later flow matches arrive', async mode => {
  const initial = pending()
  const normalRoutes = routes(initial, () => complete(['000001']))
  let riskRequests = 0
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (!url.endsWith('/api/engine/risk')) return normalRoutes(url, init)
    const body = JSON.parse(String(init?.body))
    riskRequests++
    if ((mode === 'engine' || riskRequests > 1) && body.as_of !== '2026-10-13') {
      throw new Error('Risk lookup would use a newer daily snapshot without the original as_of')
    }
    return Promise.resolve(json({
      as_of: riskRequests === 1 ? '2026-10-13' : '2026-10-14',
      items: body.codes.map((code: string) => ({ code, found: true, explanation: ['고정 일봉 근거'], risk: { flags: [], score: 0, grade: '낮음' } })),
    }))
  })
  vi.stubGlobal('fetch', fetchMock)
  const { result } = renderHook(() => useSearchUpgrade('외국인 순매수 20일선 위', {
    result: mode === 'engine' ? refused : initial, loading: false, error: null,
  }))
  await tick()
  await tick(10_000)
  const final = result.current
  if (final.status !== 'done') throw new Error('Expected completed search')
  if (final.mode === 'engine') {
    expect(final.combined?.[0].daily?.explanation).toEqual(['고정 일봉 근거'])
    expect(final.screen.as_of).toBe('2026-10-13')
  } else {
    expect(final.risk['000001']?.explanation).toEqual(['고정 일봉 근거'])
    expect(final.riskAsOf).toBe('2026-10-13')
  }
  const calls = fetchMock.mock.calls.filter(([url]) => url.endsWith('/api/engine/risk'))
  expect(JSON.parse(String(calls.at(-1)?.[1]?.body)).as_of).toBe('2026-10-13')
})

it('uses an explicit result count in both engine requests and keeps that cap across flow progress', async () => {
  const modelStrategy = { ...strategy, id: 'adhoc_model_default10', top_n: 10, guard: { exclude_risk: ['high_vol'] } }
  const modelTranslation = { ...translation, strategy: modelStrategy, source: 'openai', assumptions: [
    '개수를 말하지 않아 기본 10개로 검색합니다.', '20일선 위 조건을 적용했습니다.', '종목 수급은 최근 1거래일을 합산합니다.',
  ] }
  const initialCodes = ['000004', '000003', '000002', '000001']
  const initial = pending(initialCodes, { flowCoverage: { requestedCount: 5, availableCount: 4, pendingCount: 1, unavailableCount: 0 } })
  const normalRoutes = routes(initial, () => response([...initialCodes, '000005'], {
    flowCoverage: { requestedCount: 5, availableCount: 5, pendingCount: 0, unavailableCount: 0 }, progress: null,
  }))
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url.endsWith('/api/engine/translate')) return Promise.resolve(json(modelTranslation))
    if (url.endsWith('/api/engine/screen')) {
      const body = JSON.parse(String(init?.body))
      const rows = ['000001', '000002', '000003', '000004', '000005'].map((code, index) => ({ ...screen.results[0], code, rank: index + 1 }))
      return Promise.resolve(json({ ...screen, strategy: body.strategy,
        results: rows.slice(0, body.strategy.top_n), below_top_n: rows.slice(body.strategy.top_n).map(row => row.code) }))
    }
    return normalRoutes(url, init)
  })
  vi.stubGlobal('fetch', fetchMock)
  const { result } = renderHook(() => useSearchUpgrade('최근 1거래일 외국인 순매수 20일선 위 3개', { result: refused, loading: false, error: null }))
  await tick()
  const first = engineState(result.current)
  expect(first.combined?.map(row => row.code)).toEqual(['000001', '000002', '000003'])
  expect(first.translation.strategy?.top_n).toBe(3)
  expect(first.translation.strategy?.id).toBeUndefined()
  expect(first.translation.strategy?.when).toEqual({ f: 'gap_ma20', op: '>', v: 0 })
  expect(first.translation.strategy?.rank_by).toEqual({ f: 'quality_score', desc: true })
  expect(first.translation.strategy?.guard).toEqual({ exclude_risk: ['high_vol'] })
  expect(first.translation.assumptions).not.toContain('개수를 말하지 않아 기본 10개로 검색합니다.')
  expect(first.translation.assumptions).toContain('20일선 위 조건을 적용했습니다.')
  expect(first.translation.assumptions).toContain('종목 수급은 최근 1거래일을 합산합니다.')
  expect(first.translation.assumptions.some(note => /3종목/.test(note))).toBe(true)
  for (const path of ['/api/engine/screen', '/api/engine/backtest']) {
    const call = fetchMock.mock.calls.find(([url]) => url.endsWith(path))!
    expect(JSON.parse(String(call[1]?.body)).strategy.top_n).toBe(3)
    expect(JSON.parse(String(call[1]?.body)).strategy.id).toBeUndefined()
  }
  await tick(10_000)
  expect(engineState(result.current).combined?.map(row => row.code)).toEqual(['000001', '000002', '000003'])
  expect(engineState(result.current).screen.strategy.top_n).toBe(3)
  expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/api/engine/screen'))).toHaveLength(1)
})

it.each([
  { query: '외국인 순매수 20일선 위 3개 3종목', expected: 3, changed: true },
  { query: '외국인 순매수 20일선 위 70종목', expected: 50, changed: true },
  { query: '외국인 순매수 20일선 위 0개', expected: 1, changed: true },
  { query: '외국인 순매수 20일선 위', expected: 10, changed: false },
  { query: '외국인 순매수 20일선 위 3개 또는 5종목', expected: 10, changed: false },
  { query: '최근 3개월 외국인 순매수 20일선 위', expected: 10, changed: false },
  { query: '2개국에 수출하는 20일선 위 종목', expected: 10, changed: false },
  { query: '2개사가 합병한 20일선 위 종목', expected: 10, changed: false },
  { query: '최근 3개 거래일 외국인 순매수 20일선 위', expected: 10, changed: false },
  { query: '최근 3개 영업일 외국인 순매수 20일선 위', expected: 10, changed: false },
  { query: '최근 3일 상승률 7% 이상 20일선 위 종목', expected: 10, changed: false },
  { query: '최근 3개월 외국인 순매수 20일선 위 2종목', expected: 2, changed: true },
  { query: '최근 3개 거래일 외국인 순매수 20일선 위 2개', expected: 2, changed: true },
])('normalizes only an unambiguous explicit count: $query', async ({ query, expected, changed }) => {
  const normalRoutes = routes(response([]), () => complete())
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url.endsWith('/api/engine/translate')) return Promise.resolve(json({ ...translation, strategy: { ...strategy, id: 'adhoc_model10', top_n: 10 } }))
    if (url.endsWith('/api/engine/screen')) return Promise.resolve(json({ ...screen, strategy: JSON.parse(String(init?.body)).strategy }))
    return normalRoutes(url, init)
  })
  vi.stubGlobal('fetch', fetchMock)
  const { result } = renderHook(() => useSearchUpgrade(query, { result: refused, loading: false, error: null }))
  await tick()
  expect(engineState(result.current).translation.strategy?.top_n).toBe(expected)
  expect(engineState(result.current).translation.strategy?.id).toBe(changed ? undefined : 'adhoc_model10')
  const call = fetchMock.mock.calls.find(([url]) => url.endsWith('/api/engine/backtest'))!
  expect(JSON.parse(String(call[1]?.body)).strategy.top_n).toBe(expected)
})

it('does not overlap progress requests while the preceding response is pending', async () => {
  let resolve!: (value: Response) => void
  const fetchMock = routes(pending(), attempt => attempt === 1 ? new Promise<Response>(done => { resolve = done }) : json(complete()))
  vi.stubGlobal('fetch', fetchMock)
  renderHook(() => useSearchUpgrade('외국인 순매수 20일선 위', { result: refused, loading: false, error: null }))
  await tick()
  await tick(10_000)
  await tick(30_000)
  expect(requestPaths(fetchMock).filter(url => url.endsWith('/keyword-search/progress'))).toHaveLength(1)
  await act(async () => { resolve(json(pending())); await Promise.resolve() })
  await tick(10_000)
  expect(requestPaths(fetchMock).filter(url => url.endsWith('/keyword-search/progress'))).toHaveLength(1)
  await tick(10_000)
  expect(requestPaths(fetchMock).filter(url => url.endsWith('/keyword-search/progress'))).toHaveLength(2)
})

it.each([0, 100_000])('clamps requested progress interval %i to the allowed 10–30 seconds', async retryAfterMs => {
  const fetchMock = routes(pending(['000003'], { progress: { ...progress, retryAfterMs } }), () => complete())
  vi.stubGlobal('fetch', fetchMock)
  renderHook(() => useSearchUpgrade('외국인 순매수 20일선 위', { result: refused, loading: false, error: null }))
  await tick()
  const interval = retryAfterMs === 0 ? 10_000 : 30_000
  await tick(interval - 1)
  expect(requestPaths(fetchMock).filter(url => url.endsWith('/keyword-search/progress'))).toHaveLength(0)
  await tick(1)
  expect(requestPaths(fetchMock).filter(url => url.endsWith('/keyword-search/progress'))).toHaveLength(1)
})

it('stops with a terminal tracking state when progress expires before the next request', async () => {
  const fetchMock = routes(pending(['000003'], { progress: { ...progress, expiresAt: '2026-10-14T03:00:05Z' } }), () => complete())
  vi.stubGlobal('fetch', fetchMock)
  const { result } = renderHook(() => useSearchUpgrade('외국인 순매수 20일선 위', { result: refused, loading: false, error: null }))
  await tick()
  await tick(10_000)
  expect(requestPaths(fetchMock).filter(url => url.endsWith('/keyword-search/progress'))).toHaveLength(0)
  expect(engineState(result.current).realtime?.trackingExhausted).toBe(true)
})

it.each(['unmount', 'close', 'query change'] as const)('cancels an in-flight progress request on %s and rejects its late result', async change => {
  let resolve!: (value: Response) => void
  const fetchMock = routes(pending(), () => new Promise<Response>(done => { resolve = done }))
  vi.stubGlobal('fetch', fetchMock)
  const { result, unmount, rerender } = renderHook(({ query }) => useSearchUpgrade(query, { result: refused, loading: false, error: null }), { initialProps: { query: '외국인 순매수 20일선 위' } })
  await tick()
  await tick(10_000)
  const call = fetchMock.mock.calls.find(([url]) => url.endsWith('/keyword-search/progress'))!
  if (change === 'unmount') unmount()
  else rerender({ query: change === 'close' ? '' : '새 검색' })
  expect(call[1]?.signal?.aborted).toBe(true)
  await act(async () => { resolve(json(complete(['000002']))); await Promise.resolve() })
  if (change === 'close') expect(result.current.status).toBe('idle')
  else if (change === 'query change') expect(engineState(result.current).combined?.map(row => row.code)).toEqual(['000003'])
  if (change === 'query change') unmount()
  await tick(120_000)
  expect(requestPaths(fetchMock).filter(url => url.endsWith('/keyword-search/progress'))).toHaveLength(1)
})

it('clears the pending progress timer when the search closes before it fires', async () => {
  const fetchMock = routes(pending(), () => complete())
  vi.stubGlobal('fetch', fetchMock)
  const { rerender } = renderHook(({ query }) => useSearchUpgrade(query, { result: refused, loading: false, error: null }), { initialProps: { query: '외국인 순매수 20일선 위' } })
  await tick()
  rerender({ query: '' })
  await tick(120_000)
  expect(requestPaths(fetchMock).filter(url => url.endsWith('/keyword-search/progress'))).toHaveLength(0)
})

it('bounds a stalled progress request and keeps confirmed matches', async () => {
  const fetchMock = routes(pending(), () => new Promise<Response>(() => {}))
  vi.stubGlobal('fetch', fetchMock)
  const { result } = renderHook(() => useSearchUpgrade('외국인 순매수 20일선 위', { result: refused, loading: false, error: null }))
  await tick()
  await tick(10_000)
  const progressCall = fetchMock.mock.calls.find(([url]) => url.endsWith('/keyword-search/progress'))
  expect(progressCall?.[1]?.signal?.aborted).toBe(false)
  await tick(45_000)
  expect(progressCall?.[1]?.signal?.aborted).toBe(true)
  expect(engineState(result.current).combined?.map(row => row.code)).toEqual(['000003'])
  expect(engineState(result.current).realtime?.trackingError).toBe('수급 진행 상태를 제시간에 확인하지 못했습니다.')
})

it('shows a verified search while optional risk loads and cancels its request when repeating the same question', async () => {
  const normalRoutes = routes(complete(), () => complete())
  const fetchMock = vi.fn((url: string, init?: RequestInit) => url.endsWith('/api/engine/risk')
    ? new Promise<Response>(() => {})
    : normalRoutes(url, init))
  vi.stubGlobal('fetch', fetchMock)
  const keyword = { result: complete(), loading: false, error: null }
  const { result, rerender } = renderHook(({ id }) => useSearchUpgrade('외국인 순매수', keyword, id), { initialProps: { id: 1 } })
  await tick()
  expect(result.current.status === 'done' && result.current.mode).toBe('keyword')
  const firstRisk = fetchMock.mock.calls.find(([url]) => url.endsWith('/api/engine/risk'))
  expect(firstRisk?.[1]?.signal?.aborted).toBe(false)
  rerender({ id: 2 })
  expect(firstRisk?.[1]?.signal?.aborted).toBe(true)
  await tick()
  expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/api/engine/translate'))).toHaveLength(2)
})

it.each([
  { query: '다른 요청' },
  { progress: { ...progress, id: 'different-progress' } },
  { flowCoverage: null },
  { flowCoverage: { requestedCount: 4, availableCount: 1, pendingCount: 0, unavailableCount: 0 } },
  { flowCoverage: { requestedCount: 3, availableCount: 3, pendingCount: 0, unavailableCount: 0 } },
])('does not replace confirmed matches with inconsistent progress data: %j', async extra => {
  const initial = pending()
  const fetchMock = routes(initial, () => ({ ...complete(['000001']), ...extra }))
  vi.stubGlobal('fetch', fetchMock)
  const { result } = renderHook(() => useSearchUpgrade(initial.query, { result: initial, loading: false, error: null }))
  await tick()
  await tick(60_000)
  const final = result.current
  if (final.status !== 'done' || final.mode !== 'keyword') throw new Error('Expected keyword search')
  expect(final.updatedResult).toBeUndefined()
  expect(final.trackingError).toBeTruthy()
  expect(requestPaths(fetchMock).filter(url => url.endsWith('/keyword-search/progress'))).toHaveLength(1)
})

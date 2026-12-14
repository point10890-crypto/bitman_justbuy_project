// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fetchLiveAnalysis } from './analysisApi'
import { SUBSCRIPTION_GATE_EVENT } from './subscriptionGate'

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
const report = {
  finalContent: '요청한 종목 요약', mode: '분석해줘', stockPicks: [],
  metadata: { agentsSucceeded: 1, agentsUsed: 2, publicationStatus: 'PARTIAL' },
}
const network = vi.fn<typeof fetch>()
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', network.mockReset())
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('signals an expired subscription on the initial live request without starting a job poll', async () => {
  const signal = vi.fn()
  window.addEventListener(SUBSCRIPTION_GATE_EVENT, signal)
  try {
    network.mockResolvedValueOnce(json({ code: 'SUBSCRIPTION_EXPIRED', error: '이용 기간 종료' }, 403))
    await expect(fetchLiveAnalysis('테스트', '분석해줘', 'fixture')).rejects.toMatchObject({ status: 403 })
    expect(signal).toHaveBeenCalledTimes(1)
    expect(network).toHaveBeenCalledTimes(1)
  } finally {
    window.removeEventListener(SUBSCRIPTION_GATE_EVENT, signal)
  }
})

it('keeps the requested query, authorization and server job identity through partial results', async () => {
  network.mockResolvedValueOnce(json({ jobId: 'test-job' }, 202))
    .mockResolvedValueOnce(json({ status: 'running' }))
    .mockResolvedValueOnce(json(report))
  const promise = fetchLiveAnalysis('테스트전자 (123456) 단타 상세 분석', '분석해줘', 'fixture')
  await vi.advanceTimersByTimeAsync(6000)
  const result = await promise
  expect(result.content).toBe('요청한 종목 요약')
  expect(result.updatedAt).toBe('')
  expect(result.metadata.agentsSucceeded).toBe(1)
  expect(network).toHaveBeenCalledTimes(3)
  expect(JSON.parse(String(network.mock.calls[0][1]?.body))).toEqual({
    query: '테스트전자 (123456) 단타 상세 분석', mode: '분석해줘',
  })
  for (const [url, init] of network.mock.calls.slice(1)) {
    expect(String(url)).toMatch(/\/api\/analysis\/job\/test-job$/)
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer fixture')
    expect(init?.cache).toBe('no-store')
  }
})

it.each([100, 3100])('stops polling when closed at %i ms without resubmitting the job', async elapsed => {
  const ctl = new AbortController()
  network.mockResolvedValueOnce(json({ jobId: 'test-job' }, 202))
    .mockImplementation(() => new Promise(() => {}))
  const promise = fetchLiveAnalysis('테스트', '분석해줘', 'fixture', ctl.signal)
  await vi.advanceTimersByTimeAsync(elapsed)
  ctl.abort()
  await expect(promise).rejects.toMatchObject({ name: 'AbortError' })
  await vi.advanceTimersByTimeAsync(200_000)
  expect(network).toHaveBeenCalledTimes(elapsed < 3000 ? 1 : 2)
  if (elapsed > 3000) expect(network.mock.calls[1][1]?.signal?.aborted).toBe(true)
})

it('bounds an unresponsive poll and does not repeat the paid submission', async () => {
  network.mockResolvedValueOnce(json({ jobId: 'test-job' }, 202)).mockImplementation(() => new Promise(() => {}))
  const rejected = expect(fetchLiveAnalysis('테스트', '분석해줘')).rejects.toThrow(/시간/)
  await vi.advanceTimersByTimeAsync(181_000)
  await rejected
  expect(network).toHaveBeenCalledTimes(2)
  expect(network.mock.calls[1][1]?.signal?.aborted).toBe(true)
})

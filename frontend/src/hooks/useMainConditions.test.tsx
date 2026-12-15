// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { fetchMainConditions, type MainConditionResponse } from '../api/conditionApi'
import { useMainConditions } from './useMainConditions'

vi.mock('../api/conditionApi', () => ({ fetchMainConditions: vi.fn() }))
vi.mock('../contexts/AuthContext', () => ({ getStoredToken: () => undefined }))
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers() })

it('an older refresh cannot overwrite the latest feed response', async () => {
  let resolveOld!: (value: MainConditionResponse) => void
  const old = new Promise<MainConditionResponse>(resolve => { resolveOld = resolve })
  const latest = { asOf: '2026-05-18T12:00:00+09:00' } as MainConditionResponse
  vi.mocked(fetchMainConditions).mockReturnValueOnce(old).mockResolvedValueOnce(latest)
  const { result } = renderHook(useMainConditions)
  await act(async () => { await result.current.refetch() })
  await act(async () => { resolveOld({ asOf: '2026-05-18T09:00:00+09:00' } as MainConditionResponse); await old })
  expect(result.current.data?.asOf).toBe('2026-05-18T12:00:00+09:00')
})

it('refreshes at Korean midnight even when the next regular poll is later', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-15T23:59:59+09:00'))
  vi.mocked(fetchMainConditions).mockImplementation(async () => ({ asOf: new Date(Date.now()).toISOString() } as MainConditionResponse))
  const { result } = renderHook(() => useMainConditions(30_000))
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  expect(fetchMainConditions).toHaveBeenCalledTimes(2)
  expect(result.current.data?.asOf).toBe('2026-12-15T15:00:00.000Z')
  await act(async () => { await vi.advanceTimersByTimeAsync(29_999) })
  expect(fetchMainConditions).toHaveBeenCalledTimes(2)
})

it('refreshes a suspended home immediately on return, without duplicating a pageshow event', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-15T22:00:00+09:00'))
  vi.mocked(fetchMainConditions).mockImplementation(async () => ({ asOf: new Date(Date.now()).toISOString() } as MainConditionResponse))
  const { result, unmount } = renderHook(() => useMainConditions(30_000))
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  vi.setSystemTime(new Date('2026-12-16T09:00:00+09:00'))
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('pageshow'))
  })
  expect(fetchMainConditions).toHaveBeenCalledTimes(2)
  expect(result.current.data?.asOf).toBe('2026-12-16T00:00:00.000Z')
  unmount()
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  expect(fetchMainConditions).toHaveBeenCalledTimes(2)
})

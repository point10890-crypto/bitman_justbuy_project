import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchMainConditions, type MainConditionResponse } from '../api/conditionApi'
import { getStoredToken } from '../contexts/AuthContext'
import { todayKst } from '../lib/memberTier'

export function useMainConditions(pollMs = 0) {
  const [data, setData] = useState<MainConditionResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const generation = useRef(0)
  const lastRequest = useRef({ at: 0, day: '' })

  const refetch = useCallback(async () => {
    const request = ++generation.current
    lastRequest.current = { at: Date.now(), day: todayKst() }
    const token = getStoredToken() || undefined
    try {
      setLoading(true)
      setError(null)
      const latest = await fetchMainConditions(token)
      if (request === generation.current) setData(latest)
    } catch (err) {
      if (request === generation.current) setError(err instanceof Error ? err.message : '조건검색 결과를 불러오지 못했습니다.')
    } finally {
      if (request === generation.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    refetch()
    return () => { generation.current++ }
  }, [refetch])

  useEffect(() => {
    if (!pollMs) return
    let timer: number | undefined
    const schedule = () => {
      window.clearTimeout(timer)
      const midnight = Date.parse(todayKst() + 'T00:00:00+09:00') + 86_400_000
      timer = window.setTimeout(() => {
        void refetch()
        schedule()
      }, Math.min(pollMs, Math.max(0, midnight - Date.now())))
    }
    // A suspended PWA can miss both the polling interval and the change of session.
    const resume = () => {
      if (document.hidden) return
      const { at, day } = lastRequest.current
      if (day === todayKst() && Date.now() - at < pollMs) return
      void refetch()
      schedule()
    }
    schedule()
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('pageshow', resume)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('pageshow', resume)
    }
  }, [pollMs, refetch])

  return { data, loading, error, refetch }
}

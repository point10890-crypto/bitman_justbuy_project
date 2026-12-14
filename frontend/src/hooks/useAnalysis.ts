import { useState, useCallback, useEffect, useRef } from 'react'
import { fetchPrecomputed, fetchLiveAnalysis, type AnalysisResponse } from '../api/analysisApi'
import { ApiError } from '../api/subscriptionGate'
import { addHistory } from '../lib/analysisHistory'
import { getCached, setCache } from '../lib/analysisCache'
import { getStoredToken } from '../contexts/AuthContext'

export interface AnalysisResult extends AnalysisResponse {
  isPrecomputed: boolean
}

export function useAnalysis({ serverOnly = false }: { serverOnly?: boolean } = {}) {
  const [result, setResult] = useState<AnalysisResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const generation = useRef(0)

  const active = useRef<AbortController | null>(null)

  useEffect(() => () => {
    generation.current++
    active.current?.abort()
  }, [])

  const analyze = useCallback(async (query: string, mode?: string): Promise<AnalysisResult | null> => {
    if (!query.trim()) return null
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    const request = ++generation.current
    const isCurrent = () => request === generation.current
    try {
      setLoading(true)
      setError(null)
      setResult(null)

      const effectiveMode = mode || '분석해줘'
      const token = getStoredToken() || undefined

      // 프리컴퓨트 모드: 서버 캐시 먼저 확인 → 없으면 라이브 폴백
      const PRECOMPUTED_MODES = new Set(['BREAKOUT', 'FLOW_LEADER', 'CATALYST_BURST', 'REVERSAL_EDGE'])

      if (!serverOnly && mode && PRECOMPUTED_MODES.has(mode)) {
        // 컨셉 모드 — 프리컴퓨트 우선, 없으면 라이브 폴백
        try {
          const precomputed = await fetchPrecomputed(mode, token)
          if (!isCurrent()) return null
          if (precomputed && precomputed.metadata.agentsSucceeded > 0) {
            const cached = getCached(query, effectiveMode)
            const serverTime = new Date(precomputed.updatedAt).getTime()
            const cachedTime = cached ? new Date(cached.updatedAt).getTime() : 0
            if (serverTime >= cachedTime || !cached || !cached.isFresh) {
              const nextResult = { ...precomputed, isPrecomputed: true }
              setResult(nextResult)
              setCache(query, effectiveMode, precomputed, 'precomputed')
              addHistory(query, mode, precomputed.content)
              return nextResult
            } else {
              const nextResult = { ...cached, isPrecomputed: true }
              setResult(nextResult)
              return nextResult
            }
          }
        } catch {
          // 프리컴퓨트 실패 → 라이브 폴백
        }
      } else if (!serverOnly) {
        // 라이브 모드 (분석해줘, 수급분석): 클라이언트 캐시 우선
        const cached = getCached(query, effectiveMode)
        if (cached?.isFresh && cached.metadata.agentsSucceeded > 0) {
          const nextResult = { ...cached, isPrecomputed: false }
          setResult(nextResult)
          return nextResult
        }
      }

      // 라이브 멀티에이전트 분석
      if (!isCurrent()) return null
      const res = await fetchLiveAnalysis(query, effectiveMode, token, controller.signal)
      if (!isCurrent()) return null
      const nextResult = { ...res, isPrecomputed: false }
      setResult(nextResult)
      // The home workspace is account-bound. Its live endpoint validates access
      // before serving its own query cache. Never trust a shared browser entry.
      if (!serverOnly) {
        try {
          setCache(query, effectiveMode, res)
          addHistory(query, mode, res.content)
        } catch { /* Storage may be unavailable. The server response still stands. */ }
      }
      return nextResult
    } catch (err) {
      if (!isCurrent()) return null
      const msg = (err instanceof Error ? err.message : '분석 중 오류 발생') || '분석 중 오류 발생'
      if (err instanceof ApiError && err.status === 401) {
        setError('로그인이 만료되었습니다. 다시 로그인해 주세요.')
      } else if (err instanceof ApiError && err.status === 429) {
        setError(msg)
      } else if (msg.includes('403') || msg.includes('PRO') || msg.includes('구독자만')) {
        setError('PRO 구독자만 사용 가능한 기능입니다.')
      } else if (msg.includes('credit balance') || msg.includes('크레딧')) {
        setError('AI 분석을 일시적으로 이용할 수 없습니다. 잠시 후 다시 시도해 주세요.')
      } else if (msg.includes('401') || msg.includes('인증')) {
        setError('로그인이 만료되었습니다. 다시 로그인해 주세요.')
      } else if (msg.includes('429') || msg.includes('진행 중')) {
        setError('요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.')
      } else if (msg.includes('500') || msg.includes('503') || msg.includes('서버 오류')) {
        setError('서버 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.')
      } else {
        setError(msg)
      }
      return null
    } finally {
      if (isCurrent()) {
        active.current = null
        setLoading(false)
      }
    }
  }, [serverOnly])

  const clear = useCallback(() => {
    generation.current++
    active.current?.abort()
    active.current = null
    setResult(null)
    setError(null)
    setLoading(false)
  }, [])

  return { result, loading, error, analyze, clear }
}

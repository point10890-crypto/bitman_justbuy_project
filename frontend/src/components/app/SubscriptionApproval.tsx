import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from '../../contexts/AuthContext'
import './SubscriptionApproval.css'

const POLL_MS = 30_000

/** Only rendered for a submitted request. Polling must never repeat the application POST. */
export function SubscriptionApproval() {
  const { refreshUser } = useAuth()
  const busy = useRef(false)
  const [offline, setOffline] = useState(!navigator.onLine)
  const [checking, setChecking] = useState(false)
  const [failed, setFailed] = useState(false)
  const [manual, setManual] = useState(false)

  const check = useCallback(async (byUser = false) => {
    if (busy.current || !navigator.onLine || document.hidden) return
    busy.current = true
    setChecking(true)
    setManual(byUser)
    setFailed(false)
    try {
      await refreshUser({ requireFresh: true })
    } catch {
      setFailed(true)
    } finally {
      busy.current = false
      setChecking(false)
    }
  }, [refreshUser])

  useEffect(() => {
    const onOffline = () => setOffline(true)
    const onOnline = () => { setOffline(false); void check() }
    // AuthContext also reconciles the session immediately on tab visibility changes.
    const timer = window.setInterval(() => { void check() }, POLL_MS)
    window.addEventListener('offline', onOffline)
    window.addEventListener('online', onOnline)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('online', onOnline)
    }
  }, [check])

  return <div className="subscription-approval">
    <button type="button" disabled={checking || offline} aria-busy={checking} onClick={() => void check(true)}>
      {checking ? '승인 상태 확인 중…' : '승인 상태 새로고침'}
    </button>
    <p role="status">
      {offline ? '인터넷 연결이 끊겼습니다. 연결되면 승인 상태를 다시 확인합니다.'
        : failed ? '승인 상태를 불러오지 못했습니다. 잠시 후 다시 확인해 주세요.'
        : manual && !checking ? '승인이 반영되면 화면이 바뀝니다. 입금했다면 다시 송금하지 마세요.'
        : '이 화면을 보는 동안 30초마다 승인 상태를 확인합니다.'}
    </p>
  </div>
}

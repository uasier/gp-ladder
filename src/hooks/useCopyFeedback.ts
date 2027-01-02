import { useCallback, useEffect, useRef, useState } from "react"
import { copyText } from "../clipboard"

export function useCopyFeedback(timeoutMs = 1800, resetKey?: string | null) {
  const [copied, setCopied] = useState(false)
  const [failed, setFailed] = useState(false)
  const mountedRef = useRef(true)
  const seqRef = useRef(0)
  const timerRef = useRef<number | null>(null)

  const clearTimer = useCallback(() => {
    if (timerRef.current != null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      seqRef.current += 1
      clearTimer()
    }
  }, [clearTimer])

  useEffect(() => {
    seqRef.current += 1
    clearTimer()
    setCopied(false)
    setFailed(false)
  }, [resetKey, clearTimer])

  const copy = useCallback(
    async (text: string) => {
      const seq = ++seqRef.current
      const ok = await copyText(text)
      if (!mountedRef.current || seq !== seqRef.current) return false
      clearTimer()
      if (!ok) {
        setCopied(false)
        setFailed(true)
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null
          if (mountedRef.current && seq === seqRef.current) setFailed(false)
        }, timeoutMs)
        return false
      }
      setFailed(false)
      setCopied(true)
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        if (mountedRef.current && seq === seqRef.current) {
          setCopied(false)
        }
      }, timeoutMs)
      return true
    },
    [timeoutMs, clearTimer],
  )

  return { copied, failed, copy }
}

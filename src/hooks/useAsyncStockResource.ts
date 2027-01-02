import { useCallback, useEffect, useRef, useState } from "react"
import { errorMessage } from "../storage"

export type AsyncResourcePhase<T> =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ok"; data: T }

/**
 * 个股详情卡（日 K、股东户数、股性评分）共享的异步加载 Hook：
 * 自动处理切换代码时的竞态取消、缓存未命中防抖（避免键盘连按切股打满 HTTP 连接池）与清缓存重试；
 * 支持同步命中本地 TTL 缓存以消除切股闪烁。
 */
export function useAsyncStockResource<T>(
  code: string,
  loader: (code: string) => Promise<T>,
  clearCache: (code: string) => void,
  fallbackError: string,
  peekCache?: (code: string) => T | undefined,
): { phase: AsyncResourcePhase<T>; retry: () => void } {
  const [attempt, setAttempt] = useState(0)
  const mountedCodeRef = useRef<string | null>(null)
  const lastAttemptRef = useRef(0)
  const [state, setState] = useState<{ code: string; phase: AsyncResourcePhase<T> }>(() => {
    const hit = peekCache?.(code)
    return {
      code,
      phase: hit !== undefined ? { kind: "ok", data: hit } : { kind: "loading" },
    }
  })

  useEffect(() => {
    let alive = true
    const isInitialMount = mountedCodeRef.current === null
    const isManualRetry = attempt !== lastAttemptRef.current
    mountedCodeRef.current = code
    lastAttemptRef.current = attempt

    const hit = peekCache?.(code)
    if (hit !== undefined) {
      setState({ code, phase: { kind: "ok", data: hit } })
      return () => {
        alive = false
      }
    }
    setState({ code, phase: { kind: "loading" } })
    const run = () => {
      if (!alive) return
      void loader(code).then(
        (data) => {
          if (alive) setState({ code, phase: { kind: "ok", data } })
        },
        (err: unknown) => {
          if (alive) setState({ code, phase: { kind: "error", message: errorMessage(err, fallbackError) } })
        },
      )
    }
    // 首次打开抽屉与手动重试立即请求；键盘连续切股且未命中本地缓存时做 80ms 防抖，避免并发请求洪峰。
    if (isInitialMount || isManualRetry) {
      run()
      return () => {
        alive = false
      }
    }
    const timer = window.setTimeout(run, 80)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [code, attempt, loader, fallbackError, peekCache])

  const retry = useCallback(() => {
    clearCache(code)
    setAttempt((n) => n + 1)
  }, [code, clearCache])

  let phase: AsyncResourcePhase<T>
  if (state.code === code) {
    phase = state.phase
  } else {
    const hit = peekCache?.(code)
    phase = hit !== undefined ? { kind: "ok", data: hit } : { kind: "loading" }
  }
  return { phase, retry }
}

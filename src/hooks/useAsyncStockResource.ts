import { useCallback, useEffect, useState } from "react"
import { errorMessage } from "../storage"

export type AsyncResourcePhase<T> =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ok"; data: T }

/**
 * 个股详情卡（日 K、股东户数、股性评分）共享的异步加载 Hook：
 * 自动处理切换代码时的竞态取消与清缓存重试。
 */
export function useAsyncStockResource<T>(
  code: string,
  loader: (code: string) => Promise<T>,
  clearCache: (code: string) => void,
  fallbackError: string,
): { phase: AsyncResourcePhase<T>; retry: () => void } {
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<{ code: string; phase: AsyncResourcePhase<T> }>({
    code,
    phase: { kind: "loading" },
  })

  useEffect(() => {
    let alive = true
    setState({ code, phase: { kind: "loading" } })
    void loader(code).then(
      (data) => {
        if (alive) setState({ code, phase: { kind: "ok", data } })
      },
      (err: unknown) => {
        if (alive) setState({ code, phase: { kind: "error", message: errorMessage(err, fallbackError) } })
      },
    )
    return () => {
      alive = false
    }
  }, [code, attempt, loader, fallbackError])

  const retry = useCallback(() => {
    clearCache(code)
    setAttempt((n) => n + 1)
  }, [code, clearCache])

  const phase: AsyncResourcePhase<T> = state.code === code ? state.phase : { kind: "loading" }
  return { phase, retry }
}

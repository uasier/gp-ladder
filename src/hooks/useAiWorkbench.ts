import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { analyzeStockStream, pickStocks } from "../api"
import {
  appendAnalyzeHistory,
  appendPickHistory,
  clearAnalyzeHistory,
  clearPickHistory,
  deleteAnalyzeHistory,
  deletePickHistory,
  latestAnalyzeByCode,
  loadAnalyzeHistory,
  loadPickHistory,
  mergeAnalyzeHistory,
  mergePickHistory,
  type AiAnalyzeRecord,
  type AiPickRecord,
} from "../aiHistory"
import type { PromptEditorScene } from "../prompt"
import { errorMessage } from "../storage"
import type {
  AnalyzeResult,
  AppPage,
  BoardKind,
  Snapshot,
  StockPickRequest,
  StockPickResult,
  StockRow,
} from "../types"
import type { WatchEntry } from "../watchlist"

type Params = {
  board: BoardKind
  snapshotBoard: BoardKind | null
  activeSnapshot: Snapshot
  rowsByBoard?: Partial<Record<BoardKind, StockRow[]>>
  filtered: StockRow[]
  hasDeepseekKey: boolean
  drawerWatch: WatchEntry | null
  pageRef: React.MutableRefObject<AppPage>
  boardRef: React.MutableRefObject<BoardKind>
  unmountedRef: React.MutableRefObject<boolean>
  showBanner: (
    text: string,
    tone: "busy" | "success" | "error",
    meta?: "missing-deepseek-key" | { label: string; onClick: () => void },
  ) => void
  safeLog: (level: "info" | "warn" | "error", source: string, message: string) => void
  onCloseMenu: () => void
  onOpenDeepseekSettingsFor: (scene: PromptEditorScene) => void
}

export function useAiWorkbench({
  board,
  snapshotBoard,
  activeSnapshot,
  rowsByBoard,
  filtered,
  hasDeepseekKey,
  drawerWatch,
  pageRef,
  boardRef,
  unmountedRef,
  showBanner,
  safeLog,
  onCloseMenu,
  onOpenDeepseekSettingsFor,
}: Params) {
  const [analyzeHistory, setAnalyzeHistory] = useState<AiAnalyzeRecord[]>(() => loadAnalyzeHistory())
  const [pickHistory, setPickHistory] = useState<AiPickRecord[]>(() => loadPickHistory())
  const [aiHistoryOpen, setAiHistoryOpen] = useState(false)
  const [aiHistoryKeyword, setAiHistoryKeyword] = useState("")

  const [analyzeOpen, setAnalyzeOpen] = useState(false)
  const [analyzeLoading, setAnalyzeLoading] = useState(false)
  const [analyzeStreamText, setAnalyzeStreamText] = useState("")
  const [analyzeError, setAnalyzeError] = useState<string | null>(null)
  const [analyzeResult, setAnalyzeResult] = useState<AnalyzeResult | null>(null)
  const [analyzeTitle, setAnalyzeTitle] = useState("")
  const [analyzeBoard, setAnalyzeBoard] = useState<BoardKind>("lxsz")
  const analyzeTarget = useRef<{ item: StockRow; scene: BoardKind } | null>(null)
  const analyzeReqId = useRef(0)
  const analyzeAbortRef = useRef<AbortController | null>(null)
  const analyzeStreamTextRef = useRef("")

  const [pickOpen, setPickOpen] = useState(false)
  const [pickLoading, setPickLoading] = useState(false)
  const [pickStartedAt, setPickStartedAt] = useState<number | null>(null)
  const [pickError, setPickError] = useState<string | null>(null)
  const [pickResult, setPickResult] = useState<StockPickResult | null>(null)
  const [pickSource, setPickSource] = useState<StockPickRequest | null>(null)
  const pickOpenRef = useRef(pickOpen)
  pickOpenRef.current = pickOpen
  const pickBusy = useRef(false)
  const pickReqId = useRef(0)
  const pickAbortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    return () => {
      analyzeReqId.current += 1
      pickReqId.current += 1
      pickBusy.current = false
      analyzeAbortRef.current?.abort()
      pickAbortRef.current?.abort()
    }
  }, [])

  const latestAiByCode = useMemo(() => latestAnalyzeByCode(analyzeHistory), [analyzeHistory])
  const aiHistoryTotal = analyzeHistory.length + pickHistory.length

  const handleOpenAiHistory = useCallback((initialCode = "") => {
    setAiHistoryKeyword(initialCode)
    setAiHistoryOpen(true)
  }, [])

  const handleOpenAiHistoryBlank = useCallback(() => {
    handleOpenAiHistory("")
  }, [handleOpenAiHistory])

  const handleCancelAnalyze = useCallback(() => {
    analyzeReqId.current += 1
    analyzeAbortRef.current?.abort()
    analyzeAbortRef.current = null
    const partial = analyzeStreamTextRef.current
      .replace(/<!--GP_SCORE[\s\S]*$/i, "")
      .replace(/<!--[\s\S]{0,20}$/i, "")
      .trim()
    analyzeStreamTextRef.current = ""
    setAnalyzeLoading(false)
    setAnalyzeStreamText("")
    if (partial) {
      const target = analyzeTarget.current
      setAnalyzeError(null)
      setAnalyzeResult({
        code: (target?.item["股票代码"] || "").trim(),
        name: (target?.item["股票简称"] || "").trim(),
        analysis: partial,
        model: "",
        score: null,
        scoreLabel: "已手动停止（部分结果）",
        scoreReason: "流式生成已中止，以下保留已输出内容，可点击右上角重新生成。",
      })
    } else {
      setAnalyzeError("已取消本次分析")
    }
  }, [])

  const handleCloseAnalyze = useCallback(() => {
    analyzeReqId.current += 1
    analyzeAbortRef.current?.abort()
    analyzeAbortRef.current = null
    analyzeStreamTextRef.current = ""
    setAnalyzeLoading(false)
    setAnalyzeStreamText("")
    setAnalyzeOpen(false)
  }, [])

  const handleCancelPick = useCallback(() => {
    pickReqId.current += 1
    pickAbortRef.current?.abort()
    pickAbortRef.current = null
    pickBusy.current = false
    setPickLoading(false)
    setPickStartedAt(null)
    setPickError("已取消本次 AI 选股")
  }, [])

  const handleReopenAnalyzeRecord = useCallback((rec: AiAnalyzeRecord) => {
    analyzeReqId.current += 1
    analyzeAbortRef.current?.abort()
    analyzeAbortRef.current = null
    // 尝试从目标榜单或全市场缓存回填最新行情行，使重开历史复盘后仍可直接点击「重新分析」。
    const normCode = rec.code.replace(/\D/g, "").slice(-6)
    const candidateLists: StockRow[][] = []
    const sceneRows = rowsByBoard?.[rec.scene]
    if (sceneRows && sceneRows.length > 0) candidateLists.push(sceneRows)
    if (boardRef.current === rec.scene && activeSnapshot.rows.length > 0) {
      candidateLists.push(activeSnapshot.rows)
    }
    if (rowsByBoard?.lxsz && rec.scene !== "lxsz") candidateLists.push(rowsByBoard.lxsz)
    let matchedRow: StockRow | null = null
    for (const list of candidateLists) {
      matchedRow =
        list.find((r) => {
          const raw = (r["股票代码"] || "").trim()
          return raw === rec.code.trim() || (normCode !== "" && raw.replace(/\D/g, "").slice(-6) === normCode)
        }) ?? null
      if (matchedRow) break
    }
    analyzeTarget.current = {
      item: matchedRow ? { ...matchedRow } : { 股票代码: rec.code, 股票简称: rec.name },
      scene: rec.scene,
    }
    setAnalyzeBoard(rec.scene)
    setAnalyzeTitle(`${rec.name} ${rec.code}`.trim())
    setAnalyzeError(null)
    setAnalyzeLoading(false)
    setAnalyzeStreamText("")
    setAnalyzeResult({
      code: rec.code,
      name: rec.name,
      analysis: rec.analysis,
      model: rec.model,
      score: rec.score,
      scoreLabel: rec.scoreLabel || null,
      scoreReason: rec.scoreReason || null,
    })
    setAnalyzeOpen(true)
  }, [activeSnapshot.rows, boardRef, rowsByBoard])

  const handleReopenPickRecord = useCallback((rec: AiPickRecord) => {
    pickReqId.current += 1
    pickAbortRef.current?.abort()
    pickAbortRef.current = null
    pickBusy.current = false
    setPickError(null)
    setPickLoading(false)
    // 优先从目标榜单缓存（含跨板块缓存）补全真实行情字段，避免重开历史选股档案时丢失行情上下文。
    const liveByCode = new Map<string, StockRow>()
    const candidateSources: StockRow[][] = []
    const sceneRows = rowsByBoard?.[rec.result.scene]
    if (sceneRows && sceneRows.length > 0) candidateSources.push(sceneRows)
    if (boardRef.current === rec.result.scene && activeSnapshot.rows.length > 0) {
      candidateSources.push(activeSnapshot.rows)
    }
    if (rowsByBoard?.lxsz && rec.result.scene !== "lxsz") candidateSources.push(rowsByBoard.lxsz)
    for (const rows of candidateSources) {
      for (const row of rows) {
        const raw = (row["股票代码"] || "").trim()
        const norm = raw.replace(/\D/g, "").slice(-6)
        if (raw && !liveByCode.has(raw)) liveByCode.set(raw, row)
        if (norm && !liveByCode.has(norm)) liveByCode.set(norm, row)
      }
    }
    setPickSource({
      rows: rec.result.picks.map((pick) => {
        const raw = pick.code.trim()
        const norm = raw.replace(/\D/g, "").slice(-6)
        const live = liveByCode.get(raw) ?? liveByCode.get(norm)
        return live
          ? { ...live }
          : {
              股票代码: pick.code,
              股票简称: pick.name,
            }
      }),
      scene: rec.result.scene,
      quoteAt: rec.result.quoteAt || rec.result.updatedAt || rec.result.createdAt || rec.createdAt || null,
      updatedAt: rec.result.updatedAt || rec.createdAt,
    })
    setPickResult(rec.result)
    setPickOpen(true)
  }, [activeSnapshot.rows, boardRef, rowsByBoard])

  const drawerWatchSourceRef = useRef(drawerWatch?.source)
  drawerWatchSourceRef.current = drawerWatch?.source

  const resolveAnalyzeScene = useCallback(
    (explicitScene?: BoardKind): BoardKind => {
      if (explicitScene) return explicitScene
      if (pageRef.current !== "watch") return boardRef.current
      const src = drawerWatchSourceRef.current
      if (src === "zt" || src === "jjzt" || src === "lxsz") return src
      return "lxsz"
    },
    [boardRef, pageRef],
  )

  const handleAnalyze = useCallback(
    async (item: StockRow, explicitScene?: BoardKind) => {
      const code = (item["股票代码"] || "").trim()
      const name = (item["股票简称"] || "").trim()
      const scene = resolveAnalyzeScene(explicitScene)
      analyzeTarget.current = { item, scene }
      onCloseMenu()
      if (!hasDeepseekKey) {
        onOpenDeepseekSettingsFor(scene)
        showBanner("请先在设置中填写 DeepSeek API Key", "error", "missing-deepseek-key")
        return
      }
      const reqId = ++analyzeReqId.current
      analyzeAbortRef.current?.abort()
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null
      analyzeAbortRef.current = controller
      setAnalyzeBoard(scene)
      setAnalyzeTitle(`${name || "未命名"} ${code}`.trim())
      setAnalyzeOpen(true)
      setAnalyzeLoading(true)
      setAnalyzeStreamText("")
      analyzeStreamTextRef.current = ""
      setAnalyzeError(null)
      setAnalyzeResult(null)
      let accumulated = ""
      let streamTimer: number | null = null
      let lastFlushAt = 0
      const STREAM_FLUSH_MS = 90
      const flushStream = () => {
        streamTimer = null
        lastFlushAt = Date.now()
        if (reqId === analyzeReqId.current) {
          setAnalyzeStreamText(accumulated)
        }
      }
      try {
        const result = await analyzeStockStream(
          { code, name, facts: item, scene },
          {
            signal: controller?.signal,
            onDelta: (delta) => {
              if (reqId !== analyzeReqId.current) return
              accumulated += delta
              analyzeStreamTextRef.current = accumulated
              if (streamTimer == null) {
                const delay = Math.max(0, STREAM_FLUSH_MS - (Date.now() - lastFlushAt))
                streamTimer = window.setTimeout(flushStream, delay)
              }
            },
          },
        )
        if (reqId !== analyzeReqId.current) return
        analyzeStreamTextRef.current = ""
        setAnalyzeResult(result)
        setAnalyzeHistory(appendAnalyzeHistory({ code, name, scene, result }))
        safeLog("info", "ui", `DeepSeek 分析完成 ${code}  score=${result.score ?? "-"}`)
      } catch (e) {
        if (reqId !== analyzeReqId.current) return
        const message = errorMessage(e, "DeepSeek 分析失败")
        setAnalyzeError(message)
        safeLog("error", "ui", `DeepSeek 分析失败: ${message}`)
      } finally {
        if (streamTimer != null) window.clearTimeout(streamTimer)
        if (reqId === analyzeReqId.current) {
          analyzeAbortRef.current = null
          setAnalyzeLoading(false)
          setAnalyzeStreamText("")
        }
      }
    },
    [hasDeepseekKey, onCloseMenu, onOpenDeepseekSettingsFor, resolveAnalyzeScene, safeLog, showBanner],
  )

  const handleRetryAnalyze = useCallback(() => {
    const target = analyzeTarget.current
    if (target) void handleAnalyze(target.item, target.scene)
  }, [handleAnalyze])

  const handleStockPick = useCallback(
    async (retrySource?: StockPickRequest) => {
      if (pickBusy.current) {
        setPickOpen(true)
        return
      }
      if (!retrySource && pageRef.current === "watch") {
        showBanner("请先回到榜单，再使用 AI 快速选股", "error")
        return
      }
      if (!retrySource && snapshotBoard !== board) {
        showBanner("请等待当前榜单加载完成", "error")
        return
      }
      const source = retrySource ?? {
        rows: filtered.map((row) => ({ ...row })),
        scene: board,
        quoteAt: activeSnapshot.quoteAt,
        updatedAt: activeSnapshot.updatedAt,
      }
      if (!source.rows.length) {
        showBanner("当前筛选结果为空，请先调整筛选条件", "error")
        return
      }
      if (!hasDeepseekKey) {
        setPickOpen(false)
        onOpenDeepseekSettingsFor("pick")
        showBanner("请先在设置中填写 DeepSeek API Key", "error", "missing-deepseek-key")
        return
      }
      pickBusy.current = true
      const reqId = ++pickReqId.current
      pickAbortRef.current?.abort()
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null
      pickAbortRef.current = controller
      onCloseMenu()
      setPickSource(source)
      setPickOpen(true)
      setPickLoading(true)
      setPickStartedAt(Date.now())
      setPickError(null)
      setPickResult(null)
      try {
        const result = await pickStocks(source, { signal: controller?.signal })
        if (unmountedRef.current || reqId !== pickReqId.current) return
        setPickResult(result)
        setPickHistory(appendPickHistory(result))
        safeLog("info", "ui", `AI 选股完成 ${result.candidateCount} 只候选 → ${result.picks.length} 只`)
        if (!pickOpenRef.current) {
          showBanner(`AI 选股已完成（精选 ${result.picks.length} 只）`, "success", {
            label: "查看结果",
            onClick: () => setPickOpen(true),
          })
        }
      } catch (error) {
        if (unmountedRef.current || reqId !== pickReqId.current) return
        const message = errorMessage(error, "AI 选股失败")
        setPickError(message)
        safeLog("error", "ui", `AI 选股失败: ${message}`)
        if (!pickOpenRef.current) {
          showBanner(`AI 选股失败：${message}`, "error", {
            label: "查看详情",
            onClick: () => setPickOpen(true),
          })
        }
      } finally {
        if (reqId === pickReqId.current) {
          pickBusy.current = false
          pickAbortRef.current = null
          if (!unmountedRef.current) {
            setPickLoading(false)
            setPickStartedAt(null)
          }
        }
      }
    },
    [
      activeSnapshot.quoteAt,
      activeSnapshot.updatedAt,
      board,
      filtered,
      hasDeepseekKey,
      onCloseMenu,
      onOpenDeepseekSettingsFor,
      pageRef,
      safeLog,
      showBanner,
      snapshotBoard,
      unmountedRef,
    ],
  )

  const handleDeleteAnalyzeRecord = useCallback((id: string) => {
    setAnalyzeHistory(deleteAnalyzeHistory(id))
  }, [])

  const handleClearAnalyzeRecords = useCallback(() => {
    setAnalyzeHistory(clearAnalyzeHistory())
  }, [])

  const handleDeletePickRecord = useCallback((id: string) => {
    setPickHistory(deletePickHistory(id))
  }, [])

  const handleClearPickRecords = useCallback(() => {
    setPickHistory(clearPickHistory())
  }, [])

  const importHistories = useCallback(
    (incomingAnalyze?: AiAnalyzeRecord[], incomingPick?: AiPickRecord[]) => {
      if (incomingAnalyze && incomingAnalyze.length > 0) {
        setAnalyzeHistory(mergeAnalyzeHistory(incomingAnalyze))
      }
      if (incomingPick && incomingPick.length > 0) {
        setPickHistory(mergePickHistory(incomingPick))
      }
    },
    [],
  )

  return {
    analyzeHistory,
    pickHistory,
    latestAiByCode,
    aiHistoryTotal,
    aiHistoryOpen,
    setAiHistoryOpen,
    aiHistoryKeyword,
    handleOpenAiHistory,
    handleOpenAiHistoryBlank,
    analyzeOpen,
    setAnalyzeOpen,
    analyzeLoading,
    analyzeStreamText,
    analyzeError,
    analyzeResult,
    analyzeTitle,
    analyzeBoard,
    handleAnalyze,
    handleCancelAnalyze,
    handleCloseAnalyze,
    handleRetryAnalyze,
    handleReopenAnalyzeRecord,
    pickOpen,
    setPickOpen,
    pickLoading,
    pickStartedAt,
    pickError,
    pickResult,
    pickSource,
    handleStockPick,
    handleCancelPick,
    handleReopenPickRecord,
    handleDeleteAnalyzeRecord,
    handleClearAnalyzeRecords,
    handleDeletePickRecord,
    handleClearPickRecords,
    importHistories,
  }
}

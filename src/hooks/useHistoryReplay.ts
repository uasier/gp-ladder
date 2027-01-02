import { useCallback, useMemo, useRef, useState } from "react"
import { getHistoryDates, getHistorySnapshot } from "../api"
import { computeHistoryDiff, type HistoryDiff } from "../historyDiff"
import { errorMessage } from "../storage"
import type { BoardKind, Snapshot } from "../types"

type Params = {
  boardRef: React.MutableRefObject<BoardKind>
  unmountedRef: React.MutableRefObject<boolean>
  showBanner: (text: string, tone: "busy" | "success" | "error") => void
  onSelectionClear: () => void
}

function normalizeSnapshot(snap: Snapshot, fallbackDate: string): Snapshot {
  return {
    rows: snap.rows ?? [],
    updatedAt: snap.updatedAt ?? fallbackDate,
    count: snap.count ?? snap.rows?.length ?? 0,
    maxDays: snap.maxDays ?? 0,
    quoteAt: snap.quoteAt ?? fallbackDate,
    industries: snap.industries ?? [],
  }
}

export function useHistoryReplay({
  boardRef,
  unmountedRef,
  showBanner,
  onSelectionClear,
}: Params) {
  const [historyDates, setHistoryDates] = useState<string[]>([])
  const [historyDate, setHistoryDate] = useState<string | null>(null)
  const [historySnapshot, setHistorySnapshot] = useState<Snapshot | null>(null)
  const [historySnapshotBoard, setHistorySnapshotBoard] = useState<BoardKind | null>(null)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyDiffOpen, setHistoryDiffOpen] = useState(false)
  const [historyDiffLoading, setHistoryDiffLoading] = useState(false)
  const [historyPrevDate, setHistoryPrevDate] = useState<string | null>(null)
  const [historyPrevSnapshot, setHistoryPrevSnapshot] = useState<Snapshot | null>(null)

  const historyReqId = useRef(0)
  const diffReqId = useRef(0)
  const historyAbortRef = useRef<AbortController | null>(null)
  const diffAbortRef = useRef<AbortController | null>(null)
  const historyDateRef = useRef<string | null>(null)
  historyDateRef.current = historyDate
  const historyLoadingRef = useRef(false)
  historyLoadingRef.current = historyLoading
  const historyDatesRef = useRef<string[]>([])
  historyDatesRef.current = historyDates
  const historySnapshotBoardRef = useRef<BoardKind | null>(null)
  historySnapshotBoardRef.current = historySnapshotBoard
  const diffOpenRef = useRef(false)
  diffOpenRef.current = historyDiffOpen

  const loadPrevSnapshot = useCallback(
    async (targetBoard: BoardKind, currentDate: string, datesList: string[]) => {
      const idx = datesList.indexOf(currentDate)
      const prevDate = idx >= 0 && idx < datesList.length - 1 ? datesList[idx + 1] : null
      // 切日或切榜前立即清空旧对比快照，防止产生「当日对比当日」的自对比闪烁。
      setHistoryPrevDate(null)
      setHistoryPrevSnapshot(null)
      if (!prevDate || targetBoard === "jjzt") {
        setHistoryDiffOpen(false)
        setHistoryDiffLoading(false)
        return
      }
      const reqId = ++diffReqId.current
      diffAbortRef.current?.abort()
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null
      diffAbortRef.current = controller
      setHistoryDiffLoading(true)
      try {
        const snap = await getHistorySnapshot(targetBoard, prevDate, {
          signal: controller?.signal,
        })
        if (unmountedRef.current || reqId !== diffReqId.current || boardRef.current !== targetBoard) return
        setHistoryPrevDate(prevDate)
        setHistoryPrevSnapshot(normalizeSnapshot(snap, prevDate))
      } catch (err) {
        if (controller?.signal.aborted) return
        if (!unmountedRef.current && reqId === diffReqId.current) {
          setHistoryPrevDate(null)
          setHistoryPrevSnapshot(null)
          setHistoryDiffOpen(false)
          showBanner(errorMessage(err, "加载前一日对比快照失败"), "error")
        }
      } finally {
        if (!unmountedRef.current && reqId === diffReqId.current) {
          setHistoryDiffLoading(false)
        }
      }
    },
    [boardRef, showBanner, unmountedRef],
  )

  const loadHistoryDate = useCallback(
    async (targetBoard: BoardKind, date: string, datesOverride?: string[]) => {
      if (targetBoard === "jjzt") return
      const reqId = ++historyReqId.current
      diffReqId.current += 1
      historyAbortRef.current?.abort()
      diffAbortRef.current?.abort()
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null
      historyAbortRef.current = controller
      const switchingBoard = historySnapshotBoardRef.current !== targetBoard
      setHistoryLoading(true)
      setHistoryDiffLoading(false)
      if (switchingBoard) {
        setHistoryPrevDate(null)
        setHistoryPrevSnapshot(null)
        setHistorySnapshot(null)
        setHistorySnapshotBoard(null)
      }
      try {
        const snap = await getHistorySnapshot(targetBoard, date, {
          signal: controller?.signal,
        })
        if (unmountedRef.current || reqId !== historyReqId.current || boardRef.current !== targetBoard) return
        setHistoryPrevDate(null)
        setHistoryPrevSnapshot(null)
        setHistoryDate(date)
        setHistorySnapshot(normalizeSnapshot(snap, date))
        setHistorySnapshotBoard(targetBoard)
        onSelectionClear()
        const list = datesOverride ?? historyDatesRef.current
        if (diffOpenRef.current) {
          void loadPrevSnapshot(targetBoard, date, list)
        }
      } catch (err) {
        if (controller?.signal.aborted) return
        if (!unmountedRef.current && reqId === historyReqId.current) {
          if (historySnapshotBoardRef.current !== targetBoard) {
            setHistoryDate(null)
            setHistorySnapshot(null)
            setHistorySnapshotBoard(null)
            setHistoryDiffOpen(false)
          }
          showBanner(errorMessage(err, "加载历史交易日快照失败"), "error")
        }
      } finally {
        if (!unmountedRef.current && reqId === historyReqId.current) {
          setHistoryLoading(false)
        }
      }
    },
    [boardRef, loadPrevSnapshot, onSelectionClear, showBanner, unmountedRef],
  )

  const handleExitHistory = useCallback(() => {
    historyReqId.current += 1
    diffReqId.current += 1
    historyAbortRef.current?.abort()
    diffAbortRef.current?.abort()
    historyAbortRef.current = null
    diffAbortRef.current = null
    historyDateRef.current = null
    historyLoadingRef.current = false
    diffOpenRef.current = false
    setHistoryDate(null)
    setHistorySnapshot(null)
    setHistorySnapshotBoard(null)
    setHistoryLoading(false)
    setHistoryDiffOpen(false)
    setHistoryDiffLoading(false)
    setHistoryPrevDate(null)
    setHistoryPrevSnapshot(null)
  }, [])

  const handleToggleHistory = useCallback(() => {
    if (boardRef.current === "jjzt") return
    if (historyDateRef.current) {
      handleExitHistory()
      return
    }
    const targetBoard = boardRef.current
    const reqId = ++historyReqId.current
    setHistoryLoading(true)
    void getHistoryDates()
      .then((dates) => {
        if (unmountedRef.current || reqId !== historyReqId.current) return
        if (boardRef.current !== targetBoard) {
          setHistoryLoading(false)
          return
        }
        setHistoryDates(dates)
        if (dates.length === 0) {
          setHistoryLoading(false)
          showBanner("本机尚未累积历史交易日数据，先刷新一次行情后即可回溯", "error")
          return
        }
        const initialDate = dates.length >= 2 ? dates[1] : dates[0]
        void loadHistoryDate(targetBoard, initialDate, dates)
      })
      .catch((err) => {
        if (!unmountedRef.current && reqId === historyReqId.current) {
          setHistoryLoading(false)
          if (boardRef.current === targetBoard) {
            showBanner(errorMessage(err, "获取历史交易日列表失败"), "error")
          }
        }
      })
  }, [boardRef, handleExitHistory, loadHistoryDate, showBanner, unmountedRef])

  const handleBoardChange = useCallback(
    (nextBoard: BoardKind) => {
      if (nextBoard === "jjzt") {
        handleExitHistory()
      } else if (historyDateRef.current) {
        void loadHistoryDate(nextBoard, historyDateRef.current)
      } else if (historyLoadingRef.current) {
        historyReqId.current += 1
        historyLoadingRef.current = false
        setHistoryLoading(false)
      }
    },
    [handleExitHistory, loadHistoryDate],
  )

  const handleChangeHistoryDate = useCallback(
    (date: string) => {
      void loadHistoryDate(boardRef.current, date)
    },
    [boardRef, loadHistoryDate],
  )

  const handleToggleHistoryDiff = useCallback(() => {
    const currentDate = historyDateRef.current
    if (!currentDate || boardRef.current === "jjzt") return
    if (diffOpenRef.current) {
      diffReqId.current += 1
      setHistoryDiffOpen(false)
      setHistoryDiffLoading(false)
      return
    }
    setHistoryDiffOpen(true)
    void loadPrevSnapshot(boardRef.current, currentDate, historyDatesRef.current)
  }, [boardRef, loadPrevSnapshot])

  const historyDiff = useMemo<HistoryDiff | null>(() => {
    if (
      !historyDiffOpen ||
      !historyDate ||
      !historySnapshot ||
      !historyPrevDate ||
      !historyPrevSnapshot ||
      historyDate === historyPrevDate
    ) {
      return null
    }
    return computeHistoryDiff(
      historySnapshot.rows,
      historyPrevSnapshot.rows,
      historyDate,
      historyPrevDate,
    )
  }, [historyDiffOpen, historyDate, historySnapshot, historyPrevDate, historyPrevSnapshot])

  return {
    historyDates,
    historyDate,
    historyDateRef,
    historySnapshot,
    historySnapshotBoard,
    historyLoading,
    historyDiffOpen,
    historyDiffLoading,
    historyDiff,
    loadHistoryDate,
    handleToggleHistory,
    handleExitHistory,
    handleBoardChange,
    handleChangeHistoryDate,
    handleToggleHistoryDiff,
  }
}

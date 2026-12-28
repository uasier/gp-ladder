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
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyDiffOpen, setHistoryDiffOpen] = useState(false)
  const [historyDiffLoading, setHistoryDiffLoading] = useState(false)
  const [historyPrevDate, setHistoryPrevDate] = useState<string | null>(null)
  const [historyPrevSnapshot, setHistoryPrevSnapshot] = useState<Snapshot | null>(null)

  const historyReqId = useRef(0)
  const diffReqId = useRef(0)
  const historyDateRef = useRef<string | null>(null)
  historyDateRef.current = historyDate
  const historyDatesRef = useRef<string[]>([])
  historyDatesRef.current = historyDates
  const diffOpenRef = useRef(false)
  diffOpenRef.current = historyDiffOpen

  const loadPrevSnapshot = useCallback(
    async (targetBoard: BoardKind, currentDate: string, datesList: string[]) => {
      const idx = datesList.indexOf(currentDate)
      const prevDate = idx >= 0 && idx < datesList.length - 1 ? datesList[idx + 1] : null
      if (!prevDate || targetBoard === "jjzt") {
        setHistoryPrevDate(null)
        setHistoryPrevSnapshot(null)
        setHistoryDiffLoading(false)
        return
      }
      const reqId = ++diffReqId.current
      setHistoryDiffLoading(true)
      try {
        const snap = await getHistorySnapshot(targetBoard, prevDate)
        if (unmountedRef.current || reqId !== diffReqId.current) return
        setHistoryPrevDate(prevDate)
        setHistoryPrevSnapshot(normalizeSnapshot(snap, prevDate))
      } catch (err) {
        if (!unmountedRef.current && reqId === diffReqId.current) {
          setHistoryPrevDate(null)
          setHistoryPrevSnapshot(null)
          showBanner(errorMessage(err, "加载前一日对比快照失败"), "error")
        }
      } finally {
        if (!unmountedRef.current && reqId === diffReqId.current) {
          setHistoryDiffLoading(false)
        }
      }
    },
    [showBanner, unmountedRef],
  )

  const loadHistoryDate = useCallback(
    async (targetBoard: BoardKind, date: string, datesOverride?: string[]) => {
      if (targetBoard === "jjzt") return
      const reqId = ++historyReqId.current
      setHistoryLoading(true)
      try {
        const snap = await getHistorySnapshot(targetBoard, date)
        if (unmountedRef.current || reqId !== historyReqId.current) return
        setHistoryDate(date)
        setHistorySnapshot(normalizeSnapshot(snap, date))
        onSelectionClear()
        const list = datesOverride ?? historyDatesRef.current
        if (diffOpenRef.current) {
          void loadPrevSnapshot(targetBoard, date, list)
        } else {
          setHistoryPrevDate(null)
          setHistoryPrevSnapshot(null)
        }
      } catch (err) {
        if (!unmountedRef.current) {
          showBanner(errorMessage(err, "加载历史交易日快照失败"), "error")
        }
      } finally {
        if (!unmountedRef.current && reqId === historyReqId.current) {
          setHistoryLoading(false)
        }
      }
    },
    [loadPrevSnapshot, onSelectionClear, showBanner, unmountedRef],
  )

  const handleExitHistory = useCallback(() => {
    historyReqId.current += 1
    diffReqId.current += 1
    setHistoryDate(null)
    setHistorySnapshot(null)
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
    setHistoryLoading(true)
    void getHistoryDates()
      .then((dates) => {
        if (unmountedRef.current) return
        setHistoryDates(dates)
        if (dates.length === 0) {
          setHistoryLoading(false)
          showBanner("本机尚未累积历史交易日数据，先刷新一次行情后即可回溯", "error")
          return
        }
        const initialDate = dates.length >= 2 ? dates[1] : dates[0]
        void loadHistoryDate(boardRef.current, initialDate, dates)
      })
      .catch((err) => {
        if (!unmountedRef.current) {
          setHistoryLoading(false)
          showBanner(errorMessage(err, "获取历史交易日列表失败"), "error")
        }
      })
  }, [boardRef, handleExitHistory, loadHistoryDate, showBanner, unmountedRef])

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
    if (!historyDiffOpen || !historyDate || !historySnapshot || !historyPrevDate || !historyPrevSnapshot) {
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
    historyLoading,
    historyDiffOpen,
    historyDiffLoading,
    historyDiff,
    loadHistoryDate,
    handleToggleHistory,
    handleExitHistory,
    handleChangeHistoryDate,
    handleToggleHistoryDiff,
  }
}

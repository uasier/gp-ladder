import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { getAppLogPath, getAppLogs, isTauri, onAppLog, revealAppLog, writeAppLog } from "../api"
import { useCopyFeedback } from "../hooks/useCopyFeedback"
import { useIsMobile } from "../hooks/useIsMobile"
import type { AppLogEntry } from "../types"

type Props = {
  open: boolean
  onToggle: () => void
}

type KeyedLogEntry = AppLogEntry & {
  seqId: number
  timeText: string
}

const LOG_RENDER_STEP = 200

function logSignature(entry: AppLogEntry): string {
  return `${entry.ts}\0${entry.level}\0${entry.source}\0${entry.message}`
}

export const LogPanel = memo(function LogPanel({ open, onToggle }: Props) {
  const isMobile = useIsMobile()
  const scroller = useRef<HTMLDivElement>(null)
  const stickToBottomRef = useRef(true)
  const prevScrollHeightRef = useRef<number | null>(null)
  const clearedAtRef = useRef(0)
  const seqRef = useRef(1)
  const [entries, setEntries] = useState<KeyedLogEntry[]>([])
  const [path, setPath] = useState<string | null>(null)
  const [onlyErrors, setOnlyErrors] = useState(false)
  const [keyword, setKeyword] = useState("")
  const [pinnedBottom, setPinnedBottom] = useState(true)
  const [renderLimit, setRenderLimit] = useState(LOG_RENDER_STEP)
  const { copied, failed, copy } = useCopyFeedback(1800)

  const toKeyed = (rows: AppLogEntry[]): KeyedLogEntry[] =>
    rows
      .filter((row) => row.ts >= clearedAtRef.current)
      .map((row) => ({
        ...row,
        seqId: seqRef.current++,
        timeText: formatTime(row.ts),
      }))

  const last = entries[entries.length - 1]
  const errors = useMemo(
    () => entries.reduce((n, e) => n + (e.level === "error" ? 1 : 0), 0),
    [entries],
  )
  const visibleEntries = useMemo(() => {
    if (!open) return []
    const kw = keyword.trim().toLowerCase()
    return entries.filter((e) => {
      if (onlyErrors && e.level !== "error" && e.level !== "warn") return false
      if (kw && !e.message.toLowerCase().includes(kw) && !e.source.toLowerCase().includes(kw)) {
        return false
      }
      return true
    })
  }, [open, entries, onlyErrors, keyword])

  const renderedEntries = useMemo(() => {
    if (visibleEntries.length <= renderLimit) return visibleEntries
    return visibleEntries.slice(visibleEntries.length - renderLimit)
  }, [visibleEntries, renderLimit])

  const hiddenCount = visibleEntries.length - renderedEntries.length

  const tauriMode = isTauri()
  const shouldLoadLogs = tauriMode || open

  useEffect(() => {
    if (!shouldLoadLogs) return

    let cancelled = false
    let buf: AppLogEntry[] = []
    let timer: number | null = null
    let unlisten: (() => void) | null = null
    const flush = () => {
      timer = null
      if (cancelled || buf.length === 0) {
        buf = []
        return
      }
      const add = buf
      buf = []
      setEntries((cur) => {
        const tailSigs = new Set(cur.slice(-30).map(logSignature))
        const fresh = add.filter(
          (item) => item.ts >= clearedAtRef.current && !tailSigs.has(logSignature(item)),
        )
        if (fresh.length === 0) return cur
        const keyedFresh = fresh.map((row) => ({
          ...row,
          seqId: seqRef.current++,
          timeText: formatTime(row.ts),
        }))
        const next = [...cur, ...keyedFresh]
        return next.length > 800 ? next.slice(-800) : next
      })
    }
    const startStream = (initialRows?: AppLogEntry[]) => {
      if (cancelled) return
      void onAppLog(
        (entry) => {
          if (cancelled) return
          buf.push(entry)
          if (timer == null) timer = window.setTimeout(flush, 80)
        },
        { pollIntervalMs: 1200, initialEntries: initialRows },
      )
        .then((fn) => {
          if (cancelled) fn()
          else unlisten = fn
        })
        .catch(() => undefined)
    }

    // 先拉取初始 500 条日志并把游标无缝交接给增量订阅/轮询，避免切入瞬间丢日志或后到初始包覆盖实时日志。
    void getAppLogs(500)
      .then((rows) => {
        if (cancelled) return
        setEntries(toKeyed(rows))
        startStream(rows)
      })
      .catch(() => {
        startStream()
      })

    return () => {
      cancelled = true
      if (timer != null) window.clearTimeout(timer)
      buf = []
      if (unlisten) {
        unlisten()
        unlisten = null
      }
    }
  }, [shouldLoadLogs])

  useEffect(() => {
    if (!open || path) return
    let cancelled = false
    getAppLogPath()
      .then((p) => {
        if (!cancelled) setPath(p)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [open, path])

  const wasOpenRef = useRef(false)

  // 加载更早日志时保持当前阅读位置；重新展开日志面板时同步贴底，避免先执行 useLayoutEffect 导致卡在顶部。
  useLayoutEffect(() => {
    const justOpened = open && !wasOpenRef.current
    wasOpenRef.current = open
    const el = scroller.current
    if (!open || !el) return
    if (justOpened) {
      stickToBottomRef.current = true
      prevScrollHeightRef.current = null
      el.scrollTop = el.scrollHeight
      setPinnedBottom(true)
      return
    }
    if (prevScrollHeightRef.current != null) {
      const delta = el.scrollHeight - prevScrollHeightRef.current
      if (delta > 0) el.scrollTop += delta
      prevScrollHeightRef.current = null
      return
    }
    if (stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight
      setPinnedBottom(true)
    } else {
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 36
      if (atBottom) {
        stickToBottomRef.current = true
        setPinnedBottom(true)
      }
    }
  }, [open, renderedEntries])

  function handleCopyLogs() {
    if (!visibleEntries.length) return
    const text = visibleEntries
      .map((e) => `${e.timeText} [${e.level.toUpperCase()}] [${e.source}] ${e.message}`)
      .join("\n")
    void copy(text)
  }

  function scrollToBottom() {
    const el = scroller.current
    if (!el) return
    stickToBottomRef.current = true
    setPinnedBottom(true)
    el.scrollTop = el.scrollHeight
  }

  const lastToneClass =
    last?.level === "error" ? " is-error" : last?.level === "warn" ? " is-warn" : ""
  const isFiltered = Boolean(keyword.trim() || onlyErrors)

  return (
    <section className={`log-panel ${open ? "open" : ""}`} aria-label="系统运行日志">
      <button type="button" className="log-bar" onClick={onToggle} aria-expanded={open}>
        <span className="log-bar-title">
          运行日志
          {errors > 0 ? <em className="log-badge">{errors}</em> : null}
        </span>
        <span className={`log-bar-last${lastToneClass}`} title={last?.message}>
          {last ? `${last.timeText}  ${last.message}` : "暂无日志"}
        </span>
        <span className="muted">{open ? "收起" : "展开"}</span>
      </button>
      {open ? (
        <div className="log-body">
          <div className="log-actions">
            <span className="muted path" title={path ?? ""}>
              {path ?? "日志文件尚未就绪"}
            </span>
            <div className="log-filter-wrap">
              <input
                type="search"
                className="log-filter-input"
                aria-label="筛选日志关键词"
                placeholder="筛选日志…"
                value={keyword}
                onChange={(e) => {
                  setKeyword(e.target.value)
                  setRenderLimit(LOG_RENDER_STEP)
                }}
              />
              {keyword ? (
                <button
                  type="button"
                  className="log-filter-clear"
                  aria-label="清空日志筛选"
                  onClick={() => {
                    setKeyword("")
                    setRenderLimit(LOG_RENDER_STEP)
                  }}
                >
                  ✕
                </button>
              ) : null}
            </div>
            {isFiltered ? (
              <span className="log-count-meta font-mono">
                {visibleEntries.length}/{entries.length}
              </span>
            ) : null}
            <button
              type="button"
              className={`btn${onlyErrors ? " primary" : ""}`}
              aria-pressed={onlyErrors}
              onClick={() => {
                setOnlyErrors((v) => !v)
                setRenderLimit(LOG_RENDER_STEP)
              }}
            >
              仅告警/错误
            </button>
            <button
              type="button"
              className="btn"
              disabled={visibleEntries.length === 0}
              onClick={handleCopyLogs}
            >
              {copied ? "已复制" : failed ? "复制失败" : "复制日志"}
            </button>
            {tauriMode && !isMobile ? (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  revealAppLog()
                    .then((p) => setPath(p))
                    .catch((e) =>
                      void writeAppLog("error", "ui", `打开日志文件失败: ${String(e)}`).catch(() => undefined),
                    )
                }}
              >
                打开日志
              </button>
            ) : null}
            <button
              type="button"
              className="btn"
              onClick={() => {
                const latestTs = entries.length > 0 ? entries[entries.length - 1].ts : 0
                clearedAtRef.current = Math.max(Date.now(), latestTs) + 1
                stickToBottomRef.current = true
                setPinnedBottom(true)
                setEntries([])
                setRenderLimit(LOG_RENDER_STEP)
              }}
            >
              清空显示
            </button>
            {!pinnedBottom && renderedEntries.length > 0 ? (
              <button type="button" className="btn" onClick={scrollToBottom}>
                最新 ↓
              </button>
            ) : null}
          </div>
          <div
            className="log-scroll"
            ref={scroller}
            onScroll={(e) => {
              const el = e.currentTarget
              const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 36
              stickToBottomRef.current = atBottom
              setPinnedBottom(atBottom)
            }}
          >
            {renderedEntries.length === 0 ? (
              <div className="empty-inline">
                {keyword.trim()
                  ? `没有包含「${keyword.trim()}」的日志。`
                  : onlyErrors
                    ? "当前暂无告警或错误日志。"
                    : "程序启动后会在这里记录刷新 / 导出 / 界面操作。"}
              </div>
            ) : (
              <>
                {hiddenCount > 0 ? (
                  <button
                    type="button"
                    className="log-load-more"
                    onClick={() => {
                      if (scroller.current) prevScrollHeightRef.current = scroller.current.scrollHeight
                      setRenderLimit((n) => n + LOG_RENDER_STEP)
                    }}
                  >
                    显示更早日志（还有 {hiddenCount} 条）
                  </button>
                ) : null}
                {renderedEntries.map((e) => (
                  <div key={e.seqId} className={`log-line lv-${e.level}`}>
                    <span className="t">{e.timeText}</span>
                    <span className="lv">{e.level}</span>
                    <span className="src">{e.source}</span>
                    <span className="msg">{e.message}</span>
                  </div>
                ))}
              </>
            )}
          </div>
        </div>
      ) : null}
    </section>
  )
})

function formatTime(ts: number) {
  const d = new Date(ts)
  const h = String(d.getHours()).padStart(2, "0")
  const m = String(d.getMinutes()).padStart(2, "0")
  const s = String(d.getSeconds()).padStart(2, "0")
  return `${h}:${m}:${s}`
}

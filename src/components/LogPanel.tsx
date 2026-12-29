import { memo, useEffect, useMemo, useRef, useState } from "react"
import { getAppLogPath, getAppLogs, isTauri, onAppLog, revealAppLog, writeAppLog } from "../api"
import { useCopyFeedback } from "../hooks/useCopyFeedback"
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
  const scroller = useRef<HTMLDivElement>(null)
  const stickToBottomRef = useRef(true)
  const seqRef = useRef(1)
  const [entries, setEntries] = useState<KeyedLogEntry[]>([])
  const [path, setPath] = useState<string | null>(null)
  const [onlyErrors, setOnlyErrors] = useState(false)
  const [renderLimit, setRenderLimit] = useState(LOG_RENDER_STEP)
  const { copied, copy } = useCopyFeedback(1800)

  const toKeyed = (rows: AppLogEntry[]): KeyedLogEntry[] =>
    rows.map((row) => ({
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
    return onlyErrors ? entries.filter((e) => e.level === "error" || e.level === "warn") : entries
  }, [open, entries, onlyErrors])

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
    getAppLogs(500)
      .then((rows) => {
        if (!cancelled) setEntries(toKeyed(rows))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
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

  useEffect(() => {
    // 桌面端事件推送零轮询开销，挂载一次即可（展开/折叠不再反复拆建监听）；Web 端仅在展开面板时轮询。
    if (!shouldLoadLogs) return

    let cancelled = false
    let buf: AppLogEntry[] = []
    let timer: number | null = null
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
        const fresh = add.filter((item) => !tailSigs.has(logSignature(item)))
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
    const pending = onAppLog((entry) => {
      if (cancelled) return
      buf.push(entry)
      if (timer == null) timer = window.setTimeout(flush, 80)
    }, { pollIntervalMs: 1200 })
    return () => {
      cancelled = true
      if (timer != null) window.clearTimeout(timer)
      buf = []
      pending.then((un) => un()).catch(() => undefined)
    }
  }, [shouldLoadLogs])

  useEffect(() => {
    const el = scroller.current
    if (!open || !el || !stickToBottomRef.current) return
    el.scrollTop = el.scrollHeight
  }, [open, renderedEntries])

  function handleCopyLogs() {
    if (!visibleEntries.length) return
    const text = visibleEntries
      .map((e) => `${e.timeText} [${e.level.toUpperCase()}] [${e.source}] ${e.message}`)
      .join("\n")
    void copy(text)
  }

  return (
    <section className={`log-panel ${open ? "open" : ""}`} aria-label="系统运行日志">
      <button type="button" className="log-bar" onClick={onToggle} aria-expanded={open}>
        <span className="log-bar-title">
          运行日志
          {errors > 0 ? <em className="log-badge">{errors}</em> : null}
        </span>
        <span className="log-bar-last" title={last?.message}>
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
              {copied ? "已复制" : "复制日志"}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                revealAppLog()
                  .then((p) => setPath(p))
                  .catch((e) => void writeAppLog("error", "ui", `打开日志文件失败: ${String(e)}`).catch(() => undefined))
              }}
            >
              打开日志
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setEntries([])
                setRenderLimit(LOG_RENDER_STEP)
              }}
            >
              清空显示
            </button>
          </div>
          <div
            className="log-scroll"
            ref={scroller}
            onScroll={(e) => {
              const el = e.currentTarget
              stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 36
            }}
          >
            {renderedEntries.length === 0 ? (
              <div className="empty-inline">
                {onlyErrors ? "当前暂无告警或错误日志。" : "程序启动后会在这里记录刷新 / 导出 / 界面操作。"}
              </div>
            ) : (
              <>
                {hiddenCount > 0 ? (
                  <button
                    type="button"
                    className="log-load-more"
                    onClick={() => setRenderLimit((n) => n + LOG_RENDER_STEP)}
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

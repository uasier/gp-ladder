import { useEffect, useMemo, useRef, useState } from "react"
import "./AiHistoryModal.css"
import {
  extractAnalysisExcerpt,
  sceneLabel,
  scoreDeltaForRecord,
  type AiAnalyzeRecord,
  type AiPickRecord,
} from "../aiHistory"
import { copyText } from "../clipboard"
import { useDialogFocus } from "../hooks/useDialogFocus"
import { useIsMobile } from "../hooks/useIsMobile"
import { useSheetSwipeClose } from "../hooks/useMobileGestures"
import { AnalysisArticle } from "./AnalysisArticle"

type Props = {
  open: boolean
  initialKeyword?: string
  analyzeRecords: AiAnalyzeRecord[]
  pickRecords: AiPickRecord[]
  onReopenAnalyze: (record: AiAnalyzeRecord) => void
  onDeleteAnalyze: (id: string) => void
  onClearAnalyze: () => void
  onReopenPick: (record: AiPickRecord) => void
  onDeletePick: (id: string) => void
  onClearPick: () => void
  onClose: () => void
}

const MAX_COMPARE = 4

function scoreTone(score: number | null): string {
  if (score == null) return ""
  if (score >= 75) return "is-high"
  if (score >= 55) return "is-mid"
  return "is-low"
}

function formatRecordTime(raw: string): string {
  if (!raw) return "--"
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) return raw.slice(0, 16)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())} ${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`
}

export function AiHistoryModal({
  open,
  initialKeyword = "",
  analyzeRecords,
  pickRecords,
  onReopenAnalyze,
  onDeleteAnalyze,
  onClearAnalyze,
  onReopenPick,
  onDeletePick,
  onClearPick,
  onClose,
}: Props) {
  const [tab, setTab] = useState<"analyze" | "pick">("analyze")
  const [keyword, setKeyword] = useState(initialKeyword)
  const [pickKeyword, setPickKeyword] = useState("")
  const [compareIds, setCompareIds] = useState<string[]>([])
  const [comparing, setComparing] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null)
  const [copyFeedback, setCopyFeedback] = useState<{ id: string; ok: boolean } | null>(null)
  const isMobile = useIsMobile()
  const panelRef = useRef<HTMLDivElement>(null)
  const backdropDownRef = useRef(false)
  const analyzeTabRef = useRef<HTMLButtonElement>(null)
  const pickTabRef = useRef<HTMLButtonElement>(null)
  const copyTimerRef = useRef<number | null>(null)
  const copySeqRef = useRef(0)
  const mountedRef = useRef(true)

  useDialogFocus(open, panelRef)
  const sheetSwipe = useSheetSwipeClose({
    enabled: open && isMobile,
    canDismiss: true,
    onDismiss: onClose,
  })

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (copyTimerRef.current != null) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    if (initialKeyword) setTab("analyze")
    setKeyword(initialKeyword)
    setPickKeyword("")
    setComparing(false)
    setConfirmClear(false)
    setPendingDeleteId(null)
    setCopyFeedback(null)
  }, [open, initialKeyword])

  useEffect(() => {
    const valid = new Set(analyzeRecords.map((r) => r.id))
    setCompareIds((prev) => {
      const next = prev.filter((id) => valid.has(id))
      if (next.length < 2) setComparing(false)
      return next.length === prev.length ? prev : next
    })
  }, [analyzeRecords])

  const filteredAnalyze = useMemo(() => {
    const q = keyword.trim().toLowerCase()
    if (!q) return analyzeRecords
    return analyzeRecords.filter(
      (r) =>
        r.code.toLowerCase().includes(q) ||
        r.name.toLowerCase().includes(q) ||
        r.scoreLabel.toLowerCase().includes(q) ||
        r.scoreReason.toLowerCase().includes(q) ||
        r.analysis.toLowerCase().includes(q),
    )
  }, [analyzeRecords, keyword])

  const filteredPick = useMemo(() => {
    const q = pickKeyword.trim().toLowerCase()
    if (!q) return pickRecords
    return pickRecords.filter(
      (r) =>
        sceneLabel(r.result.scene).toLowerCase().includes(q) ||
        r.result.summary.toLowerCase().includes(q) ||
        r.result.picks.some(
          (p) => p.code.toLowerCase().includes(q) || p.name.toLowerCase().includes(q),
        ),
    )
  }, [pickRecords, pickKeyword])

  const compareRecords = useMemo(() => {
    const map = new Map(analyzeRecords.map((r) => [r.id, r]))
    return compareIds.map((id) => map.get(id)).filter((r): r is AiAnalyzeRecord => r != null)
  }, [analyzeRecords, compareIds])

  if (!open) return null

  function toggleCompare(id: string) {
    setCompareIds((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id)
      if (prev.length >= MAX_COMPARE) return prev
      return [...prev, id]
    })
  }

  function handleTabKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") return
    e.preventDefault()
    const next: "analyze" | "pick" =
      e.key === "Home"
        ? "analyze"
        : e.key === "End"
          ? "pick"
          : tab === "analyze"
            ? "pick"
            : "analyze"
    setTab(next)
    setConfirmClear(false)
    setPendingDeleteId(null)
    if (next === "pick") {
      setComparing(false)
      pickTabRef.current?.focus()
    } else {
      analyzeTabRef.current?.focus()
    }
  }

  async function handleCopyCompare(rec: AiAnalyzeRecord) {
    const seq = ++copySeqRef.current
    const ok = await copyText(rec.analysis)
    if (!mountedRef.current || seq !== copySeqRef.current) return
    if (copyTimerRef.current != null) window.clearTimeout(copyTimerRef.current)
    setCopyFeedback({ id: rec.id, ok })
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null
      if (mountedRef.current && seq === copySeqRef.current) setCopyFeedback(null)
    }, 1600)
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        backdropDownRef.current = e.target === e.currentTarget
      }}
      onClick={(e) => {
        if (backdropDownRef.current && e.target === e.currentTarget) onClose()
        backdropDownRef.current = false
      }}
      role="presentation"
    >
      <div
        ref={panelRef}
        className="modal ai-history-modal"
        style={sheetSwipe.sheetStyle}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-history-title"
        tabIndex={-1}
      >
        <div className="sheet-grab-bar" aria-hidden="true" {...sheetSwipe.handleTouchProps} />
        <header {...sheetSwipe.handleTouchProps}>
          <div>
            <h2 id="ai-history-title">AI 复盘档案与多股对比</h2>
            <p className="ai-history-sub">
              本地归档历次 DeepSeek 单股复盘与 AI 选股记录，支持勾选 2–4 条结果横向对比评分与逻辑
            </p>
          </div>
          <button type="button" className="modal-close" onClick={onClose} aria-label="关闭">
            ✕
          </button>
        </header>

        <div
          className="ai-history-tabs"
          role="tablist"
          aria-label="AI 档案分类"
          onKeyDown={handleTabKeyDown}
        >
          <button
            ref={analyzeTabRef}
            id="ai-history-tab-analyze"
            type="button"
            role="tab"
            aria-selected={tab === "analyze"}
            aria-controls="ai-history-panel-analyze"
            tabIndex={tab === "analyze" ? 0 : -1}
            className={tab === "analyze" ? "on" : ""}
            onClick={() => {
              setTab("analyze")
              setConfirmClear(false)
              setPendingDeleteId(null)
            }}
          >
            单股复盘 ({analyzeRecords.length})
          </button>
          <button
            ref={pickTabRef}
            id="ai-history-tab-pick"
            type="button"
            role="tab"
            aria-selected={tab === "pick"}
            aria-controls="ai-history-panel-pick"
            tabIndex={tab === "pick" ? 0 : -1}
            className={tab === "pick" ? "on" : ""}
            onClick={() => {
              setTab("pick")
              setComparing(false)
              setConfirmClear(false)
              setPendingDeleteId(null)
            }}
          >
            AI 选股档案 ({pickRecords.length})
          </button>
        </div>

        {tab === "analyze" ? (
          <div id="ai-history-panel-analyze" role="tabpanel" aria-labelledby="ai-history-tab-analyze" style={{ display: "contents" }}>
            <div className="ai-history-toolbar">
              {comparing ? (
                <span className="muted" style={{ fontSize: 12, flex: "1 1 auto" }}>
                  正在并排对比 {compareRecords.length} 条复盘记录
                </span>
              ) : (
                <input
                  type="search"
                  className="ai-history-search"
                  placeholder="搜索代码、名称、评级或复盘正文…"
                  aria-label="搜索复盘档案"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                />
              )}
              {comparing ? (
                <button type="button" className="btn primary" onClick={() => setComparing(false)}>
                  返回列表
                </button>
              ) : (
                <button
                  type="button"
                  className="btn primary"
                  disabled={compareRecords.length < 2}
                  onClick={() => {
                    setPendingDeleteId(null)
                    setComparing(true)
                  }}
                  title="勾选 2 到 4 条复盘记录后可并排对比"
                >
                  并排对比 ({compareRecords.length}/{MAX_COMPARE})
                </button>
              )}
              {compareIds.length > 0 && !comparing ? (
                <button type="button" className="btn" onClick={() => setCompareIds([])}>
                  清空勾选
                </button>
              ) : null}
            </div>

            <div className="ai-history-body">
              {comparing && compareRecords.length >= 2 ? (
                <div className="ai-compare-grid">
                  {compareRecords.map((rec) => {
                    const delta = scoreDeltaForRecord(analyzeRecords, rec)
                    return (
                      <article key={rec.id} className="ai-compare-card">
                        <div className="ai-compare-head">
                          <div>
                            <strong>{rec.name}</strong>
                            <span className="font-mono muted"> {rec.code}</span>
                          </div>
                          <span className="ai-scene-pill">{sceneLabel(rec.scene)}</span>
                        </div>
                        <div className="ai-compare-score-row">
                          <span className={`ai-score-pill ${scoreTone(rec.score)}`}>
                            {rec.score != null ? `${rec.score} 分` : "未评分"}
                            {rec.scoreLabel ? ` · ${rec.scoreLabel}` : ""}
                          </span>
                          {delta != null && delta !== 0 ? (
                            <span className={`ai-delta font-mono ${delta > 0 ? "up" : "down"}`}>
                              {delta > 0 ? `+${delta}` : delta}
                            </span>
                          ) : null}
                        </div>
                        {rec.scoreReason ? (
                          <p className="ai-compare-reason">{rec.scoreReason}</p>
                        ) : null}
                        <div className="ai-compare-meta">
                          <span>{formatRecordTime(rec.createdAt)}</span>
                          <span>{rec.model || "deepseek"}</span>
                        </div>
                        <div className="ai-compare-text ai-compare-article">
                          <AnalysisArticle text={rec.analysis} />
                        </div>
                        <div className="ai-compare-actions">
                          <button
                            type="button"
                            className="btn primary"
                            onClick={() => {
                              onReopenAnalyze(rec)
                              onClose()
                            }}
                          >
                            打开完整报告
                          </button>
                          <button
                            type="button"
                            className="btn"
                            onClick={() => void handleCopyCompare(rec)}
                          >
                            {copyFeedback?.id === rec.id
                              ? copyFeedback.ok
                                ? "已复制 ✓"
                                : "复制失败"
                              : "复制"}
                          </button>
                          <button
                            type="button"
                            className="btn"
                            onClick={() => {
                              const next = compareIds.filter((id) => id !== rec.id)
                              setCompareIds(next)
                              if (next.length < 2) setComparing(false)
                            }}
                          >
                            移出对比
                          </button>
                        </div>
                      </article>
                    )
                  })}
                </div>
              ) : filteredAnalyze.length === 0 ? (
                <div className="empty-inline">
                  {analyzeRecords.length === 0 ? (
                    "尚无单股 AI 复盘记录。在任意标的详情页点击「AI 短线分析」后会自动归档在此。"
                  ) : (
                    <>
                      <span>没有匹配的复盘记录</span>
                      <button type="button" className="btn" onClick={() => setKeyword("")}>
                        清空搜索
                      </button>
                    </>
                  )}
                </div>
              ) : (
                <ul className="ai-history-list">
                  {filteredAnalyze.map((rec) => {
                    const checked = compareIds.includes(rec.id)
                    const delta = scoreDeltaForRecord(analyzeRecords, rec)
                    return (
                      <li key={rec.id} className={`ai-history-item${checked ? " is-checked" : ""}`}>
                        <label className="ai-history-check">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={!checked && compareIds.length >= MAX_COMPARE}
                            aria-label={`选择对比 ${rec.name} ${rec.code}`}
                            onChange={() => toggleCompare(rec.id)}
                          />
                        </label>
                        <div className="ai-history-main">
                          <div className="ai-history-row">
                            <strong>{rec.name}</strong>
                            <span className="font-mono muted">{rec.code}</span>
                            <span className="ai-scene-pill">{sceneLabel(rec.scene)}</span>
                            <span className={`ai-score-pill ${scoreTone(rec.score)}`}>
                              {rec.score != null ? `${rec.score} 分` : "无评分"}
                              {rec.scoreLabel ? ` · ${rec.scoreLabel}` : ""}
                            </span>
                            {delta != null && delta !== 0 ? (
                              <span
                                className={`ai-delta font-mono ${delta > 0 ? "up" : "down"}`}
                                title="较同标的上一条复盘的评分变化"
                              >
                                {delta > 0 ? `+${delta}` : delta}
                              </span>
                            ) : null}
                            <span className="ai-history-time font-mono">
                              {formatRecordTime(rec.createdAt)}
                            </span>
                          </div>
                          <p className="ai-history-excerpt">
                            {rec.scoreReason || extractAnalysisExcerpt(rec.analysis)}
                          </p>
                        </div>
                        <div className="ai-history-actions">
                          <button
                            type="button"
                            className="btn"
                            onClick={() => {
                              onReopenAnalyze(rec)
                              onClose()
                            }}
                          >
                            查看
                          </button>
                          {pendingDeleteId === rec.id ? (
                            <>
                              <button
                                type="button"
                                className="btn danger"
                                onClick={() => {
                                  onDeleteAnalyze(rec.id)
                                  setPendingDeleteId(null)
                                }}
                              >
                                确认删除
                              </button>
                              <button
                                type="button"
                                className="btn"
                                onClick={() => setPendingDeleteId(null)}
                              >
                                取消
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="btn danger"
                              aria-label={`删除 ${rec.name} 复盘记录`}
                              onClick={() => setPendingDeleteId(rec.id)}
                            >
                              删除
                            </button>
                          )}
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          </div>
        ) : (
          <div id="ai-history-panel-pick" role="tabpanel" aria-labelledby="ai-history-tab-pick" style={{ display: "contents" }}>
            {pickRecords.length > 0 ? (
              <div className="ai-history-toolbar">
                <input
                  type="search"
                  className="ai-history-search"
                  placeholder="搜索选股标的、代码、榜单或综述…"
                  aria-label="搜索 AI 选股档案"
                  value={pickKeyword}
                  onChange={(e) => setPickKeyword(e.target.value)}
                />
              </div>
            ) : null}
            <div className="ai-history-body">
              {filteredPick.length === 0 ? (
                <div className="empty-inline">
                  {pickRecords.length === 0 ? (
                    "尚无 AI 选股档案。在顶部命令栏点击「AI 选股」后会自动归档在此。"
                  ) : (
                    <>
                      <span>没有匹配的选股档案</span>
                      <button type="button" className="btn" onClick={() => setPickKeyword("")}>
                        清空搜索
                      </button>
                    </>
                  )}
                </div>
              ) : (
                <ul className="ai-history-list">
                  {filteredPick.map((rec) => (
                    <li key={rec.id} className="ai-history-item">
                      <div className="ai-history-main">
                        <div className="ai-history-row">
                          <span className="ai-scene-pill">{sceneLabel(rec.result.scene)}</span>
                          <strong>
                            {rec.result.candidateCount} 选 {rec.result.picks.length}
                          </strong>
                          <span className="muted" style={{ fontSize: 12 }}>
                            {rec.result.model}
                          </span>
                          <span className="ai-history-time font-mono">
                            {formatRecordTime(rec.createdAt)}
                          </span>
                        </div>
                        <div className="ai-pick-chips">
                          {rec.result.picks.map((p, idx) => (
                            <span key={`${p.code}-${idx}`} className="ai-pick-chip">
                              <strong>{p.name || p.code}</strong>
                              {p.code ? <span className="font-mono muted"> {p.code}</span> : null}
                            </span>
                          ))}
                        </div>
                        {rec.result.summary ? (
                          <p className="ai-history-excerpt">{rec.result.summary}</p>
                        ) : null}
                      </div>
                      <div className="ai-history-actions">
                        <button
                          type="button"
                          className="btn primary"
                          onClick={() => {
                            onReopenPick(rec)
                            onClose()
                          }}
                        >
                          重开结果
                        </button>
                        {pendingDeleteId === rec.id ? (
                          <>
                            <button
                              type="button"
                              className="btn danger"
                              onClick={() => {
                                onDeletePick(rec.id)
                                setPendingDeleteId(null)
                              }}
                            >
                              确认删除
                            </button>
                            <button
                              type="button"
                              className="btn"
                              onClick={() => setPendingDeleteId(null)}
                            >
                              取消
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="btn danger"
                            aria-label="删除该条选股记录"
                            onClick={() => setPendingDeleteId(rec.id)}
                          >
                            删除
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        <footer>
          <div>
            {(tab === "analyze" ? analyzeRecords.length : pickRecords.length) > 0 ? (
              confirmClear ? (
                <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                  <button
                    type="button"
                    className="btn danger"
                    onClick={() => {
                      if (tab === "analyze") {
                        onClearAnalyze()
                        setComparing(false)
                        setCompareIds([])
                      } else {
                        onClearPick()
                      }
                      setConfirmClear(false)
                    }}
                  >
                    确认清空全部
                  </button>
                  <button type="button" className="btn" onClick={() => setConfirmClear(false)}>
                    取消
                  </button>
                </span>
              ) : (
                <button type="button" className="btn" onClick={() => setConfirmClear(true)}>
                  清空当前档案
                </button>
              )
            ) : null}
          </div>
          <button type="button" className="btn primary" onClick={onClose}>
            完成
          </button>
        </footer>
      </div>
    </div>
  )
}

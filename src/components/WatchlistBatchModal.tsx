import { useEffect, useMemo, useRef, useState } from "react"
import "./WatchlistBatchModal.css"
import { refreshWatchlistQuotes } from "../api"
import { useDialogFocus } from "../hooks/useDialogFocus"
import { useIsMobile } from "../hooks/useIsMobile"
import { useSheetSwipeClose } from "../hooks/useMobileGestures"
import {
  WATCH_BATCH_MAX,
  WATCH_GROUP_MAX,
  WATCH_GROUP_PRESETS,
  WATCH_REASON_MAX,
  localDateString,
  parseBatchWatchCodes,
  type BatchWatchAddResult,
  type WatchInput,
  type WatchQuote,
} from "../watchlist"

type Props = {
  open: boolean
  existingCodes: Set<string>
  onClose: () => void
  onSubmitBatch: (items: WatchInput[], prefetchedQuotes?: WatchQuote[]) => Promise<BatchWatchAddResult>
}

export function WatchlistBatchModal({
  open,
  existingCodes,
  onClose,
  onSubmitBatch,
}: Props) {
  const [rawText, setRawText] = useState("")
  const [group, setGroup] = useState("")
  const [reason, setReason] = useState("批量导入观察")
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<{ tone: "ok" | "error"; text: string } | null>(null)
  const isMobile = useIsMobile()
  const panelRef = useRef<HTMLFormElement>(null)
  const backdropDownRef = useRef(false)
  const textRef = useRef<HTMLTextAreaElement>(null)
  const busyRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useDialogFocus(open, panelRef, textRef)
  const sheetSwipe = useSheetSwipeClose({
    enabled: open && isMobile,
    canDismiss: !busy,
    onDismiss: onClose,
  })

  useEffect(() => {
    if (!open) return
    setStatus(null)
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return
      if (e.key !== "Escape") return
      e.preventDefault()
      e.stopImmediatePropagation()
      if (!busy) onClose()
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [open, busy, onClose])

  const allParsedCodes = useMemo(
    () => parseBatchWatchCodes(rawText, WATCH_BATCH_MAX + 500),
    [rawText],
  )
  const allNewCodes = useMemo(
    () => allParsedCodes.filter((code) => !existingCodes.has(code)),
    [allParsedCodes, existingCodes],
  )
  const newCodes = useMemo(
    () => allNewCodes.slice(0, WATCH_BATCH_MAX),
    [allNewCodes],
  )
  const remainingCodes = useMemo(
    () => allNewCodes.slice(WATCH_BATCH_MAX),
    [allNewCodes],
  )
  const overflowCount = remainingCodes.length
  const dupCount = allParsedCodes.length - allNewCodes.length

  if (!open) return null

  async function handleImport(e: React.FormEvent) {
    e.preventDefault()
    if (busyRef.current || newCodes.length === 0) return
    const cleanReason = reason.trim()
    if (!cleanReason) {
      setStatus({ tone: "error", text: "请填写批量自选原因" })
      return
    }
    busyRef.current = true
    setBusy(true)
    setStatus(null)
    try {
      const quotes = await refreshWatchlistQuotes(newCodes)
      if (!mountedRef.current) return
      const byCode = new Map(quotes.map((q) => [q.code, q]))
      const today = localDateString()
      const cleanGroup = group.trim()
      const inputs: WatchInput[] = []
      const missingQuote: string[] = []
      for (const code of newCodes) {
        const quote = byCode.get(code)
        if (!quote || quote.price == null || !Number.isFinite(quote.price) || quote.price < 0.01) {
          missingQuote.push(code)
          continue
        }
        inputs.push({
          code,
          name: quote.name?.trim() || code,
          industry: quote.industry?.trim() || "",
          addedDate: today,
          addedPrice: Math.round(quote.price * 10000) / 10000,
          reason: cleanReason,
          source: "manual",
          group: cleanGroup,
        })
      }
      if (inputs.length === 0) {
        setStatus({
          tone: "error",
          text: `未获取到所选 ${newCodes.length} 只股票的有效实时现价，请检查代码或稍后重试`,
        })
        return
      }
      const res = await onSubmitBatch(inputs, quotes)
      if (!mountedRef.current) return
      const skippedAll = [...missingQuote, ...res.skipped]
      // 保留未取到现价与超出单批上限的剩余代码，方便直接续传或核对，绝不静默丢弃
      const retained = [...missingQuote, ...remainingCodes]
      setRawText(retained.length > 0 ? retained.join("\n") : "")
      const retainHints: string[] = []
      if (missingQuote.length > 0) retainHints.push("未取到现价的代码已保留")
      if (remainingCodes.length > 0) retainHints.push(`剩余 ${remainingCodes.length} 只待续批导入`)
      setStatus({
        tone: res.added > 0 ? "ok" : "error",
        text: `${res.added > 0 ? `成功导入 ${res.added} 只` : "本次未导入新自选"}${
          skippedAll.length > 0
            ? `，跳过 ${skippedAll.length} 只（${skippedAll.slice(0, 6).join("、")}${skippedAll.length > 6 ? "…" : ""}）`
            : ""
        }${retainHints.length > 0 ? `；${retainHints.join("，")}` : ""}`,
      })
    } catch (err) {
      if (!mountedRef.current) return
      setStatus({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      })
    } finally {
      busyRef.current = false
      if (mountedRef.current) setBusy(false)
    }
  }

  return (
    <div
      className="modal-backdrop watch-editor-backdrop"
      style={sheetSwipe.maskStyle}
      onMouseDown={(e) => {
        backdropDownRef.current = e.target === e.currentTarget
      }}
      onClick={(e) => {
        if (backdropDownRef.current && e.target === e.currentTarget && !busy) onClose()
        backdropDownRef.current = false
      }}
      role="presentation"
    >
      <form
        ref={panelRef}
        className="modal watch-batch-modal"
        style={sheetSwipe.sheetStyle}
        role="dialog"
        aria-modal="true"
        aria-labelledby="watch-batch-title"
        tabIndex={-1}
        onSubmit={(e) => void handleImport(e)}
      >
        <div className="sheet-grab-bar" aria-hidden="true" {...sheetSwipe.handleTouchProps} />
        <header {...sheetSwipe.handleTouchProps}>
          <div>
            <h2 id="watch-batch-title">批量导入自选代码</h2>
            <p className="tip">
              粘贴任意包含 6 位 A 股代码的文本（支持空格、逗号、换行、sh/sz/bj 前后缀），自动拉取名称、行业和现价导入，单次最多 {WATCH_BATCH_MAX} 只。
            </p>
          </div>
          <button type="button" className="modal-close" onClick={onClose} disabled={busy} aria-label="关闭">
            ✕
          </button>
        </header>

        <div className="watch-form-body">
        <label className="field">
          <span className="watch-label-row">
            <span>股票代码列表</span>
            <span className="watch-batch-counter">
              识别 {allParsedCodes.length} 只 · 本批新增 <strong>{newCodes.length}</strong> 只
              {dupCount > 0 ? `（已在自选 ${dupCount} 只）` : ""}
            </span>
          </span>
          <textarea
            ref={textRef}
            rows={5}
            value={rawText}
            placeholder={"示例：\n600519 贵州茅台\nsz000001, 300750.SZ\n002594"}
            onChange={(e) => setRawText(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !busy && newCodes.length > 0) {
                e.preventDefault()
                void handleImport(e as unknown as React.FormEvent)
              }
            }}
          />
        </label>

        {overflowCount > 0 ? (
          <p className="watch-batch-overflow" role="note">
            检测到 {allNewCodes.length} 只待新增代码，单次最多导入 {WATCH_BATCH_MAX} 只，剩余 {overflowCount} 只将在导入后保留在输入框中以便分批续传。
          </p>
        ) : null}

        {newCodes.length > 0 ? (
          <div className="watch-batch-preview" aria-label="待导入代码预览">
            {newCodes.slice(0, 18).map((code) => (
              <span key={code} className="watch-batch-code font-mono">
                {code}
              </span>
            ))}
            {newCodes.length > 18 ? <span className="muted">+{newCodes.length - 18} 只</span> : null}
          </div>
        ) : null}

        <div className="watch-form-grid">
          <label className="field">
            统一分组（可选）
            <input
              value={group}
              maxLength={WATCH_GROUP_MAX}
              placeholder="例如 核心龙头"
              onChange={(e) => setGroup(e.target.value)}
            />
          </label>
          <label className="field">
            统一自选原因
            <input
              value={reason}
              maxLength={WATCH_REASON_MAX}
              placeholder="例如 批量导入观察"
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
        </div>

        <div className="watch-presets" aria-label="分组快捷选择">
          {WATCH_GROUP_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              className={group.trim() === preset ? "on" : ""}
              aria-pressed={group.trim() === preset}
              onClick={() => setGroup((cur) => (cur.trim() === preset ? "" : preset))}
            >
              {preset}
            </button>
          ))}
        </div>

        {status ? (
          <p
            className={status.tone === "error" ? "watch-form-error" : "watch-batch-ok"}
            role={status.tone === "error" ? "alert" : "status"}
          >
            {status.text}
          </p>
        ) : null}
        </div>

        <div className="watch-editor-actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            关闭
          </button>
          <button type="submit" className="btn primary" disabled={busy || newCodes.length === 0}>
            {busy ? "拉取行情并导入…" : `获取行情并导入 ${newCodes.length} 只`}
          </button>
        </div>
      </form>
    </div>
  )
}

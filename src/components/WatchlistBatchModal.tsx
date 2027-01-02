import { useEffect, useMemo, useRef, useState } from "react"
import "./WatchlistBatchModal.css"
import { refreshWatchlistQuotes } from "../api"
import { useDialogFocus } from "../hooks/useDialogFocus"
import {
  WATCH_BATCH_MAX,
  WATCH_GROUP_MAX,
  WATCH_GROUP_PRESETS,
  WATCH_REASON_MAX,
  localDateString,
  parseBatchWatchCodes,
  type BatchWatchAddResult,
  type WatchInput,
} from "../watchlist"

type Props = {
  open: boolean
  existingCodes: Set<string>
  onClose: () => void
  onSubmitBatch: (items: WatchInput[]) => Promise<BatchWatchAddResult>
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
  const panelRef = useRef<HTMLFormElement>(null)
  const backdropDownRef = useRef(false)
  const textRef = useRef<HTMLTextAreaElement>(null)

  useDialogFocus(open, panelRef, textRef)

  useEffect(() => {
    if (!open) return
    setStatus(null)
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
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
  const parsedCodes = useMemo(
    () => allParsedCodes.slice(0, WATCH_BATCH_MAX),
    [allParsedCodes],
  )
  const overflowCount = Math.max(0, allParsedCodes.length - WATCH_BATCH_MAX)
  const newCodes = useMemo(
    () => parsedCodes.filter((code) => !existingCodes.has(code)),
    [parsedCodes, existingCodes],
  )
  const dupCount = parsedCodes.length - newCodes.length

  if (!open) return null

  async function handleImport(e: React.FormEvent) {
    e.preventDefault()
    if (busy || newCodes.length === 0) return
    const cleanReason = reason.trim()
    if (!cleanReason) {
      setStatus({ tone: "error", text: "请填写批量自选原因" })
      return
    }
    setBusy(true)
    setStatus(null)
    try {
      const quotes = await refreshWatchlistQuotes(newCodes)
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
      const res = await onSubmitBatch(inputs)
      const skippedAll = [...missingQuote, ...res.skipped]
      // 保留未取到现价的代码以便核对或重试，不静默清空
      setRawText(missingQuote.length > 0 ? missingQuote.join("\n") : "")
      setStatus({
        tone: "ok",
        text: `成功导入 ${res.added} 只${
          skippedAll.length > 0
            ? `，跳过 ${skippedAll.length} 只（${skippedAll.slice(0, 6).join("、")}${skippedAll.length > 6 ? "…" : ""}）`
            : ""
        }${missingQuote.length > 0 ? "；未取到现价的代码已保留在输入框中" : ""}`,
      })
    } catch (err) {
      setStatus({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="modal-backdrop watch-editor-backdrop"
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
        role="dialog"
        aria-modal="true"
        aria-labelledby="watch-batch-title"
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation()
            if (!busy) onClose()
          }
        }}
        onSubmit={(e) => void handleImport(e)}
      >
        <header>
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

        <label className="field">
          <span className="watch-label-row">
            <span>股票代码列表</span>
            <span className="watch-batch-counter">
              识别 {parsedCodes.length} 只 · 新增 <strong>{newCodes.length}</strong> 只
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
            检测到 {allParsedCodes.length} 只有效代码，单次最多导入 {WATCH_BATCH_MAX} 只，超出 {overflowCount} 只请分批导入。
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
              onClick={() => setGroup((cur) => (cur.trim() === preset ? "" : preset))}
            >
              {preset}
            </button>
          ))}
        </div>

        {status ? (
          <p className={status.tone === "error" ? "watch-form-error" : "watch-batch-ok"} role="status">
            {status.text}
          </p>
        ) : null}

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

import { useEffect, useRef, useState } from "react"
import "./WatchlistEditor.css"
import { useDialogFocus } from "../hooks/useDialogFocus"
import {
  WATCH_GROUP_MAX,
  WATCH_GROUP_PRESETS,
  WATCH_REASON_MAX,
  WATCH_REASON_PRESETS,
  applyReasonPreset,
  formatSignedPct,
  isWatchCode,
  localDateString,
  parsePriceInput,
  shanghaiDateString,
  sourceLabel,
  validateWatchDraft,
  type WatchDraft,
  type WatchQuote,
} from "../watchlist"

type Props = {
  open: boolean
  mode: "add" | "edit"
  session: number
  initial: WatchDraft
  saving: boolean
  error: string | null
  onClose: () => void
  onSubmit: (draft: WatchDraft) => void
  onLookup: (code: string) => Promise<WatchQuote | null>
}

export function WatchlistEditor({
  open,
  mode,
  session,
  initial,
  saving,
  error,
  onClose,
  onSubmit,
  onLookup,
}: Props) {
  const [draft, setDraft] = useState(initial)
  const [localError, setLocalError] = useState<string | null>(null)
  const [lookupHint, setLookupHint] = useState("")
  const panelRef = useRef<HTMLFormElement>(null)
  const codeRef = useRef<HTMLInputElement>(null)
  const reasonRef = useRef<HTMLTextAreaElement>(null)
  const draftRef = useRef(draft)
  draftRef.current = draft
  // 记录通过行情接口自动填入的字段，切换代码时自动清空以免新代码沿用旧股票的名称和现价。
  const autoFilledRef = useRef<{ code: string; name: boolean; industry: boolean; addedPrice: boolean }>({
    code: "",
    name: false,
    industry: false,
    addedPrice: false,
  })
  const localToday = localDateString()
  const shanghaiToday = shanghaiDateString()
  const maxDate = localToday >= shanghaiToday ? localToday : shanghaiToday
  const codeLocked = mode === "edit" || initial.source !== "manual"

  useDialogFocus(open, panelRef, codeLocked ? reasonRef : codeRef)

  useEffect(() => {
    if (!open) return
    setDraft(initial)
    setLocalError(null)
    setLookupHint("")
    autoFilledRef.current = { code: "", name: false, industry: false, addedPrice: false }
    // session 变化才重置，避免父组件重绘打断正在输入的内容。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, session])

  useEffect(() => {
    if (!open || mode !== "add") return
    if (!isWatchCode(draft.code)) return
    const snapshot = draftRef.current
    if (snapshot.name.trim() && snapshot.addedPrice.trim() && snapshot.industry.trim()) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void onLookup(draft.code)
        .then((quote) => {
          if (cancelled) return
          if (!quote) {
            setLookupHint("未获取到现价，请手动填写自选价格")
            return
          }
          const latest = draftRef.current
          const shouldFillPrice = latest.code === draft.code && !latest.addedPrice.trim() && quote.price != null
          setDraft((current) => {
            if (current.code !== draft.code) return current
            const next = { ...current }
            const filled = { code: draft.code, name: false, industry: false, addedPrice: false }
            if (!current.name.trim() && quote.name) {
              next.name = quote.name
              filled.name = true
            }
            if (!current.industry.trim() && quote.industry) {
              next.industry = quote.industry
              filled.industry = true
            }
            if (!current.addedPrice.trim() && quote.price != null) {
              next.addedPrice = quote.price.toFixed(2)
              filled.addedPrice = true
            }
            autoFilledRef.current = filled
            return next
          })
          setLookupHint(
            quote.price == null
              ? "未获取到现价，请手动填写自选价格"
              : shouldFillPrice
                ? "已填入当前现价，可按需要修改"
                : "",
          )
        })
        .catch(() => {
          if (!cancelled && !draftRef.current.addedPrice.trim()) {
            setLookupHint("暂时无法获取现价，请手动填写")
          }
        })
    }, 400)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [open, mode, draft.code, onLookup])

  if (!open) return null
  const message = localError || error
  const reasonLength = [...draft.reason.trim()].length
  const basePrice = parsePriceInput(draft.addedPrice)
  const targetNum = parsePriceInput(draft.targetPrice)
  const stopNum = parsePriceInput(draft.stopPrice)
  const targetPct = basePrice && targetNum ? ((targetNum - basePrice) / basePrice) * 100 : null
  const stopPct = basePrice && stopNum ? ((stopNum - basePrice) / basePrice) * 100 : null

  function submit() {
    if (saving) return
    const next = {
      ...draft,
      code: draft.code.trim(),
      name: draft.name.trim(),
      reason: draft.reason.trim(),
      group: (draft.group ?? "").trim(),
      targetPrice: (draft.targetPrice ?? "").trim(),
      stopPrice: (draft.stopPrice ?? "").trim(),
    }
    const invalid = validateWatchDraft(next, maxDate)
    if (invalid) {
      setLocalError(invalid)
      return
    }
    setLocalError(null)
    onSubmit(next)
  }

  return (
    <div
      className="modal-backdrop watch-editor-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) onClose()
      }}
      role="presentation"
    >
      <form
        ref={panelRef}
        className="modal watch-editor"
        role="dialog"
        aria-modal="true"
        aria-labelledby="watch-editor-title"
        tabIndex={-1}
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <header>
          <div>
            <h2 id="watch-editor-title">{mode === "edit" ? "编辑自选" : "加入自选"}</h2>
            <p className="tip">记录加入时的日期、价格和原因。之后刷新现价不会改写这些记录。</p>
          </div>
          <button type="button" className="modal-close" onClick={onClose} disabled={saving} aria-label="关闭">
            ✕
          </button>
        </header>
        <div className="watch-form-grid">
          <label className="field">
            股票代码
            <input
              ref={codeRef}
              value={draft.code}
              inputMode="numeric"
              maxLength={6}
              readOnly={codeLocked}
              placeholder="6 位代码"
              onChange={(event) => {
                const nextCode = event.target.value.replace(/\D/g, "").slice(0, 6)
                const auto = autoFilledRef.current
                setDraft((current) => {
                  const next = { ...current, code: nextCode }
                  if (auto.code && auto.code !== nextCode) {
                    if (auto.name) next.name = ""
                    if (auto.industry) next.industry = ""
                    if (auto.addedPrice) next.addedPrice = ""
                    autoFilledRef.current = { code: "", name: false, industry: false, addedPrice: false }
                    setLookupHint("")
                  }
                  return next
                })
              }}
            />
          </label>
          <label className="field">
            股票简称
            <input
              value={draft.name}
              maxLength={32}
              placeholder="例如 贵州茅台"
              onChange={(event) => {
                autoFilledRef.current.name = false
                setDraft((current) => ({ ...current, name: event.target.value }))
              }}
            />
          </label>
          <label className="field">
            自选日期
            <input
              type="date"
              value={draft.addedDate}
              min="1990-01-01"
              max={maxDate}
              required
              onChange={(event) => setDraft((current) => ({ ...current, addedDate: event.target.value }))}
            />
          </label>
          <label className="field">
            自选价格
            <input
              value={draft.addedPrice}
              inputMode="decimal"
              placeholder="加入时的价格"
              onChange={(event) => {
                autoFilledRef.current.addedPrice = false
                setDraft((current) => ({ ...current, addedPrice: event.target.value }))
              }}
            />
          </label>
        </div>
        <div className="watch-form-grid">
          <label className="field">
            所属行业
            <input
              value={draft.industry}
              maxLength={40}
              placeholder="可选"
              onChange={(event) => {
                autoFilledRef.current.industry = false
                setDraft((current) => ({ ...current, industry: event.target.value }))
              }}
            />
          </label>
          <label className="field">
            分组标签
            <input
              value={draft.group}
              maxLength={WATCH_GROUP_MAX}
              placeholder="可选，如 核心龙头"
              onChange={(event) => setDraft((current) => ({ ...current, group: event.target.value }))}
            />
          </label>
        </div>
        <div className="watch-presets" aria-label="分组快捷选择">
          {WATCH_GROUP_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              className={draft.group.trim() === preset ? "on" : ""}
              onClick={() =>
                setDraft((current) => ({
                  ...current,
                  group: current.group.trim() === preset ? "" : preset,
                }))
              }
            >
              {preset}
            </button>
          ))}
        </div>
        <div className="watch-form-grid">
          <label className="field">
            <span className="watch-label-row">
              <span>目标价（提醒）</span>
              {targetPct != null ? <span className="up font-mono">{formatSignedPct(targetPct)}</span> : null}
            </span>
            <input
              value={draft.targetPrice}
              inputMode="decimal"
              placeholder="可选，高于现价触发提醒"
              onChange={(event) => setDraft((current) => ({ ...current, targetPrice: event.target.value }))}
            />
          </label>
          <label className="field">
            <span className="watch-label-row">
              <span>止损价（提醒）</span>
              {stopPct != null ? <span className="down font-mono">{formatSignedPct(stopPct)}</span> : null}
            </span>
            <input
              value={draft.stopPrice}
              inputMode="decimal"
              placeholder="可选，低于现价触发提醒"
              onChange={(event) => setDraft((current) => ({ ...current, stopPrice: event.target.value }))}
            />
          </label>
        </div>
        <label className="field">
          <span className="watch-label-row">
            <span>自选原因</span>
            <span>{reasonLength}/{WATCH_REASON_MAX}</span>
          </span>
          <textarea
            ref={reasonRef}
            rows={3}
            maxLength={WATCH_REASON_MAX}
            value={draft.reason}
            placeholder="为什么加入自选，例如连板观察、回封确认"
            onChange={(event) => setDraft((current) => ({ ...current, reason: event.target.value }))}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !saving) {
                event.preventDefault()
                submit()
              }
            }}
          />
        </label>
        <div className="watch-presets" aria-label="原因快捷填入">
          {WATCH_REASON_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => setDraft((current) => ({ ...current, reason: applyReasonPreset(current.reason, preset) }))}
            >
              {preset}
            </button>
          ))}
        </div>
        <p className="resolved-hint">{lookupHint || `来源：${sourceLabel(draft.source)}`}</p>
        {message ? <p className="watch-form-error" role="alert">{message}</p> : null}
        <div className="watch-editor-actions">
          <button type="button" className="btn" onClick={onClose} disabled={saving}>取消</button>
          <button type="submit" className="btn primary" disabled={saving}>
            {saving ? "保存中…" : mode === "edit" ? "保存修改" : "加入自选"}
          </button>
        </div>
      </form>
    </div>
  )
}

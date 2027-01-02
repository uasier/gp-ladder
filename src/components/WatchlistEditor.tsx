import { useEffect, useRef, useState } from "react"
import "./WatchlistEditor.css"
import { useDialogFocus } from "../hooks/useDialogFocus"
import { useIsMobile } from "../hooks/useIsMobile"
import { useSheetSwipeClose } from "../hooks/useMobileGestures"
import { pctClass } from "../stock"
import {
  WATCH_GROUP_MAX,
  WATCH_GROUP_PRESETS,
  WATCH_PRICE_MIN,
  WATCH_REASON_MAX,
  WATCH_REASON_PRESETS,
  applyReasonPreset,
  formatSignedPct,
  formatWatchPrice,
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
  liveQuote?: WatchQuote | null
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
  liveQuote = null,
  saving,
  error,
  onClose,
  onSubmit,
  onLookup,
}: Props) {
  const [draft, setDraft] = useState(initial)
  const [localError, setLocalError] = useState<string | null>(null)
  const [lookupHint, setLookupHint] = useState("")
  const [lookupBusy, setLookupBusy] = useState(false)
  const panelRef = useRef<HTMLFormElement>(null)
  const backdropDownRef = useRef(false)
  const codeRef = useRef<HTMLInputElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const dateRef = useRef<HTMLInputElement>(null)
  const priceRef = useRef<HTMLInputElement>(null)
  const groupRef = useRef<HTMLInputElement>(null)
  const targetRef = useRef<HTMLInputElement>(null)
  const stopRef = useRef<HTMLInputElement>(null)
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
    setLookupBusy(false)
    autoFilledRef.current = { code: "", name: false, industry: false, addedPrice: false }
    // session 变化才重置，避免父组件重绘打断正在输入的内容。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, session])

  useEffect(() => {
    if (!open || mode !== "add") return
    if (!isWatchCode(draft.code)) {
      setLookupBusy(false)
      return
    }
    const snapshot = draftRef.current
    if (snapshot.name.trim() && snapshot.addedPrice.trim() && snapshot.industry.trim()) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      setLookupBusy(true)
      void onLookup(draft.code)
        .then((quote) => {
          if (cancelled) return
          if (!quote) {
            setLookupHint(
              draftRef.current.addedPrice.trim() ? "" : "未获取到现价，请手动填写自选价格",
            )
            return
          }
          const latest = draftRef.current
          const validPrice =
            quote.price != null && Number.isFinite(quote.price) && quote.price >= WATCH_PRICE_MIN
          const shouldFillPrice = latest.code === draft.code && !latest.addedPrice.trim() && validPrice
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
            if (!current.addedPrice.trim() && validPrice) {
              next.addedPrice = quote.price!.toFixed(2)
              filled.addedPrice = true
            }
            autoFilledRef.current = filled
            return next
          })
          setLookupHint(
            !validPrice
              ? latest.addedPrice.trim()
                ? ""
                : "未获取到现价，请手动填写自选价格"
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
        .finally(() => {
          if (!cancelled) setLookupBusy(false)
        })
    }, 400)
    return () => {
      cancelled = true
      setLookupBusy(false)
      window.clearTimeout(timer)
    }
  }, [open, mode, draft.code, onLookup])

  const isMobile = useIsMobile()
  const sheetSwipe = useSheetSwipeClose({
    enabled: open && isMobile,
    canDismiss: !saving,
    onDismiss: onClose,
  })

  if (!open) return null
  const message = localError || error
  const reasonLength = [...draft.reason.trim()].length
  const basePrice = parsePriceInput(draft.addedPrice)
  const targetNum = parsePriceInput(draft.targetPrice)
  const stopNum = parsePriceInput(draft.stopPrice)
  const targetPct = basePrice && targetNum ? ((targetNum - basePrice) / basePrice) * 100 : null
  const stopPct = basePrice && stopNum ? ((stopNum - basePrice) / basePrice) * 100 : null

  function updateDraft(updater: (current: WatchDraft) => WatchDraft) {
    setLocalError(null)
    setDraft(updater)
  }

  function focusInvalidField(errText: string) {
    if (errText.includes("代码")) codeRef.current?.focus()
    else if (errText.includes("简称")) nameRef.current?.focus()
    else if (errText.includes("日期")) dateRef.current?.focus()
    else if (errText.includes("自选价格")) priceRef.current?.focus()
    else if (errText.includes("目标价")) targetRef.current?.focus()
    else if (errText.includes("止损价")) stopRef.current?.focus()
    else if (errText.includes("分组")) groupRef.current?.focus()
    else if (errText.includes("原因")) reasonRef.current?.focus()
  }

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
      focusInvalidField(invalid)
      return
    }
    setLocalError(null)
    onSubmit(next)
  }

  return (
    <div
      className="modal-backdrop watch-editor-backdrop"
      style={sheetSwipe.maskStyle}
      onMouseDown={(event) => {
        backdropDownRef.current = event.target === event.currentTarget
      }}
      onClick={(event) => {
        if (backdropDownRef.current && event.target === event.currentTarget && !saving) onClose()
        backdropDownRef.current = false
      }}
      role="presentation"
    >
      <form
        ref={panelRef}
        className="modal watch-editor"
        style={sheetSwipe.sheetStyle}
        role="dialog"
        aria-modal="true"
        aria-labelledby="watch-editor-title"
        tabIndex={-1}
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <div className="sheet-grab-bar" aria-hidden="true" {...sheetSwipe.handleTouchProps} />
        <header {...sheetSwipe.handleTouchProps}>
          <div>
            <h2 id="watch-editor-title">{mode === "edit" ? "编辑自选" : "加入自选"}</h2>
            <p className="tip">记录加入时的日期、价格和原因。之后刷新现价不会改写这些记录。</p>
          </div>
          <button type="button" className="modal-close" onClick={onClose} disabled={saving} aria-label="关闭">
            ✕
          </button>
        </header>
        <div className="watch-form-body">
        <div className="watch-form-grid">
          <label className="field">
            <span className="watch-label-row">
              <span>股票代码</span>
              {lookupBusy ? (
                <span className="watch-lookup-inline">
                  <span className="refresh-banner-spinner" aria-hidden="true" />
                  查询中…
                </span>
              ) : null}
            </span>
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
                setLookupHint("")
                updateDraft((current) => {
                  const next = { ...current, code: nextCode }
                  if (auto.code && auto.code !== nextCode) {
                    if (auto.name) next.name = ""
                    if (auto.industry) next.industry = ""
                    if (auto.addedPrice) next.addedPrice = ""
                    autoFilledRef.current = { code: "", name: false, industry: false, addedPrice: false }
                  }
                  return next
                })
              }}
            />
          </label>
          <label className="field">
            股票简称
            <input
              ref={nameRef}
              value={draft.name}
              maxLength={32}
              placeholder="例如 贵州茅台"
              onChange={(event) => {
                autoFilledRef.current.name = false
                updateDraft((current) => ({ ...current, name: event.target.value }))
              }}
            />
          </label>
          <label className="field">
            自选日期
            <input
              ref={dateRef}
              type="date"
              value={draft.addedDate}
              min="1990-01-01"
              max={maxDate}
              required
              onChange={(event) => updateDraft((current) => ({ ...current, addedDate: event.target.value }))}
            />
          </label>
          <label className="field">
            <span className="watch-label-row">
              <span>自选价格</span>
              {liveQuote?.price != null ? (
                <button
                  type="button"
                  className={`watch-fill-price-btn font-mono ${pctClass(liveQuote.changePct)}`}
                  title="点击将当前现价填入自选价格"
                  onClick={() => {
                    autoFilledRef.current.addedPrice = false
                    updateDraft((current) => ({ ...current, addedPrice: liveQuote.price!.toFixed(2) }))
                  }}
                >
                  填入现价 {formatWatchPrice(liveQuote.price)}
                </button>
              ) : null}
            </span>
            <input
              ref={priceRef}
              value={draft.addedPrice}
              inputMode="decimal"
              placeholder="加入时的价格"
              onChange={(event) => {
                autoFilledRef.current.addedPrice = false
                updateDraft((current) => ({ ...current, addedPrice: event.target.value }))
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
                updateDraft((current) => ({ ...current, industry: event.target.value }))
              }}
            />
          </label>
          <label className="field">
            分组标签
            <input
              ref={groupRef}
              value={draft.group}
              maxLength={WATCH_GROUP_MAX}
              placeholder="可选，如 核心龙头"
              onChange={(event) => updateDraft((current) => ({ ...current, group: event.target.value }))}
            />
          </label>
        </div>
        <div className="watch-presets" aria-label="分组快捷选择">
          {WATCH_GROUP_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              className={draft.group.trim() === preset ? "on" : ""}
              aria-pressed={draft.group.trim() === preset}
              onClick={() =>
                updateDraft((current) => ({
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
              {targetPct != null ? (
                <span className={`${pctClass(targetPct)} font-mono`}>{formatSignedPct(targetPct)}</span>
              ) : null}
            </span>
            <input
              ref={targetRef}
              value={draft.targetPrice}
              inputMode="decimal"
              placeholder="可选，现价 ≥ 目标价时触发"
              onChange={(event) => updateDraft((current) => ({ ...current, targetPrice: event.target.value }))}
            />
          </label>
          <label className="field">
            <span className="watch-label-row">
              <span>止损价（提醒）</span>
              {stopPct != null ? (
                <span className={`${pctClass(stopPct)} font-mono`}>{formatSignedPct(stopPct)}</span>
              ) : null}
            </span>
            <input
              ref={stopRef}
              value={draft.stopPrice}
              inputMode="decimal"
              placeholder="可选，现价 ≤ 止损价时触发"
              onChange={(event) => updateDraft((current) => ({ ...current, stopPrice: event.target.value }))}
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
            onChange={(event) => updateDraft((current) => ({ ...current, reason: event.target.value }))}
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
              onClick={() => updateDraft((current) => ({ ...current, reason: applyReasonPreset(current.reason, preset) }))}
            >
              {preset}
            </button>
          ))}
        </div>
        <p className="resolved-hint">
          {lookupBusy ? "正在查询最新名称与现价…" : lookupHint || `来源：${sourceLabel(draft.source)}`}
        </p>
        {message ? <p className="watch-form-error" role="alert">{message}</p> : null}
        </div>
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

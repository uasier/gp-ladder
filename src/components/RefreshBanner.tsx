import { memo } from "react"

type Props = {
  text: string
  tone: "busy" | "success" | "error" | null
  onDismiss?: () => void
  actionLabel?: string
  onAction?: () => void
}

export const RefreshBanner = memo(function RefreshBanner({
  text,
  tone,
  onDismiss,
  actionLabel,
  onAction,
}: Props) {
  if (!text || !tone) return null
  const isToast = tone === "success" || tone === "error"
  return (
    <div
      className={`refresh-banner is-visible${isToast ? " is-toast" : " is-busy"}${tone === "error" ? " is-error" : ""}${tone === "success" ? " is-success" : ""}`}
      role={tone === "error" ? "alert" : "status"}
    >
      {tone === "busy" ? (
        <span className="refresh-banner-spinner" aria-hidden="true" />
      ) : tone === "success" ? (
        <span className="refresh-banner-icon" aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
            <polyline points="20 6 9 17 4 12" />
          </svg>
        </span>
      ) : (
        <span className="refresh-banner-icon" aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3">
            <circle cx="12" cy="12" r="9" />
            <line x1="12" y1="8" x2="12" y2="12.5" />
            <circle cx="12" cy="16" r="0.8" fill="currentColor" />
          </svg>
        </span>
      )}
      <span className="refresh-banner-text">{text}</span>
      {actionLabel && onAction ? (
        <button type="button" className="refresh-banner-action" onClick={onAction}>
          {actionLabel}
        </button>
      ) : null}
      {tone !== "busy" && onDismiss ? (
        <button
          type="button"
          className="refresh-banner-close"
          onClick={onDismiss}
          aria-label="关闭提示"
          title="关闭提示"
        >
          ✕
        </button>
      ) : null}
    </div>
  )
})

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
  return (
    <div
      className={`refresh-banner is-visible ${tone === "error" ? "is-error" : ""} ${tone === "success" ? "is-success" : ""}`}
      role={tone === "error" ? "alert" : "status"}
    >
      {tone === "busy" ? <span className="refresh-banner-spinner" aria-hidden="true" /> : null}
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

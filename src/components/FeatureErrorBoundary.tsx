import { Component, createRef, type ErrorInfo, type ReactNode } from "react"

type Props = {
  label: string
  modal?: boolean
  resetKey?: unknown
  onReset?: () => void
  children: ReactNode
}

type State = {
  error: string | null
}

/** 局部错误边界：隔离懒加载模块/弹窗异常，避免拖垮整个工作台并丢失筛选状态。 */
export class FeatureErrorBoundary extends Component<Props, State> {
  state: State = { error: null }
  private dialogRef = createRef<HTMLDivElement>()
  private primaryBtnRef = createRef<HTMLButtonElement>()

  static getDerivedStateFromError(error: Error): State {
    return { error: error?.message || "组件渲染异常" }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[FeatureErrorBoundary:${this.props.label}]`, error, info.componentStack)
  }

  componentDidUpdate(prevProps: Props, prevState: State) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null })
      return
    }
    if (this.props.modal && this.state.error && !prevState.error) {
      ;(this.primaryBtnRef.current ?? this.dialogRef.current)?.focus?.({ preventScroll: true })
    }
  }

  private handleReset = () => {
    this.setState({ error: null })
    this.props.onReset?.()
  }

  private handleReload = () => {
    if (typeof window !== "undefined") window.location.reload()
  }

  private handleModalKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!this.props.modal) return
    if (e.key === "Escape") {
      e.preventDefault()
      e.stopPropagation()
      this.handleReset()
      return
    }
    if (e.key === "Tab" && this.dialogRef.current) {
      const focusables = [
        ...this.dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ]
      if (focusables.length === 0) return
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      if (e.shiftKey && (document.activeElement === first || document.activeElement === this.dialogRef.current)) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
  }

  render() {
    if (this.state.error) {
      const card = (
        <div
          ref={this.dialogRef}
          className={this.props.modal ? "modal error-boundary-modal" : "empty-state-modern"}
          role={this.props.modal ? "dialog" : "alert"}
          aria-modal={this.props.modal ? "true" : undefined}
          aria-label={`${this.props.label}加载失败`}
          tabIndex={this.props.modal ? -1 : undefined}
          onKeyDown={this.handleModalKeyDown}
        >
          <h3 style={{ margin: "0 0 8px" }}>{this.props.label}加载失败</h3>
          <p className="muted" style={{ margin: "0 0 14px", fontSize: 12.5, overflowWrap: "anywhere" }}>
            {this.state.error}
          </p>
          <div style={{ display: "flex", gap: 8, justifyContent: this.props.modal ? "flex-end" : "center" }}>
            <button type="button" className="btn" onClick={this.handleReload}>
              刷新页面
            </button>
            <button ref={this.primaryBtnRef} type="button" className="btn primary" onClick={this.handleReset}>
              重试 / 关闭
            </button>
          </div>
        </div>
      )
      if (this.props.modal) {
        return (
          <div
            className="modal-backdrop error-boundary-backdrop"
            onClick={(e) => {
              if (e.target === e.currentTarget) this.handleReset()
            }}
          >
            {card}
          </div>
        )
      }
      return card
    }
    return this.props.children
  }
}

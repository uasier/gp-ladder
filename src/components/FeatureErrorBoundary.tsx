import { Component, type ErrorInfo, type ReactNode } from "react"

type Props = {
  label: string
  modal?: boolean
  onReset?: () => void
  children: ReactNode
}

type State = {
  error: string | null
}

/** 局部错误边界：隔离懒加载模块/弹窗异常，避免拖垮整个工作台并丢失筛选状态。 */
export class FeatureErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error: error?.message || "组件渲染异常" }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[FeatureErrorBoundary:${this.props.label}]`, error, info.componentStack)
  }

  private handleReset = () => {
    this.setState({ error: null })
    this.props.onReset?.()
  }

  private handleReload = () => {
    if (typeof window !== "undefined") window.location.reload()
  }

  render() {
    if (this.state.error) {
      const card = (
        <div className={this.props.modal ? "modal" : "empty-state-modern"} role="alert">
          <h3 style={{ margin: "0 0 8px" }}>{this.props.label}加载失败</h3>
          <p className="muted" style={{ margin: "0 0 14px", fontSize: 12.5 }}>{this.state.error}</p>
          <div style={{ display: "flex", gap: 8, justifyContent: this.props.modal ? "flex-end" : "center" }}>
            <button type="button" className="btn" onClick={this.handleReload}>
              刷新页面
            </button>
            <button type="button" className="btn primary" onClick={this.handleReset}>
              重试 / 关闭
            </button>
          </div>
        </div>
      )
      if (this.props.modal) {
        return (
          <div
            className="modal-backdrop"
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

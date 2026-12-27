import { Component, type ErrorInfo, type ReactNode } from "react"

type Props = {
  label: string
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

  render() {
    if (this.state.error) {
      return (
        <div className="empty-state-modern" role="alert">
          <h3>{this.props.label}加载失败</h3>
          <p>{this.state.error}</p>
          <button type="button" className="btn primary" onClick={this.handleReset}>
            重试 / 关闭
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

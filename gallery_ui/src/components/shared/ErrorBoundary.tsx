import { Component, type ErrorInfo, type ReactNode } from "react";

interface ErrorBoundaryProps {
  name?: string;
  fallbackTitle?: string;
  fallbackDescription?: string;
  retryLabel?: string;
  reloadLabel?: string;
  onReset?: () => void;
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

const isChunkLoadError = (error: Error | null): boolean => {
  if (!error) return false;
  const text = `${error.name} ${error.message}`;
  return /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed/i.test(
    text,
  );
};

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const scope = this.props.name ? `[${this.props.name}] ` : "";
    console.error(`[Universal Gallery] ${scope}Render error:`, error, info.componentStack);
  }

  private handleRetry = () => {
    this.setState({ error: null });
    this.props.onReset?.();
  };

  private handleReload = () => {
    window.location.reload();
  };

  render() {
    const { error } = this.state;
    if (!error) {
      return this.props.children;
    }

    const chunkError = isChunkLoadError(error);
    const title =
      this.props.fallbackTitle ??
      (chunkError ? "页面资源已更新或加载失败 / Assets Updated" : "界面渲染出现异常 / View Error");
    const description =
      this.props.fallbackDescription ??
      (chunkError
        ? "当前页面可能来自旧版本缓存，请刷新页面以重新加载最新资源。"
        : error.message || "发生未知错误，可尝试重置当前视图或刷新页面。");

    return (
      <div className="ue-gallery-state" role="alert">
        <div
          style={{
            maxWidth: "460px",
            padding: "20px 24px",
            borderRadius: "14px",
            border: "1px solid var(--separator-strong, rgba(128,128,128,0.25))",
            background: "var(--surface-primary, #fff)",
            color: "var(--label-primary, #1d1d1f)",
            boxShadow: "var(--shadow-sheet, 0 12px 32px rgba(0,0,0,0.12))",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
            textAlign: "left",
          }}
        >
          <strong style={{ fontSize: "15px" }}>{title}</strong>
          <p style={{ margin: 0, fontSize: "13px", opacity: 0.85, wordBreak: "break-word" }}>
            {description}
          </p>
          <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
            <button
              type="button"
              className="ue-btn ue-btn-secondary"
              onClick={this.handleRetry}
            >
              {this.props.retryLabel ?? "重试 / Retry"}
            </button>
            <button
              type="button"
              className="ue-btn ue-btn-primary"
              onClick={this.handleReload}
            >
              {this.props.reloadLabel ?? "刷新页面 / Reload"}
            </button>
          </div>
        </div>
      </div>
    );
  }
}

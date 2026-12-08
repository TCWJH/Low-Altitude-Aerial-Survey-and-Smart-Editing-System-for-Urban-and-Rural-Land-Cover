import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * 全局错误边界：任何一个页面渲染抛错时，保住 AppShell 与导航，只把内容区替换成可恢复的说明，
 * 而不是整页白屏（此前没有任何边界，React 会直接卸载整棵树）。
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // 控制台保留堆栈，方便答辩现场用 ?perf=1 或 DevTools 现场定位。
    console.error('[ErrorBoundary]', error, info.componentStack);
  }

  private reset = () => this.setState({ error: null });

  private reload = () => window.location.reload();

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="flex min-h-[60vh] items-center justify-center p-6">
        <div className="w-full max-w-lg rounded-[var(--gis-radius-lg)] border border-[var(--gis-border)] bg-[var(--gis-surface)] p-6 shadow-sm">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-warning" aria-hidden />
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-[var(--gis-ink)]">这个页面渲染出错了</h2>
              <p className="mt-1 text-xs leading-relaxed text-[var(--gis-ink-secondary)]">
                数据没有丢失，其他页面仍可正常使用。可以先重试渲染；若反复出现，请把下面的错误信息发给开发同学或助教。
              </p>
              <pre className="mt-3 max-h-32 overflow-auto rounded-[var(--gis-radius-sm)] bg-[var(--gis-surface-subtle)] p-2.5 text-[11px] leading-relaxed text-[var(--gis-ink-secondary)]">
                {error.message || String(error)}
              </pre>
              <div className="mt-4 flex gap-2">
                <button
                  type="button"
                  onClick={this.reset}
                  className="inline-flex h-8 items-center gap-1.5 rounded-[var(--gis-radius-md)] bg-[var(--gis-accent)] px-3 text-xs font-medium text-on-accent hover:bg-[var(--gis-accent-hover)] cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                  重试渲染
                </button>
                <button
                  type="button"
                  onClick={this.reload}
                  className="inline-flex h-8 items-center rounded-[var(--gis-radius-md)] border border-[var(--gis-border-strong)] px-3 text-xs font-medium text-[var(--gis-ink)] hover:bg-[var(--gis-surface-subtle)] cursor-pointer"
                >
                  重新加载页面
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }
}

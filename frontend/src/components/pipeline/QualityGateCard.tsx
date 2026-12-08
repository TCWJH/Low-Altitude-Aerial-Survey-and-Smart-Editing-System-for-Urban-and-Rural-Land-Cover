import { CheckCircle2, Loader2, Play, ShieldCheck, TriangleAlert } from 'lucide-react';
import { formatDateTime } from '../../utils/format';
import type { QualityGateReport } from '../../types/api';

/** 基期自检的严重级别（与后端 QualityFinding.severity 对齐） */
export type QualitySeverity = 'info' | 'warning' | 'severe';

/** 一条自检发现：本次运行取报告里的 finding，刷新后由落库的 review_issue 还原 */
export interface GateFindingView {
  key: string;
  ruleCode: string;
  severity: QualitySeverity;
  description: string;
}

export const QUALITY_SEVERITY_META: Record<
  QualitySeverity,
  { label: string; badge: string; dot: string }
> = {
  severe: {
    label: '严重',
    badge: 'border-danger/30 bg-danger-soft text-danger',
    dot: 'bg-danger',
  },
  warning: {
    label: '警告',
    badge: 'border-warning/30 bg-warning-soft text-warning',
    dot: 'bg-warning',
  },
  info: {
    label: '提示',
    badge: 'border-accent/30 bg-accent-soft text-accent-ink',
    dot: 'bg-accent',
  },
};

interface QualityGateCardProps {
  /** 是否展示结果区（跑过一次或已有落库记录） */
  showResult: boolean;
  report: QualityGateReport | null;
  lastRunAt: string | null | undefined;
  counts: Record<QualitySeverity, number>;
  findings: GateFindingView[];
  openIssues: number;
  loading: boolean;
  errorMessage: string | null;
  running: boolean;
  onRun: () => void;
}

/**
 * 基期自检卡片：拿这份成果做变化分析之前先自检一遍。
 * 只提示、不阻断流程，也不改动任何图斑数据——这是 A-2 与 A-1 的分工。
 */
export function QualityGateCard({
  showResult,
  report,
  lastRunAt,
  counts,
  findings,
  openIssues,
  loading,
  errorMessage,
  running,
  onRun,
}: QualityGateCardProps) {
  return (
    <section className="bg-surface border border-line rounded overflow-hidden">
      <div className="px-4 py-3 border-b border-line bg-subtle flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-accent-ink" />
          <h2 className="text-[14px] font-semibold text-ink">基期自检</h2>
          {showResult && !report && (
            <span className="text-[11px] font-mono-tabular text-ink-3">
              · 上次运行 {formatDateTime(lastRunAt)}
            </span>
          )}
        </div>
        <button
          type="button"
          disabled={running}
          onClick={onRun}
          className="inline-flex items-center gap-1.5 h-8 px-3.5 text-xs font-medium text-on-accent bg-accent hover:bg-accent-hover disabled:opacity-50 disabled:cursor-not-allowed rounded transition-colors cursor-pointer"
        >
          {running ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Play className="w-3.5 h-3.5" />
          )}
          <span>{running ? '自检中…' : '运行自检'}</span>
        </button>
      </div>

      <div className="px-4 py-3 space-y-3">
        <p className="text-[11.5px] leading-relaxed text-ink-3">
          检查这份成果能不能作为变化分析的基期。只提示，不改动任何图斑数据。
        </p>

        {loading && !showResult && (
          <div className="flex items-center gap-1.5 text-[11px] text-ink-3">
            <Loader2 className="w-3 h-3 animate-spin" />
            <span>正在读取上次自检记录…</span>
          </div>
        )}

        {errorMessage && !showResult && (
          <p className="text-[11px] text-danger">读取上次自检结果失败：{errorMessage}</p>
        )}

        {!showResult && !loading && !errorMessage && (
          <div className="rounded border border-dashed border-line-strong bg-subtle/60 px-3 py-2.5 text-[11.5px] leading-relaxed text-ink-3">
            还没有跑过这份成果的自检。点右上角「运行自检」，确认它能作为变化分析的基期。
          </div>
        )}

        {showResult && (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              {(Object.keys(QUALITY_SEVERITY_META) as QualitySeverity[]).map((severity) => {
                const meta = QUALITY_SEVERITY_META[severity];
                return (
                  <span
                    key={severity}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${meta.badge}`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${meta.dot}`} />
                    <span>{meta.label}</span>
                    <span className="font-mono-tabular font-semibold">{counts[severity]}</span>
                  </span>
                );
              })}
            </div>

            <div className="text-[11px] font-mono-tabular text-ink-3">
              {report ? (
                <span>
                  覆盖率 {Math.round((report.summary.coverage_ratio ?? 0) * 100)}% · 加权置信度{' '}
                  {(report.summary.weighted_confidence ?? 0).toFixed(2)}
                </span>
              ) : (
                <span>
                  上次运行 {formatDateTime(lastRunAt)} · 当前有 {openIssues} 条待处理的自检发现
                </span>
              )}
            </div>

            {findings.length > 0 ? (
              <ul className="space-y-1.5">
                {findings.map((finding) => {
                  const meta = QUALITY_SEVERITY_META[finding.severity];
                  return (
                    <li
                      key={finding.key}
                      className="flex items-start gap-2 rounded border border-line bg-surface px-3 py-2 text-left"
                    >
                      <span
                        className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-px text-[10.5px] font-medium ${meta.badge}`}
                      >
                        {finding.severity !== 'info' && <TriangleAlert className="w-3 h-3" />}
                        <span>{meta.label}</span>
                      </span>
                      <p className="min-w-0 flex-1 whitespace-normal break-words text-[11.5px] leading-relaxed text-ink-2">
                        {finding.description}
                      </p>
                      {finding.ruleCode && (
                        <span className="shrink-0 font-mono-tabular text-[10px] text-ink-3">
                          {finding.ruleCode}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="flex items-center gap-1.5 rounded border border-success/30 bg-success-soft px-3 py-2 text-[11.5px] font-medium text-success">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>{report ? '四条规则均通过' : '当前没有待处理的自检发现'}</span>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

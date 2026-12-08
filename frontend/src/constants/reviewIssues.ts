import type { ReviewIssue } from '../types/api';

/** 问题分类的中文名（与后端 review_issues.category 的 CHECK 约束一致）。 */
export const ISSUE_CATEGORY_LABELS: Record<string, string> = {
  wrong_class: '类别有误',
  boundary: '边界问题',
  missing: '漏画',
  extra: '多画',
  other: '其他',
};

/** 人工问题的状态徽章（自检条目复用同一套状态语义）。 */
export const ISSUE_STATUS_META: Record<ReviewIssue['status'], { label: string; cls: string }> = {
  open: { label: '待整改', cls: 'bg-danger-soft text-danger border-danger/30' },
  fixed: { label: '待复核', cls: 'bg-warning-soft text-warning border-warning/30' },
  resolved: { label: '已解决', cls: 'bg-success-soft text-success border-success/30' },
  cancelled: { label: '已取消', cls: 'bg-inset text-ink-3 border-line' },
};

/** 基期自检条目的严重级别（与后端 QualityFinding.severity 对齐）。 */
export const ISSUE_SEVERITY_META: Record<
  'info' | 'warning' | 'severe',
  { label: string; cls: string }
> = {
  info: { label: '提示', cls: 'bg-accent-soft text-accent-ink border-accent/30' },
  warning: { label: '警告', cls: 'bg-warning-soft text-warning border-warning/30' },
  severe: { label: '严重', cls: 'bg-danger-soft text-danger border-danger/30' },
};

/** 自检条目的置信度：无锚定图斑（如占比类规则）时后端返回 null。 */
export function issueConfidenceText(confidence: number | null | undefined): string {
  return confidence === null || confidence === undefined
    ? '人工图斑'
    : `置信度 ${(confidence * 100).toFixed(0)}%`;
}

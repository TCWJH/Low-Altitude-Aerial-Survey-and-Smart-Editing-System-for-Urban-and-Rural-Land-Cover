import type { ReactNode } from 'react';

type ToolbarProps = {
  left?: ReactNode;
  right?: ReactNode;
  className?: string;
};

/**
 * 列表页工具条。一行内放「搜索/筛选」与「排序/视图/次要动作」，统一 h-8 控件高度与 10px 间距。
 *
 * 约定：
 * - 左侧是"改变结果集"的控件（搜索、筛选、范围开关）；
 * - 右侧是"改变呈现"的控件（排序、视图切换）与低频动作；
 * - 不要在这一行放主行动按钮（新建/提交），那是 PageHeader.actions 的位置。
 */
export function Toolbar({ left, right, className = '' }: ToolbarProps) {
  return (
    <div className={`mt-3 flex flex-wrap items-center justify-between gap-2.5 ${className}`}>
      <div className="flex min-w-[240px] flex-1 flex-wrap items-center gap-2.5">{left}</div>
      {right ? <div className="flex shrink-0 items-center gap-2">{right}</div> : null}
    </div>
  );
}

/** 工具条内的输入框，统一高度/边框/聚焦态。 */
export function SearchInput({
  value,
  onChange,
  placeholder,
  'aria-label': ariaLabel,
  className = '',
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  'aria-label'?: string;
  className?: string;
}) {
  return (
    <input
      type="search"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      aria-label={ariaLabel ?? placeholder}
      className={`h-8 w-full rounded border border-line-strong bg-surface px-2.5 text-xs leading-normal text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none ${className}`}
    />
  );
}

/** 工具条内的下拉框，统一高度/边框/聚焦态。 */
export function ToolbarSelect({
  value,
  onChange,
  options,
  ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
  ariaLabel: string;
}) {
  return (
    <select
      aria-label={ariaLabel}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="h-8 cursor-pointer rounded border border-line-strong bg-surface px-2.5 text-xs leading-normal text-ink focus:border-accent focus:outline-none"
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

/** 工具条内的复选开关（「只看我的」「分配给我」这类）。 */
export function ToolbarToggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
}) {
  return (
    <label className="inline-flex h-8 cursor-pointer select-none items-center gap-1.5 whitespace-nowrap rounded border border-line-strong bg-surface px-2.5 text-xs text-ink-2">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="accent-[var(--gis-accent)]"
      />
      <span>{label}</span>
    </label>
  );
}

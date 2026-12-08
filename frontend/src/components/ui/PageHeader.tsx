import type { ReactNode } from 'react';

type PageHeaderProps = {
  /** 页面标题。列表页用名词短语（「调查任务」「回收站」），不要带动词。 */
  title: string;
  /** 标题左侧图标（可选）。只用于帮助识别，不承担语义。 */
  icon?: ReactNode;
  /** 标题右侧计数/单位（可选），等宽数字，避免与标题字号抢层级。 */
  count?: ReactNode;
  /** 一句话说明这页能做什么。有就用，没有就别硬凑。 */
  description?: ReactNode;
  /** 右侧动作区。主按钮一屏最多一个，其余用 secondary/ghost。 */
  actions?: ReactNode;
  className?: string;
};

/**
 * 页面页头。所有一级页面共用同一套间距与字阶：
 * 标题 18px/600 → 可选计数（12px，等宽）→ 可选描述（13px，ink-3）→ 右侧动作（h-8）。
 *
 * 为什么要有它：之前每个页面各自写 h1/h2/描述行，字号从 15 到 20px、描述从 12 到 14px、
 * 动作按钮从 py-1 到 py-2 都有，单独看都还行，串起来看就是"拼的"。
 */
export function PageHeader({ title, icon, count, description, actions, className = '' }: PageHeaderProps) {
  return (
    <header className={`flex flex-wrap items-start justify-between gap-3 ${className}`}>
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          {icon ? <span className="text-ink-3">{icon}</span> : null}
          <h1 className="truncate text-[18px] font-semibold leading-7 tracking-tight text-ink">{title}</h1>
          {count != null ? (
            <span className="font-mono-tabular text-xs text-ink-3 whitespace-nowrap">{count}</span>
          ) : null}
        </div>
        {description ? (
          <p className="mt-1 max-w-3xl text-[13px] leading-5 text-ink-3">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </header>
  );
}

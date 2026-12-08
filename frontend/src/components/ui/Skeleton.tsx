export interface SkeletonProps {
  className?: string;
}

/** 单条占位块。尺寸颜色跟随主题 token，避免亮/暗主题下出现刺眼的纯灰条。 */
export function Skeleton({ className = '' }: SkeletonProps) {
  return (
    <div
      aria-hidden
      className={`animate-pulse rounded-[var(--gis-radius-sm)] bg-[var(--gis-border)]/70 ${className}`}
    />
  );
}

export interface TableSkeletonProps {
  rows?: number;
  columns?: number;
}

/** 表格加载骨架：列宽按 2.5rem 起递增，视觉上像真实数据行而没有跳动。 */
export function TableSkeleton({ rows = 6, columns = 5 }: TableSkeletonProps) {
  return (
    <div className="space-y-2" role="status" aria-label="正在加载">
      <div className="flex gap-3">
        {Array.from({ length: columns }).map((_, index) => (
          <Skeleton key={index} className="h-6 flex-1" />
        ))}
      </div>
      {Array.from({ length: rows }).map((_, row) => (
        <div key={row} className="flex gap-3">
          {Array.from({ length: columns }).map((_, column) => (
            <Skeleton key={column} className="h-9 flex-1" />
          ))}
        </div>
      ))}
      <span className="sr-only">正在加载数据…</span>
    </div>
  );
}

/** 卡片/面板骨架。 */
export function CardSkeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div className="space-y-2" role="status" aria-label="正在加载">
      <Skeleton className="h-4 w-1/3" />
      {Array.from({ length: lines }).map((_, index) => (
        <Skeleton key={index} className="h-3 w-full" />
      ))}
      <span className="sr-only">正在加载数据…</span>
    </div>
  );
}

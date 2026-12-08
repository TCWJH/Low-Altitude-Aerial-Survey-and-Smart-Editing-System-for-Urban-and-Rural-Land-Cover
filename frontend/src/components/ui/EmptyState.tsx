import type { ReactNode } from 'react';

export interface EmptyStateProps {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
}

/** 列表/面板的空态：说明「为什么空」以及「下一步做什么」，避免只留一片白。 */
export function EmptyState({ icon, title, description, action, compact = false }: EmptyStateProps) {
  return (
    <div
      className={[
        'flex flex-col items-center justify-center rounded-[var(--gis-radius-md)] border border-dashed border-[var(--gis-border)] bg-[var(--gis-surface-subtle)] text-center',
        compact ? 'gap-1.5 px-4 py-6' : 'gap-2 px-6 py-12',
      ].join(' ')}
    >
      {icon && <div className="text-[var(--gis-ink-muted)]" aria-hidden>{icon}</div>}
      <div className="text-sm font-medium text-[var(--gis-ink)]">{title}</div>
      {description && (
        <p className="max-w-md text-xs leading-relaxed text-[var(--gis-ink-secondary)]">{description}</p>
      )}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

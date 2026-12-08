import type { ReactNode } from 'react';
import { AlertCircle, Inbox, Loader2 } from 'lucide-react';
import { Button } from './Button';
import { EmptyState } from './EmptyState';
import { TableSkeleton } from './Skeleton';

/** 表壳/表头/单元格的统一类名。绕过 DataTable 手写表格时也请复用这些常量。 */
export const tableShellClass = 'overflow-hidden rounded-xl border border-line bg-surface';
export const tableClass = 'w-full border-collapse text-left text-[13px]';
export const theadClass = 'bg-subtle text-[11px] uppercase tracking-wide text-ink-3';
export const thClass = 'px-3.5 py-2 font-medium';
export const tdClass = 'px-3.5 py-2.5 align-middle';
export const trClass = 'border-t border-line transition-colors hover:bg-subtle/60';

export type DataTableColumn<T> = {
  key: string;
  header: ReactNode;
  render: (row: T, index: number) => ReactNode;
  align?: 'left' | 'right' | 'center';
  width?: string;
  className?: string;
};

type DataTableProps<T> = {
  columns: Array<DataTableColumn<T>>;
  rows: T[];
  rowKey: (row: T, index: number) => string;
  loading?: boolean;
  /** 非空时渲染错误态，优先于 loading/empty。 */
  error?: string | null;
  onRetry?: () => void;
  empty?: ReactNode;
  /** 表尾整宽一行（分页/汇总），不参与列布局。 */
  footer?: ReactNode;
  dense?: boolean;
};

const alignClass = { left: 'text-left', right: 'text-right', center: 'text-center' } as const;

/**
 * 数据表格。列表页的统一骨架：表壳圆角/描边、表头底色与字号、行分隔线、hover、加载骨架、空态、错误重试。
 *
 * 为什么要有它：之前 6 个列表页各写一遍 <table>，表头底色（有的 slate-50 有的透明）、行高
 * （py-2 / py-3）、字号（12/13/14px）、空态文案都不一致，是"每个页面像另一个系统"的主要来源。
 */
export function DataTable<T>({
  columns,
  rows,
  rowKey,
  loading = false,
  error = null,
  onRetry,
  empty,
  footer,
  dense = false,
}: DataTableProps<T>) {
  if (error) {
    return (
      <EmptyState
        icon={<AlertCircle className="h-6 w-6" />}
        title="数据加载失败"
        description={error}
        action={
          onRetry ? (
            <Button variant="secondary" size="sm" onClick={onRetry}>
              重新加载
            </Button>
          ) : undefined
        }
      />
    );
  }

  if (loading) {
    return (
      <div className={tableShellClass}>
        <TableSkeleton rows={6} columns={columns.length} />
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <>
        {empty ?? (
          <EmptyState
            icon={<Inbox className="h-6 w-6" />}
            title="暂无数据"
            description="调整筛选条件后再试，或先创建一条记录。"
          />
        )}
      </>
    );
  }

  return (
    <div className={tableShellClass}>
      <div className="overflow-x-auto">
        <table className={tableClass}>
          <thead className={theadClass}>
            <tr>
              {columns.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  style={column.width ? { width: column.width } : undefined}
                  className={`${thClass} ${alignClass[column.align ?? 'left']}`}
                >
                  {column.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={rowKey(row, index)} className={trClass}>
                {columns.map((column) => (
                  <td
                    key={column.key}
                    className={`${tdClass} ${dense ? 'py-2' : ''} ${alignClass[column.align ?? 'left']} ${
                      column.className ?? ''
                    }`}
                  >
                    {column.render(row, index)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {footer ? <div className="border-t border-line">{footer}</div> : null}
    </div>
  );
}

/** 表格内的加载占位，用于非 DataTable 的手写表格场景。 */
export function TableLoadingOverlay() {
  return (
    <div className="flex items-center justify-center gap-2 py-12 text-sm text-ink-3">
      <Loader2 className="h-4 w-4 animate-spin" />
      加载中…
    </div>
  );
}

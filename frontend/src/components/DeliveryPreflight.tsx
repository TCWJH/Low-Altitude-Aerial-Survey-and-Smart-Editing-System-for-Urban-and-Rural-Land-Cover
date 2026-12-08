import { AlertTriangle, CheckCircle2, CircleX } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { DeliveryPreflight as Preflight } from '../api/delivery';

const area = (value: number) =>
  value.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + ' m²';

export function DeliveryPreflight({ taskId, result }: { taskId: string; result: Preflight }) {
  const current = result.version === result.current_version;
  const quality = result.quality;
  const checks: Record<string, { message: string; link?: string; label?: string }> = {
    historical_version: { message: '历史版本按工作稿提供。' },
    review_required: { message: '当前版本等待审核通过。' },
    no_polygons: { message: '此版本没有可交付图斑。' },
    blocking_issues: { message: result.unresolved_blocking_issues + ' 条阻断审核问题待处理。' },
    open_advisory_issues: { message: result.unresolved_advisory_issues + ' 条普通审核问题待处理。' },
    pending_field_checks: {
      message: result.pending_field_checks + ' 个巡查点待核查' +
        (result.overdue_field_checks ? '，其中 ' + result.overdue_field_checks + ' 个已逾期。' : '。'),
      link: '/field-checks?task=' + taskId,
      label: '查看巡查清单',
    },
    scope_required: {
      message: '请先为任务保存调查范围。',
      link: '/tasks/' + taskId + '/quality',
      label: '打开调查范围',
    },
    coverage_gaps: { message: '调查范围内有未覆盖区域。' },
    overlap: { message: '调查范围内有重叠图斑。' },
    outside_scope: { message: '有图斑超出调查范围。' },
  };
  return <section aria-label="交付检查" className="space-y-3 rounded border border-slate-200 bg-slate-50/80 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold text-slate-900">交付检查 · v{result.version}</h3>
      <span className={'inline-flex items-center gap-1 text-xs font-semibold ' +
        (result.verification_ready ? 'text-emerald-700' : 'text-amber-800')}>
        {result.verification_ready ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
        {result.verification_ready ? '具备核验包下载条件' : current ? '有待处理事项' : '历史工作稿'}
      </span>
    </div>
    <dl className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
      <div><dt className="text-slate-600">图斑数</dt><dd className="text-sm font-medium">{result.polygon_count}</dd></div>
      <div><dt className="text-slate-600">调查范围</dt>
        <dd className="text-sm font-medium">{quality ? 'r' + result.scope_revision + ' · ' + area(quality.scope_m2) : '待保存'}</dd></div>
      <div><dt className="text-slate-600">阻断问题</dt>
        <dd className="text-sm font-medium">{result.unresolved_blocking_issues ?? '按当前版本核查'}</dd></div>
      <div><dt className="text-slate-600">待巡查点</dt>
        <dd className="text-sm font-medium">{result.pending_field_checks ?? '按当前版本核查'}</dd></div>
    </dl>
    {quality && <dl className="grid grid-cols-2 gap-2 border-t border-slate-200 pt-2 text-xs sm:grid-cols-4">
      <div><dt className="text-slate-600">范围覆盖率</dt><dd>{quality.coverage_percent.toFixed(2)}%</dd></div>
      <div><dt className="text-slate-600">未覆盖</dt><dd>{area(quality.gap_m2)}</dd></div>
      <div><dt className="text-slate-600">重叠</dt><dd>{area(quality.overlap_m2)}</dd></div>
      <div><dt className="text-slate-600">越界</dt><dd>{area(quality.outside_m2)}</dd></div>
    </dl>}
    {result.checks.length > 0 && <ul className="space-y-1 text-sm">
      {result.checks.map(({ code, severity }) => {
        const item = checks[code];
        return <li key={code} className="flex items-start gap-1.5">
          {severity === 'blocker' ? <CircleX size={15} className="mt-0.5 shrink-0 text-red-700" />
            : <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-700" />}
          <span>{item?.message ?? code}{item?.link && <>{' '}
            <Link to={item.link} className="font-medium text-[#1B4965] underline">{item.label}</Link>
          </>}</span>
        </li>;
      })}
    </ul>}
    {result.checks.some(({ code }) => ['coverage_gaps', 'overlap', 'outside_scope'].includes(code)) && <p className="text-xs text-slate-600">
      面积提示请结合任务验收要求复核。{' '}
      <Link to={'/tasks/' + taskId + '/quality'} className="font-medium text-[#1B4965] underline">查看质检图层</Link>
    </p>}
  </section>;
}

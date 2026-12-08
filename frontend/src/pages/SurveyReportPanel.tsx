import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Download, FileText } from 'lucide-react';
import { statsApi } from '../api/endpoints';
import { surveyTools } from '../api/surveyTools';
import { LAND_COVER_MAP } from '../constants/landCover';
import { area, mainButton, panel, toolButton, VersionSelect } from '../components/SurveyControls';
import { renderReportMap } from '../utils/reportMap';
import type { Report, Task } from '../types/api';

export function SurveyReportPanel({ task }: { task: Task }) {
  const [version,setVersion] = useState(task.current_version);
  return <>
    <div className={panel}><VersionSelect label="报告使用的图斑版本" current={task.current_version} value={version} onChange={setVersion}/></div>
    <ReportEdition key={version} task={task} version={version}/>
  </>;
}

function ReportEdition({task,version}: {task: Task; version: number}) {
  const [withMap, setWithMap] = useState(true);
  const [report,setReport] = useState<Report | null>(null);
  const [preview,setPreview] = useState('');
  const stats = useQuery({queryKey:['stats',task.id,'report',version],queryFn:() => statsApi.get(task.id,{version})});
  const figure = useQuery({
    queryKey: ['report-map',task.id,version],
    queryFn: async () => {
      const snapshot = await surveyTools.snapshot(task.id,version);
      return { image:renderReportMap(snapshot.features,version), count:snapshot.features.length };
    },
    enabled:withMap,
  });
  const generate = useMutation({
    mutationFn: () => surveyTools.createReport(task.id,version,withMap ? figure.data?.image : undefined),
    onSuccess: setReport,
  });
  const progress = useQuery({
    queryKey:['report-status',task.id,report?.id],
    queryFn:() => surveyTools.reportStatus(task.id,report!.id),
    enabled:report?.status==='pending',
    refetchInterval:(q) => q.state.data?.status === 'pending' && !q.state.error ? 1500 : false,
  });
  const state = progress.data ?? report;
  const file = useQuery({queryKey:['report-file',task.id,state?.id],queryFn:() => surveyTools.reportFile(task.id,state!.id),enabled:state?.status==='ready',gcTime:0});
  useEffect(() => {
    if (!file.data) { setPreview(''); return; }
    const objectUrl = URL.createObjectURL(file.data);
    setPreview(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  },[file.data]);
  const error = generate.error ?? progress.error ?? file.error ?? (withMap ? figure.error : null);
  return <div className="grid items-start gap-4 lg:grid-cols-[340px_minmax(0,1fr)]">
    <section className={panel}><h2 className="font-semibold">报告内容</h2>
      <p className="text-sm text-slate-600">PDF 包含任务信息、影像清单及七类地表的图斑面积。可附上所选版本的分类图。</p>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={withMap} disabled={generate.isPending} onChange={(e) => {setWithMap(e.target.checked);setReport(null);}}/>附图斑分布图（有图斑时）</label>
      <button className={mainButton} disabled={generate.isPending || (withMap && !figure.data) || (state?.status === 'pending' && !progress.error)} onClick={() => {setReport(null);generate.mutate();}}>
        <FileText size={16}/>{generate.isPending ? '生成中…' : '生成 PDF 报告'}</button>
      {state?.status === 'pending' && <p role="status">后端正在生成报告…</p>}
      {state?.status === 'failed' && <p role="alert">生成失败。{state.error}</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error.message}</p>}
      {stats.data && <div className="border-t border-slate-200 pt-3 text-sm"><h3 className="mb-2 font-medium">v{version} 分类面积</h3><dl className="space-y-1">
        {stats.data.items.map((row) => <div key={row.class_id} className="flex justify-between gap-2"><dt className="inline-flex items-center gap-2"><span className="h-2 w-2 rounded-sm" style={{background:LAND_COVER_MAP[row.class_id].color}}/>{LAND_COVER_MAP[row.class_id].label}</dt><dd className="font-mono-tabular">{area(row.area_m2)}</dd></div>)}</dl></div>}
      {stats.error && <p role="alert">{stats.error.message}</p>}
    </section>
    <section className={panel}><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">PDF 预览</h2>
      {preview && state?.status === 'ready' && <a className={toolButton} href={preview} download={task.name + '-v' + version + '-调查报告.pdf'}><Download size={15}/>下载 PDF</a>}</div>
      {preview && state?.status === 'ready' ? <object type="application/pdf" data={preview} className="h-[640px] w-full" aria-label="调查报告 PDF">
        可点击“下载 PDF”在 WPS 或浏览器中打开。</object> :
        <div className="survey-report-sheet"><p className="text-xs text-slate-500">{file.isFetching ? '正在读取 PDF…' : '报告内容预览'}</p>
          <h3>{task.name}</h3><div className="text-sm text-slate-600">图斑 v{version} · {task.image_count} 景影像{stats.data ? ' · 分类面积合计 ' + area(stats.data.total_area_m2) : ''}</div>
          {withMap && (figure.data?.image ? <img src={figure.data.image} alt={'v' + version + ' 七类地表图斑分布及图例'}/> :
            <p className="mt-4 text-sm text-slate-600">{figure.isPending ? '正在绘制图斑分布图…' : figure.error ? '图斑示意图暂不可用。' : '此版本尚无图斑，PDF 将列出影像和面积表。'}</p>)}
        </div>}
    </section>
  </div>;
}

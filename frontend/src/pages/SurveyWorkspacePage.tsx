import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Archive, ArrowLeft, FileText, GitCompareArrows, ScanLine } from 'lucide-react';
import './surveyWorkspace.css';
import { tasksApi, USE_MOCK } from '../api/endpoints';
import { useAuthStore } from '../stores/authStore';
import { SurveyToolsNav } from '../components/SurveyToolsNav';
import { canViewTaskPolygons, TASK_STATUS_META } from '../constants/landCover';
import { SurveyQualityPanel } from './SurveyQualityPanel';
import { SurveyVersionPanel } from './SurveyVersionPanel';
import { SurveyReportPanel } from './SurveyReportPanel';
import { SurveyTransferPanel } from './SurveyTransferPanel';

type Tool = 'quality' | 'versions' | 'report' | 'delivery';
const titles = { quality: '调查范围与质检', versions: '版本对比与恢复', report: '调查报告', delivery: '图斑导入与成果交付' };

export function SurveyWorkspacePage({ tool }: { tool: Tool }) {
  const { id = '' } = useParams();
  const user = useAuthStore((s) => s.user);
  const query = useQuery({ queryKey: ['task', id, user?.id], queryFn: () => tasksApi.get(id), enabled: !!id && !!user });
  if (!query.data) return <p className="p-6" role="status">{query.error?.message ?? '正在读取任务…'}</p>;
  const task = query.data;
  const Icon = {quality:ScanLine,versions:GitCompareArrows,report:FileText,delivery:Archive}[tool];
  const back = user?.role === 'reviewer' ? '/reviews/' + id
    : user?.role === 'admin' && task.status === 'done' ? '/archive/' + id : '/tasks/' + id;
  return <main className="survey-workspace mx-auto w-full max-w-[1500px] space-y-4 p-4 md:p-6">
    <header className="survey-header">
      <div className="survey-breadcrumb"><Link to={back}><ArrowLeft size={14}/>返回任务</Link><span aria-hidden="true">/</span><span>{task.name}</span></div>
      <div className="survey-heading"><div className="flex min-w-0 items-center gap-3"><span className="survey-tool-icon"><Icon size={22} strokeWidth={1.7}/></span>
        <h1>{titles[tool]}</h1></div><div className="survey-meta"><span>{TASK_STATUS_META[task.status].label}</span><span>v{task.current_version}</span><span>{task.image_count} 景影像</span></div></div>
      <SurveyToolsNav task={task}/>
    </header>
    {USE_MOCK ? <p className="rounded border bg-surface p-4">此工具需要连接项目后端。请使用本地联调版打开此任务。</p>
      : tool === 'quality' ? <SurveyQualityPanel key={id} task={task}/>
      : !canViewTaskPolygons(task) || task.current_version < 1 ? <p>完成影像分析或开始人工绘图后，可以查看此任务的成果版本。</p>
      : tool === 'versions' ? <SurveyVersionPanel key={id} task={task}/>
      : tool === 'delivery' ? <SurveyTransferPanel key={id} task={task}/>
      : <SurveyReportPanel key={id} task={task}/>}
  </main>;
}

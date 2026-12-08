import { NavLink } from 'react-router-dom';
import { Archive, FileText, GitCompareArrows, ScanLine } from 'lucide-react';
import { useUiStore } from '../stores/uiStore';
import { canViewTaskPolygons } from '../constants/landCover';
import type { Task } from '../types/api';

export function SurveyToolsNav({ task }: { task: Task }) {
  const en = useUiStore((s) => s.lang === 'en');
  const items = [
    { path: 'quality', label: en ? 'Survey area & checks' : '调查范围与质检', icon: ScanLine },
    { path: 'versions', label: en ? 'Compare versions' : '版本对比', icon: GitCompareArrows },
    { path: 'report', label: en ? 'Survey report' : '调查报告', icon: FileText },
    { path: 'delivery', label: en ? 'Import & delivery' : '导入与交付', icon: Archive },
  ];
  return <nav aria-label={en ? 'Survey tools' : '调查工具'} className="flex flex-wrap gap-2">
    {items.filter((item) => item.path === 'quality' ? task.image_count > 0 : canViewTaskPolygons(task)).map(({ path, label, icon: Icon }) =>
      <NavLink key={path} to={'/tasks/' + task.id + '/' + path} className={({ isActive }) =>
        'inline-flex h-8 items-center gap-1.5 rounded border px-2.5 text-xs font-medium ' +
        (isActive ? 'border-[#1B4965] bg-[#1B4965] text-white' : 'border-slate-200 bg-white text-slate-700 hover:border-slate-400')}>
        <Icon size={15} />{label}
      </NavLink>)}
  </nav>;
}

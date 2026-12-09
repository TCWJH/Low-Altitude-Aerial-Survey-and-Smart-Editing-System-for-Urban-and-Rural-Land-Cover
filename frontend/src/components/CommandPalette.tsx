import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  BarChart3,
  Boxes,
  ClipboardCheck,
  FileOutput,
  History,
  LayoutGrid,
  ListChecks,
  Map as MapIcon,
  Radar,
  Search,
  Settings,
  ShieldCheck,
  Trash2,
  Truck,
  ArrowRight,
} from 'lucide-react';
import { tasksApi } from '../api/endpoints';
import { useAuthStore } from '../stores/authStore';
import { Modal } from './ui/Modal';

interface PaletteItem {
  id: string;
  label: string;
  hint?: string;
  group: '任务' | '页面';
  icon: React.ReactNode;
  run: () => void;
}

const PAGES: Array<{
  to: string;
  label: string;
  hint: string;
  roles: Array<'admin' | 'surveyor' | 'reviewer'>;
  icon: React.ReactNode;
}> = [
  { to: '/tasks', label: '任务列表', hint: '新建 / 筛选 / 进入流水线', roles: ['surveyor', 'admin'], icon: <ListChecks className="h-4 w-4" /> },
  { to: '/board', label: '任务看板', hint: '按状态拖拽推进', roles: ['surveyor', 'admin', 'reviewer'], icon: <LayoutGrid className="h-4 w-4" /> },
  { to: '/maps', label: '地图编辑入口', hint: '选择任务开始编辑', roles: ['surveyor', 'admin'], icon: <MapIcon className="h-4 w-4" /> },
  { to: '/reviews', label: '审核队列', hint: '待审任务与问题清单', roles: ['reviewer', 'admin'], icon: <ClipboardCheck className="h-4 w-4" /> },
  { to: '/changes', label: '变化监测', hint: '双期对比与卷帘', roles: ['surveyor', 'admin', 'reviewer'], icon: <Radar className="h-4 w-4" /> },
  { to: '/stats', label: '面积统计', hint: '分类占比与跨任务对比', roles: ['surveyor', 'admin', 'reviewer'], icon: <BarChart3 className="h-4 w-4" /> },
  { to: '/buildings', label: '建筑提取', hint: '单类专题提取', roles: ['surveyor', 'admin'], icon: <Boxes className="h-4 w-4" /> },
  { to: '/field-checks', label: '外业核查', hint: '核查点与回填', roles: ['surveyor', 'admin'], icon: <Truck className="h-4 w-4" /> },
  { to: '/deliveries', label: '交付中心', hint: '导出与交付包', roles: ['surveyor', 'admin', 'reviewer'], icon: <FileOutput className="h-4 w-4" /> },
  { to: '/operations', label: '作业总览', hint: '全流程运行状态', roles: ['admin'], icon: <ShieldCheck className="h-4 w-4" /> },
  { to: '/archive', label: '成果归档', hint: '已完成任务与报告', roles: ['admin'], icon: <History className="h-4 w-4" /> },
  { to: '/trash', label: '回收站', hint: '30 天内可恢复', roles: ['admin'], icon: <Trash2 className="h-4 w-4" /> },
  { to: '/audit', label: '审计日志', hint: '谁在什么时候改了什么', roles: ['admin'], icon: <ShieldCheck className="h-4 w-4" /> },
  { to: '/settings', label: '系统设置', hint: '账号与参数', roles: ['admin'], icon: <Settings className="h-4 w-4" /> },
];

/**
 * Ctrl/⌘ + K 命令面板：搜索任务（名称/ID）并直达详情，或跳转常用页面。
 * 任务数据只在面板打开时拉一次（200 条上限），输入在本地过滤，避免每个按键都打后端。
 */
export function CommandPalette() {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        // 自己开着时先关掉：面板本身也是 aria-modal，不能用一个"有弹窗就别开"的守卫把自己挡死。
        if (open) {
          event.preventDefault();
          setOpen(false);
          return;
        }
        // 其它弹窗里按 Ctrl+K 不打开命令面板：两个浮层叠在一起时焦点陷阱会互相抢焦点。
        if (document.querySelector('[aria-modal="true"]')) return;
        event.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
    }
  }, [open]);

  const tasksQuery = useQuery({
    queryKey: ['command-palette', 'tasks'],
    queryFn: () => tasksApi.list({ page: 1, page_size: 200, sort: 'created_at_desc' }),
    enabled: open,
    staleTime: 30_000,
  });

  const items = useMemo<PaletteItem[]>(() => {
    if (!user) return [];
    const role = user.role;
    const keyword = query.trim().toLowerCase();

    const pages: PaletteItem[] = PAGES.filter((page) => page.roles.includes(role))
      .map((page) => ({
        id: `page:${page.to}`,
        label: page.label,
        hint: page.hint,
        group: '页面' as const,
        icon: page.icon,
        run: () => navigate(page.to),
      }))
      .filter((item) => !keyword || item.label.toLowerCase().includes(keyword) || (item.hint ?? '').toLowerCase().includes(keyword));

    const tasks: PaletteItem[] = (tasksQuery.data?.items ?? [])
      .filter((task) => {
        if (!keyword) return true;
        return task.name.toLowerCase().includes(keyword) || task.id.toLowerCase().includes(keyword);
      })
      .slice(0, 8)
      .map((task) => ({
        id: `task:${task.id}`,
        label: task.name,
        hint: `${task.status} · v${task.current_version} · ${task.id.slice(0, 8)}`,
        group: '任务' as const,
        icon: <MapIcon className="h-4 w-4" />,
        run: () => navigate(`/tasks/${task.id}`),
      }));

    return [...tasks, ...pages];
  }, [navigate, query, tasksQuery.data, user]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const runItem = (item: PaletteItem | undefined) => {
    if (!item) return;
    setOpen(false);
    item.run();
  };

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((prev) => Math.min(items.length - 1, prev + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((prev) => Math.max(0, prev - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      runItem(items[activeIndex]);
    }
  };

  const grouped = [
    { name: '任务' as const },
    { name: '页面' as const },
  ];

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="hidden h-8 items-center gap-2 rounded-[var(--gis-radius-md)] border border-[var(--gis-border)] bg-[var(--gis-surface)] px-2.5 text-[11px] text-[var(--gis-ink-muted)] hover:bg-[var(--gis-surface-subtle)] md:inline-flex cursor-pointer"
        aria-label="打开命令面板（Ctrl+K）"
        title="命令面板 · Ctrl/⌘ K"
      >
        <Search className="h-3.5 w-3.5" />
        <span>搜索</span>
        <kbd className="rounded border border-[var(--gis-border)] px-1 font-mono text-[10px]">Ctrl K</kbd>
      </button>

      <Modal open={open} onClose={() => setOpen(false)} title="搜索与跳转" description="输入任务名称、ID 或页面名称，↑↓ 选择，Enter 打开。" size="md">
        <input
          data-autofocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onInputKeyDown}
          placeholder="例如：瓶窑镇 / board / 审计"
          className="h-10 w-full rounded-[var(--gis-radius-md)] border border-[var(--gis-border-strong)] bg-[var(--gis-surface)] px-3 text-sm text-[var(--gis-ink)] focus:border-[var(--gis-accent)] focus:outline-none"
        />

        <div ref={listRef} className="mt-3 max-h-[320px] overflow-auto">
          {items.length === 0 && (
            <div className="px-2 py-6 text-center text-xs text-[var(--gis-ink-muted)]">没有匹配的任务或页面</div>
          )}
          {grouped.map(({ name }) => {
            const groupItems = items.filter((item) => item.group === name);
            if (groupItems.length === 0) return null;
            return (
              <div key={name} className="mb-2">
                <div className="px-2 py-1 text-[11px] font-medium uppercase tracking-wide text-[var(--gis-ink-muted)]">{name}</div>
                {groupItems.map((item) => {
                  const index = items.indexOf(item);
                  const active = index === activeIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => runItem(item)}
                      className={`flex w-full items-center gap-2.5 rounded-[var(--gis-radius-md)] px-2 py-2 text-left cursor-pointer ${
                        active ? 'bg-[var(--gis-accent)]/10 text-[var(--gis-ink)]' : 'text-[var(--gis-ink-secondary)] hover:bg-[var(--gis-surface-subtle)]'
                      }`}
                    >
                      <span className={active ? 'text-[var(--gis-accent)]' : 'text-[var(--gis-ink-muted)]'}>{item.icon}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-medium text-[var(--gis-ink)]">{item.label}</span>
                        {item.hint && <span className="block truncate text-[11px] text-[var(--gis-ink-muted)]">{item.hint}</span>}
                      </span>
                      {active && <ArrowRight className="h-3.5 w-3.5 text-[var(--gis-ink-muted)]" />}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      </Modal>
    </>
  );
}

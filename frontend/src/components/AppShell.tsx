import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ChevronDown, LogOut } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { tasksApi } from '../api/endpoints';
import { canViewTaskPolygons } from '../constants/landCover';
import { useI18n } from '../i18n/translations';
import { useAuthStore } from '../stores/authStore';
import { useUiStore } from '../stores/uiStore';
import type { Role } from '../types/api';
import { BrandLogo } from './BrandLogo';
import { NotificationBell } from './NotificationBell';
import { ThemeLangControls } from './ThemeLangControls';
import { CommandPalette } from './CommandPalette';
import { ErrorBoundary } from './ErrorBoundary';

interface AppShellProps {
  children: ReactNode;
}

interface NavItem {
  label: string;
  to: string;
  active: boolean;
}

export function useTaskMapNavigation(role: Role | undefined) {
  const { id: taskId } = useParams<'id'>();
  const homePath = role === 'admin' ? '/archive' : role === 'reviewer' ? '/reviews' : '/tasks';
  const task = useQuery({
    queryKey: ['task', taskId],
    queryFn: () => tasksApi.get(taskId!),
    enabled: Boolean(taskId && role),
  });

  if (!task.isSuccess || !canViewTaskPolygons(task.data)) return { homePath, mapPath: null };
  if (role === 'admin' && task.data.status !== 'done') return { homePath, mapPath: null };

  const taskPath = `${homePath}/${encodeURIComponent(task.data.id)}`;
  return { homePath, mapPath: role === 'surveyor' ? `${taskPath}/edit` : taskPath };
}

export function AppShell({ children }: AppShellProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const theme = useUiStore((s) => s.theme);
  const english = useUiStore((s) => s.lang === 'en');
  const { t, roleLabel } = useI18n();

  const { homePath, mapPath } = useTaskMapNavigation(user?.role);
  const isStatsActive = location.pathname === '/stats' || location.pathname.endsWith('/stats');

  const roleNav: NavItem[] =
    user?.role === 'reviewer'
      ? [
          { label: t('nav_reviews'), to: '/reviews', active: location.pathname === '/reviews' },
          {
            label: t('nav_map_review'),
            to: mapPath ?? '/maps',
            active: location.pathname === '/maps' || location.pathname.startsWith('/reviews/'),
          },
          { label: t('nav_stats'), to: '/stats', active: isStatsActive },
        ]
      : user?.role === 'admin'
        ? [
            { label: t('nav_archive'), to: '/archive', active: location.pathname.startsWith('/archive') },
            { label: t('nav_deliverable_stats'), to: '/stats', active: isStatsActive },
            { label: t('nav_settings'), to: '/settings', active: location.pathname === '/settings' },
          ]
        : [
            { label: t('nav_tasks'), to: '/tasks', active: location.pathname === '/tasks' },
            {
              label: t('nav_map_edit'),
              to: mapPath ?? '/maps',
              active: location.pathname === '/maps' || location.pathname.endsWith('/edit'),
            },
            { label: t('nav_stats'), to: '/stats', active: isStatsActive },
          ];

  // 主导航只放"每天用"的 3+2 项；其余收进「更多」，避免 11 个平级项把标题栏挤成滚动条。
  const primaryNav: NavItem[] = [
    ...roleNav,
    { label: english ? 'Change detection' : '变化监测', to: '/changes', active: location.pathname === '/changes' },
    { label: english ? 'Deliveries' : '成果交付', to: '/deliveries', active: location.pathname === '/deliveries' },
  ];

  const moreNav: NavItem[] = [
    { label: english ? 'Work overview' : '作业总览', to: '/operations', active: location.pathname === '/operations' },
    { label: english ? 'Task board' : '任务看板', to: '/board', active: location.pathname === '/board' },
    { label: english ? 'Building extraction' : '建筑提取', to: '/buildings', active: location.pathname === '/buildings' },
    {
      label: english ? 'Field checks' : '外业巡查',
      to: '/field-checks',
      active: ['/field-checks', '/field-dispatch'].includes(location.pathname),
    },
    { label: english ? 'Recycle bin' : '回收站', to: '/trash', active: location.pathname === '/trash' },
  ];
  if (user?.role === 'admin') {
    moreNav.push({
      label: english ? 'Audit log' : '审计日志',
      to: '/audit',
      active: location.pathname === '/audit',
    });
  }

  const moreActive = moreNav.some((item) => item.active);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!moreOpen) return;
    const onDocClick = (event: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(event.target as Node)) setMoreOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMoreOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [moreOpen]);

  // 路由变化后收起下拉，否则跳转完菜单还挂在页面上。
  useEffect(() => {
    setMoreOpen(false);
  }, [location.pathname]);

  const handleLogout = () => {
    logout();
    queryClient.clear();
    navigate('/login', { replace: true });
  };

  const linkClass = (active: boolean) =>
    `inline-flex h-full items-center whitespace-nowrap border-b-2 text-[13px] font-medium transition-colors ${
      active
        ? 'border-[var(--gis-accent)] text-[var(--gis-ink)]'
        : 'border-transparent text-[var(--gis-ink-secondary)] hover:text-[var(--gis-ink)]'
    }`;

  const allNav = [...primaryNav, ...moreNav];

  return (
    <div className="flex min-h-screen flex-col bg-[var(--gis-canvas)]">
      {/* Compact 48px Architectural Top Bar */}
      <header className="sticky top-0 z-40 h-12 border-b border-[var(--gis-border)] bg-[var(--gis-surface)]">
        <div className="mx-auto flex h-full max-w-[1680px] items-center justify-between gap-6 px-5 lg:px-8">
          {/* Zone 1: Brand Mark + LAI-LCS */}
          <Link to={homePath} className="inline-flex shrink-0 items-center">
            <BrandLogo size="sm" tone={theme === 'dark' ? 'dark' : 'light'} />
          </Link>

          {/* Zone 2: primary text navigation + overflow menu */}
          <nav
            aria-label={english ? 'Main navigation' : '主导航'}
            className="hidden h-full min-w-0 items-center gap-5 overflow-visible lg:flex 2xl:gap-6"
          >
            {primaryNav.map((item) => (
              <Link key={item.label} to={item.to} aria-current={item.active ? 'page' : undefined} className={linkClass(item.active)}>
                {item.label}
              </Link>
            ))}

            <div className="relative h-full" ref={moreRef}>
              <button
                type="button"
                onClick={() => setMoreOpen((prev) => !prev)}
                aria-haspopup="menu"
                aria-expanded={moreOpen}
                className={`${linkClass(moreActive)} cursor-pointer gap-1`}
              >
                {english ? 'More' : '更多'}
                <ChevronDown className={`h-3.5 w-3.5 transition-transform ${moreOpen ? 'rotate-180' : ''}`} />
              </button>
              {moreOpen && (
                <div
                  role="menu"
                  className="absolute left-0 top-[calc(100%-2px)] z-50 w-44 overflow-hidden rounded-[var(--gis-radius-md)] border border-[var(--gis-border)] bg-[var(--gis-surface)] py-1 shadow-[var(--gis-shadow-md)]"
                >
                  {moreNav.map((item) => (
                    <Link
                      key={item.label}
                      to={item.to}
                      role="menuitem"
                      aria-current={item.active ? 'page' : undefined}
                      className={`block px-3 py-1.5 text-[13px] transition-colors ${
                        item.active
                          ? 'bg-[var(--gis-accent)]/8 font-medium text-[var(--gis-ink)]'
                          : 'text-[var(--gis-ink-secondary)] hover:bg-[var(--gis-surface-subtle)] hover:text-[var(--gis-ink)]'
                      }`}
                    >
                      {item.label}
                    </Link>
                  ))}
                </div>
              )}
            </div>
          </nav>

          {/* Zone 3: command palette + theme/lang + quiet identity + sign out */}
          <div className="flex shrink-0 items-center gap-3.5 text-xs">
            <CommandPalette />
            <NotificationBell />
            <ThemeLangControls compact />
            {user && (
              <span className="hidden whitespace-nowrap text-[var(--gis-ink-secondary)] xl:inline">
                <span className="font-medium text-[var(--gis-ink)]">{user.display_name ?? user.username}</span>
                <span className="mx-1.5 text-[var(--gis-border-strong)]" aria-hidden="true">
                  /
                </span>
                <span>{roleLabel(user.role)}</span>
              </span>
            )}
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap text-[var(--gis-ink-secondary)] transition-colors hover:text-[var(--gis-ink)]"
              title={t('logout_title')}
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>{t('logout')}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Narrow-screen secondary nav */}
      <nav
        aria-label={english ? 'Main navigation' : '主导航'}
        className="flex items-center gap-5 overflow-x-auto border-b border-[var(--gis-border)] bg-[var(--gis-surface)] px-4 py-2 lg:hidden"
      >
        {allNav.map((item) => (
          <Link
            key={item.label}
            to={item.to}
            aria-current={item.active ? 'page' : undefined}
            className={`shrink-0 whitespace-nowrap text-xs font-medium ${
              item.active ? 'text-[var(--gis-accent)]' : 'text-[var(--gis-ink-secondary)]'
            }`}
          >
            {item.label}
          </Link>
        ))}
      </nav>

      <main className="flex-1">
        <ErrorBoundary>{children}</ErrorBoundary>
      </main>
    </div>
  );
}

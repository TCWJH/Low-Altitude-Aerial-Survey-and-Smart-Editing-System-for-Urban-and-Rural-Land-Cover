import type { ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { LogOut } from 'lucide-react';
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

interface AppShellProps {
  children: ReactNode;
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
  const isStatsActive =
    location.pathname === '/stats' || location.pathname.endsWith('/stats');

  const roleNav =
    user?.role === 'reviewer'
      ? [
          {
            label: t('nav_reviews'),
            to: '/reviews',
            active: location.pathname === '/reviews',
          },
          {
            label: t('nav_map_review'),
            to: mapPath ?? '/maps',
            active: location.pathname === '/maps' || location.pathname.startsWith('/reviews/'),
          },
          {
            label: t('nav_stats'),
            to: '/stats',
            active: isStatsActive,
          },
        ]
      : user?.role === 'admin'
        ? [
            {
              label: t('nav_archive'),
              to: '/archive',
              active: location.pathname.startsWith('/archive'),
            },
            {
              label: t('nav_deliverable_stats'),
              to: '/stats',
              active: isStatsActive,
            },
            {
              label: t('nav_settings'),
              to: '/settings',
              active: location.pathname === '/settings',
            },
          ]
        : [
            { label: t('nav_tasks'), to: '/tasks', active: location.pathname === '/tasks' },
            {
              label: t('nav_map_edit'),
              to: mapPath ?? '/maps',
              active: location.pathname === '/maps' || location.pathname.endsWith('/edit'),
            },
            {
              label: t('nav_stats'),
              to: '/stats',
              active: isStatsActive,
            },
          ];
  const navItems = [
    { label: english ? 'Work overview' : '作业总览', to: '/operations', active: location.pathname === '/operations' },
    ...roleNav,
    { label: english ? 'Task board' : '任务看板', to: '/board', active: location.pathname === '/board' },
    { label: english ? 'Change detection' : '变化监测', to: '/changes', active: location.pathname === '/changes' },
    { label: english ? 'Building extraction' : '建筑提取', to: '/buildings', active: location.pathname === '/buildings' },
    { label: english ? 'Field checks' : '外业巡查', to: '/field-checks', active: ['/field-checks', '/field-dispatch'].includes(location.pathname) },
    { label: english ? 'Deliveries' : '成果交付', to: '/deliveries', active: location.pathname === '/deliveries' },
    { label: english ? 'Recycle bin' : '回收站', to: '/trash', active: location.pathname === '/trash' },
  ];
  if (user?.role === 'admin') {
    navItems.push({
      label: english ? 'Audit log' : '审计日志',
      to: '/audit',
      active: location.pathname === '/audit',
    });
  }

  const handleLogout = () => {
    logout();
    queryClient.clear();
    navigate('/login', { replace: true });
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F7F8FA]">
      {/* Compact 48px Architectural Top Bar */}
      <header className="h-12 bg-white border-b border-[#E4E7EC] sticky top-0 z-40">
        <div className="max-w-[1680px] mx-auto h-full px-5 lg:px-8 flex items-center justify-between gap-6">
          {/* Zone 1: Brand Mark + LAI-LCS */}
          <Link to={homePath} className="inline-flex items-center shrink-0">
            <BrandLogo size="sm" tone={theme === 'dark' ? 'dark' : 'light'} />
          </Link>

          {/* Zone 2: Clean single-line text navigation */}
          <nav aria-label={english ? 'Main navigation' : '主导航'} className="hidden lg:flex min-w-0 items-center gap-3 2xl:gap-6 h-full overflow-x-auto">
            {navItems.map((item) => (
              <Link
                key={item.label}
                to={item.to}
                aria-current={item.active ? 'page' : undefined}
                className={`h-full inline-flex items-center text-[13px] font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors ${
                  item.active
                    ? 'border-[#1B4965] text-[#18181B]'
                    : 'border-transparent text-[#52525B] hover:text-[#18181B]'
                }`}
              >
                {item.label}
              </Link>
            ))}
          </nav>

          {/* Zone 3: Theme/Lang controls + quiet user identity + Sign out */}
          <div className="flex items-center gap-3.5 shrink-0 text-xs">
            <NotificationBell />
            <ThemeLangControls compact />
            {user && (
              <span className="hidden xl:inline text-[#52525B] whitespace-nowrap">
                <span className="font-medium text-[#18181B]">
                  {user.display_name ?? user.username}
                </span>
                <span className="mx-1.5 text-[#D0D5DD]" aria-hidden="true">
                  /
                </span>
                <span>{roleLabel(user.role)}</span>
              </span>
            )}
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1 text-[#52525B] hover:text-[#18181B] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              title={t('logout_title')}
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>{t('logout')}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Narrow-screen secondary nav */}
      <nav aria-label={english ? 'Main navigation' : '主导航'} className="lg:hidden bg-white border-b border-[#E4E7EC] px-4 py-2 flex items-center gap-5 overflow-x-auto">
        {navItems.map((item) => (
          <Link
            key={item.label}
            to={item.to}
            aria-current={item.active ? 'page' : undefined}
            className={`text-xs font-medium whitespace-nowrap shrink-0 ${
              item.active ? 'text-[#1B4965]' : 'text-[#52525B]'
            }`}
          >
            {item.label}
          </Link>
        ))}
      </nav>

      <main className="flex-1">{children}</main>
    </div>
  );
}

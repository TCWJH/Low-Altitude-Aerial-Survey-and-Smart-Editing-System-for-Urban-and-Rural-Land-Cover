import { useEffect, useRef, useState } from 'react';
import { Bell } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { notificationsApi } from '../api/endpoints';
import { useAuthStore } from '../stores/authStore';
import { useToastStore } from '../stores/toastStore';
import type { NotificationItem, Role } from '../types/api';

function taskPath(role: Role | undefined, taskId: string): string {
  if (role === 'reviewer') return `/reviews/${taskId}`;
  if (role === 'admin') return `/archive`;
  return `/tasks/${taskId}`;
}

function formatTime(iso: string): string {
  return iso.slice(5, 16).replace('T', ' ');
}

/** 顶栏通知铃铛：[扩展] 任务分配与审核结论的实时收件箱。 */
export function NotificationBell() {
  const user = useAuthStore((s) => s.user);
  const pushToast = useToastStore((s) => s.push);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [open, setOpen] = useState(false);
  const lastUnreadRef = useRef<number | null>(null);

  const inboxQuery = useQuery({
    queryKey: ['notifications', user?.id],
    queryFn: () => notificationsApi.list(),
    enabled: Boolean(user),
    refetchInterval: 30_000,
  });

  const items: NotificationItem[] = inboxQuery.data ?? [];
  const unread = items.filter((i) => !i.read).length;

  // 实时通道：unread 变化时弹 toast 并刷新收件箱；断线退回 30s HTTP 轮询（refetchInterval 兜底）
  useEffect(() => {
    if (!user) return;
    const disconnect = notificationsApi.connectWs((payload) => {
      const prev = lastUnreadRef.current;
      lastUnreadRef.current = payload.unread;
      queryClient.invalidateQueries({ queryKey: ['notifications', user.id] });
      if (prev !== null && payload.unread > prev && payload.items.length > 0) {
        pushToast('info', '新通知', payload.items[0].message);
      }
    }, () => {
      // WS 不可用：静默退回轮询，不发 toast
    });
    return () => disconnect?.();
  }, [user, queryClient, pushToast]);

  const handleOpenToggle = () => {
    const next = !open;
    setOpen(next);
    if (next && unread > 0) {
      void notificationsApi.markAllRead().then(() => {
        queryClient.invalidateQueries({ queryKey: ['notifications', user?.id] });
      });
    }
  };

  const handleItemClick = (item: NotificationItem) => {
    void notificationsApi.markRead(item.id);
    queryClient.invalidateQueries({ queryKey: ['notifications', user?.id] });
    setOpen(false);
    if (item.task_id) {
      navigate(taskPath(user?.role, item.task_id));
    }
  };

  if (!user) return null;

  return (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={handleOpenToggle}
        className="relative inline-flex items-center justify-center w-8 h-8 rounded hover:bg-[#F1F3F5] text-[#52525B] hover:text-[#18181B] transition-colors cursor-pointer"
        title="通知"
        aria-label="通知"
      >
        <Bell className="w-4 h-4" />
        {unread > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-0.5 inline-flex items-center justify-center rounded-full bg-rose-600 text-white text-[9.5px] font-medium leading-none">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-[1390]" onClick={() => setOpen(false)} aria-hidden="true" />
          <div className="absolute right-0 top-10 z-[1400] w-[320px] bg-white border border-[#E4E7EC] rounded-md shadow-xl overflow-hidden">
            <div className="px-3.5 py-2.5 border-b border-[#E4E7EC] flex items-center justify-between">
              <span className="text-xs font-semibold text-[#18181B]">通知</span>
              {unread > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    void notificationsApi.markAllRead().then(() => {
                      queryClient.invalidateQueries({ queryKey: ['notifications', user.id] });
                    });
                  }}
                  className="text-[11px] text-[#1B4965] hover:underline cursor-pointer"
                >
                  全部已读
                </button>
              )}
            </div>
            <div className="max-h-[320px] overflow-y-auto">
              {items.length === 0 ? (
                <div className="px-3.5 py-8 text-center text-xs text-[#A1A1AA]">暂无通知</div>
              ) : (
                items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleItemClick(item)}
                    className={`w-full text-left px-3.5 py-2.5 border-b border-[#F1F3F5] hover:bg-[#F7F8FA] transition-colors cursor-pointer ${
                      item.read ? '' : 'bg-[#F0F7FB]'
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      <span
                        className={`mt-1.5 w-1.5 h-1.5 rounded-full shrink-0 ${
                          item.read ? 'bg-transparent' : 'bg-[#1B4965]'
                        }`}
                        aria-hidden="true"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-xs text-[#3F3F46] leading-relaxed break-words">
                          {item.message}
                        </div>
                        <div className="mt-0.5 text-[10.5px] font-mono-tabular text-[#A1A1AA]">
                          {formatTime(item.created_at)}
                        </div>
                      </div>
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

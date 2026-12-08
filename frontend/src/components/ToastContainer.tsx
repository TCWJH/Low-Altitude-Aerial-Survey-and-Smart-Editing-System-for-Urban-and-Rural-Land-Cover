import { AlertCircle, CheckCircle2, Info, X, AlertTriangle } from 'lucide-react';
import { useToastStore, type ToastTone } from '../stores/toastStore';

const TONE_STYLES: Record<ToastTone, { border: string; iconColor: string; Icon: typeof Info }> = {
  info: { border: 'border-line', iconColor: 'text-accent-ink', Icon: Info },
  success: { border: 'border-success/30', iconColor: 'text-success', Icon: CheckCircle2 },
  warning: { border: 'border-warning/30', iconColor: 'text-warning', Icon: AlertTriangle },
  error: { border: 'border-danger/30', iconColor: 'text-danger', Icon: AlertCircle },
};

export function ToastContainer() {
  const items = useToastStore((s) => s.items);
  const dismiss = useToastStore((s) => s.dismiss);

  if (items.length === 0) return null;

  return (
    // 瞬时层落点：画布区域底部居中，距底边 56px（让开地图底部状态条）。
    // 顶栏、右侧检查器、底部工具条都是"常驻层"，toast 不再压在上面——
    // 之前固定 top-4 right-4 会盖住右栏标签和顶栏按钮，是"浮层没有契约"的直接后果。
    <div
      className="fixed inset-x-0 bottom-14 z-[1250] mx-auto flex w-full max-w-[420px] flex-col gap-2 px-4 pointer-events-none"
      role="status" aria-live="polite"
      aria-label="系统通知"
    >
      {items.map((item) => {
        const { border, iconColor, Icon } = TONE_STYLES[item.tone];
        return (
          <div
            key={item.id}
            className={`pointer-events-auto bg-surface border ${border} shadow-[var(--gis-shadow-md)] rounded-md px-3.5 py-2.5 flex items-start gap-2.5 text-sm transition-opacity`}
          >
            <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${iconColor}`} />
            <div className="flex-1 min-w-0">
              <div className="font-medium text-ink leading-snug">{item.title}</div>
              {item.description && (
                <div className="text-xs text-ink-2 mt-0.5 leading-relaxed break-words">
                  {item.description}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => dismiss(item.id)}
              className="text-ink-3 hover:text-ink p-0.5 shrink-0 cursor-pointer"
              aria-label="关闭通知"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

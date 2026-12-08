import { AlertCircle, CheckCircle2, Info, X, AlertTriangle } from 'lucide-react';
import { useToastStore, type ToastTone } from '../stores/toastStore';

const TONE_STYLES: Record<ToastTone, { border: string; iconColor: string; Icon: typeof Info }> = {
  info: { border: 'border-[#CBD5E1]', iconColor: 'text-[#1B4965]', Icon: Info },
  success: { border: 'border-emerald-300', iconColor: 'text-emerald-700', Icon: CheckCircle2 },
  warning: { border: 'border-amber-300', iconColor: 'text-amber-700', Icon: AlertTriangle },
  error: { border: 'border-rose-300', iconColor: 'text-rose-700', Icon: AlertCircle },
};

export function ToastContainer() {
  const items = useToastStore((s) => s.items);
  const dismiss = useToastStore((s) => s.dismiss);

  if (items.length === 0) return null;

  return (
    <div
      className="fixed top-4 right-4 z-[2000] flex flex-col gap-2 w-[360px] max-w-[calc(100vw-2rem)] pointer-events-none"
      role="status" aria-live="polite"
      aria-label="系统通知"
    >
      {items.map((item) => {
        const { border, iconColor, Icon } = TONE_STYLES[item.tone];
        return (
          <div
            key={item.id}
            className={`pointer-events-auto bg-white border ${border} shadow-md rounded-md px-3.5 py-2.5 flex items-start gap-2.5 text-sm transition-opacity`}
          >
            <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${iconColor}`} />
            <div className="flex-1 min-w-0">
              <div className="font-medium text-[#111827] leading-snug">{item.title}</div>
              {item.description && (
                <div className="text-xs text-[#475569] mt-0.5 leading-relaxed break-words">
                  {item.description}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => dismiss(item.id)}
              className="text-[#64748B] hover:text-[#111827] p-0.5 shrink-0 cursor-pointer"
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

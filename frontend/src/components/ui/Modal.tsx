import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

export type ModalSize = 'sm' | 'md' | 'lg';

const SIZE: Record<ModalSize, string> = {
  sm: 'max-w-[420px]',
  md: 'max-w-[560px]',
  lg: 'max-w-[760px]',
};

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

let scrollLocks = 0;

function lockScroll() {
  scrollLocks += 1;
  if (scrollLocks === 1) {
    document.body.style.overflow = 'hidden';
  }
}

function unlockScroll() {
  scrollLocks = Math.max(0, scrollLocks - 1);
  if (scrollLocks === 0) {
    document.body.style.overflow = '';
  }
}

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  size?: ModalSize;
  /**
   * 覆盖层顶部留出的像素高度。地图编辑等带固定顶部操作条的页面传 56，
   * 让「撤销 / 重做 / 提交审核」保持可见可点，避免弹窗把正在用的按钮盖住。
   */
  topInset?: number;
  closeOnBackdrop?: boolean;
  dismissible?: boolean;
  zIndex?: number;
}

/**
 * 统一弹窗：role=dialog + aria-modal、Esc 关闭、Tab 焦点陷阱、关闭后焦点回归触发元素、
 * 背景滚动锁定、点击遮罩关闭。所有业务弹窗都应基于它，不再各自手写 fixed inset-0。
 */
export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = 'sm',
  topInset = 0,
  closeOnBackdrop = true,
  dismissible = true,
  zIndex = 1300,
}: ModalProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const autoId = useId();
  const titleId = `modal-title-${autoId}`;
  const descId = `modal-desc-${autoId}`;

  // 回调放进 ref：调用方几乎都传内联箭头函数，若把它们写进 effect 依赖，
  // 父组件每渲染一次就会解锁→加锁并重置焦点（轮询页面里表现为每秒一次）。
  const onCloseRef = useRef(onClose);
  const dismissibleRef = useRef(dismissible);
  useEffect(() => {
    onCloseRef.current = onClose;
    dismissibleRef.current = dismissible;
  });

  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = document.activeElement as HTMLElement | null;
    lockScroll();

    const panel = panelRef.current;
    const first =
      panel?.querySelector<HTMLElement>('[data-autofocus]') ??
      panel?.querySelector<HTMLElement>(FOCUSABLE) ??
      panel;
    first?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && dismissibleRef.current) {
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !panel) return;
      const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.offsetParent !== null || el === document.activeElement,
      );
      if (items.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const firstItem = items[0];
      const lastItem = items[items.length - 1];
      if (!event.shiftKey && document.activeElement === lastItem) {
        event.preventDefault();
        firstItem.focus();
      } else if (event.shiftKey && document.activeElement === firstItem) {
        event.preventDefault();
        lastItem.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      unlockScroll();
      restoreFocusRef.current?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-x-0 bottom-0 flex items-center justify-center p-4"
      style={{ top: topInset, zIndex }}
      onMouseDown={(event) => {
        if (closeOnBackdrop && dismissible && event.target === event.currentTarget) onClose();
      }}
    >
      <div className="absolute inset-0 bg-overlay" aria-hidden />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        className={[
          'relative w-full bg-surface text-ink',
          'border border-line rounded-[var(--gis-radius-lg)]',
          'shadow-[var(--gis-shadow-lg)] max-h-full overflow-auto outline-none',
          SIZE[size],
        ].join(' ')}
      >
        <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-3.5">
          <div className="min-w-0">
            <h3 id={titleId} className="text-[15px] font-semibold leading-6">
              {title}
            </h3>
            {description && (
              <p id={descId} className="mt-1 text-xs leading-relaxed text-ink-2">
                {description}
              </p>
            )}
          </div>
          {dismissible && (
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭弹窗"
              className="-mr-1 -mt-0.5 rounded p-1 text-ink-3 cursor-pointer hover:bg-subtle hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <div className="px-5 py-4 text-sm">{children}</div>

        {footer && (
          <div className="flex items-center justify-end gap-2 border-t border-line bg-subtle px-5 py-3">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

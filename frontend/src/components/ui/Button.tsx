import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'success';
export type ButtonSize = 'xs' | 'sm' | 'md';

const VARIANT: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-on-accent border border-transparent hover:bg-accent-hover',
  secondary: 'bg-surface text-ink border border-line hover:bg-subtle',
  ghost:
    'bg-transparent text-ink-2 border border-transparent hover:bg-subtle hover:text-ink',
  danger: 'bg-danger text-on-accent border border-transparent hover:bg-danger/90',
  success: 'bg-success text-on-accent border border-transparent hover:bg-success/90',
};

const SIZE: Record<ButtonSize, string> = {
  xs: 'h-7 px-2.5 text-[11px] gap-1.5',
  sm: 'h-8 px-3 text-xs gap-1.5',
  md: 'h-9 px-4 text-sm gap-2',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: ReactNode;
}

/**
 * 全局按钮基元。层级约定：primary = 页面/弹窗的主操作（一屏最多一个），
 * secondary = 并列可选操作，ghost = 工具栏/行内轻操作，danger/success = 破坏性/确认性终态操作。
 * 圆角、间距、焦点环统一从 :root 的 --gis-radius-/--gis-space- token 取，避免每页自己写 px。
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'sm', loading = false, icon, className = '', children, disabled, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={rest.type ?? 'button'}
      disabled={disabled || loading}
      className={[
        'inline-flex items-center justify-center whitespace-nowrap font-medium',
        'rounded-[var(--gis-radius-md)] transition-colors',
        'disabled:opacity-50 disabled:pointer-events-none cursor-pointer select-none',
        VARIANT[variant],
        SIZE[size],
        className,
      ].join(' ')}
      {...rest}
    >
      {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
});

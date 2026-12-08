import { useEffect, useState } from 'react';
import { Modal } from './Modal';
import { Button } from './Button';

export interface InputDialogProps {
  open: boolean;
  title: string;
  description?: string;
  label: string;
  placeholder?: string;
  initialValue?: string;
  required?: boolean;
  requiredMessage?: string;
  maxLength?: number;
  confirmText?: string;
  variant?: 'primary' | 'danger' | 'success';
  submitting?: boolean;
  topInset?: number;
  onClose: () => void;
  onSubmit: (value: string) => void;
}

/**
 * 需要用户补一段文字再确认的弹窗（删除原因、驳回意见、退回说明等）。
 * 替代 window.prompt：可聚焦、可 Esc、可校验、不会被浏览器当成可疑弹窗拦截。
 */
export function InputDialog({
  open,
  title,
  description,
  label,
  placeholder,
  initialValue = '',
  required = false,
  requiredMessage = '请填写后再确认',
  maxLength = 200,
  confirmText = '确认',
  variant = 'primary',
  submitting = false,
  topInset,
  onClose,
  onSubmit,
}: InputDialogProps) {
  const [value, setValue] = useState(initialValue);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setValue(initialValue);
      setError(null);
    }
  }, [open, initialValue]);

  const submit = () => {
    const trimmed = value.trim();
    if (required && !trimmed) {
      setError(requiredMessage);
      return;
    }
    onSubmit(trimmed);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      topInset={topInset}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            取消
          </Button>
          <Button variant={variant} onClick={submit} loading={submitting}>
            {confirmText}
          </Button>
        </>
      }
    >
      <label className="mb-1.5 block text-xs font-medium text-[var(--gis-ink-secondary)]" htmlFor="input-dialog-field">
        {label}
        {required && <span className="ml-0.5 text-[var(--gis-danger)]">*</span>}
      </label>
      <textarea
        id="input-dialog-field"
        data-autofocus
        rows={3}
        maxLength={maxLength}
        value={value}
        placeholder={placeholder}
        onChange={(event) => {
          setValue(event.target.value);
          if (error) setError(null);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            submit();
          }
        }}
        className="w-full resize-none rounded-[var(--gis-radius-md)] border border-[var(--gis-border-strong)] bg-[var(--gis-surface)] px-3 py-2 text-xs text-[var(--gis-ink)] focus:border-[var(--gis-accent)] focus:outline-none"
      />
      <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--gis-ink-muted)]">
        <span>{error ? <span className="text-[var(--gis-danger)]">{error}</span> : '支持 Ctrl/⌘ + Enter 快速确认'}</span>
        <span className="font-mono-tabular">
          {value.length}/{maxLength}
        </span>
      </div>
    </Modal>
  );
}

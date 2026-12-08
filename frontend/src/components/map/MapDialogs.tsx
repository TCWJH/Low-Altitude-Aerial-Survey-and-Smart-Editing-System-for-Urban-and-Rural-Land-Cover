import { useState, useEffect } from 'react';
import { LAND_COVER_CLASSES } from '../../constants/landCover';
import type { ClassId } from '../../types/api';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';

interface NewPolygonDialogProps {
  open: boolean;
  defaultClassId: ClassId;
  submitting: boolean;
  /** 顶部操作条高度，弹窗从该高度以下居中，避免盖住撤销/提交审核按钮。 */
  topInset?: number;
  onCancel: () => void;
  onConfirm: (classId: ClassId, reason: string | null) => void;
}

export function NewPolygonDialog({
  open,
  defaultClassId,
  submitting,
  topInset,
  onCancel,
  onConfirm,
}: NewPolygonDialogProps) {
  const [classId, setClassId] = useState<ClassId>(defaultClassId);
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (open) {
      setClassId(defaultClassId);
      setReason('');
    }
  }, [open, defaultClassId]);

  return (
    <Modal
      open={open}
      onClose={onCancel}
      title="指定新多边形地表类别"
      description="保存后会生成一个新版本，可在版本记录里回退。"
      topInset={topInset}
      dismissible={!submitting}
      footer={
        <>
          <Button variant="secondary" onClick={onCancel} disabled={submitting}>
            放弃绘制
          </Button>
          <Button
            type="button"
            variant="primary"
            loading={submitting}
            onClick={() => {
              if (submitting) return;
              onConfirm(classId, reason.trim() || null);
            }}
          >
            {submitting ? '正在写入…' : '保存为新版本'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div>
          <div className="mb-2 text-xs font-medium text-[var(--gis-ink-secondary)]">
            选择地表类别（class_id 1..7）
          </div>
          <div className="grid grid-cols-2 gap-2">
            {LAND_COVER_CLASSES.map((cls) => {
              const selected = cls.class_id === classId;
              return (
                <button
                  key={cls.class_id}
                  type="button"
                  data-autofocus={selected ? true : undefined}
                  aria-pressed={selected}
                  onClick={() => setClassId(cls.class_id)}
                  className={`flex cursor-pointer items-center gap-2.5 rounded-[var(--gis-radius-md)] border px-3 py-2 text-left text-xs transition-colors ${
                    selected
                      ? 'border-[var(--gis-accent)] bg-[var(--gis-accent)]/8 font-medium text-[var(--gis-ink)]'
                      : 'border-[var(--gis-border)] bg-[var(--gis-surface)] text-[var(--gis-ink-secondary)] hover:bg-[var(--gis-surface-subtle)]'
                  }`}
                >
                  <span
                    className="h-3 w-3 shrink-0 rounded-[2px] border"
                    style={{ backgroundColor: cls.color, borderColor: cls.borderColor }}
                  />
                  <span className="flex-1">{cls.label}</span>
                  <span className="font-mono-tabular text-[11px] text-[var(--gis-ink-muted)]">#{cls.class_id}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <label
            htmlFor="new-poly-reason"
            className="mb-1.5 block text-xs font-medium text-[var(--gis-ink-secondary)]"
          >
            修改原因 / 补绘说明（选填，≤200 字）
          </label>
          <input
            id="new-poly-reason"
            type="text"
            maxLength={200}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="例如：补画 AI 漏识别的新建构筑物"
            className="w-full rounded-[var(--gis-radius-md)] border border-[var(--gis-border-strong)] bg-[var(--gis-surface)] px-3 py-2 text-xs text-[var(--gis-ink)] focus:border-[var(--gis-accent)] focus:outline-none"
          />
        </div>
      </div>
    </Modal>
  );
}

interface ReviewActionDialogProps {
  mode: 'submit' | 'approve' | 'reject' | null;
  submitting: boolean;
  topInset?: number;
  onCancel: () => void;
  onConfirm: (comment: string | null) => void;
}

export function ReviewActionDialog({
  mode,
  submitting,
  topInset,
  onCancel,
  onConfirm,
}: ReviewActionDialogProps) {
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (mode) {
      setComment('');
      setError(null);
    }
  }, [mode]);

  if (!mode) return null;

  const meta = {
    submit: {
      title: '提交调查成果审核',
      desc: '将记录一条 submit 审核日志（版本号保持不变），通知审核员复核当前版本。',
      placeholder: '例如：已复核并修正主干道东侧加油站误判与林缘边界（选填）',
      cta: '确认提交审核',
      variant: 'primary' as const,
      required: false,
    },
    approve: {
      title: '审核通过并锁定任务',
      desc: '通过后任务状态变为「已完成（done）」，多边形编辑工具锁定，可进行最终统计与导出。',
      placeholder: '例如：边界核查无误，符合调查精度要求（选填）',
      cta: '确认通过',
      variant: 'success' as const,
      required: false,
    },
    reject: {
      title: '驳回调查成果',
      desc: '驳回后任务保持「待审核（reviewing）」状态，驳回意见会展示给调查员继续修正。',
      placeholder: '请明确指出需复核的地块位置或错分问题（必填）',
      cta: '确认驳回',
      variant: 'danger' as const,
      required: true,
    },
  }[mode];

  const handleSubmit = () => {
    if (meta.required && !comment.trim()) {
      setError('驳回时请填写审核意见');
      return;
    }
    onConfirm(comment.trim() || null);
  };

  return (
    <Modal
      open
      onClose={onCancel}
      title={meta.title}
      description={meta.desc}
      topInset={topInset}
      dismissible={!submitting}
      footer={
        <>
          <Button variant="secondary" onClick={onCancel} disabled={submitting}>
            取消
          </Button>
          <Button variant={meta.variant} onClick={handleSubmit} loading={submitting}>
            {submitting ? '正在提交…' : meta.cta}
          </Button>
        </>
      }
    >
      {error && (
        <div className="mb-3 rounded-[var(--gis-radius-md)] border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
          {error}
        </div>
      )}
      <label htmlFor="review-comment" className="mb-1.5 block text-xs font-medium text-[var(--gis-ink-secondary)]">
        {mode === 'submit' ? '提交说明' : '审核意见'}
        {meta.required && <span className="ml-0.5 text-[var(--gis-danger)]">*</span>}
      </label>
      <textarea
        id="review-comment"
        data-autofocus
        rows={3}
        maxLength={500}
        value={comment}
        onChange={(event) => {
          setComment(event.target.value);
          if (error) setError(null);
        }}
        placeholder={meta.placeholder}
        className="w-full resize-none rounded-[var(--gis-radius-md)] border border-[var(--gis-border-strong)] bg-[var(--gis-surface)] px-3 py-2 text-xs text-[var(--gis-ink)] focus:border-[var(--gis-accent)] focus:outline-none"
      />
      <div className="mt-1 text-right font-mono-tabular text-[11px] text-[var(--gis-ink-muted)]">
        {comment.length}/500
      </div>
    </Modal>
  );
}

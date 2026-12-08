import { useState, useEffect, type FormEvent } from 'react';
import { X } from 'lucide-react';
import { LAND_COVER_CLASSES } from '../../constants/landCover';
import type { ClassId } from '../../types/api';

interface NewPolygonDialogProps {
  open: boolean;
  defaultClassId: ClassId;
  submitting: boolean;
  onCancel: () => void;
  onConfirm: (classId: ClassId, reason: string | null) => void;
}

export function NewPolygonDialog({
  open,
  defaultClassId,
  submitting,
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

  if (!open) return null;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    onConfirm(classId, reason.trim() || null);
  };

  return (
    <div
      className="fixed inset-0 z-[1300] bg-slate-900/35 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-poly-title"
    >
      <div className="bg-white border border-[#DCE2E9] rounded-md shadow-xl w-full max-w-[440px] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#EDF1F5] flex items-center justify-between">
          <div>
            <h3 id="new-poly-title" className="text-[15px] font-semibold text-[#18181B]">
              指定新多边形地表类别
            </h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-1 text-[#64748B] hover:text-[#111827] cursor-pointer"
            aria-label="取消新增"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div>
            <div className="text-xs font-medium text-[#334155] mb-2">选择地表类别（class_id 1..7）</div>
            <div className="grid grid-cols-2 gap-2">
              {LAND_COVER_CLASSES.map((cls) => {
                const selected = cls.class_id === classId;
                return (
                  <button
                    key={cls.class_id}
                    type="button"
                    onClick={() => setClassId(cls.class_id)}
                    className={`flex items-center gap-2.5 px-3 py-2 text-left text-xs rounded border transition-colors cursor-pointer ${
                      selected
                        ? 'border-[#0E5A8A] bg-[#0E5A8A]/8 text-[#111827] font-medium'
                        : 'border-[#DCE2E9] bg-white hover:bg-[#F8FAFC] text-[#334155]'
                    }`}
                  >
                    <span
                      className="w-3 h-3 rounded-[2px] shrink-0 border"
                      style={{ backgroundColor: cls.color, borderColor: cls.borderColor }}
                    />
                    <span className="flex-1">{cls.label}</span>
                    <span className="font-mono-tabular text-[11px] text-[#64748B]">
                      #{cls.class_id}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label htmlFor="new-poly-reason" className="block text-xs font-medium text-[#334155] mb-1.5">
              修改原因 / 补绘说明（选填，≤200 字）
            </label>
            <input
              id="new-poly-reason"
              type="text"
              maxLength={200}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="例如：补画 AI 漏识别的新建构筑物"
              className="w-full px-3 py-2 text-xs bg-white border border-[#CBD5E1] rounded focus:outline-none focus:border-[#0E5A8A]"
            />
          </div>

          <div className="pt-2 border-t border-[#EDF1F5] flex justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="px-3.5 py-1.5 text-xs text-[#334155] bg-white border border-[#CBD5E1] rounded hover:bg-[#F8FAFC] cursor-pointer"
            >
              放弃绘制
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-1.5 text-xs font-medium text-white bg-[#0E5A8A] hover:bg-[#0B4970] disabled:opacity-50 rounded cursor-pointer"
            >
              {submitting ? '正在写入...' : '保存为新版本'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface ReviewActionDialogProps {
  mode: 'submit' | 'approve' | 'reject' | null;
  submitting: boolean;
  onCancel: () => void;
  onConfirm: (comment: string | null) => void;
}

export function ReviewActionDialog({
  mode,
  submitting,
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
      btnClass: 'bg-[#0E5A8A] hover:bg-[#0B4970]',
      required: false,
    },
    approve: {
      title: '审核通过并锁定任务',
      desc: '通过后任务状态将变为“已完成（done）”，所有多边形编辑工具将锁定，可进行最终统计与导出。',
      placeholder: '例如：边界核查无误，符合调查精度要求（选填）',
      cta: '确认通过',
      btnClass: 'bg-emerald-700 hover:bg-emerald-800',
      required: false,
    },
    reject: {
      title: '驳回调查成果',
      desc: '驳回后任务保持“待审核（reviewing）”状态，驳回意见将展示给调查员以继续修正。',
      placeholder: '请明确指出需复核的地块位置或错分问题（必填）',
      cta: '确认驳回',
      btnClass: 'bg-rose-700 hover:bg-rose-800',
      required: true,
    },
  }[mode];

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (meta.required && !comment.trim()) {
      setError('驳回时请填写审核意见');
      return;
    }
    onConfirm(comment.trim() || null);
  };

  return (
    <div
      className="fixed inset-0 z-[1300] bg-slate-900/35 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="bg-white border border-[#DCE2E9] rounded-md shadow-xl w-full max-w-[440px] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#EDF1F5] flex items-center justify-between">
          <h3 className="text-[15px] font-semibold text-[#111827]">{meta.title}</h3>
          <button
            type="button"
            onClick={onCancel}
            className="p-1 text-[#64748B] hover:text-[#111827] cursor-pointer"
            aria-label="关闭弹窗"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-3.5">
          <p className="text-xs text-[#475569] leading-relaxed">{meta.desc}</p>

          {error && (
            <div className="px-3 py-2 bg-rose-50 border border-rose-200 rounded text-xs text-rose-700">
              {error}
            </div>
          )}

          <div>
            <label htmlFor="review-comment" className="block text-xs font-medium text-[#334155] mb-1.5">
              {mode === 'submit' ? '提交说明' : '审核意见'}
              {meta.required && <span className="text-rose-600 ml-0.5">*</span>}
            </label>
            <textarea
              id="review-comment"
              rows={3}
              value={comment}
              onChange={(e) => {
                setComment(e.target.value);
                if (error) setError(null);
              }}
              placeholder={meta.placeholder}
              className="w-full px-3 py-2 text-xs bg-white border border-[#CBD5E1] rounded focus:outline-none focus:border-[#0E5A8A] resize-none"
              autoFocus
            />
          </div>

          <div className="pt-2 border-t border-[#EDF1F5] flex justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="px-3.5 py-1.5 text-xs text-[#334155] bg-white border border-[#CBD5E1] rounded hover:bg-[#F8FAFC] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              className={`px-4 py-1.5 text-xs font-medium text-white disabled:opacity-50 rounded cursor-pointer ${meta.btnClass}`}
            >
              {submitting ? '正在提交...' : meta.cta}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

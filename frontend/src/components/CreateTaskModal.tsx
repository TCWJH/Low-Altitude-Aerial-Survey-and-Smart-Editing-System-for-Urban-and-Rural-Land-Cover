import { useState, useEffect, type FormEvent } from 'react';
import { X } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { tasksApi, usersApi } from '../api/endpoints';
import { ApiError, type Task } from '../types/api';
import { useToastStore } from '../stores/toastStore';

interface CreateTaskModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (task: Task) => void;
}

export function CreateTaskModal({ open, onClose, onCreated }: CreateTaskModalProps) {
  const queryClient = useQueryClient();
  const pushToast = useToastStore((s) => s.push);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [assignee, setAssignee] = useState('');
  const [deadline, setDeadline] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // [扩展] 责任人从系统活跃用户里选（后端按 username 校验）
  const pickableQuery = useQuery({
    queryKey: ['users-pickable'],
    queryFn: () => usersApi.pickable(),
    enabled: open,
  });

  useEffect(() => {
    if (open) {
      setName('');
      setDescription('');
      setAssignee('');
      setDeadline('');
      setErrorMsg(null);
    }
  }, [open]);

  const mutation = useMutation({
    mutationFn: () =>
      tasksApi.create({
        name: name.trim(),
        description: description.trim() ? description.trim() : null,
        assignee: assignee.trim() ? assignee.trim() : null,
        deadline: deadline || null,
      }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      pushToast('success', '已创建调查任务', `“${created.name}”已加入任务列表`);
      onCreated(created);
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg('创建任务失败，请重试');
      }
    },
  });

  if (!open) return null;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setErrorMsg('任务名称不能为空');
      return;
    }
    if (trimmed.length > 50) {
      setErrorMsg('任务名称不能超过 50 个字符');
      return;
    }
    if (description.length > 500) {
      setErrorMsg('任务描述不能超过 500 个字符');
      return;
    }
    setErrorMsg(null);
    mutation.mutate();
  };

  return (
    <div
      className="fixed inset-0 z-[1200] bg-zinc-950/35 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-task-title"
    >
      <div className="bg-white border border-[#E4E7EC] rounded-md shadow-xl w-full max-w-[520px] overflow-hidden">
        <div className="px-6 py-4 border-b border-[#E4E7EC] flex items-center justify-between">
          <h2 id="create-task-title" className="text-[15px] font-semibold text-[#18181B]">
            新建调查任务
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="text-[#71717A] hover:text-[#18181B] p-1 cursor-pointer"
            aria-label="关闭弹窗"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="px-6 py-5 space-y-4">
          {errorMsg && (
            <div className="px-3 py-2 bg-rose-50 border border-rose-200 rounded text-xs text-rose-800">
              {errorMsg}
            </div>
          )}

          <div>
            <label htmlFor="task-name" className="block text-xs font-medium text-[#3F3F46] mb-1.5">
              任务名称 <span className="text-rose-600">*</span>
            </label>
            <input
              id="task-name"
              type="text"
              value={name}
              maxLength={50}
              onChange={(e) => {
                setName(e.target.value);
                if (errorMsg) setErrorMsg(null);
              }}
              placeholder="例如：余杭瓶窑镇 2026Q4 地表覆盖调查"
              className="w-full h-9 px-3 text-[13px] leading-normal bg-white border border-[#D0D5DD] rounded focus:outline-none focus:border-[#1B4965] focus:ring-2 focus:ring-[#1B4965]/15"
              autoFocus
            />
            <div className="mt-1 flex justify-between text-[11px] text-[#71717A]">
              <span>1–50 个字符，不能与已有任务重名</span>
              <span className="font-mono-tabular">{name.trim().length}/50</span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="task-assignee" className="block text-xs font-medium text-[#3F3F46] mb-1.5">
                责任人
              </label>
              <select
                id="task-assignee"
                value={assignee}
                onChange={(e) => setAssignee(e.target.value)}
                className="w-full h-9 px-2.5 text-[13px] leading-normal bg-white border border-[#D0D5DD] rounded focus:outline-none focus:border-[#1B4965] focus:ring-2 focus:ring-[#1B4965]/15 cursor-pointer"
              >
                <option value="">不分配</option>
                {(pickableQuery.data ?? []).map((u) => (
                  <option key={u.id} value={u.username}>
                    {u.username}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="task-deadline" className="block text-xs font-medium text-[#3F3F46] mb-1.5">
                截止日期
              </label>
              <input
                id="task-deadline"
                type="date"
                value={deadline}
                onChange={(e) => setDeadline(e.target.value)}
                className="w-full h-9 px-3 text-[13px] leading-normal font-mono-tabular bg-white border border-[#D0D5DD] rounded focus:outline-none focus:border-[#1B4965] focus:ring-2 focus:ring-[#1B4965]/15"
              />
            </div>
          </div>

          <div>
            <label htmlFor="task-desc" className="block text-xs font-medium text-[#3F3F46] mb-1.5">
              测区说明
            </label>
            <textarea
              id="task-desc"
              rows={3}
              value={description}
              maxLength={500}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="记录航拍范围、影像分辨率或重点复核说明（选填）"
              className="w-full px-3 py-2 text-[13px] leading-relaxed bg-white border border-[#D0D5DD] rounded focus:outline-none focus:border-[#1B4965] focus:ring-2 focus:ring-[#1B4965]/15 resize-none"
            />
            <div className="mt-1 text-right font-mono-tabular text-[11px] text-[#71717A]">
              {description.length}/500
            </div>
          </div>

          <div className="pt-3 border-t border-[#E4E7EC] flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3.5 text-xs font-medium text-[#3F3F46] bg-white hover:bg-[#F7F8FA] border border-[#D0D5DD] rounded transition-colors cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={mutation.isPending}
              className="h-8 px-4 text-xs font-medium text-white bg-[#1B4965] hover:bg-[#153A50] disabled:opacity-50 rounded transition-colors cursor-pointer"
            >
              {mutation.isPending ? '正在创建...' : '创建'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

import { useState, useEffect, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { tasksApi, usersApi } from '../api/endpoints';
import { ApiError, type Task } from '../types/api';
import { useToastStore } from '../stores/toastStore';
import { Modal } from './ui/Modal';
import { Button } from './ui/Button';

interface CreateTaskModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (task: Task) => void;
}

const FIELD =
  'w-full rounded-[var(--gis-radius-md)] border border-[var(--gis-border-strong)] bg-[var(--gis-surface)] px-3 text-[13px] text-[var(--gis-ink)] placeholder:text-[var(--gis-ink-muted)] focus:border-[var(--gis-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--gis-accent)]/15';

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
    <Modal
      open={open}
      onClose={onClose}
      title="新建调查任务"
      description="任务名称在同一时段内唯一；创建后即可上传航拍影像或直接进入地图编辑。"
      size="md"
      dismissible={!mutation.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>
            取消
          </Button>
          <Button type="submit" form="create-task-form" variant="primary" loading={mutation.isPending}>
            {mutation.isPending ? '正在创建…' : '创建'}
          </Button>
        </>
      }
    >
      <form id="create-task-form" onSubmit={handleSubmit} className="space-y-4">
        {errorMsg && (
          <div className="rounded-[var(--gis-radius-md)] border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger" role="alert">
            {errorMsg}
          </div>
        )}

        <div>
          <label htmlFor="task-name" className="mb-1.5 block text-xs font-medium text-[var(--gis-ink-secondary)]">
            任务名称 <span className="text-[var(--gis-danger)]">*</span>
          </label>
          <input
            id="task-name"
            data-autofocus
            type="text"
            value={name}
            maxLength={50}
            onChange={(e) => {
              setName(e.target.value);
              if (errorMsg) setErrorMsg(null);
            }}
            placeholder="例如：余杭瓶窑镇 2026Q4 地表覆盖调查"
            className={`${FIELD} h-9`}
          />
          <div className="mt-1 flex justify-between text-[11px] text-[var(--gis-ink-muted)]">
            <span>1–50 个字符，不能与已有任务重名</span>
            <span className="font-mono-tabular">{name.trim().length}/50</span>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="task-assignee" className="mb-1.5 block text-xs font-medium text-[var(--gis-ink-secondary)]">
              责任人
            </label>
            <select
              id="task-assignee"
              value={assignee}
              onChange={(e) => setAssignee(e.target.value)}
              className={`${FIELD} h-9 cursor-pointer`}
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
            <label htmlFor="task-deadline" className="mb-1.5 block text-xs font-medium text-[var(--gis-ink-secondary)]">
              截止日期
            </label>
            <input
              id="task-deadline"
              type="date"
              value={deadline}
              onChange={(e) => setDeadline(e.target.value)}
              className={`${FIELD} h-9 font-mono-tabular`}
            />
          </div>
        </div>

        <div>
          <label htmlFor="task-desc" className="mb-1.5 block text-xs font-medium text-[var(--gis-ink-secondary)]">
            测区说明
          </label>
          <textarea
            id="task-desc"
            rows={3}
            value={description}
            maxLength={500}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="记录航拍范围、影像分辨率或重点复核说明（选填）"
            className={`${FIELD} resize-none py-2 leading-relaxed`}
          />
          <div className="mt-1 text-right font-mono-tabular text-[11px] text-[var(--gis-ink-muted)]">
            {description.length}/500
          </div>
        </div>
      </form>
    </Modal>
  );
}

import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertCircle, CheckCircle2, Loader2, RefreshCw, Square } from 'lucide-react';
import { inferenceApi } from '../api/endpoints';
import type { InferenceStatus, Progress } from '../types/api';
import { Button } from './ui/Button';
import { InputDialog } from './ui/InputDialog';

export type InferenceProgressMode = 'running' | 'succeeded' | 'failed';

/** 各景影像的切片进度（由页面从 Progress.images 映射，保持组件不依赖影像清单） */
export interface InferenceProgressScene {
  id: string;
  label: string;
  status: InferenceStatus;
  done: number;
  total: number;
}

export interface InferenceProgressProps {
  taskId: string;
  mode: InferenceProgressMode;
  /** 来自现有 WS / HTTP 轮询的最新进度；为 null 时组件自行恢复一次 */
  progress: Progress | null;
  scenes?: InferenceProgressScene[];
  canCancel?: boolean;
  canceling?: boolean;
  /** 取消失败时后端返回的原始 message，由页面透传 */
  cancelError?: string | null;
  retrying?: boolean;
  isEn?: boolean;
  onCancel?: (reason: string) => void;
  onRetry?: () => void;
}

/**
 * 后端进度载荷在 status 之外可能追加更细的 stage（排队 / 推理 / 写回），
 * 接口契约里尚未声明，这里按可选字段兼容读取；未知阶段直接显示原文。
 */
type ProgressWithStage = Progress & { stage?: string | null };

interface StageLabel {
  zh: string;
  en: string;
}

const STAGE_LABELS: Record<string, StageLabel> = {
  queue: { zh: '排队中', en: 'Queued' },
  queued: { zh: '排队中', en: 'Queued' },
  pending: { zh: '排队中', en: 'Queued' },
  waiting: { zh: '排队中', en: 'Queued' },
  infer: { zh: '推理中', en: 'Inferring' },
  inferring: { zh: '推理中', en: 'Inferring' },
  inference: { zh: '推理中', en: 'Inferring' },
  running: { zh: '推理中', en: 'Inferring' },
  writeback: { zh: '写回结果', en: 'Writing results' },
  writing: { zh: '写回结果', en: 'Writing results' },
  writing_back: { zh: '写回结果', en: 'Writing results' },
  persisting: { zh: '写回结果', en: 'Writing results' },
  succeeded: { zh: '已完成', en: 'Completed' },
  failed: { zh: '失败', en: 'Failed' },
  cancelled: { zh: '已取消', en: 'Cancelled' },
};

const STATUS_STAGE: Record<InferenceStatus, StageLabel> = {
  queued: STAGE_LABELS.queued,
  running: STAGE_LABELS.running,
  succeeded: STAGE_LABELS.succeeded,
  failed: STAGE_LABELS.failed,
  cancelled: STAGE_LABELS.cancelled,
};

function clampPercent(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
}

/** 统一 mm:ss；分钟可以超过 99，保证长任务不会截断 */
function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.round(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function resolveStage(
  progress: Progress | null,
  mode: InferenceProgressMode,
  isEn: boolean,
): string {
  if (mode === 'succeeded') return isEn ? 'Completed' : '已完成';
  if (mode === 'failed') return isEn ? 'Failed' : '失败';

  const rawStage = (progress as ProgressWithStage | null)?.stage;
  if (rawStage) {
    const known = STAGE_LABELS[rawStage.trim().toLowerCase()];
    if (known) return isEn ? known.en : known.zh;
    // 未知阶段：不猜，直接显示后端原文
    return rawStage;
  }

  const status = progress?.status;
  if (status) {
    const known = STATUS_STAGE[status];
    if (known) return isEn ? known.en : known.zh;
    return status;
  }

  return isEn ? 'Waiting for progress' : '等待进度';
}

/**
 * 「推理进行中」长任务进度组件。
 *
 * - 百分比大号等宽数字 + role=progressbar（aria-value*）+ 当前阶段 + 已用时 + 可选剩余时间
 * - 挂载时先 getProgress 一次恢复当前进度，之后完全由页面现有 WS / 2s 轮询推送驱动
 * - 已用时从首次看到 running 起每秒刷新，卸载 / 离开 running 时清掉定时器
 * - 进度条宽度只用 CSS transition，不按帧 setState
 */
export function InferenceProgress({
  taskId,
  mode,
  progress,
  scenes,
  canCancel = false,
  canceling = false,
  cancelError,
  retrying = false,
  isEn = false,
  onCancel,
  onRetry,
}: InferenceProgressProps) {
  const queryClient = useQueryClient();
  const [restored, setRestored] = useState<Progress | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [cancelOpen, setCancelOpen] = useState(false);
  const startedAtRef = useRef<number | null>(null);
  const submitPendingRef = useRef(false);
  const hadProgressOnMountRef = useRef(progress != null);

  const current = progress ?? restored;

  // 挂载（或切换任务）时先拉一次当前进度，避免刷新后只能等下一次 WS / 轮询推送。
  // 走同一个 queryKey，React Query 会与页面已有的 progressQuery 合并，不会重复造轮询。
  useEffect(() => {
    setRestored(null);
    setElapsedSeconds(0);
    startedAtRef.current = null;
    // 切换任务后重新判断是否需要组件自行恢复一次进度
    hadProgressOnMountRef.current = progress != null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId]);

  useEffect(() => {
    if (hadProgressOnMountRef.current) return;
    let alive = true;
    void queryClient
      .fetchQuery({
        queryKey: ['progress', taskId],
        queryFn: () => inferenceApi.getProgress(taskId),
      })
      .then((data) => {
        if (alive) setRestored(data);
      })
      .catch(() => {
        // 进度接口不可用时不阻断页面，继续等 WS / 轮询推送
      });
    return () => {
      alive = false;
    };
  }, [queryClient, taskId]);

  // 已用时：从首次看到 running 起每秒刷新；失败后重试会重新计时
  useEffect(() => {
    if (mode !== 'running') {
      if (mode === 'failed') {
        startedAtRef.current = null;
        setElapsedSeconds(0);
      }
      return;
    }
    if (startedAtRef.current == null) startedAtRef.current = Date.now();
    const tick = () => {
      const startedAt = startedAtRef.current;
      if (startedAt == null) return;
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [mode, taskId]);

  // 取消弹窗在请求返回后关闭；打开期间任务状态若已离开进行中则直接收起
  useEffect(() => {
    if (!submitPendingRef.current) return;
    if (!canceling) {
      submitPendingRef.current = false;
      setCancelOpen(false);
    }
  }, [canceling]);

  useEffect(() => {
    if (!canCancel) setCancelOpen(false);
  }, [canCancel]);

  const percent = clampPercent(current?.percent);
  const patchesTotal = current?.patches_total ?? 0;
  const patchesDone = current?.patches_done ?? 0;
  const stageLabel = resolveStage(current, mode, isEn);

  // 剩余时间只在后端给出 processed/total 时展示；有 eta_seconds 用后端的，
  // 否则按已完成切片的速度外推，两者都没有就不显示，绝不凭空猜。
  let etaSeconds: number | null = null;
  if (mode === 'running' && patchesTotal > 0) {
    if (typeof current?.eta_seconds === 'number' && Number.isFinite(current.eta_seconds)) {
      etaSeconds = Math.max(0, Math.round(current.eta_seconds));
    } else if (patchesDone > 0 && elapsedSeconds > 0) {
      etaSeconds = Math.max(
        0,
        Math.round((elapsedSeconds / patchesDone) * (patchesTotal - patchesDone)),
      );
    }
  }

  // 完成用时优先取后端 started_at → finished_at，刷新后也能还原
  let backendDuration: number | null = null;
  if (current?.started_at && current?.finished_at) {
    const started = Date.parse(current.started_at);
    const finished = Date.parse(current.finished_at);
    if (Number.isFinite(started) && Number.isFinite(finished) && finished >= started) {
      backendDuration = Math.floor((finished - started) / 1000);
    }
  }
  const completedSeconds = backendDuration ?? (elapsedSeconds > 0 ? elapsedSeconds : null);

  const requestCancel = (reason: string) => {
    submitPendingRef.current = true;
    onCancel?.(reason);
  };

  if (mode === 'succeeded') {
    return (
      <section
        role="status"
        className="flex flex-wrap items-center gap-2 rounded-[var(--gis-radius-md)] border border-[var(--gis-border)] bg-[var(--gis-surface-subtle)] px-3 py-2.5"
      >
        <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--gis-success)]" aria-hidden />
        <span className="text-xs font-medium text-[var(--gis-ink)]">
          {isEn ? 'Completed' : '已完成'}
        </span>
        {completedSeconds != null && (
          <span className="text-xs text-[var(--gis-ink-secondary)]">
            · {isEn ? 'Took' : '用时'}{' '}
            <span className="font-mono-tabular">{formatClock(completedSeconds)}</span>
          </span>
        )}
      </section>
    );
  }

  if (mode === 'failed') {
    return (
      <section className="space-y-2 rounded-[var(--gis-radius-md)] border border-[var(--gis-border)] border-l-[3px] border-l-[var(--gis-danger)] bg-[var(--gis-surface-subtle)] px-3 py-2.5">
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--gis-danger)]">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>{isEn ? 'Inference failed' : '模型推理失败'}</span>
        </div>
        <p
          role="alert"
          className="whitespace-pre-wrap break-words text-xs leading-relaxed text-[var(--gis-ink-secondary)]"
        >
          {current?.error ??
            (isEn
              ? 'No error detail was returned. Check the imagery CRS and file integrity, then retry.'
              : '后端未返回错误详情，请检查影像坐标系与文件完整性后重试。')}
        </p>
        {onRetry && (
          <Button
            size="xs"
            variant="primary"
            loading={retrying}
            icon={<RefreshCw className="h-3 w-3" />}
            onClick={onRetry}
          >
            {retrying ? (isEn ? 'Retrying…' : '正在重试…') : isEn ? 'Retry' : '重试'}
          </Button>
        )}
      </section>
    );
  }

  return (
    <section className="space-y-3 rounded-[var(--gis-radius-lg)] border border-[var(--gis-border)] bg-[var(--gis-surface)] p-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--gis-warning)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            <span>{stageLabel}</span>
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-[var(--gis-ink-muted)]">
            {isEn
              ? 'Long-running task — progress is pushed by the backend in real time.'
              : '长任务进行中，进度由后端实时推送。'}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <div className="font-mono-tabular text-[34px] font-semibold leading-none text-[var(--gis-ink)]">
            {percent}
            <span className="ml-0.5 align-top text-sm font-medium text-[var(--gis-ink-muted)]">
              %
            </span>
          </div>
        </div>
      </div>

      <div
        role="progressbar"
        aria-label={isEn ? 'Inference progress' : '模型推理进度'}
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={`${percent}% · ${stageLabel}`}
        className="h-2.5 w-full overflow-hidden rounded-[var(--gis-radius-pill)] bg-[var(--gis-border)]"
      >
        <div
          className="h-full rounded-[var(--gis-radius-pill)] bg-[var(--gis-accent)] transition-[width] duration-500 ease-out motion-reduce:transition-none"
          style={{ width: `${percent}%` }}
        />
      </div>

      <dl className="grid grid-cols-2 gap-2 text-[11.5px] sm:grid-cols-3">
        <div>
          <dt className="text-[var(--gis-ink-muted)]">{isEn ? 'Elapsed' : '已用时'}</dt>
          <dd className="mt-0.5 font-mono-tabular font-semibold text-[var(--gis-ink)]">
            {formatClock(elapsedSeconds)}
          </dd>
        </div>
        {etaSeconds != null && (
          <div>
            <dt className="text-[var(--gis-ink-muted)]">{isEn ? 'Remaining' : '剩余时间'}</dt>
            <dd className="mt-0.5 font-mono-tabular font-semibold text-[var(--gis-ink)]">
              {formatClock(etaSeconds)}
            </dd>
          </div>
        )}
        {patchesTotal > 0 && (
          <div>
            <dt className="text-[var(--gis-ink-muted)]">{isEn ? 'Patches' : '切片进度'}</dt>
            <dd className="mt-0.5 font-mono-tabular font-semibold text-[var(--gis-ink)]">
              {patchesDone} / {patchesTotal}
            </dd>
          </div>
        )}
      </dl>

      {scenes && scenes.length > 0 && (
        <div className="border-t border-[var(--gis-border)] pt-2">
          <div className="mb-1 text-[11px] font-medium text-[var(--gis-ink-secondary)]">
            {isEn ? 'Per-scene progress' : '各景影像预测进度'}
          </div>
          <ul className="max-h-40 space-y-1 overflow-y-auto pr-1">
            {scenes.map((scene) => (
              <li key={scene.id} className="flex items-center justify-between gap-2 text-[11.5px]">
                <span className="truncate text-[var(--gis-ink-secondary)]">{scene.label}</span>
                <span className="shrink-0 font-mono-tabular text-[var(--gis-ink-muted)]">
                  {scene.status === 'succeeded'
                    ? `✓ ${scene.total}`
                    : scene.status === 'running'
                      ? `${scene.done}/${scene.total}`
                      : scene.status === 'failed'
                        ? isEn
                          ? 'failed'
                          : '失败'
                        : isEn
                          ? 'queued'
                          : '排队中'}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {cancelError && (
        <p role="alert" className="break-words text-[11.5px] leading-relaxed text-[var(--gis-danger)]">
          {cancelError}
        </p>
      )}

      {canCancel && (
        <Button
          size="sm"
          variant="secondary"
          className="w-full"
          icon={<Square className="h-3 w-3" />}
          loading={canceling}
          onClick={() => setCancelOpen(true)}
        >
          {canceling ? (isEn ? 'Cancelling…' : '正在取消…') : isEn ? 'Cancel inference' : '取消推理'}
        </Button>
      )}

      <InputDialog
        open={cancelOpen}
        title={isEn ? 'Cancel model inference' : '取消模型推理'}
        description={
          isEn
            ? 'Unfinished patches are discarded and the task reverts to the ready state.'
            : '取消后将丢弃未完成的中间切片，任务回退至待分析状态。'
        }
        label={isEn ? 'Cancel reason (optional)' : '取消原因（可留空）'}
        variant="danger"
        confirmText={isEn ? 'Confirm cancel' : '确认取消'}
        submitting={canceling}
        onClose={() => {
          if (!canceling) setCancelOpen(false);
        }}
        onSubmit={requestCancel}
      />
    </section>
  );
}

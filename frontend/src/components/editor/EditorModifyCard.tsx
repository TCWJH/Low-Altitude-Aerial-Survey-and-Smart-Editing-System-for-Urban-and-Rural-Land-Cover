import { Trash2 } from 'lucide-react';
import type { ClassId, PolygonFeature } from '../../types/api';
import { LAND_COVER_CLASSES, LAND_COVER_MAP } from '../../constants/landCover';
import { Button } from '../ui/Button';

/**
 * 右栏「修改」卡片：几何与类别都先落草稿，点「保存修改」才一次性写库。
 *
 * 这里只负责展示与回传意图，脏状态、默认原因、顶点门控的判定都在
 * `useEditorDraft` / 页面里，组件本身不持有编辑状态。
 */
export interface EditorModifyCardProps {
  /** 无编辑权限时只渲染说明，不渲染表单 */
  editable: boolean;
  readOnlyMessage: string;
  selectedFeature: PolygonFeature | null;
  draftClassId: ClassId;
  draftReason: string;
  suggestion: string;
  geometryDirty: boolean;
  classDirty: boolean;
  dirty: boolean;
  /** 保存成功后要生成的版本号，用于按钮文案「生成 vN」 */
  baseVersion: number;
  saving: boolean;
  deleting: boolean;
  vertexCount: number;
  vertexEditEnabled: boolean;
  vertexEditThreshold: number;
  /** 缩远时列表加载的是抽稀几何，此时不允许改顶点 */
  geometryLocked: boolean;
  onSelectClass: (classId: ClassId) => void;
  onReasonChange: (reason: string) => void;
  onToggleVertexEdit: () => void;
  onSave: () => void;
  onDiscard: () => void;
  onDelete: () => void;
}

const chip = (active: boolean) =>
  `rounded-full border px-2 py-0.5 text-[10px] ${
    active
      ? 'border-accent/40 bg-accent/10 text-accent-ink'
      : 'border-line bg-surface text-ink-3'
  }`;

export function EditorModifyCard({
  editable,
  readOnlyMessage,
  selectedFeature,
  draftClassId,
  draftReason,
  suggestion,
  geometryDirty,
  classDirty,
  dirty,
  baseVersion,
  saving,
  deleting,
  vertexCount,
  vertexEditEnabled,
  vertexEditThreshold,
  geometryLocked,
  onSelectClass,
  onReasonChange,
  onToggleVertexEdit,
  onSave,
  onDiscard,
  onDelete,
}: EditorModifyCardProps) {
  if (!editable) {
    return (
      <div className="rounded border border-line bg-subtle p-2.5 text-[11.5px] leading-relaxed text-ink-2">
        {readOnlyMessage}
      </div>
    );
  }

  const fromLabel = selectedFeature
    ? LAND_COVER_MAP[selectedFeature.properties.class_id].label
    : '';
  const toLabel = LAND_COVER_MAP[draftClassId].label;
  const vertexHint = geometryLocked
    ? '抽稀视图下不可编辑，请放大到 15 级以上'
    : vertexCount > vertexEditThreshold && !vertexEditEnabled
      ? '顶点较多，已默认关闭以保证流畅'
      : vertexEditEnabled
        ? '拖动白色手柄调整边界（改动先存草稿）'
        : '已关闭';

  return (
    <div className="space-y-3 pt-1">
      <div className="rounded-lg border border-line bg-subtle px-2.5 py-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-ink">修改</span>
          {dirty ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-warning/30 bg-warning-soft px-2 py-0.5 text-[10px] font-medium text-warning">
              <span className="h-1.5 w-1.5 rounded-full bg-warning" aria-hidden="true" />
              未保存
            </span>
          ) : (
            <span className="text-[10px] text-ink-3">未修改</span>
          )}
        </div>
        <div className="mt-1.5 flex flex-wrap gap-1">
          <span className={chip(geometryDirty)}>边界{geometryDirty ? ' 已调整' : ' 未改'}</span>
          <span className={chip(classDirty)}>
            类别 {classDirty ? `${fromLabel} → ${toLabel}` : '未改'}
          </span>
        </div>
        <div className="mt-1.5 text-[10px] leading-relaxed text-ink-3">
          几何与类别一起提交只生成一个版本；不点保存不会写库。
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 rounded-lg border border-line bg-subtle px-2.5 py-2">
        <div className="min-w-0">
          <div className="text-[11px] font-medium text-ink">顶点编辑</div>
          <div className="text-[10px] leading-relaxed text-ink-3">
            该图斑 {vertexCount.toLocaleString('zh-CN')} 个顶点 · {vertexHint}
          </div>
        </div>
        <Button
          type="button"
          size="xs"
          variant={vertexEditEnabled ? 'secondary' : 'primary'}
          aria-pressed={vertexEditEnabled}
          disabled={geometryLocked}
          title={geometryLocked ? '缩远时加载的是抽稀轮廓，放大到 15 级以上才能改顶点' : undefined}
          onClick={onToggleVertexEdit}
          className="shrink-0"
        >
          {vertexEditEnabled ? '关闭' : '开启'}
        </Button>
      </div>

      <div>
        <div className="mb-2 font-medium text-ink">修正地表类别</div>
        <div className="grid grid-cols-2 gap-1.5">
          {LAND_COVER_CLASSES.map((cls) => {
            const active = draftClassId === cls.class_id;
            return (
              <button
                key={cls.class_id}
                type="button"
                aria-pressed={active}
                onClick={() => onSelectClass(cls.class_id)}
                className={`flex items-center gap-2 rounded border px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                  active
                    ? 'border-accent bg-accent/8 font-medium text-ink'
                    : 'border-line text-ink-2 hover:bg-raised'
                }`}
              >
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-[2px] border"
                  style={{ backgroundColor: cls.color, borderColor: cls.borderColor }}
                />
                <span className="flex-1 truncate">{cls.label}</span>
                <span className="font-mono-tabular text-[10px] text-ink-3">{cls.class_id}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <label
          htmlFor="edit-poly-reason"
          className="mb-1 block text-[11px] font-medium text-ink-2"
        >
          修改原因（写入版本审计日志）
        </label>
        <input
          id="edit-poly-reason"
          type="text"
          maxLength={200}
          value={draftReason}
          onChange={(e) => onReasonChange(e.target.value)}
          placeholder={suggestion || '例如：AI 误判加油站顶棚为裸地，改为建筑'}
          className="w-full rounded border border-line-strong bg-surface px-2.5 py-1.5 text-xs focus:border-accent focus:outline-none"
        />
        <div className="mt-1 text-[10px] text-ink-3">
          {suggestion
            ? `留空将记为：${suggestion}`
            : '改完边界或类别后会自动带出建议原因，可自行改写。'}
        </div>
      </div>

      <div className="flex items-center gap-2 pt-1">
        <Button
          type="button"
          size="sm"
          variant="primary"
          disabled={!dirty || saving}
          onClick={onSave}
          className="flex-1"
        >
          {saving ? '正在保存...' : dirty ? `保存修改（生成 v${baseVersion + 1}）` : '保存修改'}
        </Button>
        <Button type="button" size="sm" variant="secondary" disabled={!dirty || saving} onClick={onDiscard}>
          放弃
        </Button>
        <Button
          type="button"
          size="xs"
          variant="secondary"
          disabled={deleting}
          onClick={onDelete}
          title="删除当前地块"
          aria-label="删除当前地块"
          className="border-danger/30 px-1.5 text-danger hover:bg-danger-soft"
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

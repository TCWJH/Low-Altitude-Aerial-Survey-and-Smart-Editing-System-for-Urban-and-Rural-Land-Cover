import { ChevronLeft, Crosshair, Eye, EyeOff, Layers } from 'lucide-react';
import type { ClassId, ImageItem, PolygonFeature, ReviewIssue } from '../../types/api';
import { LAND_COVER_CLASSES, LAND_COVER_MAP } from '../../constants/landCover';
import { ReviewIssuesPanel } from '../ReviewIssuesPanel';
import { PrecisionSlider } from '../map/PrecisionSlider';
import { BASEMAP_OPTIONS, type BasemapId } from '../map/GisMapCanvas';
import { formatImageResolution } from '../../utils/geo';

export type { BasemapId };

/**
 * 地图编辑器左栏：底图/正射影像、7 类图层显隐、质检筛选、图斑级审核问题。
 *
 * 面板只读外部状态、通过回调回传意图；图层显隐与筛选的集合运算在页面里做，
 * 这样「全显/全隐/仅看」三个动作不需要把 Set 的构造逻辑也搬进来。
 */
export interface EditorLayersPanelProps {
  open: boolean;
  onCollapse: () => void;
  panelTitle: string;
  basemap: BasemapId;
  onBasemapChange: (id: BasemapId) => void;
  showOrtho: boolean;
  onShowOrthoChange: (shown: boolean) => void;
  orthoOpacity: number;
  onOrthoOpacityChange: (opacity: number) => void;
  vectorOpacity: number;
  onVectorOpacityChange: (opacity: number) => void;
  image?: ImageItem;
  showMockNote: boolean;
  visibleClasses: ReadonlySet<ClassId>;
  classCounts: ReadonlyMap<ClassId, number>;
  onToggleClass: (classId: ClassId) => void;
  onShowAllClasses: () => void;
  onHideAllClasses: () => void;
  onSoloClass: (classId: ClassId) => void;
  highlightLowConfidence: boolean;
  onHighlightLowConfidenceChange: (value: boolean) => void;
  lowConfidenceFeatures: PolygonFeature[];
  selectedId: string | null;
  onFocusFeature: (feature: PolygonFeature) => void;
  manualCount: number;
  onlyManual: boolean;
  onOnlyManualChange: (value: boolean) => void;
  taskId: string;
  selectedFeature: PolygonFeature | null;
  cursorLngLat: [number, number] | null;
  onLocateIssue: (issue: ReviewIssue) => void;
}

export function EditorLayersPanel({
  open,
  onCollapse,
  panelTitle,
  basemap,
  onBasemapChange,
  showOrtho,
  onShowOrthoChange,
  orthoOpacity,
  onOrthoOpacityChange,
  vectorOpacity,
  onVectorOpacityChange,
  image,
  showMockNote,
  visibleClasses,
  classCounts,
  onToggleClass,
  onShowAllClasses,
  onHideAllClasses,
  onSoloClass,
  highlightLowConfidence,
  onHighlightLowConfidenceChange,
  lowConfidenceFeatures,
  selectedId,
  onFocusFeature,
  manualCount,
  onlyManual,
  onOnlyManualChange,
  taskId,
  selectedFeature,
  cursorLngLat,
  onLocateIssue,
}: EditorLayersPanelProps) {
  return (
    <aside
      className={`${
        open ? 'w-[264px]' : 'w-0'
      } z-20 flex shrink-0 flex-col overflow-hidden border-r border-line bg-surface transition-[width] duration-150`}
    >
      <div className="flex h-full w-[264px] flex-col">
        <div className="flex shrink-0 items-center justify-between border-b border-line px-3.5 py-2.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
            <Layers className="h-3.5 w-3.5 text-accent-ink" />
            <span>{panelTitle}</span>
          </div>
          <button
            type="button"
            onClick={onCollapse}
            className="cursor-pointer p-1 text-ink-3 hover:text-ink"
            title="折叠左侧图层栏"
            aria-label="折叠左侧图层栏"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="gis-scroll flex-1 divide-y divide-line overflow-y-auto text-xs">
          <section className="space-y-3 p-3.5">
            <div>
              <label
                htmlFor="basemap-select"
                className="mb-1 block text-[11px] font-medium text-ink-3"
              >
                参考底图
              </label>
              <select
                id="basemap-select"
                value={basemap}
                onChange={(e) => onBasemapChange(e.target.value as BasemapId)}
                className="h-8 w-full cursor-pointer rounded border border-line-strong bg-subtle px-2.5 text-xs leading-normal focus:border-accent focus:outline-none"
              >
                {BASEMAP_OPTIONS.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-ink">
                  <input
                    type="checkbox"
                    checked={showOrtho}
                    onChange={(e) => onShowOrthoChange(e.target.checked)}
                    className="accent-[var(--gis-accent)]"
                  />
                  <span>航拍正射影像</span>
                </label>
                <span className="font-mono-tabular text-[11px] text-ink-3">
                  {Math.round(orthoOpacity * 100)}%
                </span>
              </div>
              <PrecisionSlider
                min={0}
                max={1}
                step={0.05}
                disabled={!showOrtho}
                value={orthoOpacity}
                onChange={onOrthoOpacityChange}
                label="航拍正射影像透明度"
              />
              {image && (
                <div className="font-mono-tabular text-[10.5px] leading-relaxed text-ink-3">
                  {image.crs} · {formatImageResolution(image.resolution_m)} · {image.width}×
                  {image.height}
                  {showMockNote ? ' · 演示正射图' : ''}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-ink-2">分类多边形填充透明度</span>
                <span className="font-mono-tabular text-[11px] text-ink-3">
                  {Math.round(vectorOpacity * 100)}%
                </span>
              </div>
              <PrecisionSlider
                min={0.1}
                max={0.85}
                step={0.05}
                value={vectorOpacity}
                onChange={onVectorOpacityChange}
                label="分类多边形填充透明度"
              />
            </div>
          </section>

          <section className="p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11px] font-medium text-ink-3">7 类地表覆盖图层（1..7）</span>
              <div className="flex items-center gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={onShowAllClasses}
                  className="cursor-pointer text-accent-ink hover:underline"
                >
                  全显
                </button>
                <button
                  type="button"
                  onClick={onHideAllClasses}
                  className="cursor-pointer text-ink-3 hover:text-ink"
                >
                  全隐
                </button>
              </div>
            </div>

            <div className="space-y-1">
              {LAND_COVER_CLASSES.map((cls) => {
                const visible = visibleClasses.has(cls.class_id);
                const count = classCounts.get(cls.class_id) ?? 0;
                return (
                  <div
                    key={cls.class_id}
                    className={`flex items-center justify-between rounded px-2 py-1.5 transition-colors ${
                      visible ? 'hover:bg-raised' : 'opacity-50 hover:bg-raised'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onToggleClass(cls.class_id)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                    >
                      {visible ? (
                        <Eye className="h-3.5 w-3.5 shrink-0 text-ink-2" />
                      ) : (
                        <EyeOff className="h-3.5 w-3.5 shrink-0 text-ink-3" />
                      )}
                      <span
                        className="h-3 w-3 shrink-0 rounded-[2px] border"
                        style={{ backgroundColor: cls.color, borderColor: cls.borderColor }}
                      />
                      <span className="truncate text-ink">{cls.label}</span>
                      <span className="font-mono-tabular text-[10.5px] text-ink-3">
                        {cls.class_id}
                      </span>
                    </button>

                    <div className="flex shrink-0 items-center gap-2">
                      <span className="w-5 text-right font-mono-tabular text-[11px] text-ink-2">
                        {count}
                      </span>
                      <button
                        type="button"
                        onClick={() => onSoloClass(cls.class_id)}
                        className="cursor-pointer px-1 text-[10.5px] text-ink-3 hover:text-accent-ink"
                        title={`仅看${cls.label}（再点恢复全部）`}
                      >
                        仅看
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="space-y-2.5 p-3.5">
            <div className="text-[11px] font-medium text-ink-3">质检与人工复核筛选</div>

            <label className="flex cursor-pointer items-center justify-between">
              <span className="flex items-center gap-1.5 text-ink">
                <input
                  type="checkbox"
                  checked={highlightLowConfidence}
                  onChange={(e) => onHighlightLowConfidenceChange(e.target.checked)}
                  className="accent-danger"
                />
                <span>标红低置信度 (&lt;0.50)</span>
              </span>
              <span className="font-mono-tabular text-[11px] font-medium text-danger">
                {lowConfidenceFeatures.length} 处
              </span>
            </label>

            <label className="flex cursor-pointer items-center justify-between">
              <span className="flex items-center gap-1.5 text-ink">
                <input
                  type="checkbox"
                  checked={onlyManual}
                  onChange={(e) => onOnlyManualChange(e.target.checked)}
                  className="accent-[var(--gis-accent)]"
                />
                <span>仅显示人工修正地块</span>
              </span>
              <span className="font-mono-tabular text-[11px] text-ink-2">{manualCount} 处</span>
            </label>

            {lowConfidenceFeatures.length > 0 && (
              <div className="space-y-1 pt-1.5">
                <div className="text-[11px] font-medium text-danger">待复核低置信度地块（点击定位）</div>
                {lowConfidenceFeatures.map((lf) => {
                  const cls = LAND_COVER_MAP[lf.properties.class_id];
                  return (
                    <button
                      key={lf.id}
                      type="button"
                      onClick={() => onFocusFeature(lf)}
                      className={`flex w-full cursor-pointer items-center justify-between rounded border px-2.5 py-1.5 text-left text-[11.5px] transition-colors ${
                        selectedId === lf.id
                          ? 'border-danger/30 bg-danger-soft text-danger'
                          : 'border-line bg-subtle text-ink-2 hover:border-danger/30'
                      }`}
                    >
                      <span className="flex items-center gap-1.5 truncate">
                        <Crosshair className="h-3 w-3 shrink-0 text-danger" />
                        <span>{cls.label}</span>
                        <span className="truncate font-mono-tabular text-[10.5px] text-ink-3">
                          {lf.id}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono-tabular font-medium text-danger">
                        {((lf.properties.confidence ?? 0) * 100).toFixed(0)}%
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          <section className="space-y-2.5 border-t border-line p-3.5">
            <div className="text-[11px] font-medium text-ink-3">审核问题整改</div>
            <ReviewIssuesPanel
              taskId={taskId}
              mode="edit"
              selectedFeature={selectedFeature}
              cursorLngLat={cursorLngLat}
              onLocate={onLocateIssue}
            />
          </section>
        </div>
      </div>
    </aside>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MultiPolygon, Polygon } from 'geojson';
import type { ClassId, PolygonFeature } from '../types/api';
import { LAND_COVER_MAP } from '../constants/landCover';
import type { GeometryDraftCause } from '../components/map/GisMapCanvas';

/**
 * 地图编辑器的「一次修改」草稿。
 *
 * 几何与类别都先落在这里，点「保存修改」才发一次 PATCH（后端 `PolygonUpdate`
 * 同时接受 classId 与 geometry，所以一次提交只升一个版本）。把状态收在这里，
 * 左右两栏才能各自只拿需要的字段，而不是在页面里传 30 个 props。
 */
export interface EditorDraftState {
  /** 右栏类目九宫格当前选中项（未保存前不影响地图数据） */
  draftClassId: ClassId;
  /** 用户填写的修改原因；留空保存时用 `suggestion` 兜底 */
  draftReason: string;
  /** 拖拽中的新几何；null 表示边界没改 */
  draftGeometry: Polygon | MultiPolygon | null;
  draftGeometryCause: GeometryDraftCause | null;
  geometryDirty: boolean;
  classDirty: boolean;
  dirty: boolean;
  /** 「平移地块边界；类别 植被 → 建筑」这类默认原因，随脏状态自动生成 */
  suggestion: string;
  selectClass: (classId: ClassId) => void;
  setReason: (reason: string) => void;
  /** 画布拖出/拖完顶点时调用，只落草稿、不发请求 */
  applyGeometry: (geometry: Polygon | MultiPolygon, cause: GeometryDraftCause) => void;
  /** 只丢几何，保留类别与原因（例如保存失败后回滚画布） */
  clearGeometry: () => void;
  /** 换图斑 / 保存成功 / 批量提交后复位；传 null 保留当前类目 */
  reset: (feature: PolygonFeature | null) => void;
}

export function useEditorDraft(selectedFeature: PolygonFeature | null): EditorDraftState {
  const [draftClassId, setDraftClassId] = useState<ClassId>(
    selectedFeature?.properties.class_id ?? 2,
  );
  const [draftReason, setDraftReason] = useState('');
  const [draftGeometry, setDraftGeometry] = useState<Polygon | MultiPolygon | null>(null);
  const [draftGeometryCause, setDraftGeometryCause] = useState<GeometryDraftCause | null>(null);

  const geometryDirty = draftGeometry !== null;
  const classDirty =
    !!selectedFeature && draftClassId !== selectedFeature.properties.class_id;
  const dirty = geometryDirty || classDirty;

  const suggestion = useMemo(() => {
    if (!selectedFeature || !dirty) return '';
    const fromLabel = LAND_COVER_MAP[selectedFeature.properties.class_id].label;
    const toLabel = LAND_COVER_MAP[draftClassId].label;
    const parts: string[] = [];
    if (geometryDirty) {
      parts.push(draftGeometryCause === 'drag' ? '平移地块边界' : '修正地块顶点边界');
    }
    if (classDirty) parts.push(`类别 ${fromLabel} → ${toLabel}`);
    return parts.join('；');
  }, [selectedFeature, dirty, geometryDirty, classDirty, draftGeometryCause, draftClassId]);

  const prevDirtyRef = useRef(false);
  useEffect(() => {
    // 只在"从干净变脏"的瞬间补默认原因；用户随后清空输入是自己要写，
    // 不能在这里一直回填，否则光标还没落下就被覆盖。
    if (dirty && !prevDirtyRef.current && !draftReason.trim() && suggestion) {
      setDraftReason(suggestion);
    }
    prevDirtyRef.current = dirty;
  }, [dirty, suggestion, draftReason]);

  const selectClass = useCallback((classId: ClassId) => setDraftClassId(classId), []);
  const setReason = useCallback((reason: string) => setDraftReason(reason), []);

  const applyGeometry = useCallback(
    (geometry: Polygon | MultiPolygon, cause: GeometryDraftCause) => {
      setDraftGeometry(geometry);
      setDraftGeometryCause(cause);
    },
    [],
  );

  const clearGeometry = useCallback(() => {
    setDraftGeometry(null);
    setDraftGeometryCause(null);
  }, []);

  const reset = useCallback((feature: PolygonFeature | null) => {
    if (feature) setDraftClassId(feature.properties.class_id);
    setDraftReason('');
    setDraftGeometry(null);
    setDraftGeometryCause(null);
  }, []);

  return {
    draftClassId,
    draftReason,
    draftGeometry,
    draftGeometryCause,
    geometryDirty,
    classDirty,
    dirty,
    suggestion,
    selectClass,
    setReason,
    applyGeometry,
    clearGeometry,
    reset,
  };
}

import { useEffect, useRef } from 'react';
import L from 'leaflet';
import '@geoman-io/leaflet-geoman-free';
import { MapContainer, TileLayer, ImageOverlay, useMap } from 'react-leaflet';
import type { MultiPolygon, Polygon } from 'geojson';
import { LAND_COVER_MAP } from '../../constants/landCover';
import { useUiStore } from '../../stores/uiStore';
import { chartTheme, isDarkTheme } from '../../utils/chartTheme';
import type { BBox, ImageItem, PolygonFeature } from '../../types/api';
import {
  bboxCenterLatLng,
  bboxToLeafletBounds,
  geometryToLeafletPositions,
  leafletLatLngsToGeoJSON,
  validatePolygonGeometry,
} from '../../utils/geo';

export type MapToolMode = 'select' | 'draw' | 'move' | 'erase';
export type BasemapId = 'carto' | 'osm' | 'satellite' | 'offline';

let mapTokensCache: { dark: boolean; ink: string; accent: string; danger: string } | null = null;

function mapTokens() {
  const dark = isDarkTheme();
  if (!mapTokensCache || mapTokensCache.dark !== dark) {
    const theme = chartTheme();
    const css = getComputedStyle(document.documentElement);
    mapTokensCache = {
      dark,
      ink: theme.ink,
      accent: theme.accent,
      danger: css.getPropertyValue('--gis-danger').trim(),
    };
  }
  return mapTokensCache;
}

export interface MapCommandHandle {
  zoomIn: () => void;
  zoomOut: () => void;
  fitTaskBounds: () => void;
  focusPolygon: (feature: PolygonFeature) => void;
  focusPoint: (lng: number, lat: number, zoom?: number) => void;
  cancelActiveDraw: () => void;
}

export const BASEMAP_OPTIONS: Array<{
  id: BasemapId;
  label: string;
  url?: string;
  attribution?: string;
}> = [
  {
    id: 'satellite',
    label: 'Esri 卫星底图',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri',
  },
  {
    id: 'carto',
    label: 'Carto 浅色测绘',
    url: 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',
    attribution: '&copy; OpenStreetMap &copy; CARTO',
  },
  {
    id: 'osm',
    label: 'OpenStreetMap',
    url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenStreetMap contributors',
  },
  {
    id: 'offline',
    label: '离线测绘网格',
  },
];

/** 几何草稿的来源：拖动顶点 / 整体平移；只用于生成审计原因文案 */
export type GeometryDraftCause = 'vertex' | 'drag';

interface GisMapCanvasProps {
  bbox: BBox;
  images: ImageItem[];
  imagePreviews: Record<string, string>;
  features: PolygonFeature[];
  selectedId: string | null;
  /** 批量模式下已勾选的图斑；与 selectedId 并存，但只影响样式、不启用顶点编辑 */
  selectedIds?: ReadonlySet<string>;
  /**
   * 是否允许对当前选中的图斑做顶点编辑（默认允许）。
   * 顶点手柄是一个顶点一个 DOM 节点，几千个顶点的图斑会把主线程拖死，
   * 所以上层按顶点数决定"自动开启"还是"用户显式开启"。
   */
  vertexEditEnabled?: boolean;
  hoveredId: string | null;
  toolMode: MapToolMode;
  canEdit: boolean;
  basemap: BasemapId;
  showOrtho: boolean;
  orthoOpacity: number;
  vectorOpacity: number;
  highlightLowConfidence: boolean;
  onBasemapFallback: () => void;
  onSelectFeature: (id: string | null) => void;
  onHoverFeature: (feature: PolygonFeature | null) => void;
  onCursorMove: (lngLat: [number, number] | null, zoom: number) => void;
  onViewportChange: (bbox: BBox, zoom: number) => void;
  onDrawComplete: (geometry: Polygon | MultiPolygon) => void;
  // 顶点/拖拽产生的几何改动**不直接提交**：画布只把草稿交给页面，
  // 由页面攒成一次"修改"（几何 + 类别 + 原因）再显式保存，保证一次编辑只有一个版本。
  onGeometryDraft: (
    feature: PolygonFeature,
    geometry: Polygon | MultiPolygon,
    cause: GeometryDraftCause,
  ) => void;
  onEraseFeature: (feature: PolygonFeature) => void;
  onInvalidGeometry: (message: string) => void;
  commandRef: React.MutableRefObject<MapCommandHandle | null>;
}

/**
 * 本地离线测绘网格图层（无外部网络依赖，外部瓦片失败时自动回退）
 */
function OfflineSurveyGridLayer({ active, isDark }: { active: boolean; isDark: boolean }) {
  const map = useMap();

  useEffect(() => {
    if (!active) return;

    const palette = chartTheme();

    const GridLayer = L.GridLayer.extend({
      createTile(coords: L.Coords) {
        const tile = document.createElement('canvas');
        const size = this.getTileSize();
        tile.width = size.x;
        tile.height = size.y;
        const ctx = tile.getContext('2d');
        if (ctx) {
          ctx.fillStyle = palette.surfaceSubtle;
          ctx.fillRect(0, 0, size.x, size.y);

          ctx.strokeStyle = palette.grid;
          ctx.lineWidth = 1;
          for (let p = 64; p < size.x; p += 64) {
            ctx.beginPath();
            ctx.moveTo(p + 0.5, 0);
            ctx.lineTo(p + 0.5, size.y);
            ctx.moveTo(0, p + 0.5);
            ctx.lineTo(size.x, p + 0.5);
            ctx.stroke();
          }

          ctx.strokeStyle = palette.border;
          ctx.strokeRect(0.5, 0.5, size.x - 1, size.y - 1);

          ctx.fillStyle = palette.inkMuted;
          ctx.font = '10px "IBM Plex Mono", monospace';
          ctx.fillText(`Z${coords.z} · ${coords.x},${coords.y}`, 8, 16);
        }
        return tile;
      },
    });

    const layer = new (GridLayer as unknown as new () => L.GridLayer)();
    layer.addTo(map);
    return () => {
      map.removeLayer(layer);
    };
  }, [active, isDark, map]);

  return null;
}

/**
 * 图斑样式只依赖"选中/勾选/悬停/透明度"这些轻量状态。
 * 抽成纯函数后，样式变化只需给已有图层 setStyle，不必整层重建——
 * 重建 159 个 SVG 多边形会让悬停和拖动明显掉帧。
 */
function resolvePolygonStyle(
  feature: PolygonFeature,
  state: {
    selected: boolean;
    batchSelected: boolean;
    hovered: boolean;
    eraseHover: boolean;
    lowConfidence: boolean;
    vectorOpacity: number;
  },
): L.PathOptions {
  const meta = LAND_COVER_MAP[feature.properties.class_id];
  const highlighted = state.selected || state.batchSelected;
  const opacity = state.vectorOpacity;
  const tokens = mapTokens();
  return {
    color: state.eraseHover
      ? tokens.danger
      : highlighted
        ? tokens.ink
        : state.lowConfidence
          ? tokens.danger
          : meta.borderColor,
    weight: highlighted
      ? 2.6
      : state.eraseHover
        ? 2.4
        : state.lowConfidence
          ? 2.2
          : state.hovered
            ? 2
            : 1.2,
    dashArray: state.eraseHover
      ? '6 4'
      : state.lowConfidence && !highlighted
        ? '5 4'
        : undefined,
    fillColor: state.eraseHover ? tokens.danger : meta.color,
    fillOpacity: highlighted
      ? Math.min(0.82, opacity + 0.16)
      : state.hovered
        ? Math.min(0.78, opacity + 0.1)
        : opacity,
  };
}

/**
 * 内部 Leaflet + Geoman 引擎桥接组件：
 * - 统一处理 Geoman 画笔 / 顶点编辑 / 移动 / 橡皮
 * - 仅在此地图层完成 EPSG:4326 [lng, lat] <-> Leaflet [lat, lng] 转换
 */
function GeomanVectorController({
  bbox,
  features,
  selectedId,
  selectedIds,
  hoveredId,
  toolMode,
  canEdit,
  vertexEditEnabled = true,
  vectorOpacity,
  highlightLowConfidence,
  onSelectFeature,
  onHoverFeature,
  onCursorMove,
  onViewportChange,
  onDrawComplete,
  onGeometryDraft,
  onEraseFeature,
  onInvalidGeometry,
  commandRef,
  isDark,
}: Omit<
  GisMapCanvasProps,
  'images' | 'imagePreviews' | 'basemap' | 'showOrtho' | 'orthoOpacity' | 'onBasemapFallback'
> & { isDark: boolean }) {
  const map = useMap();
  const groupRef = useRef<L.FeatureGroup | null>(null);
  const layersByIdRef = useRef<Map<string, L.Polygon>>(new Map());
  const featureByIdRef = useRef<Map<string, PolygonFeature>>(new Map());
  const geometryDraftTimersRef = useRef<Map<string, number>>(new Map());
  const callbacksRef = useRef({
    onSelectFeature,
    onHoverFeature,
    onCursorMove,
    onViewportChange,
    onDrawComplete,
    onGeometryDraft,
    onEraseFeature,
    onInvalidGeometry,
  });
  callbacksRef.current = {
    onSelectFeature,
    onHoverFeature,
    onCursorMove,
    onViewportChange,
    onDrawComplete,
    onGeometryDraft,
    onEraseFeature,
    onInvalidGeometry,
  };

  // 图层只重建一次（依赖 features），但点击行为必须跟着"当前工具/能否编辑"走：
  // 否则切到橡皮后不移动视角就点不出删除（闭包捕获的是建图层时的旧值）。
  const interactionRef = useRef({ canEdit, toolMode });
  interactionRef.current = { canEdit, toolMode };

  // Configure Geoman global options once & bind map events
  useEffect(() => {
    const group = L.featureGroup().addTo(map);
    groupRef.current = group;

    if (map.pm) {
      map.pm.setLang('zh');
      map.pm.setGlobalOptions({
        snappable: true,
        snapDistance: 12,
        allowSelfIntersection: false,
      });
    }

    const reportViewport = () => {
      const b = map.getBounds();
      callbacksRef.current.onViewportChange(
        [
          Number(b.getWest().toFixed(6)),
          Number(b.getSouth().toFixed(6)),
          Number(b.getEast().toFixed(6)),
          Number(b.getNorth().toFixed(6)),
        ],
        map.getZoom(),
      );
    };

    // 光标位置只用来更新底部状态条，没必要每一帧都 setState：
    // mousemove 在 Leaflet 里是 60Hz，整页（含上百个图斑与右侧检查器）跟着重渲染就是卡顿的主因。
    let lastCursorAt = 0;
    let lastCursorKey = '';
    const handleMouseMove = (e: L.LeafletMouseEvent) => {
      const now = performance.now();
      if (now - lastCursorAt < 100) return;
      const lng = Number(e.latlng.lng.toFixed(6));
      const lat = Number(e.latlng.lat.toFixed(6));
      const key = `${lng},${lat}`;
      if (key === lastCursorKey) return;
      lastCursorAt = now;
      lastCursorKey = key;
      callbacksRef.current.onCursorMove([lng, lat], map.getZoom());
    };
    const handleMouseOut = () => {
      callbacksRef.current.onCursorMove(null, map.getZoom());
    };
    const handleMapClick = (e: L.LeafletMouseEvent) => {
      // Clear selection when clicking empty space in select mode
      const target = e.originalEvent.target as HTMLElement | null;
      if (target && target.classList.contains('leaflet-container')) {
        callbacksRef.current.onSelectFeature(null);
      }
    };

    map.on('mousemove', handleMouseMove);
    map.on('mouseout', handleMouseOut);
    map.on('moveend', reportViewport);
    map.on('zoomend', reportViewport);
    map.on('click', handleMapClick);

    // Initial fit to task bbox
    map.fitBounds(bboxToLeafletBounds(bbox), { padding: [36, 36], maxZoom: 18 });
    reportViewport();

    return () => {
      map.off('mousemove', handleMouseMove);
      map.off('mouseout', handleMouseOut);
      map.off('moveend', reportViewport);
      map.off('zoomend', reportViewport);
      map.off('click', handleMapClick);
      map.removeLayer(group);
      groupRef.current = null;
      layersByIdRef.current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, bbox.join(',')]);

  // Expose imperative map commands to parent toolbar
  useEffect(() => {
    commandRef.current = {
      zoomIn: () => map.zoomIn(),
      zoomOut: () => map.zoomOut(),
      fitTaskBounds: () =>
        map.fitBounds(bboxToLeafletBounds(bbox), { padding: [36, 36], maxZoom: 17 }),
      focusPolygon: (feature: PolygonFeature) => {
        const layer = layersByIdRef.current.get(feature.id);
        if (layer) {
          map.fitBounds(layer.getBounds(), { padding: [80, 80], maxZoom: 17 });
        }
      },
      focusPoint: (lng: number, lat: number, zoom = 18) => {
        map.setView([lat, lng], zoom);
      },
      cancelActiveDraw: () => {
        if (map.pm?.globalDrawModeEnabled()) {
          map.pm.disableDraw();
        }
      },
    };
    return () => {
      commandRef.current = null;
    };
  }, [map, bbox, commandRef]);

  // Sync cursor class on map container
  useEffect(() => {
    const el = map.getContainer();
    el.classList.remove('gis-cursor-draw', 'gis-cursor-erase', 'gis-cursor-move');
    if (canEdit && toolMode === 'draw') el.classList.add('gis-cursor-draw');
    if (canEdit && toolMode === 'erase') el.classList.add('gis-cursor-erase');
    if (canEdit && toolMode === 'move') el.classList.add('gis-cursor-move');
  }, [map, toolMode, canEdit]);

  // Handle Geoman Draw Mode ('B')
  useEffect(() => {
    if (!map.pm) return;

    const handlePmCreate = (e: { layer: L.Layer }) => {
      const createdLayer = e.layer as L.Polygon;
      // Remove temporary Geoman layer immediately; persisted polygon renders via React state
      map.removeLayer(createdLayer);
      try {
        const geom = leafletLatLngsToGeoJSON(createdLayer.getLatLngs());
        const check = validatePolygonGeometry(geom);
        if (!check.valid) {
          callbacksRef.current.onInvalidGeometry(check.reason ?? '绘制多边形几何非法');
          return;
        }
        callbacksRef.current.onDrawComplete(geom);
      } catch (err) {
        callbacksRef.current.onInvalidGeometry(
          err instanceof Error ? err.message : '无法解析绘制几何',
        );
      }
    };

    map.on('pm:create', handlePmCreate as L.LeafletEventHandlerFn);

    if (canEdit && toolMode === 'draw') {
      const accent = mapTokens().accent;
      map.pm.enableDraw('Polygon', {
        snappable: true,
        snapDistance: 12,
        allowSelfIntersection: false,
        finishOn: 'dblclick',
        pathOptions: {
          color: accent,
          weight: 2,
          fillColor: accent,
          fillOpacity: 0.18,
        },
        templineStyle: { color: accent, weight: 2, radius: 4 },
        hintlineStyle: { color: accent, weight: 1.5, dashArray: [5, 5] },
      });
    } else if (map.pm.globalDrawModeEnabled()) {
      map.pm.disableDraw();
    }

    return () => {
      map.off('pm:create', handlePmCreate as L.LeafletEventHandlerFn);
      if (map.pm?.globalDrawModeEnabled()) {
        map.pm.disableDraw();
      }
    };
  }, [map, toolMode, canEdit]);

  // Render & synchronize polygon layers + Geoman vertex editing ('S') and dragging ('M')
  useEffect(() => {
    const group = groupRef.current;
    if (!group) return;

    // Clear existing layers cleanly
    layersByIdRef.current.forEach((layer) => {
      if (layer.pm) {
        if (layer.pm.enabled()) layer.pm.disable();
        if (layer.pm.layerDragEnabled()) layer.pm.disableLayerDrag();
      }
    });
    group.clearLayers();
    layersByIdRef.current.clear();
    featureByIdRef.current.clear();

    for (const feature of features) {
      const positions = geometryToLeafletPositions(feature.geometry);
      const isSelected = feature.id === selectedId;
      const isBatchSelected = selectedIds?.has(feature.id) ?? false;
      const isHovered = feature.id === hoveredId;

      const layer = L.polygon(
        positions,
        resolvePolygonStyle(feature, {
          selected: isSelected,
          batchSelected: isBatchSelected,
          hovered: isHovered,
          eraseHover: canEdit && toolMode === 'erase' && isHovered,
          lowConfidence:
            highlightLowConfidence &&
            feature.properties.confidence !== null &&
            feature.properties.confidence < 0.5,
          vectorOpacity,
        }),
      );

      layer.on('mouseover', () => {
        callbacksRef.current.onHoverFeature(feature);
      });
      layer.on('mouseout', () => {
        callbacksRef.current.onHoverFeature(null);
      });
      layer.on('click', (e: L.LeafletMouseEvent) => {
        L.DomEvent.stopPropagation(e);
        const { canEdit: editable, toolMode: mode } = interactionRef.current;
        if (editable && mode === 'erase') {
          callbacksRef.current.onEraseFeature(feature);
          return;
        }
        callbacksRef.current.onSelectFeature(feature.id);
      });

      layer.addTo(group);
      layersByIdRef.current.set(feature.id, layer);
      featureByIdRef.current.set(feature.id, feature);

      // 顶点编辑 / 拖拽只产出"草稿"：Geoman 的 pm:edit 会在拖动过程中反复触发，
      // 但这里既不请求也不升版本，只把最新几何交给页面草稿。
      // 版本由页面在用户点「保存修改」时一次生成（几何 + 类别 + 原因同一个事务）。
      //
      // pm:edit 用 300ms 防抖，避免拖动过程里每帧都 setState 重渲染整页；
      // 拖动结束类事件（pm:vertexdragend / pm:markerdragend / pm:dragend）必须**立即**落草稿，
      // 否则用户拖完马上点「保存修改」，会读到 300ms 前的旧几何（保存按钮看似没保存边界）。
      const emitGeometryDraft = (cause: GeometryDraftCause) => {
        try {
          const newGeom = leafletLatLngsToGeoJSON(layer.getLatLngs());
          const check = validatePolygonGeometry(newGeom);
          if (!check.valid) {
            callbacksRef.current.onInvalidGeometry(check.reason ?? '顶点编辑导致几何非法');
            return;
          }
          callbacksRef.current.onGeometryDraft(feature, newGeom, cause);
        } catch (err) {
          callbacksRef.current.onInvalidGeometry(
            err instanceof Error ? err.message : '无法解析编辑后的几何',
          );
        }
      };

      const bindGeometryDraft = (cause: GeometryDraftCause, immediate = false) => {
        const timers = geometryDraftTimersRef.current;
        const previous = timers.get(feature.id);
        if (previous) window.clearTimeout(previous);
        if (immediate) {
          timers.delete(feature.id);
          emitGeometryDraft(cause);
          return;
        }
        const timer = window.setTimeout(() => {
          timers.delete(feature.id);
          emitGeometryDraft(cause);
        }, 300);
        timers.set(feature.id, timer);
      };
      layer.on('pm:edit', () => bindGeometryDraft('vertex'));
      layer.on('pm:dragend', () => bindGeometryDraft('drag', true));
      layer.on('pm:update', () => bindGeometryDraft('vertex', true));
      // Geoman 3.x：拖顶点手柄结束时只发 pm:markerdragend（不同版本里还有 pm:vertexdragend）；
      // 点边中点新增顶点 / 删除顶点分别是 pm:vertexadded / pm:vertexremoved。
      layer.on('pm:markerdragend', () => bindGeometryDraft('vertex', true));
      layer.on('pm:vertexdragend', () => bindGeometryDraft('vertex', true));
      layer.on('pm:vertexadded', () => bindGeometryDraft('vertex', true));
      layer.on('pm:vertexremoved', () => bindGeometryDraft('vertex', true));
    }
  }, [features, isDark]);

  // 只更新样式：选中、勾选、悬停、透明度、低置信度高亮都不需要重建图层
  useEffect(() => {
    layersByIdRef.current.forEach((layer, id) => {
      const feature = featureByIdRef.current.get(id);
      if (!feature) return;
      layer.setStyle(
        resolvePolygonStyle(feature, {
          selected: id === selectedId,
          batchSelected: selectedIds?.has(id) ?? false,
          hovered: id === hoveredId,
          eraseHover: canEdit && toolMode === 'erase' && id === hoveredId,
          lowConfidence:
            highlightLowConfidence &&
            feature.properties.confidence !== null &&
            feature.properties.confidence < 0.5,
          vectorOpacity,
        }),
      );
    });
  }, [
    features,
    selectedId,
    selectedIds,
    hoveredId,
    toolMode,
    canEdit,
    vectorOpacity,
    highlightLowConfidence,
    isDark,
  ]);

  // 顶点编辑只挂在"单选"的那一个图层上；切换选择时先把其他图层的编辑态关掉，
  // 否则停在上一个图斑上的 Geoman 顶点手柄会残留在画面上（看起来像两个都在编辑）。
  // 性能相关的两个开关：
  // - allowSelfIntersection: true —— 关掉自相交检测（它随顶点数 O(n²) 增长，拖动时每帧都算）；
  //   几何合法性在提交前由 validatePolygonGeometry 兜底，非法就不提交。
  // - snappable: false —— 吸附会扫描所有图层的顶点，图斑多时同样是每帧全表扫描。
  useEffect(() => {
    const wantEdit = canEdit && toolMode === 'select' && vertexEditEnabled;
    layersByIdRef.current.forEach((layer, id) => {
      if (!layer.pm) return;
      const shouldEnable = wantEdit && id === selectedId;
      if (shouldEnable && !layer.pm.enabled()) {
        layer.pm.enable({ allowSelfIntersection: true, snappable: false });
      } else if (!shouldEnable && layer.pm.enabled()) {
        layer.pm.disable();
      }
      const shouldDrag = canEdit && toolMode === 'move';
      if (shouldDrag && !layer.pm.layerDragEnabled()) {
        layer.pm.enableLayerDrag();
      } else if (!shouldDrag && layer.pm.layerDragEnabled()) {
        layer.pm.disableLayerDrag();
      }
    });
  }, [features, selectedId, toolMode, canEdit, vertexEditEnabled]);

  // 卸载时清掉待提交的几何防抖定时器，避免组件已经不在还去 PATCH
  useEffect(() => {
    const timers = geometryDraftTimersRef.current;
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      timers.clear();
    };
  }, []);

  return null;
}

export function GisMapCanvas(props: GisMapCanvasProps) {
  const tileErrorCountRef = useRef(0);
  const theme = useUiStore((s) => s.theme);
  const isDark = theme === 'dark';
  const center = bboxCenterLatLng(props.bbox);
  const activeBasemap = BASEMAP_OPTIONS.find((b) => b.id === props.basemap);
  const resolvedTileUrl =
    props.basemap === 'carto' && isDark
      ? 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png'
      : activeBasemap?.url;

  useEffect(() => {
    tileErrorCountRef.current = 0;
  }, [props.basemap, isDark]);

  return (
    <MapContainer
      zoomAnimation={false}
      center={center}
      zoom={16}
      maxZoom={20}
      minZoom={3}
      zoomControl={false}
      className="w-full h-full z-0"
    >
      {props.basemap !== 'offline' && resolvedTileUrl ? (
        <TileLayer
          key={`${props.basemap}-${isDark ? 'dark' : 'light'}`}
          url={resolvedTileUrl}
          attribution={activeBasemap?.attribution}
          maxZoom={20}
          eventHandlers={{
            tileerror: () => {
              tileErrorCountRef.current += 1;
              if (tileErrorCountRef.current === 4) {
                props.onBasemapFallback();
              }
            },
          }}
        />
      ) : null}

      <OfflineSurveyGridLayer active={props.basemap === 'offline'} isDark={isDark} />

      {/* Synthetic / real GeoTIFF preview image overlays (aligned to EPSG:4326 bbox) */}
      {props.showOrtho &&
        props.images.map((img) => {
          const url = props.imagePreviews[img.id];
          if (!url) return null;
          return (
            <ImageOverlay
              key={img.id}
              url={url}
              bounds={bboxToLeafletBounds(img.bbox)}
              opacity={props.orthoOpacity}
              zIndex={200}
            />
          );
        })}

      <GeomanVectorController
        bbox={props.bbox}
        features={props.features}
        selectedId={props.selectedId}
        selectedIds={props.selectedIds}
        hoveredId={props.hoveredId}
        toolMode={props.toolMode}
        canEdit={props.canEdit}
        vertexEditEnabled={props.vertexEditEnabled}
        vectorOpacity={props.vectorOpacity}
        highlightLowConfidence={props.highlightLowConfidence}
        onSelectFeature={props.onSelectFeature}
        onHoverFeature={props.onHoverFeature}
        onCursorMove={props.onCursorMove}
        onViewportChange={props.onViewportChange}
        onDrawComplete={props.onDrawComplete}
        onGeometryDraft={props.onGeometryDraft}
        onEraseFeature={props.onEraseFeature}
        onInvalidGeometry={props.onInvalidGeometry}
        commandRef={props.commandRef}
        isDark={isDark}
      />
    </MapContainer>
  );
}

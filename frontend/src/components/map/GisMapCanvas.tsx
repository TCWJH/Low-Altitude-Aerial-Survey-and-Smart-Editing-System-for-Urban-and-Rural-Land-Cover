import { useEffect, useRef } from 'react';
import L from 'leaflet';
import '@geoman-io/leaflet-geoman-free';
import { MapContainer, TileLayer, ImageOverlay, useMap } from 'react-leaflet';
import type { MultiPolygon, Polygon } from 'geojson';
import { LAND_COVER_MAP } from '../../constants/landCover';
import { useUiStore } from '../../stores/uiStore';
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

interface GisMapCanvasProps {
  bbox: BBox;
  images: ImageItem[];
  imagePreviews: Record<string, string>;
  features: PolygonFeature[];
  selectedId: string | null;
  /** 批量模式下已勾选的图斑；与 selectedId 并存，但只影响样式、不启用顶点编辑 */
  selectedIds?: ReadonlySet<string>;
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
  onGeometryCommit: (
    feature: PolygonFeature,
    geometry: Polygon | MultiPolygon,
    defaultReason: string,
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

    const GridLayer = L.GridLayer.extend({
      createTile(coords: L.Coords) {
        const tile = document.createElement('canvas');
        const size = this.getTileSize();
        tile.width = size.x;
        tile.height = size.y;
        const ctx = tile.getContext('2d');
        if (ctx) {
          ctx.fillStyle = isDark ? '#0F141C' : '#EEF2F6';
          ctx.fillRect(0, 0, size.x, size.y);

          ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.14)' : 'rgba(148, 163, 184, 0.22)';
          ctx.lineWidth = 1;
          for (let p = 64; p < size.x; p += 64) {
            ctx.beginPath();
            ctx.moveTo(p + 0.5, 0);
            ctx.lineTo(p + 0.5, size.y);
            ctx.moveTo(0, p + 0.5);
            ctx.lineTo(size.x, p + 0.5);
            ctx.stroke();
          }

          ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.26)' : 'rgba(100, 116, 139, 0.35)';
          ctx.strokeRect(0.5, 0.5, size.x - 1, size.y - 1);

          ctx.fillStyle = isDark ? 'rgba(148, 163, 184, 0.55)' : 'rgba(100, 116, 139, 0.45)';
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
  vectorOpacity,
  highlightLowConfidence,
  onSelectFeature,
  onHoverFeature,
  onCursorMove,
  onViewportChange,
  onDrawComplete,
  onGeometryCommit,
  onEraseFeature,
  onInvalidGeometry,
  commandRef,
}: Omit<
  GisMapCanvasProps,
  'images' | 'imagePreviews' | 'basemap' | 'showOrtho' | 'orthoOpacity' | 'onBasemapFallback'
>) {
  const map = useMap();
  const groupRef = useRef<L.FeatureGroup | null>(null);
  const layersByIdRef = useRef<Map<string, L.Polygon>>(new Map());
  const callbacksRef = useRef({
    onSelectFeature,
    onHoverFeature,
    onCursorMove,
    onViewportChange,
    onDrawComplete,
    onGeometryCommit,
    onEraseFeature,
    onInvalidGeometry,
  });
  callbacksRef.current = {
    onSelectFeature,
    onHoverFeature,
    onCursorMove,
    onViewportChange,
    onDrawComplete,
    onGeometryCommit,
    onEraseFeature,
    onInvalidGeometry,
  };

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

    const handleMouseMove = (e: L.LeafletMouseEvent) => {
      callbacksRef.current.onCursorMove(
        [Number(e.latlng.lng.toFixed(6)), Number(e.latlng.lat.toFixed(6))],
        map.getZoom(),
      );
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
      map.pm.enableDraw('Polygon', {
        snappable: true,
        snapDistance: 12,
        allowSelfIntersection: false,
        finishOn: 'dblclick',
        pathOptions: {
          color: '#0E5A8A',
          weight: 2,
          fillColor: '#0E5A8A',
          fillOpacity: 0.18,
        },
        templineStyle: { color: '#0E5A8A', weight: 2, radius: 4 },
        hintlineStyle: { color: '#0E5A8A', weight: 1.5, dashArray: [5, 5] },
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

    for (const feature of features) {
      const meta = LAND_COVER_MAP[feature.properties.class_id];
      const isSelected = feature.id === selectedId;
      // 批量勾选只换高亮样式；顶点编辑仍只挂在单选 selectedId 上，避免误改多个图形
      const isBatchSelected = selectedIds?.has(feature.id) ?? false;
      const isHighlighted = isSelected || isBatchSelected;
      const isHovered = feature.id === hoveredId;
      const isLowConf =
        highlightLowConfidence &&
        feature.properties.confidence !== null &&
        feature.properties.confidence < 0.5;

      const positions = geometryToLeafletPositions(feature.geometry);
      const isEraseHighlight = canEdit && toolMode === 'erase' && isHovered;

      const layer = L.polygon(positions, {
        color: isEraseHighlight
          ? '#BE123C'
          : isHighlighted
            ? '#0F172A'
            : isLowConf
              ? '#DC2626'
              : meta.borderColor,
        weight: isHighlighted ? 2.6 : isEraseHighlight ? 2.4 : isLowConf ? 2.2 : isHovered ? 2 : 1.2,
        dashArray: isEraseHighlight ? '6 4' : isLowConf && !isHighlighted ? '5 4' : undefined,
        fillColor: isEraseHighlight ? '#E11D48' : meta.color,
        fillOpacity: isHighlighted
          ? Math.min(0.82, vectorOpacity + 0.16)
          : isHovered
            ? Math.min(0.78, vectorOpacity + 0.1)
            : vectorOpacity,
      });

      layer.on('mouseover', () => {
        callbacksRef.current.onHoverFeature(feature);
      });
      layer.on('mouseout', () => {
        callbacksRef.current.onHoverFeature(null);
      });
      layer.on('click', (e: L.LeafletMouseEvent) => {
        L.DomEvent.stopPropagation(e);
        if (canEdit && toolMode === 'erase') {
          callbacksRef.current.onEraseFeature(feature);
          return;
        }
        callbacksRef.current.onSelectFeature(feature.id);
      });

      layer.addTo(group);
      layersByIdRef.current.set(feature.id, layer);

      // Enable Geoman vertex editing on selected polygon in Select mode ('S')
      if (canEdit && toolMode === 'select' && isSelected && layer.pm) {
        layer.pm.enable({
          allowSelfIntersection: false,
          snappable: true,
          snapDistance: 12,
        });
        layer.on('pm:edit', () => {
          try {
            const newGeom = leafletLatLngsToGeoJSON(layer.getLatLngs());
            const check = validatePolygonGeometry(newGeom);
            if (!check.valid) {
              callbacksRef.current.onInvalidGeometry(check.reason ?? '顶点编辑导致几何非法');
              return;
            }
            callbacksRef.current.onGeometryCommit(feature, newGeom, '调整多边形顶点边界');
          } catch (err) {
            callbacksRef.current.onInvalidGeometry(
              err instanceof Error ? err.message : '无法解析编辑后的几何',
            );
          }
        });
      }

      // Enable Geoman layer dragging on all polygons in Move mode ('M')
      if (canEdit && toolMode === 'move' && layer.pm) {
        layer.pm.enableLayerDrag();
        layer.on('pm:dragend', () => {
          try {
            const newGeom = leafletLatLngsToGeoJSON(layer.getLatLngs());
            const check = validatePolygonGeometry(newGeom);
            if (!check.valid) {
              callbacksRef.current.onInvalidGeometry(check.reason ?? '移动后几何非法');
              return;
            }
            callbacksRef.current.onGeometryCommit(feature, newGeom, '平移多边形位置');
          } catch (err) {
            callbacksRef.current.onInvalidGeometry(
              err instanceof Error ? err.message : '无法解析移动后的几何',
            );
          }
        });
      }
    }
  }, [
    features,
    selectedId,
    selectedIds,
    hoveredId,
    toolMode,
    canEdit,
    vectorOpacity,
    highlightLowConfidence,
  ]);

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
        vectorOpacity={props.vectorOpacity}
        highlightLowConfidence={props.highlightLowConfidence}
        onSelectFeature={props.onSelectFeature}
        onHoverFeature={props.onHoverFeature}
        onCursorMove={props.onCursorMove}
        onViewportChange={props.onViewportChange}
        onDrawComplete={props.onDrawComplete}
        onGeometryCommit={props.onGeometryCommit}
        onEraseFeature={props.onEraseFeature}
        onInvalidGeometry={props.onInvalidGeometry}
        commandRef={props.commandRef}
      />
    </MapContainer>
  );
}

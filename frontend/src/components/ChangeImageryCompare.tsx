import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { ChevronsLeftRight, Maximize2 } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { geoJSON, type LatLngBounds, type Map as LeafletMap } from 'leaflet';
import { GeoJSON, ImageOverlay, MapContainer, Pane, ScaleControl, useMap } from 'react-leaflet';
import { imagesApi } from '../api/endpoints';
import type { Surface } from '../api/surveyTools';
import type { ImageItem, Task } from '../types/api';
import { bboxToLeafletBounds } from '../utils/geo';
import './ChangeImageryCompare.css';

function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

interface ChangeImageryCompareProps {
  baseline: Task;
  comparison: Task;
  scope: Surface;
  focus?: Surface;
  children?: ReactNode;
}

const fitOptions = { padding: [28, 28] as [number, number], maxZoom: 21, animate: false };

function useImagery(taskId: string, scopeBounds: LatLngBounds) {
  const query = useQuery({ queryKey: ['images', taskId], queryFn: () => imagesApi.list(taskId) });
  const images = useMemo(() => {
    if (!scopeBounds.isValid()) return [];
    return query.data?.items.filter(({ bbox: [west, south, east, north] }) =>
      west <= scopeBounds.getEast() && east >= scopeBounds.getWest()
        && south <= scopeBounds.getNorth() && north >= scopeBounds.getSouth()) ?? [];
  }, [query.data, scopeBounds]);
  const [previews, setPreviews] = useState<{ images: ImageItem[]; urls: Record<string, string | null> }>();
  const urls = previews?.images === images ? previews.urls : {};

  useEffect(() => {
    let mounted = true;
    const allocated = new Set<string>();
    function record(image: ImageItem, url: string | null) {
      if (!mounted) {
        if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
        return;
      }
      if (url?.startsWith('blob:')) allocated.add(url);
      setPreviews((previous) => ({
        images, urls: { ...(previous?.images === images ? previous.urls : {}), [image.id]: url },
      }));
    }

    for (const image of images) {
      void imagesApi.getPreviewUrl(image).then(
        (url) => record(image, url),
        () => record(image, null),
      );
    }
    return () => {
      mounted = false;
      for (const url of allocated) URL.revokeObjectURL(url);
    };
  }, [images]);

  const loaded = Object.values(urls).filter(Boolean).length;
  const failed = Object.values(urls).filter((url) => url === null).length;
  const problem = query.isError ? '无法读取影像'
    : !query.isPending && images.length === 0 ? '共同范围内暂无影像'
    : failed > 0 ? `${failed} 景预览失败` : '';
  const status = query.isPending ? '正在读取影像' : `${loaded} / ${images.length} 景`;
  return { images, urls, problem, status };
}

function PaneClip({ name, side, split }: { name: string; side: 'left' | 'right'; split: number }) {
  const map = useMap();
  useEffect(() => {
    const pane = map.getPane(name);
    if (!pane) return;
    function sync() {
      if (!pane) return;
      const viewport = map.getSize();
      // Clip in layer coordinates so the divide stays fixed while Leaflet pans the map pane.
      const origin = map.containerPointToLayerPoint([0, 0]);
      const edge = origin.x + viewport.x * split / 100;
      const bottom = origin.y + viewport.y;
      const left = side === 'left' ? origin.x : edge;
      const right = side === 'left' ? edge : origin.x + viewport.x;
      pane.style.clipPath = `polygon(${left}px ${origin.y}px, ${right}px ${origin.y}px, ${right}px ${bottom}px, ${left}px ${bottom}px)`;
    }
    sync();
    map.on('move zoom resize', sync);
    return () => {
      map.off('move zoom resize', sync);
    };
  }, [map, name, side, split]);
  return null;
}

function FitComparison({ scopeBounds, focus }: { scopeBounds: LatLngBounds; focus?: Surface }) {
  const map = useMap();
  useEffect(() => {
    const selection = focus ? geoJSON(focus).getBounds() : scopeBounds;
    if (selection.isValid()) map.fitBounds(selection, fitOptions);
  }, [map, focus, scopeBounds]);
  return null;
}

export function ChangeImageryCompare({ baseline, comparison, scope, focus, children }: ChangeImageryCompareProps) {
  const [split, setSplit] = useState(50);
  const sliderId = useId();
  const map = useRef<LeafletMap>(null);
  const frame = useRef<HTMLDivElement>(null);
  const scopeBounds = useMemo(() => geoJSON(scope).getBounds(), [scope]);
  const before = useImagery(baseline.id, scopeBounds);
  const after = useImagery(comparison.id, scopeBounds);

  const setSplitFromPointer = useCallback((clientX: number) => {
    const box = frame.current?.getBoundingClientRect();
    if (box?.width) setSplit(Math.round(Math.max(0, Math.min(100, (clientX - box.left) / box.width * 100))));
  }, []);

  function dragStart(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setSplitFromPointer(event.clientX);
  }

  if (!scopeBounds.isValid()) return <p className="text-sm text-ink-2">共同范围暂无可定位的几何。</p>;
  return <div className="imagery-compare">
    <div ref={frame} className="imagery-compare-frame" style={{ '--compare-split': `${split}%` } as CSSProperties}>
      <MapContainer ref={map} bounds={scopeBounds} boundsOptions={fitOptions} maxZoom={23} zoomSnap={0.25}
        zoomAnimation={false} fadeAnimation={false} markerZoomAnimation={false}
        className="survey-imagery-map imagery-compare-map">
        <Pane name="swipe-baseline" style={{ zIndex: 300, pointerEvents: 'none', clipPath: 'inset(0 100% 0 0)' }}>
          <PaneClip name="swipe-baseline" side="left" split={split} />
          {before.images.map((image) => before.urls[image.id] && <ImageOverlay key={image.id}
            url={before.urls[image.id]!} bounds={bboxToLeafletBounds(image.bbox)} />)}
        </Pane>
        <Pane name="swipe-comparison" style={{ zIndex: 310, pointerEvents: 'none', clipPath: 'inset(0 100% 0 0)' }}>
          <PaneClip name="swipe-comparison" side="right" split={split} />
          {after.images.map((image) => after.urls[image.id] && <ImageOverlay key={image.id}
            url={after.urls[image.id]!} bounds={bboxToLeafletBounds(image.bbox)} />)}
        </Pane>
        <ScaleControl position="bottomleft" imperial={false} />
        {children ?? <GeoJSON data={scope} interactive={false}
          style={{ color: token('--gis-on-accent'), dashArray: '6 5', fill: false, weight: 2 }} />}
        <FitComparison scopeBounds={scopeBounds} focus={focus} />
      </MapContainer>
      <div aria-hidden="true" className="imagery-compare-period imagery-compare-period-before">基期影像</div>
      <div aria-hidden="true" className="imagery-compare-period imagery-compare-period-after">对照期影像</div>
      <div aria-hidden="true" className="imagery-compare-divider">
        <div className="imagery-compare-handle" data-swipe-handle onPointerDown={dragStart}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) setSplitFromPointer(event.clientX);
          }}>
          <ChevronsLeftRight size={20} />
        </div>
      </div>
    </div>
    <div className="imagery-compare-controls">
      <div className="imagery-compare-slider">
        <label htmlFor={sliderId}>卷帘分隔</label>
        <input id={sliderId} className="imagery-compare-range" type="range" min={0} max={100} step={1} value={split}
          aria-valuetext={`基期 ${split}%，对照期 ${100 - split}%`}
          onChange={(event) => setSplit(event.currentTarget.valueAsNumber)} />
        <button type="button" className="imagery-compare-button" onClick={() => setSplit(50)}>居中</button>
      </div>
      <button type="button" className="imagery-compare-button"
        onClick={() => map.current?.fitBounds(scopeBounds, fitOptions)}>
        <Maximize2 size={14} aria-hidden />共同范围
      </button>
    </div>
    <div className="imagery-compare-sources" aria-live="polite">
      <span title={baseline.name}>基期 · {baseline.name} · {before.problem || before.status}</span>
      <span title={comparison.name}>对照期 · {comparison.name} · {after.problem || after.status}</span>
    </div>
  </div>;
}

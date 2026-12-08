import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Maximize2 } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { MapContainer, ImageOverlay, Rectangle, ScaleControl, useMap, useMapEvents } from 'react-leaflet';
import { geoJSON, type Map as LeafletMap } from 'leaflet';
import { imagesApi } from '../api/endpoints';
import type { Surface } from '../api/surveyTools';
import { useI18n } from '../i18n/translations';
import type { BBox, ImageItem, Task } from '../types/api';
import { bboxToLeafletBounds } from '../utils/geo';

function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function Scene({ image, onPreviewError }: { image: ImageItem; onPreviewError?: () => void }) {
  const [preview, setPreview] = useState<{ image: ImageItem; url: string }>();
  const url = preview?.image === image ? preview.url : '';
  useEffect(() => {
    let active = true;
    let loaded = '';
    imagesApi.getPreviewUrl(image).then((value) => {
      loaded = value;
      if (active) setPreview({ image, url: value });
      else if (value.startsWith('blob:')) URL.revokeObjectURL(value);
    }).catch(() => { if (active) onPreviewError?.(); });
    return () => { active = false; if (loaded.startsWith('blob:')) URL.revokeObjectURL(loaded); };
  }, [image, onPreviewError]);
  return <>
    {url && <ImageOverlay url={url} bounds={bboxToLeafletBounds(image.bbox)} opacity={0.85}
      eventHandlers={onPreviewError ? { error: onPreviewError } : undefined} />}
    <Rectangle bounds={bboxToLeafletBounds(image.bbox)} interactive={false} pathOptions={{ color: token('--gis-ink-muted'), weight: 1, dashArray: '5 5', fill: false }} />
  </>;
}

function MapFocus({ focus, focusPoint }: { focus?: Surface; focusPoint?: [number, number] }) {
  const map = useMap();
  useEffect(() => {
    if (focusPoint) map.setView([focusPoint[1], focusPoint[0]], Math.max(17, map.getZoom()), { animate: false });
    else if (focus) map.fitBounds(geoJSON(focus).getBounds(), { padding: [24,24], maxZoom: 21, animate: false });
  }, [focus, focusPoint, map]);
  return null;
}

function PlacePoint({ onPoint }: { onPoint: (point: [number, number]) => void }) {
  useMapEvents({ click: (event) => onPoint([event.latlng.lng, event.latlng.lat]) });
  return null;
}

export function SurveyMap({ task, children, onPoint, focus, focusPoint, scene }: {
  task: Task; children: ReactNode; onPoint?: (point: [number, number]) => void; focus?: Surface; focusPoint?: [number, number];
  scene?: ImageItem;
}) {
  const { lang } = useI18n();
  const english = lang === 'en';
  const mapRef = useRef<LeafletMap>(null);
  const images = useQuery({ queryKey: ['images', task.id], queryFn: () => imagesApi.list(task.id), enabled: !scene });
  const [failedScene, setFailedScene] = useState<string>();
  const sceneId = scene?.id;
  const handlePreviewError = useCallback(() => setFailedScene(sceneId), [sceneId]);
  const bounds: BBox | undefined = scene?.bbox ?? task.bbox ?? images.data?.items[0]?.bbox;
  if (!bounds) return <p className="p-4 text-sm text-ink-2">{english ? 'No georeferenced imagery is available.' : '尚无可定位的影像。'}</p>;
  return <div>
    {(images.isError || (scene && failedScene === scene.id)) && <p className="py-2 text-sm text-danger" role="alert">
      {english ? 'The imagery preview could not load. Refresh to retry.' : '影像底图加载失败，可刷新重试。'}
    </p>}
    <div className="relative">
      <button type="button" className="survey-map-fit" onClick={() => mapRef.current?.fitBounds(bboxToLeafletBounds(bounds), { padding:[14,14], animate:false })}>
        <Maximize2 size={14}/>{english ? 'Fit imagery' : '影像全幅'}
      </button>
    <MapContainer key={sceneId} ref={mapRef} bounds={bboxToLeafletBounds(bounds)} boundsOptions={{ padding: [14,14], animate:false }} maxZoom={23}
      zoomSnap={0.25} zoomAnimation={false} fadeAnimation={false} markerZoomAnimation={false}
      doubleClickZoom={!onPoint} className="survey-imagery-map relative z-0 h-[410px] w-full rounded border border-line"
      style={{ cursor: onPoint ? 'crosshair' : undefined }}>
      {scene ? <Scene key={scene.id} image={scene} onPreviewError={handlePreviewError} />
        : images.data?.items.map((image) => <Scene key={image.id} image={image} />)}
      <ScaleControl imperial={false} />
      {children}
      {onPoint && <PlacePoint onPoint={onPoint} />}
      <MapFocus focus={focus} focusPoint={focusPoint} />
    </MapContainer>
    </div>
  </div>;
}

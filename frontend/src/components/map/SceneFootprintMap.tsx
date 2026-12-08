import { useEffect } from 'react';
import {
  ImageOverlay,
  MapContainer,
  Rectangle,
  TileLayer,
  Tooltip,
  useMap,
} from 'react-leaflet';
import type { BBox, ImageItem } from '../../types/api';
import { bboxCenterLatLng, bboxToLeafletBounds, formatImageResolution } from '../../utils/geo';

function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

interface SceneFootprintMapProps {
  images: ImageItem[];
  previewUrls: Record<string, string>;
  focusedImageId: string | null;
  onSelectImage: (imageId: string) => void;
  showOverlays: boolean;
  overlayOpacity: number;
}

function mergeSceneBBoxes(images: ImageItem[]): BBox {
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  for (const img of images) {
    const [x1, y1, x2, y2] = img.bbox;
    if (x1 < minLng) minLng = x1;
    if (y1 < minLat) minLat = y1;
    if (x2 > maxLng) maxLng = x2;
    if (y2 > maxLat) maxLat = y2;
  }
  if (!Number.isFinite(minLng)) {
    return [120.0082, 30.3668, 120.0252, 30.3792];
  }
  return [minLng, minLat, maxLng, maxLat];
}

function FitSceneController({
  targetBBox,
}: {
  targetBBox: BBox;
}) {
  const map = useMap();
  const key = targetBBox.join(',');

  useEffect(() => {
    map.fitBounds(bboxToLeafletBounds(targetBBox), {
      padding: [28, 28],
      maxZoom: 18,
      animate: false,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, key]);

  return null;
}

export function SceneFootprintMap({
  images,
  previewUrls,
  focusedImageId,
  onSelectImage,
  showOverlays,
  overlayOpacity,
}: SceneFootprintMapProps) {
  const focused = images.find((i) => i.id === focusedImageId) ?? null;
  const targetBBox = focused ? focused.bbox : mergeSceneBBoxes(images);
  const center = bboxCenterLatLng(targetBBox);

  return (
    <div className="relative w-full h-[260px] rounded border border-line overflow-hidden bg-canvas">
      <MapContainer
        center={center}
        zoom={15}
        zoomAnimation={false}
        minZoom={3}
        maxZoom={20}
        zoomControl={true}
        attributionControl={false}
        className="w-full h-full z-0"
      >
        <TileLayer
          url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
          maxZoom={20}
        />

        {showOverlays &&
          images.map((img) => {
            const url = previewUrls[img.id];
            if (!url) return null;
            return (
              <ImageOverlay
                key={`ov-${img.id}`}
                url={url}
                bounds={bboxToLeafletBounds(img.bbox)}
                opacity={overlayOpacity}
                zIndex={200}
              />
            );
          })}

        {images.map((img, idx) => {
          const isFocused = img.id === focusedImageId;
          const isRealGeo = img.geo_source === 'geotiff' || img.geo_source === 'exif_gps';
          const color = isFocused ? token('--gis-accent-ink') : isRealGeo ? token('--gis-success') : token('--gis-warning');
          return (
            <Rectangle
              key={`rect-${img.id}`}
              bounds={bboxToLeafletBounds(img.bbox)}
              pathOptions={{
                color,
                weight: isFocused ? 2.5 : 1.6,
                fillOpacity: showOverlays ? 0.04 : 0.14,
                dashArray: isRealGeo ? undefined : '5 4',
              }}
              eventHandlers={{
                click: () => onSelectImage(img.id),
              }}
            >
              <Tooltip sticky direction="top">
                <div className="text-[11px] leading-snug">
                  <div className="font-semibold">
                    #{idx + 1} {img.filename}
                  </div>
                  <div className="font-mono">
                    {img.crs} · {formatImageResolution(img.resolution_m)}
                  </div>
                </div>
              </Tooltip>
            </Rectangle>
          );
        })}

        <FitSceneController targetBBox={targetBBox} />
      </MapContainer>

      <div className="pointer-events-none absolute left-2.5 bottom-2.5 z-[400] px-2 py-1 rounded bg-overlay text-[11px] font-mono-tabular text-on-accent">
        Esri Satellite (WGS84) · {targetBBox[0].toFixed(4)}°E – {targetBBox[2].toFixed(4)}°E,{' '}
        {targetBBox[1].toFixed(4)}°N – {targetBBox[3].toFixed(4)}°N
      </div>
    </div>
  );
}

import { fromBlob } from 'geotiff';
import proj4 from 'proj4';
import exifr from 'exifr';
import type { BBox } from '../types/api';

export type ParsedGeoSource = 'geotiff' | 'exif_gps' | 'mock_grid';

export interface ParsedAerialFileResult {
  width: number;
  height: number;
  crs: string;
  resolution_m: number;
  bbox: BBox | null;
  geo_source: ParsedGeoSource;
  captured_at: string | null;
  preview_blob_url: string | null;
  geo_note?: string;
}

const WGS84 = 'EPSG:4326';

/**
 * Common geographic (lon/lat degree) EPSG codes that require no linear projection transform.
 */
const GEOGRAPHIC_EPSG_SET = new Set([
  4326, // WGS 84
  4490, // CGCS2000
  4269, // NAD83
  4258, // ETRS89
  4612, // JGD2000
  6668, // JGD2011
  4283, // GDA94
  7844, // GDA2020
  4322, // WGS 72
]);

/**
 * Japan Plane Rectangular CS (JGD2000 EPSG:2443..2461 & JGD2011 EPSG:6669..6687) — heavily used in OpenEarthMap Japan tiles.
 */
const JAPAN_ZONE_ORIGINS: Array<[number, number]> = [
  [33, 129.5], // Zone I
  [33, 131.0], // Zone II
  [36, 132.1666666667], // Zone III
  [33, 133.5], // Zone IV
  [36, 134.3333333333], // Zone V
  [36, 136.0], // Zone VI
  [36, 137.1666666667], // Zone VII
  [36, 138.5], // Zone VIII
  [36, 139.8333333333], // Zone IX (Tokyo / Chiba / Kanto)
  [40, 140.8333333333], // Zone X
  [44, 140.25], // Zone XI
  [44, 142.25], // Zone XII
  [44, 144.25], // Zone XIII
  [26, 142.0], // Zone XIV
  [26, 127.5], // Zone XV
  [26, 124.0], // Zone XVI
  [26, 131.0], // Zone XVII
  [20, 136.0], // Zone XVIII
  [26, 154.0], // Zone XIX
];

/**
 * Resolve a proj4 projection string from an EPSG code and/or raw GeoTIFF GeoKeys.
 */
function resolveProj4Definition(
  epsg: number | null,
  geoKeys: Record<string, unknown> | null,
): { def: string; label: string; isGeographic: boolean } | null {
  if (epsg !== null) {
    if (GEOGRAPHIC_EPSG_SET.has(epsg)) {
      return { def: WGS84, label: `EPSG:${epsg}`, isGeographic: true };
    }
    if (epsg === 3857 || epsg === 900913 || epsg === 3785) {
      return {
        def: '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs',
        label: 'EPSG:3857',
        isGeographic: false,
      };
    }
    // WGS 84 / UTM North (32601 - 32660)
    if (epsg >= 32601 && epsg <= 32660) {
      const zone = epsg - 32600;
      return {
        def: `+proj=utm +zone=${zone} +datum=WGS84 +units=m +no_defs`,
        label: `EPSG:${epsg}`,
        isGeographic: false,
      };
    }
    // WGS 84 / UTM South (32701 - 32760)
    if (epsg >= 32701 && epsg <= 32760) {
      const zone = epsg - 32700;
      return {
        def: `+proj=utm +zone=${zone} +south +datum=WGS84 +units=m +no_defs`,
        label: `EPSG:${epsg}`,
        isGeographic: false,
      };
    }
    // NAD83 / UTM North (26901 - 26923)
    if (epsg >= 26901 && epsg <= 26923) {
      const zone = epsg - 26900;
      return {
        def: `+proj=utm +zone=${zone} +datum=NAD83 +units=m +no_defs`,
        label: `EPSG:${epsg}`,
        isGeographic: false,
      };
    }
    // ETRS89 / UTM North (25828 - 25838)
    if (epsg >= 25828 && epsg <= 25838) {
      const zone = epsg - 25800;
      return {
        def: `+proj=utm +zone=${zone} +ellps=GRS80 +units=m +no_defs`,
        label: `EPSG:${epsg}`,
        isGeographic: false,
      };
    }
    // CGCS2000 / 3-degree Gauss-Kruger CM 75E..135E (4513 - 4533, no zone prefix)
    if (epsg >= 4513 && epsg <= 4533) {
      const lon0 = 75 + (epsg - 4513) * 3;
      return {
        def: `+proj=tmerc +lat_0=0 +lon_0=${lon0} +k=1 +x_0=500000 +y_0=0 +ellps=GRS80 +units=m +no_defs`,
        label: `EPSG:${epsg}`,
        isGeographic: false,
      };
    }
    // CGCS2000 / 3-degree Gauss-Kruger zone 25..45 (4534 - 4554, with zone prefix)
    if (epsg >= 4534 && epsg <= 4554) {
      const zone = 25 + (epsg - 4534);
      const lon0 = zone * 3;
      const x0 = zone * 1_000_000 + 500_000;
      return {
        def: `+proj=tmerc +lat_0=0 +lon_0=${lon0} +k=1 +x_0=${x0} +y_0=0 +ellps=GRS80 +units=m +no_defs`,
        label: `EPSG:${epsg}`,
        isGeographic: false,
      };
    }
    // CGCS2000 / Gauss-Kruger 6-degree zone 13..23 (4491 - 4501 with zone prefix, 4502 - 4512 CM)
    if (epsg >= 4491 && epsg <= 4501) {
      const zone = 13 + (epsg - 4491);
      const lon0 = zone * 6 - 3;
      const x0 = zone * 1_000_000 + 500_000;
      return {
        def: `+proj=tmerc +lat_0=0 +lon_0=${lon0} +k=1 +x_0=${x0} +y_0=0 +ellps=GRS80 +units=m +no_defs`,
        label: `EPSG:${epsg}`,
        isGeographic: false,
      };
    }
    if (epsg >= 4502 && epsg <= 4512) {
      const lon0 = 75 + (epsg - 4502) * 6;
      return {
        def: `+proj=tmerc +lat_0=0 +lon_0=${lon0} +k=1 +x_0=500000 +y_0=0 +ellps=GRS80 +units=m +no_defs`,
        label: `EPSG:${epsg}`,
        isGeographic: false,
      };
    }
    // RGF93 / Lambert-93 (France FLAIR / IGN)
    if (epsg === 2154) {
      return {
        def: '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m +no_defs',
        label: 'EPSG:2154',
        isGeographic: false,
      };
    }
    // British National Grid (OSGB36)
    if (epsg === 27700) {
      return {
        def: '+proj=tmerc +lat_0=49 +lon_0=-2 +k=0.9996012717 +x_0=400000 +y_0=-100000 +ellps=airy +units=m +no_defs',
        label: 'EPSG:27700',
        isGeographic: false,
      };
    }
    // ETRS89 / LAEA Europe
    if (epsg === 3035) {
      return {
        def: '+proj=laea +lat_0=52 +lon_0=10 +x_0=4321000 +y_0=3210000 +ellps=GRS80 +units=m +no_defs',
        label: 'EPSG:3035',
        isGeographic: false,
      };
    }
    // Japan JGD2000 (2443-2461) & JGD2011 (6669-6687)
    if ((epsg >= 2443 && epsg <= 2461) || (epsg >= 6669 && epsg <= 6687)) {
      const idx = epsg >= 6669 ? epsg - 6669 : epsg - 2443;
      const origin = JAPAN_ZONE_ORIGINS[idx];
      if (origin) {
        return {
          def: `+proj=tmerc +lat_0=${origin[0]} +lon_0=${origin[1]} +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs`,
          label: `EPSG:${epsg}`,
          isGeographic: false,
        };
      }
    }
    // GDA94 / MGA Zones 48-58 (28348 - 28358) & GDA2020 (7848 - 7858)
    if ((epsg >= 28348 && epsg <= 28358) || (epsg >= 7848 && epsg <= 7858)) {
      const zone = epsg >= 28300 ? epsg - 28300 : epsg - 7800;
      return {
        def: `+proj=utm +zone=${zone} +south +ellps=GRS80 +units=m +no_defs`,
        label: `EPSG:${epsg}`,
        isGeographic: false,
      };
    }
    // Korea 2000 / Central Belt (5179 / 5186)
    if (epsg === 5179) {
      return {
        def: '+proj=tmerc +lat_0=38 +lon_0=127.5 +k=0.9996 +x_0=1000000 +y_0=2000000 +ellps=GRS80 +units=m +no_defs',
        label: 'EPSG:5179',
        isGeographic: false,
      };
    }
    if (epsg === 5186) {
      return {
        def: '+proj=tmerc +lat_0=38 +lon_0=127 +k=1 +x_0=200000 +y_0=600000 +ellps=GRS80 +units=m +no_defs',
        label: 'EPSG:5186',
        isGeographic: false,
      };
    }
  }

  // Fallback: synthesize proj4 definition from custom GeoKeys if present
  if (geoKeys) {
    const coordTrans = Number(geoKeys.ProjCoordTransGeoKey ?? 0);
    const lat0 = Number(geoKeys.ProjNatOriginLatGeoKey ?? geoKeys.ProjCenterLatGeoKey ?? 0);
    const lon0 = Number(geoKeys.ProjNatOriginLongGeoKey ?? geoKeys.ProjCenterLongGeoKey ?? 0);
    const x0 = Number(geoKeys.ProjFalseEastingGeoKey ?? 0);
    const y0 = Number(geoKeys.ProjFalseNorthingGeoKey ?? 0);
    const k0 = Number(geoKeys.ProjScaleAtNatOriginGeoKey ?? 1);
    const linearUnit = Number(geoKeys.ProjLinearUnitsGeoKey ?? 9001);
    const units = linearUnit === 9003 ? 'us-ft' : linearUnit === 9002 ? 'ft' : 'm';

    if (coordTrans === 1) {
      // CT_TransverseMercator
      return {
        def: `+proj=tmerc +lat_0=${lat0} +lon_0=${lon0} +k=${k0} +x_0=${x0} +y_0=${y0} +datum=WGS84 +units=${units} +no_defs`,
        label: epsg ? `EPSG:${epsg}` : 'Projected (TMerc)',
        isGeographic: false,
      };
    }
    if (coordTrans === 7) {
      // CT_Mercator
      return {
        def: `+proj=merc +lat_ts=${lat0} +lon_0=${lon0} +k=${k0} +x_0=${x0} +y_0=${y0} +datum=WGS84 +units=${units} +no_defs`,
        label: epsg ? `EPSG:${epsg}` : 'Projected (Mercator)',
        isGeographic: false,
      };
    }
    if (coordTrans === 8 || coordTrans === 9) {
      // CT_LambertConfConic
      const lat1 = Number(geoKeys.ProjStdParallel1GeoKey ?? lat0);
      const lat2 = Number(geoKeys.ProjStdParallel2GeoKey ?? lat1);
      return {
        def: `+proj=lcc +lat_0=${lat0} +lon_0=${lon0} +lat_1=${lat1} +lat_2=${lat2} +x_0=${x0} +y_0=${y0} +datum=WGS84 +units=${units} +no_defs`,
        label: epsg ? `EPSG:${epsg}` : 'Projected (LCC)',
        isGeographic: false,
      };
    }
  }

  return null;
}

function isValidWgs84BBox(bbox: BBox): boolean {
  const [minLng, minLat, maxLng, maxLat] = bbox;
  if (
    !Number.isFinite(minLng) ||
    !Number.isFinite(minLat) ||
    !Number.isFinite(maxLng) ||
    !Number.isFinite(maxLat)
  ) {
    return false;
  }
  if (minLng < -180 || maxLng > 180 || minLat < -85.05 || maxLat > 85.05) {
    return false;
  }
  const spanLng = maxLng - minLng;
  const spanLat = maxLat - minLat;
  return spanLng > 1e-6 && spanLat > 1e-6 && spanLng < 30 && spanLat < 30;
}

function estimateResolutionMeters(
  bbox: BBox,
  width: number,
  height: number,
  nativeResX?: number,
  isGeographic?: boolean,
): number {
  if (!isGeographic && nativeResX && Number.isFinite(nativeResX) && nativeResX > 0 && nativeResX < 500) {
    return Number(nativeResX.toFixed(3));
  }
  const midLatRad = (((bbox[1] + bbox[3]) * 0.5) * Math.PI) / 180;
  const widthMeters = Math.abs(bbox[2] - bbox[0]) * 111_320 * Math.max(0.1, Math.cos(midLatRad));
  const heightMeters = Math.abs(bbox[3] - bbox[1]) * 111_320;
  const gsd = (widthMeters / Math.max(1, width) + heightMeters / Math.max(1, height)) * 0.5;
  return Number(Math.max(0.01, gsd).toFixed(3));
}

function computePercentileBounds(arr: ArrayLike<number>, noData: number | null): [number, number] {
  const sampleStep = Math.max(1, Math.floor(arr.length / 8000));
  const samples: number[] = [];
  for (let i = 0; i < arr.length; i += sampleStep) {
    const v = arr[i];
    if (!Number.isFinite(v)) continue;
    if (noData !== null && v === noData) continue;
    samples.push(v);
  }
  if (samples.length === 0) return [0, 255];
  samples.sort((a, b) => a - b);
  const lo = samples[Math.floor(samples.length * 0.02)];
  const hi = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.98))];
  if (hi <= lo) return [lo, lo + 1];
  return [lo, hi];
}

/**
 * Downsample & render real GeoTIFF pixels to a PNG Object URL for crisp Leaflet ImageOverlay display.
 */
async function renderGeoTiffToBlobUrl(
  image: Awaited<ReturnType<Awaited<ReturnType<typeof fromBlob>>['getImage']>>,
): Promise<string | null> {
  if (typeof document === 'undefined') return null;

  const srcW = image.getWidth();
  const srcH = image.getHeight();
  if (!srcW || !srcH) return null;

  const maxSide = 1024;
  const scale = Math.min(1, maxSide / Math.max(srcW, srcH));
  const targetW = Math.max(1, Math.round(srcW * scale));
  const targetH = Math.max(1, Math.round(srcH * scale));
  const samplesPerPixel = image.getSamplesPerPixel();
  const bitsPerSample = image.getBitsPerSample()[0] ?? 8;
  const noData = image.getGDALNoData();

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const imgData = ctx.createImageData(targetW, targetH);
  const out = imgData.data;

  let rendered = false;

  // Fast path: standard 8-bit 3/4-band RGB GeoTIFF via geotiff.js readRGB
  if (samplesPerPixel >= 3 && bitsPerSample === 8) {
    try {
      const rgb = (await image.readRGB({
        width: targetW,
        height: targetH,
        interleave: true,
        enableAlpha: true,
      })) as Uint8Array | Uint8ClampedArray;

      const totalPixels = targetW * targetH;
      if (rgb.length === totalPixels * 4) {
        for (let i = 0; i < totalPixels; i++) {
          const p = i * 4;
          const r = rgb[p];
          const g = rgb[p + 1];
          const b = rgb[p + 2];
          let a = rgb[p + 3];
          if (noData !== null && r === noData && g === noData && b === noData) {
            a = 0;
          }
          out[p] = r;
          out[p + 1] = g;
          out[p + 2] = b;
          out[p + 3] = a;
        }
        rendered = true;
      } else if (rgb.length === totalPixels * 3) {
        for (let i = 0; i < totalPixels; i++) {
          const s = i * 3;
          const p = i * 4;
          const r = rgb[s];
          const g = rgb[s + 1];
          const b = rgb[s + 2];
          const isNoData = noData !== null && r === noData && g === noData && b === noData;
          out[p] = r;
          out[p + 1] = g;
          out[p + 2] = b;
          out[p + 3] = isNoData ? 0 : 255;
        }
        rendered = true;
      }
    } catch {
      rendered = false;
    }
  }

  // General path: 16-bit / Float32 / 1-band / multispectral rasters
  if (!rendered) {
    try {
      const sampleIndices =
        samplesPerPixel >= 4
          ? [0, 1, 2, 3]
          : samplesPerPixel >= 3
            ? [0, 1, 2]
            : [0];
      const rasters = (await image.readRasters({
        width: targetW,
        height: targetH,
        samples: sampleIndices,
        interleave: false,
      })) as unknown as Array<ArrayLike<number>>;

      const rBand = rasters[0];
      const gBand = rasters[1] ?? rBand;
      const bBand = rasters[2] ?? rBand;
      const aBand = samplesPerPixel >= 4 ? rasters[3] : null;

      const needsStretch = bitsPerSample > 8;
      const [rLo, rHi] = needsStretch ? computePercentileBounds(rBand, noData) : [0, 255];
      const [gLo, gHi] = needsStretch ? computePercentileBounds(gBand, noData) : [0, 255];
      const [bLo, bHi] = needsStretch ? computePercentileBounds(bBand, noData) : [0, 255];

      const norm = (v: number, lo: number, hi: number) =>
        Math.max(0, Math.min(255, Math.round(((v - lo) / (hi - lo)) * 255)));

      const totalPixels = targetW * targetH;
      for (let i = 0; i < totalPixels; i++) {
        const p = i * 4;
        const rv = rBand[i];
        const gv = gBand[i];
        const bv = bBand[i];
        const isNoData =
          !Number.isFinite(rv) ||
          (noData !== null && rv === noData && gv === noData && bv === noData);

        if (isNoData) {
          out[p + 3] = 0;
          continue;
        }

        out[p] = needsStretch ? norm(rv, rLo, rHi) : Math.max(0, Math.min(255, rv));
        out[p + 1] = needsStretch ? norm(gv, gLo, gHi) : Math.max(0, Math.min(255, gv));
        out[p + 2] = needsStretch ? norm(bv, bLo, bHi) : Math.max(0, Math.min(255, bv));
        if (aBand) {
          const av = aBand[i];
          out[p + 3] = av <= 0 ? 0 : av > 255 ? 255 : av;
        } else {
          out[p + 3] = 255;
        }
      }
      rendered = true;
    } catch {
      return null;
    }
  }

  if (!rendered) return null;
  ctx.putImageData(imgData, 0, 0);

  return new Promise<string | null>((resolve) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        resolve(null);
        return;
      }
      resolve(URL.createObjectURL(blob));
    }, 'image/png');
  });
}

/**
 * Parse a real GeoTIFF (.tif / .tiff) file in the browser:
 * - Reads CRS GeoKeys + Affine/Tiepoint bounding box
 * - Projects corners accurately to WGS84 (EPSG:4326) using proj4
 * - Downsamples & renders real orthophoto raster pixels for Leaflet overlay
 */
export async function parseGeoTiffFile(file: File): Promise<ParsedAerialFileResult | null> {
  try {
    const tiff = await fromBlob(file);
    const image = await tiff.getImage();
    const width = image.getWidth();
    const height = image.getHeight();
    if (!width || !height) return null;

    const geoKeys = (image.getGeoKeys() ?? null) as Record<string, unknown> | null;
    const projectedEpsg =
      typeof geoKeys?.ProjectedCSTypeGeoKey === 'number' &&
      geoKeys.ProjectedCSTypeGeoKey !== 32767
        ? geoKeys.ProjectedCSTypeGeoKey
        : null;
    const geographicEpsg =
      typeof geoKeys?.GeographicTypeGeoKey === 'number' &&
      geoKeys.GeographicTypeGeoKey !== 32767
        ? geoKeys.GeographicTypeGeoKey
        : null;

    const epsg = projectedEpsg ?? geographicEpsg;
    let nativeBbox: [number, number, number, number] | null = null;
    let nativeResX: number | undefined;

    try {
      const bb = image.getBoundingBox();
      if (bb && bb.length === 4 && bb.every((v) => Number.isFinite(v))) {
        nativeBbox = [bb[0], bb[1], bb[2], bb[3]];
      }
    } catch {
      nativeBbox = null;
    }

    try {
      const res = image.getResolution();
      if (res && Number.isFinite(res[0])) {
        nativeResX = Math.abs(res[0]);
      }
    } catch {
      nativeResX = undefined;
    }

    let wgs84Bbox: BBox | null = null;
    let crsLabel = epsg ? `EPSG:${epsg}` : 'Unknown CRS';
    let isGeographic = false;
    let geoNote: string | undefined;

    if (nativeBbox) {
      const projInfo = resolveProj4Definition(epsg, geoKeys);
      if (projInfo) {
        crsLabel = projInfo.label;
        isGeographic = projInfo.isGeographic;
        if (projInfo.isGeographic) {
          const candidate: BBox = [
            Number(nativeBbox[0].toFixed(6)),
            Number(nativeBbox[1].toFixed(6)),
            Number(nativeBbox[2].toFixed(6)),
            Number(nativeBbox[3].toFixed(6)),
          ];
          if (isValidWgs84BBox(candidate)) {
            wgs84Bbox = candidate;
          }
        } else {
          const corners: Array<[number, number]> = [
            [nativeBbox[0], nativeBbox[1]],
            [nativeBbox[2], nativeBbox[1]],
            [nativeBbox[2], nativeBbox[3]],
            [nativeBbox[0], nativeBbox[3]],
          ];
          try {
            const transformed = corners.map((pt) => proj4(projInfo.def, WGS84, pt));
            const lngs = transformed.map((p) => p[0]);
            const lats = transformed.map((p) => p[1]);
            const candidate: BBox = [
              Number(Math.min(...lngs).toFixed(6)),
              Number(Math.min(...lats).toFixed(6)),
              Number(Math.max(...lngs).toFixed(6)),
              Number(Math.max(...lats).toFixed(6)),
            ];
            if (isValidWgs84BBox(candidate)) {
              wgs84Bbox = candidate;
            }
          } catch {
            geoNote = `proj4 transform failed for ${projInfo.label}`;
          }
        }
      } else if (
        isValidWgs84BBox([
          nativeBbox[0],
          nativeBbox[1],
          nativeBbox[2],
          nativeBbox[3],
        ])
      ) {
        // Unspecified GeoKey but native bbox is clearly WGS84 lon/lat degrees
        crsLabel = 'EPSG:4326';
        isGeographic = true;
        wgs84Bbox = [
          Number(nativeBbox[0].toFixed(6)),
          Number(nativeBbox[1].toFixed(6)),
          Number(nativeBbox[2].toFixed(6)),
          Number(nativeBbox[3].toFixed(6)),
        ];
      } else {
        geoNote = epsg
          ? `未内置 EPSG:${epsg} 投影定义，联调后端后将由 GDAL/rasterio 精确解析`
          : '该 TIFF 未包含完整 GeoTIFF 坐标系头，已使用演示测区坐标';
      }
    }

    const previewBlobUrl = await renderGeoTiffToBlobUrl(image);
    const resolution_m = wgs84Bbox
      ? estimateResolutionMeters(wgs84Bbox, width, height, nativeResX, isGeographic)
      : nativeResX && nativeResX > 0 && nativeResX < 50
        ? Number(nativeResX.toFixed(3))
        : 0.25;

    // Try reading TIFF DateTime tag if available
    const fileDirectory = image.getFileDirectory() as unknown as Record<string, unknown>;
    let capturedAt: string | null = null;
    if (typeof fileDirectory?.DateTime === 'string') {
      const m = fileDirectory.DateTime.match(/(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
      if (m) {
        capturedAt = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
      }
    }
    if (!capturedAt && file.lastModified) {
      capturedAt = new Date(file.lastModified).toISOString();
    }

    return {
      width,
      height,
      crs: crsLabel,
      resolution_m,
      bbox: wgs84Bbox,
      geo_source: wgs84Bbox ? 'geotiff' : 'mock_grid',
      captured_at: capturedAt,
      preview_blob_url: previewBlobUrl,
      geo_note: geoNote,
    };
  } catch {
    return null;
  }
}

async function readBrowserImageDimensions(
  file: File,
): Promise<{ width: number; height: number } | null> {
  if (typeof window === 'undefined') return null;
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const res = { width: img.naturalWidth || 2048, height: img.naturalHeight || 1536 };
      URL.revokeObjectURL(url);
      resolve(res);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

/**
 * Parse a standard UAV JPG/PNG/WebP image in the browser:
 * - Reads pixel dimensions
 * - Extracts real EXIF / DJI XMP GPS coordinates (latitude, longitude, RelativeAltitude / GPSAltitude)
 * - Estimates ground footprint bbox around GPS center
 */
export async function parseStandardImageGeo(file: File): Promise<ParsedAerialFileResult> {
  const dims = (await readBrowserImageDimensions(file)) ?? { width: 4000, height: 3000 };
  const previewBlobUrl = typeof URL !== 'undefined' ? URL.createObjectURL(file) : null;

  let bbox: BBox | null = null;
  let capturedAt: string | null = file.lastModified
    ? new Date(file.lastModified).toISOString()
    : null;
  let resolution_m = 0.15;
  let geoNote: string | undefined;

  try {
    const exif = (await exifr.parse(file, {
      gps: true,
      exif: true,
      xmp: true,
    })) as Record<string, unknown> | null;

    if (exif) {
      const lat = typeof exif.latitude === 'number' ? exif.latitude : null;
      const lng = typeof exif.longitude === 'number' ? exif.longitude : null;

      if (
        lat !== null &&
        lng !== null &&
        Number.isFinite(lat) &&
        Number.isFinite(lng) &&
        lat >= -85 &&
        lat <= 85 &&
        lng >= -180 &&
        lng <= 180 &&
        !(Math.abs(lat) < 1e-6 && Math.abs(lng) < 1e-6)
      ) {
        // DJI XMP RelativeAltitude is AGL height in meters; fall back to 120m standard UAV flight height
        const rawRelAlt = Number(exif.RelativeAltitude ?? exif.relativeAltitude ?? NaN);
        const aglMeters =
          Number.isFinite(rawRelAlt) && rawRelAlt >= 15 && rawRelAlt <= 1000 ? rawRelAlt : 120;

        // Standard ~73° horizontal FOV drone camera (e.g., DJI Mavic 3 / Phantom 4 Pro)
        const halfWidthMeters = aglMeters * 0.74;
        const aspect = dims.height / Math.max(1, dims.width);
        const halfHeightMeters = halfWidthMeters * aspect;

        const dLat = halfHeightMeters / 111_320;
        const dLng =
          halfWidthMeters / (111_320 * Math.max(0.15, Math.cos((lat * Math.PI) / 180)));

        bbox = [
          Number((lng - dLng).toFixed(6)),
          Number((lat - dLat).toFixed(6)),
          Number((lng + dLng).toFixed(6)),
          Number((lat + dLat).toFixed(6)),
        ];
        resolution_m = Number(((halfWidthMeters * 2) / Math.max(1, dims.width)).toFixed(3));
        geoNote = Number.isFinite(rawRelAlt)
          ? `EXIF GPS + 相对航高 ${aglMeters.toFixed(0)}m`
          : 'EXIF GPS（按 120m 航高估算像幅范围）';
      }

      const dt = exif.DateTimeOriginal ?? exif.CreateDate;
      if (dt instanceof Date && !Number.isNaN(dt.getTime())) {
        capturedAt = dt.toISOString();
      }
    }
  } catch {
    // Ignore non-EXIF images (e.g. PNG)
  }

  return {
    width: dims.width,
    height: dims.height,
    crs: bbox ? 'EPSG:4326 (EXIF GPS)' : 'EPSG:32650',
    resolution_m,
    bbox,
    geo_source: bbox ? 'exif_gps' : 'mock_grid',
    captured_at: capturedAt,
    preview_blob_url: previewBlobUrl,
    geo_note: geoNote,
  };
}

/**
 * Generate a 100% standards-compliant uncompressed RGB GeoTIFF binary File in memory
 * (complete with GeoKeyDirectoryTag 34735, ModelPixelScaleTag 33550, and ModelTiepointTag 33922)
 * so surveyors can test real GeoTIFF coordinate parsing & Esri Satellite map alignment in one click.
 */
export function createSampleGeoTiffFile(opts: {
  filename: string;
  epsg: number; // e.g. 32654 (Tokyo UTM 54N), 32650 (Hangzhou UTM 50N), or 4326
  wgs84BBox: BBox;
  width?: number;
  height?: number;
  seed?: number;
}): File {
  const width = opts.width ?? 256;
  const height = opts.height ?? 192;
  const [minLng, minLat, maxLng, maxLat] = opts.wgs84BBox;

  // Convert WGS84 corners to target CRS so GeoTIFF carries real projected coordinates
  let minX = minLng;
  let maxY = maxLat;
  let scaleX = (maxLng - minLng) / width;
  let scaleY = (maxLat - minLat) / height;
  const isGeographic = GEOGRAPHIC_EPSG_SET.has(opts.epsg);

  if (!isGeographic) {
    const projInfo = resolveProj4Definition(opts.epsg, null);
    if (projInfo) {
      const sw = proj4(WGS84, projInfo.def, [minLng, minLat]);
      const ne = proj4(WGS84, projInfo.def, [maxLng, maxLat]);
      minX = sw[0];
      maxY = ne[1];
      scaleX = Math.abs(ne[0] - sw[0]) / width;
      scaleY = Math.abs(ne[1] - sw[1]) / height;
    }
  }

  // Synthesize realistic aerial orthophoto RGB pixels (fields, canal, road, roofs, trees)
  const pixelByteCount = width * height * 3;
  const pixels = new Uint8Array(pixelByteCount);
  const seed = opts.seed ?? 17;

  for (let y = 0; y < height; y++) {
    const ny = y / height;
    for (let x = 0; x < width; x++) {
      const nx = x / width;
      const noise =
        ((Math.sin(x * 12.9898 + y * 78.233 + seed * 43.1) * 43758.5453) % 1) * 14 - 7;

      let r = 82;
      let g = 112;
      let b = 74;

      // Farmland stripes (top-left)
      if (nx < 0.48 && ny < 0.48) {
        const furrow = Math.sin((nx * 46 + ny * 6) * Math.PI) * 12;
        r = 128 + furrow;
        g = 148 + furrow * 0.8;
        b = 76;
      }
      // Woodland canopy (top-right)
      else if (nx >= 0.5 && ny < 0.46) {
        const canopy = Math.sin(nx * 35) * Math.cos(ny * 35) * 14;
        r = 52 + canopy;
        g = 94 + canopy;
        b = 58 + canopy * 0.5;
      }
      // Water channel (bottom-right)
      else if (nx > 0.76 && ny > 0.56) {
        r = 46;
        g = 92;
        b = 126;
      }
      // Building roofs (bottom-left)
      else if (
        (nx > 0.1 && nx < 0.34 && ny > 0.6 && ny < 0.84) ||
        (nx > 0.4 && nx < 0.58 && ny > 0.62 && ny < 0.82)
      ) {
        const grid = (Math.floor(nx * 28) + Math.floor(ny * 22)) % 2 === 0;
        r = grid ? 186 : 156;
        g = grid ? 168 : 148;
        b = grid ? 156 : 142;
      }
      // Barren lot (center-bottom-right)
      else if (nx > 0.61 && nx < 0.75 && ny > 0.6 && ny < 0.82) {
        r = 166;
        g = 146;
        b = 114;
      }

      // Arterial road strip across middle
      if (ny > 0.47 && ny < 0.55) {
        r = 104;
        g = 108;
        b = 114;
        if (Math.abs(ny - 0.51) < 0.006 && Math.floor(nx * 24) % 2 === 0) {
          r = 212;
          g = 212;
          b = 204;
        }
      }

      const idx = (y * width + x) * 3;
      pixels[idx] = Math.max(0, Math.min(255, Math.round(r + noise)));
      pixels[idx + 1] = Math.max(0, Math.min(255, Math.round(g + noise)));
      pixels[idx + 2] = Math.max(0, Math.min(255, Math.round(b + noise)));
    }
  }

  // Build little-endian baseline TIFF + GeoTIFF tags
  const headerSize = 8;
  const pixelOffset = headerSize;
  const ifdOffset = pixelOffset + pixelByteCount + (pixelByteCount % 2); // word-aligned

  const numEntries = 13;
  const ifdSize = 2 + numEntries * 12 + 4;
  const extraOffset = ifdOffset + ifdSize;

  // Extra data block layout:
  // 1. BitsPerSample: 3 * uint16 = 6 bytes (+ 2 pad = 8 bytes)
  // 2. ModelPixelScaleTag (33550): 3 * float64 = 24 bytes
  // 3. ModelTiepointTag (33922): 6 * float64 = 48 bytes
  // 4. GeoKeyDirectoryTag (34735): 16 * uint16 = 32 bytes
  const bpsOffset = extraOffset;
  const scaleOffset = bpsOffset + 8;
  const tiepointOffset = scaleOffset + 24;
  const geoKeyOffset = tiepointOffset + 48;
  const totalBytes = geoKeyOffset + 32;

  const buffer = new ArrayBuffer(totalBytes);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  // TIFF Header ('II', 42, ifdOffset)
  view.setUint8(0, 0x49);
  view.setUint8(1, 0x49);
  view.setUint16(2, 42, true);
  view.setUint32(4, ifdOffset, true);

  // Write RGB pixels
  bytes.set(pixels, pixelOffset);

  // Write IFD entries (must be sorted strictly ascending by tag ID)
  let cursor = ifdOffset;
  view.setUint16(cursor, numEntries, true);
  cursor += 2;

  const writeEntry = (tag: number, type: number, count: number, valueOrOffset: number) => {
    view.setUint16(cursor, tag, true);
    view.setUint16(cursor + 2, type, true);
    view.setUint32(cursor + 4, count, true);
    if (type === 3 && count === 1) {
      view.setUint16(cursor + 8, valueOrOffset, true);
      view.setUint16(cursor + 10, 0, true);
    } else {
      view.setUint32(cursor + 8, valueOrOffset, true);
    }
    cursor += 12;
  };

  // TIFF types: 3 = SHORT (uint16), 4 = LONG (uint32), 12 = DOUBLE (float64)
  writeEntry(256, 4, 1, width); // ImageWidth
  writeEntry(257, 4, 1, height); // ImageLength
  writeEntry(258, 3, 3, bpsOffset); // BitsPerSample
  writeEntry(259, 3, 1, 1); // Compression = None
  writeEntry(262, 3, 1, 2); // PhotometricInterpretation = RGB
  writeEntry(273, 4, 1, pixelOffset); // StripOffsets
  writeEntry(277, 3, 1, 3); // SamplesPerPixel = 3
  writeEntry(278, 4, 1, height); // RowsPerStrip
  writeEntry(279, 4, 1, pixelByteCount); // StripByteCounts
  writeEntry(284, 3, 1, 1); // PlanarConfiguration = Chunky
  writeEntry(33550, 12, 3, scaleOffset); // ModelPixelScaleTag
  writeEntry(33922, 12, 6, tiepointOffset); // ModelTiepointTag
  writeEntry(34735, 3, 16, geoKeyOffset); // GeoKeyDirectoryTag

  // Next IFD offset = 0
  view.setUint32(cursor, 0, true);

  // BitsPerSample [8, 8, 8]
  view.setUint16(bpsOffset, 8, true);
  view.setUint16(bpsOffset + 2, 8, true);
  view.setUint16(bpsOffset + 4, 8, true);

  // ModelPixelScaleTag [scaleX, scaleY, 0]
  view.setFloat64(scaleOffset, scaleX, true);
  view.setFloat64(scaleOffset + 8, scaleY, true);
  view.setFloat64(scaleOffset + 16, 0, true);

  // ModelTiepointTag [0, 0, 0, minX, maxY, 0]
  view.setFloat64(tiepointOffset, 0, true);
  view.setFloat64(tiepointOffset + 8, 0, true);
  view.setFloat64(tiepointOffset + 16, 0, true);
  view.setFloat64(tiepointOffset + 24, minX, true);
  view.setFloat64(tiepointOffset + 32, maxY, true);
  view.setFloat64(tiepointOffset + 40, 0, true);

  // GeoKeyDirectoryTag:
  // Header: [1, 1, 0, 3 keys]
  // Key 1024 (GTModelTypeGeoKey): 1 = Projected, 2 = Geographic
  // Key 1025 (GTRasterTypeGeoKey): 1 = RasterPixelIsArea
  // Key 3072 (ProjectedCSTypeGeoKey) or 2048 (GeographicTypeGeoKey): epsg
  const geoKeyShorts = [
    1,
    1,
    0,
    3,
    1024,
    0,
    1,
    isGeographic ? 2 : 1,
    1025,
    0,
    1,
    1,
    isGeographic ? 2048 : 3072,
    0,
    1,
    opts.epsg,
  ];
  geoKeyShorts.forEach((val, idx) => {
    view.setUint16(geoKeyOffset + idx * 2, val, true);
  });

  return new File([buffer], opts.filename, {
    type: 'image/tiff',
    lastModified: Date.now(),
  });
}

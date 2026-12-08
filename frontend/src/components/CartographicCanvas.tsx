import { useEffect, useRef } from 'react';
import { LAND_COVER_MAP } from '../constants/landCover';
import { getClassLabel } from '../i18n/translations';
import type { LangCode, ThemeMode } from '../stores/uiStore';
import type { ClassId } from '../types/api';

interface CartographicCanvasProps {
  activeClassId: ClassId | null;
  onHoverClassChange?: (classId: ClassId | null) => void;
  theme?: ThemeMode;
  lang?: LangCode;
}

interface DemoParcel {
  id: string;
  classId: ClassId;
  /** Normalized polygon coordinates in [0..1, 0..1] */
  pts: Array<[number, number]>;
  confidence: number;
}

// Curated editorial land-cover parcel composition inspired by urban-rural aerial orthophoto mosaics
const PARCELS: DemoParcel[] = [
  // Agriculture (7) - large north-west & south-west terraced fields
  { id: 'A-01', classId: 7, confidence: 0.94, pts: [[0.06, 0.24], [0.30, 0.22], [0.34, 0.44], [0.08, 0.48]] },
  { id: 'A-02', classId: 7, confidence: 0.91, pts: [[0.07, 0.54], [0.31, 0.51], [0.29, 0.78], [0.05, 0.76]] },
  { id: 'A-03', classId: 7, confidence: 0.89, pts: [[0.42, 0.61], [0.64, 0.59], [0.66, 0.81], [0.40, 0.82]] },

  // Water (4) - meandering river channel & eastern pond
  {
    id: 'W-01',
    classId: 4,
    confidence: 0.97,
    pts: [
      [0.03, 0.49],
      [0.33, 0.45],
      [0.58, 0.51],
      [0.94, 0.47],
      [0.95, 0.53],
      [0.58, 0.57],
      [0.33, 0.50],
      [0.03, 0.53],
    ],
  },
  { id: 'W-02', classId: 4, confidence: 0.93, pts: [[0.70, 0.62], [0.89, 0.60], [0.91, 0.79], [0.71, 0.81]] },

  // Road (3) - north-south arterial & east-west collector
  { id: 'R-01', classId: 3, confidence: 0.90, pts: [[0.34, 0.14], [0.385, 0.14], [0.37, 0.85], [0.325, 0.85]] },
  { id: 'R-02', classId: 3, confidence: 0.86, pts: [[0.38, 0.37], [0.92, 0.35], [0.92, 0.39], [0.38, 0.41]] },

  // Buildings (2) - dense architectural footprints along collector road
  { id: 'B-01', classId: 2, confidence: 0.96, pts: [[0.41, 0.21], [0.54, 0.20], [0.545, 0.34], [0.41, 0.345]] },
  { id: 'B-02', classId: 2, confidence: 0.93, pts: [[0.565, 0.20], [0.69, 0.195], [0.695, 0.335], [0.565, 0.34]] },
  { id: 'B-03', classId: 2, confidence: 0.88, pts: [[0.41, 0.425], [0.51, 0.42], [0.515, 0.485], [0.405, 0.485]] },
  { id: 'B-04', classId: 2, confidence: 0.92, pts: [[0.715, 0.24], [0.815, 0.235], [0.82, 0.33], [0.715, 0.335]] },

  // Barren (5) - construction / misclassified test plot
  { id: 'L-01', classId: 5, confidence: 0.41, pts: [[0.535, 0.42], [0.66, 0.415], [0.665, 0.49], [0.535, 0.49]] },
  { id: 'L-02', classId: 5, confidence: 0.79, pts: [[0.685, 0.41], [0.81, 0.405], [0.815, 0.47], [0.685, 0.475]] },

  // Vegetation (6) - woodland belt & park buffer
  { id: 'V-01', classId: 6, confidence: 0.95, pts: [[0.72, 0.12], [0.93, 0.11], [0.94, 0.32], [0.835, 0.325], [0.83, 0.215], [0.72, 0.22]] },
  { id: 'V-02', classId: 6, confidence: 0.87, pts: [[0.19, 0.56], [0.305, 0.545], [0.295, 0.66], [0.185, 0.665]] },

  // Background (1) - paved edge apron
  { id: 'G-01', classId: 1, confidence: 0.71, pts: [[0.83, 0.405], [0.92, 0.40], [0.925, 0.46], [0.83, 0.465]] },
];

function pointInPolygon(x: number, y: number, pts: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function centroidOf(pts: Array<[number, number]>): [number, number] {
  let sx = 0;
  let sy = 0;
  for (const [x, y] of pts) {
    sx += x;
    sy += y;
  }
  return [sx / pts.length, sy / pts.length];
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

let cartoPaletteCache: { theme: ThemeMode; base: string; markerFill: string; markerStroke: string } | null = null;

function cartoPalette(theme: ThemeMode) {
  if (!cartoPaletteCache || cartoPaletteCache.theme !== theme) {
    const css = getComputedStyle(document.documentElement);
    const read = (name: string) => css.getPropertyValue(name).trim();
    cartoPaletteCache = {
      theme,
      base: read('--gis-canvas'),
      markerFill: read('--gis-surface'),
      markerStroke: read('--gis-ink'),
    };
  }
  return cartoPaletteCache;
}

export function CartographicCanvas({
  activeClassId,
  onHoverClassChange,
  theme = 'light',
  lang = 'zh',
}: CartographicCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const activeClassRef = useRef<ClassId | null>(activeClassId);
  const onHoverRef = useRef(onHoverClassChange);
  const themeRef = useRef<ThemeMode>(theme);
  const langRef = useRef<LangCode>(lang);

  activeClassRef.current = activeClassId;
  onHoverRef.current = onHoverClassChange;
  themeRef.current = theme;
  langRef.current = lang;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let width = 0;
    let height = 0;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let rafId = 0;

    const pointer = {
      targetX: -999,
      targetY: -999,
      x: -999,
      y: -999,
      inside: false,
      lensRadius: 0,
    };

    const parcelGlow = new Float32Array(PARCELS.length);
    let lastReportedHover: ClassId | null = null;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = rect.width;
      height = rect.height;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
    };

    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();

    const handleMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      pointer.targetX = e.clientX - rect.left;
      pointer.targetY = e.clientY - rect.top;
      if (!pointer.inside) {
        pointer.x = pointer.targetX;
        pointer.y = pointer.targetY;
      }
      pointer.inside = true;
    };

    const handleLeave = () => {
      pointer.inside = false;
      if (lastReportedHover !== null) {
        lastReportedHover = null;
        onHoverRef.current?.(null);
      }
    };

    canvas.addEventListener('pointermove', handleMove);
    canvas.addEventListener('pointerleave', handleLeave);

    const startTime = performance.now();

    const draw = (now: number) => {
      const t = prefersReduced ? 0 : (now - startTime) * 0.00035;
      const isDark = themeRef.current === 'dark';
      const palette = cartoPalette(themeRef.current);

      const lerp = prefersReduced ? 1 : 0.14;
      pointer.x += (pointer.targetX - pointer.x) * lerp;
      pointer.y += (pointer.targetY - pointer.y) * lerp;
      const targetLens = pointer.inside ? 148 : 0;
      pointer.lensRadius += (targetLens - pointer.lensRadius) * 0.14;

      ctx.save();
      ctx.scale(dpr, dpr);

      // Base drafting surface (light warm mineral vs dark slate cartographic plate)
      ctx.fillStyle = palette.base;
      ctx.fillRect(0, 0, width, height);

      const px = pointer.inside && !prefersReduced ? ((pointer.x / Math.max(1, width)) - 0.5) * -10 : 0;
      const py = pointer.inside && !prefersReduced ? ((pointer.y / Math.max(1, height)) - 0.5) * -8 : 0;

      // 1. Fine cartographic graticule
      const step = 72;
      ctx.strokeStyle = isDark ? 'rgba(226, 232, 240, 0.055)' : 'rgba(20, 20, 19, 0.045)';
      ctx.lineWidth = 1;
      for (let x = ((px * 0.4) % step + step) % step; x < width; x += step) {
        ctx.beginPath();
        ctx.moveTo(x + 0.5, 0);
        ctx.lineTo(x + 0.5, height);
        ctx.stroke();
      }
      for (let y = ((py * 0.4) % step + step) % step; y < height; y += step) {
        ctx.beginPath();
        ctx.moveTo(0, y + 0.5);
        ctx.lineTo(width, y + 0.5);
        ctx.stroke();
      }

      // Graticule intersection crosshairs
      ctx.strokeStyle = isDark ? 'rgba(226, 232, 240, 0.15)' : 'rgba(20, 20, 19, 0.14)';
      for (let x = ((px * 0.4) % step + step) % step; x < width; x += step) {
        for (let y = ((py * 0.4) % step + step) % step; y < height; y += step) {
          ctx.beginPath();
          ctx.moveTo(x - 3, y + 0.5);
          ctx.lineTo(x + 4, y + 0.5);
          ctx.moveTo(x + 0.5, y - 3);
          ctx.lineTo(x + 0.5, y + 4);
          ctx.stroke();
        }
      }

      // 2. Flowing subtle topographic contour lines
      ctx.strokeStyle = isDark ? 'rgba(56, 189, 248, 0.08)' : 'rgba(27, 73, 101, 0.065)';
      ctx.lineWidth = 1;
      for (let c = 0; c < 7; c++) {
        ctx.beginPath();
        const baseY = height * (0.16 + c * 0.115);
        for (let x = 0; x <= width; x += 20) {
          const wave =
            Math.sin(x * 0.0045 + t + c * 0.9) * 18 +
            Math.cos(x * 0.009 - t * 0.6 + c * 1.4) * 9;
          const y = baseY + wave + py * 0.5;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }

      // 3. Land-cover vector parcels
      const padX = Math.max(24, width * 0.04);
      const padTop = Math.max(120, height * 0.22);
      const padBottom = Math.max(76, height * 0.12);
      const fieldW = Math.max(120, width - padX * 2);
      const fieldH = Math.max(120, height - padTop - padBottom);

      const nx = (pointer.x - padX - px) / fieldW;
      const ny = (pointer.y - padTop - py) / fieldH;

      let hoveredParcel: DemoParcel | null = null;
      if (pointer.inside) {
        for (let i = PARCELS.length - 1; i >= 0; i--) {
          if (pointInPolygon(nx, ny, PARCELS[i].pts)) {
            hoveredParcel = PARCELS[i];
            break;
          }
        }
      }

      const nextHoverClass = hoveredParcel?.classId ?? null;
      if (nextHoverClass !== lastReportedHover) {
        lastReportedHover = nextHoverClass;
        onHoverRef.current?.(nextHoverClass);
      }

      const lockedClass = activeClassRef.current;

      PARCELS.forEach((parcel, idx) => {
        const meta = LAND_COVER_MAP[parcel.classId];
        const [cxNorm, cyNorm] = centroidOf(parcel.pts);
        const cx = padX + cxNorm * fieldW + px;
        const cy = padTop + cyNorm * fieldH + py;
        const dist = pointer.inside ? Math.hypot(pointer.x - cx, pointer.y - cy) : 9999;

        const isHovered = hoveredParcel?.id === parcel.id;
        const isClassFocused = lockedClass !== null && parcel.classId === lockedClass;
        const inLens = pointer.inside && dist < pointer.lensRadius * 1.15;

        let targetGlow = isDark ? 0.14 : 0.09;
        if (lockedClass !== null) {
          targetGlow = isClassFocused ? 0.92 : 0.04;
        } else if (isHovered) {
          targetGlow = 1;
        } else if (inLens) {
          targetGlow = 0.22 + (1 - dist / (pointer.lensRadius * 1.15)) * 0.45;
        }

        parcelGlow[idx] += (targetGlow - parcelGlow[idx]) * (prefersReduced ? 1 : 0.15);
        const g = parcelGlow[idx];

        ctx.beginPath();
        parcel.pts.forEach(([ux, uy], pi) => {
          const sx = padX + ux * fieldW + px;
          const sy = padTop + uy * fieldH + py;
          if (pi === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        });
        ctx.closePath();

        ctx.fillStyle = hexToRgba(meta.color, (isDark ? 0.08 : 0.05) + g * 0.36);
        ctx.fill();

        ctx.strokeStyle =
          g > 0.55
            ? hexToRgba(isDark ? meta.color : meta.borderColor, 0.88)
            : isDark
              ? `rgba(226, 232, 240, ${0.14 + g * 0.32})`
              : `rgba(20, 20, 19, ${0.12 + g * 0.28})`;
        ctx.lineWidth = isHovered || isClassFocused ? 1.5 : 0.9;
        if (parcel.confidence < 0.5 && (isHovered || isClassFocused)) {
          ctx.setLineDash([4, 3]);
        } else {
          ctx.setLineDash([]);
        }
        ctx.stroke();
        ctx.setLineDash([]);

        if (g > 0.55) {
          ctx.fillStyle = palette.markerFill;
          ctx.strokeStyle = palette.markerStroke;
          ctx.lineWidth = 1.1;
          for (const [ux, uy] of parcel.pts) {
            const sx = padX + ux * fieldW + px;
            const sy = padTop + uy * fieldH + py;
            ctx.fillRect(sx - 2.5, sy - 2.5, 5, 5);
            ctx.strokeRect(sx - 2.5, sy - 2.5, 5, 5);
          }
        }
      });

      // 4. Precision optical reticle & live coordinate readout following pointer
      if (pointer.lensRadius > 4) {
        const alpha = Math.min(1, pointer.lensRadius / 120);
        ctx.save();
        ctx.strokeStyle = isDark
          ? `rgba(125, 211, 252, ${0.32 * alpha})`
          : `rgba(27, 73, 101, ${0.22 * alpha})`;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 4]);
        ctx.beginPath();
        ctx.arc(pointer.x, pointer.y, pointer.lensRadius * 0.42, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.strokeStyle = isDark
          ? `rgba(241, 245, 249, ${0.65 * alpha})`
          : `rgba(20, 20, 19, ${0.55 * alpha})`;
        ctx.beginPath();
        ctx.moveTo(pointer.x - 10, pointer.y);
        ctx.lineTo(pointer.x - 3, pointer.y);
        ctx.moveTo(pointer.x + 3, pointer.y);
        ctx.lineTo(pointer.x + 10, pointer.y);
        ctx.moveTo(pointer.x, pointer.y - 10);
        ctx.lineTo(pointer.x, pointer.y - 3);
        ctx.moveTo(pointer.x, pointer.y + 3);
        ctx.lineTo(pointer.x, pointer.y + 10);
        ctx.stroke();

        const lng = (120.008 + Math.max(0, Math.min(1, nx)) * 0.016).toFixed(5);
        const lat = (30.379 - Math.max(0, Math.min(1, ny)) * 0.011).toFixed(5);
        const tagX = pointer.x + 16 > width - 190 ? pointer.x - 185 : pointer.x + 16;
        const tagY = pointer.y - 12 < 24 ? pointer.y + 20 : pointer.y - 12;

        ctx.font = '10.5px "IBM Plex Mono", monospace';
        ctx.fillStyle = isDark
          ? `rgba(226, 232, 240, ${0.86 * alpha})`
          : `rgba(20, 20, 19, ${0.78 * alpha})`;
        ctx.fillText(`${lng}°E  ${lat}°N`, tagX, tagY);

        if (hoveredParcel) {
          const meta = LAND_COVER_MAP[hoveredParcel.classId];
          ctx.fillStyle = meta.color;
          ctx.fillRect(tagX, tagY + 7, 7, 7);
          ctx.strokeStyle = isDark ? palette.markerStroke : meta.borderColor;
          ctx.lineWidth = 0.8;
          ctx.strokeRect(tagX, tagY + 7, 7, 7);

          ctx.font = '500 11px "Noto Sans SC", sans-serif';
          ctx.fillStyle = isDark
            ? `rgba(248, 250, 252, ${0.92 * alpha})`
            : `rgba(20, 20, 19, ${0.88 * alpha})`;
          ctx.fillText(
            `${getClassLabel(hoveredParcel.classId, langRef.current)} · ${(hoveredParcel.confidence * 100).toFixed(0)}%`,
            tagX + 12,
            tagY + 14.5,
          );
        }
        ctx.restore();
      }

      ctx.restore();
      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
      canvas.removeEventListener('pointermove', handleMove);
      canvas.removeEventListener('pointerleave', handleLeave);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className="w-full h-full block cursor-crosshair select-none"
      aria-label="Interactive land cover vector drafting canvas"
    />
  );
}

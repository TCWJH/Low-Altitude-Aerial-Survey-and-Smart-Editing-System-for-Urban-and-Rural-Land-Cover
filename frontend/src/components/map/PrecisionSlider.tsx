import { useCallback, useRef } from 'react';

interface PrecisionSliderProps {
  min: number;
  max: number;
  step: number;
  value: number;
  disabled?: boolean;
  label: string;
  onChange: (next: number) => void;
}

export function PrecisionSlider({
  min,
  max,
  step,
  value,
  disabled = false,
  label,
  onChange,
}: PrecisionSliderProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const ratio = Math.max(0, Math.min(1, (value - min) / (max - min || 1)));

  const updateFromClientX = useCallback(
    (clientX: number) => {
      if (disabled || !trackRef.current) return;
      const rect = trackRef.current.getBoundingClientRect();
      const raw = Math.max(0, Math.min(1, (clientX - rect.left) / (rect.width || 1)));
      const stepped = Math.round((min + raw * (max - min)) / step) * step;
      const clamped = Number(Math.max(min, Math.min(max, stepped)).toFixed(4));
      onChange(clamped);
    },
    [disabled, min, max, step, onChange],
  );

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-disabled={disabled}
      onPointerDown={(e) => {
        if (disabled) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        updateFromClientX(e.clientX);
      }}
      onPointerMove={(e) => {
        if (disabled || e.buttons !== 1) return;
        updateFromClientX(e.clientX);
      }}
      onKeyDown={(e) => {
        if (disabled) return;
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
          e.preventDefault();
          onChange(Number(Math.min(max, value + step).toFixed(4)));
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
          e.preventDefault();
          onChange(Number(Math.max(min, value - step).toFixed(4)));
        }
      }}
      className={`relative h-4 flex items-center select-none touch-none focus:outline-none ${
        disabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'
      }`}
    >
      <div className="w-full h-1.5 rounded-full bg-[#E2E8F0] overflow-hidden">
        <div
          className="h-full bg-[#1B4965] rounded-full"
          style={{ width: `${ratio * 100}%` }}
        />
      </div>
      <div
        className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-white border-2 border-[#1B4965] shadow-xs"
        style={{ left: `${ratio * 100}%` }}
      />
    </div>
  );
}

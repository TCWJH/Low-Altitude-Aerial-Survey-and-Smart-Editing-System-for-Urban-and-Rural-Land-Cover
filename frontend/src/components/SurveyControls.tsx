export const toolButton = 'inline-flex min-h-9 items-center justify-center gap-1.5 rounded border border-line-strong bg-surface px-3 py-1 text-sm text-ink-2 hover:bg-raised disabled:cursor-not-allowed disabled:opacity-45';
export const mainButton = 'inline-flex min-h-9 items-center justify-center gap-1.5 rounded bg-accent px-3 py-1 text-sm font-medium text-on-accent hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-45';
export const panel = 'survey-panel min-w-0 space-y-3 rounded border border-line bg-surface p-4';
export const area = (m2: number) => m2.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + ' m²';
export function VersionSelect({ label, current, value, onChange }: {
  label: string; current: number; value: number; onChange: (version: number) => void;
}) {
  return <label className="inline-flex items-center gap-2 text-sm">{label}
    <select className="rounded border border-line-strong bg-surface px-2 py-1.5" value={value} onChange={(e) => onChange(Number(e.target.value))}>
      {Array.from({length: current}, (_, i) => current - i).map((v) => <option key={v} value={v}>v{v}{v === current ? '（当前）' : ''}</option>)}
    </select></label>;
}

/**
 * Theme bridge for canvas-rendered widgets (ECharts, custom SVG).
 *
 * DOM styling comes from Tailwind utilities bound to the `--gis-*` CSS variables
 * (see `index.css`), so switching `html.dark` re-themes the whole app automatically.
 * Canvas widgets cannot read CSS variables directly, so they call `chartTheme()` and
 * re-render through `watchTheme()` when the user flips the theme.
 */

export interface ChartTheme {
  ink: string;
  inkSecondary: string;
  inkMuted: string;
  border: string;
  surface: string;
  surfaceSubtle: string;
  tooltipBg: string;
  accent: string;
  grid: string;
  isDark: boolean;
}

function cssVar(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

export function isDarkTheme(): boolean {
  return typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
}

export function chartTheme(): ChartTheme {
  const dark = isDarkTheme();
  return {
    ink: cssVar('--gis-ink', dark ? '#E8EEF5' : '#14181F'),
    inkSecondary: cssVar('--gis-ink-secondary', dark ? '#A3B0BE' : '#4A5261'),
    inkMuted: cssVar('--gis-ink-muted', dark ? '#7E8B99' : '#78818F'),
    border: cssVar('--gis-border', dark ? '#273140' : '#E3E6EB'),
    surface: cssVar('--gis-surface', dark ? '#141A21' : '#FFFFFF'),
    surfaceSubtle: cssVar('--gis-surface-subtle', dark ? '#1E2733' : '#F2F4F7'),
    tooltipBg: cssVar('--gis-chart-tooltip-bg', dark ? '#1A222C' : '#FFFFFF'),
    accent: cssVar('--gis-accent', dark ? '#2D6F96' : '#1B4965'),
    grid: cssVar('--gis-chart-grid', dark ? 'rgba(232,238,245,0.10)' : 'rgba(20,24,31,0.08)'),
    isDark: dark,
  };
}

/**
 * Calls `listener` whenever the app switches between light and dark.
 * Returns an unsubscribe function.
 */
export function watchTheme(listener: () => void): () => void {
  if (typeof document === 'undefined') return () => {};
  const observer = new MutationObserver((mutations) => {
    if (mutations.some((m) => m.attributeName === 'class')) listener();
  });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  return () => observer.disconnect();
}

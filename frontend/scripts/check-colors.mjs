#!/usr/bin/env node
/**
 * Fails when source files hardcode colors instead of using the `--gis-*` token layer.
 *
 * Why: dark mode used to be a list of `html.dark .bg-white { !important }` overrides.
 * Any color family missing from that list (Tailwind `slate-*`, brand hex, gradients)
 * silently stayed light. Semantic utilities (`bg-surface`, `text-ink-2`, `border-line`,
 * `text-danger`, ...) resolve to CSS variables and follow the theme automatically.
 *
 * Run: `npm run check:colors`
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(process.cwd(), 'src');

// Files allowed to contain raw colors.
const ALLOWLIST = new Set([
  'index.css',              // token definitions
  'constants/landCover.ts', // 7-class fill colors are data semantics, single source of truth
  'utils/reportMap.ts',     // server-side report rendering mirrors landCover colors
  'components/BrandLogo.tsx', // fixed brand mark colors
  'utils/chartTheme.ts',      // documented fallbacks mirroring index.css
  'components/ChangeImageryCompare.css', // swipe-pane map overlays (photo-layer chrome)
  'components/landTransitionMatrix.css', // land-flow matrix data palette
  'pages/buildingExtraction.css',        // building threshold palette
  'pages/surveyWorkspace.css',           // per-page map chrome
]);

const PALETTE =
  'white|black|slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';
const PATTERNS = [
  { name: 'hex color', re: /#[0-9a-fA-F]{3,8}\b/g },
  { name: 'tailwind palette class', re: new RegExp(`\\b(?:bg|text|border|divide|ring|fill|stroke|from|via|to)-(?:${PALETTE})(?:-\\d{2,3})?(?:\\/\\d{1,3})?\\b`, 'g') },
  { name: 'tailwind !important', re: /\b(?:bg|text|border|divide|ring|fill|stroke)-[a-z0-9[/\]-]+!/g },
];

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === '__tests__' || entry === 'node_modules') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx|css)$/.test(entry)) out.push(full);
  }
  return out;
}

const violations = [];
for (const file of walk(ROOT)) {
  const rel = relative(ROOT, file).replaceAll('\\', '/');
  if (ALLOWLIST.has(rel)) continue;
  const text = readFileSync(file, 'utf8');
  for (const { name, re } of PATTERNS) {
    for (const match of text.matchAll(re)) {
      const line = text.slice(0, match.index).split('\n').length;
      violations.push(`${rel}:${line}  ${name}: ${match[0]}`);
    }
  }
}

if (violations.length) {
  console.error(`check:colors \u2014 ${violations.length} hardcoded color(s) found:\n`);
  for (const v of violations.slice(0, 200)) console.error('  ' + v);
  if (violations.length > 200) console.error(`  ... and ${violations.length - 200} more`);
  console.error('\nUse semantic utilities instead: bg-canvas|surface|raised|subtle|inset, text-ink|ink-2|ink-3|accent-ink, border-line|line-strong, text-success|warning|danger (+ bg-*-soft).');
  process.exit(1);
}

console.log('check:colors \u2014 OK, no hardcoded colors outside the token layer.');

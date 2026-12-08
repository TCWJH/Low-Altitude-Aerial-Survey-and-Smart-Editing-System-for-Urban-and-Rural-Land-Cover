import { create } from 'zustand';

export type ThemeMode = 'light' | 'dark';
export type LangCode = 'zh' | 'en';

const THEME_KEY = 'lai_lcs_theme_v1';
const LANG_KEY = 'lai_lcs_lang_v1';

function readStoredTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    const raw = window.localStorage.getItem(THEME_KEY);
    if (raw === 'dark' || raw === 'light') return raw;
  } catch {
    // ignore storage errors
  }
  return 'light';
}

function readStoredLang(): LangCode {
  if (typeof window === 'undefined') return 'zh';
  try {
    const raw = window.localStorage.getItem(LANG_KEY);
    if (raw === 'en' || raw === 'zh') return raw;
  } catch {
    // ignore storage errors
  }
  return 'zh';
}

export function applyDocumentThemeAndLang(theme: ThemeMode, lang: LangCode) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  root.dataset.theme = theme;
  root.lang = lang === 'zh' ? 'zh-CN' : 'en';
}

interface UiState {
  theme: ThemeMode;
  lang: LangCode;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  setLang: (lang: LangCode) => void;
  toggleLang: () => void;
}

const initialTheme = readStoredTheme();
const initialLang = readStoredLang();
applyDocumentThemeAndLang(initialTheme, initialLang);

export const useUiStore = create<UiState>((set, get) => ({
  theme: initialTheme,
  lang: initialLang,
  setTheme: (theme) => {
    try {
      window.localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore
    }
    applyDocumentThemeAndLang(theme, get().lang);
    set({ theme });
  },
  toggleTheme: () => {
    const next: ThemeMode = get().theme === 'light' ? 'dark' : 'light';
    get().setTheme(next);
  },
  setLang: (lang) => {
    try {
      window.localStorage.setItem(LANG_KEY, lang);
    } catch {
      // ignore
    }
    applyDocumentThemeAndLang(get().theme, lang);
    set({ lang });
  },
  toggleLang: () => {
    const next: LangCode = get().lang === 'zh' ? 'en' : 'zh';
    get().setLang(next);
  },
}));

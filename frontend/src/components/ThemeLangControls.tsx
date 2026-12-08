import { Moon, Sun } from 'lucide-react';
import { useUiStore } from '../stores/uiStore';
import { useI18n } from '../i18n/translations';

interface ThemeLangControlsProps {
  compact?: boolean;
}

export function ThemeLangControls({ compact = false }: ThemeLangControlsProps) {
  const theme = useUiStore((s) => s.theme);
  const toggleTheme = useUiStore((s) => s.toggleTheme);
  const lang = useUiStore((s) => s.lang);
  const toggleLang = useUiStore((s) => s.toggleLang);
  const { t } = useI18n();

  return (
    <div className="inline-flex items-center gap-1.5 shrink-0">
      <button
        type="button"
        onClick={toggleLang}
        title={t('lang_switch')}
        aria-label={t('lang_switch')}
        className={`${
          compact ? 'h-7 px-2 text-[11px]' : 'h-7 px-2 text-[11px]'
        } font-mono-tabular font-medium rounded border border-[#E4E7EC] text-[#52525B] hover:text-[#18181B] hover:bg-[#F4F5F7] transition-colors cursor-pointer`}
      >
        {lang === 'zh' ? 'EN' : '中'}
      </button>

      <button
        type="button"
        onClick={toggleTheme}
        title={theme === 'light' ? t('theme_to_dark') : t('theme_to_light')}
        aria-label={theme === 'light' ? t('theme_to_dark') : t('theme_to_light')}
        className="h-7 w-7 inline-flex items-center justify-center rounded border border-[#E4E7EC] text-[#52525B] hover:text-[#18181B] hover:bg-[#F4F5F7] transition-colors cursor-pointer"
      >
        {theme === 'light' ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
      </button>
    </div>
  );
}

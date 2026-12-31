import { Moon, Sun } from 'lucide-react';
import { useI18n } from '@/lib/i18n/provider';
import { useTheme } from '@/lib/use-theme';

/** Switch between the two Nocturne themes; the choice persists in `gmw-theme`. */
export function ThemeToggle() {
    const { t } = useI18n();
    const { theme, toggleTheme } = useTheme();
    const label = theme === 'dark' ? t('common.themeLight') : t('common.themeDark');

    return (
        <button
            type="button"
            className="icon-button theme-toggle"
            onClick={toggleTheme}
            aria-label={label}
            title={label}
        >
            {theme === 'dark' ? <Sun size={17} aria-hidden="true" /> : <Moon size={17} aria-hidden="true" />}
        </button>
    );
}

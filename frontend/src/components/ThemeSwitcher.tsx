import { Moon, Sun } from 'lucide-react';
import { useTheme } from '../theme';

export function ColorModeToggle() {
  const { colorMode, setColorMode } = useTheme();
  const isDark = colorMode === 'dark';

  return (
    <div className="theme-switcher color-mode-toggle" role="group" aria-label="Color mode">
      <button
        type="button"
        className={!isDark ? 'active' : ''}
        aria-pressed={!isDark}
        title="Light mode"
        onClick={() => setColorMode('light')}
      >
        <Sun size={15} aria-hidden />
        <span>Light</span>
      </button>
      <button
        type="button"
        className={isDark ? 'active' : ''}
        aria-pressed={isDark}
        title="Dark mode"
        onClick={() => setColorMode('dark')}
      >
        <Moon size={15} aria-hidden />
        <span>Dark</span>
      </button>
    </div>
  );
}
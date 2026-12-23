import { Moon, Sun } from 'lucide-react';
import { useTheme } from '../theme';

export function ColorModeToggle() {
  const { colorMode, setColorMode } = useTheme();
  const isDark = colorMode === 'dark';

  return (
    <button
      type="button"
      role="switch"
      aria-checked={isDark}
      aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      className={`color-mode-toggle${isDark ? ' is-dark' : ''}`}
      onClick={() => setColorMode(isDark ? 'light' : 'dark')}
    >
      <span className="color-mode-thumb" aria-hidden="true" />
      <span className="color-mode-icon color-mode-sun" aria-hidden="true">
        <Sun size={14} />
      </span>
      <span className="color-mode-icon color-mode-moon" aria-hidden="true">
        <Moon size={14} />
      </span>
    </button>
  );
}
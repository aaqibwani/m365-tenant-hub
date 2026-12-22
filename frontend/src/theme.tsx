import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

export type ColorMode = 'light' | 'dark';

const STORAGE_KEY = 'm365-hub-color-mode';
const LEGACY_THEME_KEY = 'm365-hub-ui-theme';

type ThemeContextValue = {
  colorMode: ColorMode;
  setColorMode: (mode: ColorMode) => void;
  toggleColorMode: () => void;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function readStoredColorMode(): ColorMode {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    if (value === 'light' || value === 'dark') return value;
    const legacy = localStorage.getItem(LEGACY_THEME_KEY);
    if (legacy === 'fleetora' || legacy === 'dastone') return 'light';
  } catch {
    /* ignore */
  }
  return 'light';
}

function applyDocumentTheme(mode: ColorMode) {
  const root = document.documentElement;
  root.setAttribute('data-theme', 'fleetora');
  root.setAttribute('data-color-mode', mode);
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [colorMode, setColorModeState] = useState<ColorMode>(() => readStoredColorMode());

  useEffect(() => {
    applyDocumentTheme(colorMode);
    try {
      localStorage.setItem(STORAGE_KEY, colorMode);
    } catch {
      /* ignore */
    }
  }, [colorMode]);

  const value = useMemo(
    () => ({
      colorMode,
      setColorMode: setColorModeState,
      toggleColorMode: () => setColorModeState((m) => (m === 'light' ? 'dark' : 'light')),
    }),
    [colorMode],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider');
  return ctx;
}
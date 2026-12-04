import React from "react";

import type { Theme } from "../ThemeToggle.types";
import {
  getBrowserThemeStorage,
  readThemePreference,
  THEME_STORAGE_KEY,
  writeThemePreference,
} from "../ThemeToggle.storage";

const LOCAL_THEME_CHANGE_EVENT = "theme-preference-change";

interface ThemePreferenceState {
  theme: Theme;
  selectTheme(theme: Theme): void;
}

function getStoredTheme(): Theme {
  return readThemePreference(getBrowserThemeStorage());
}

function getServerTheme(): Theme {
  return "system";
}

function subscribeToStoredTheme(onChange: () => void): () => void {
  const handleStorage = (event: StorageEvent): void => {
    if (event.key === null || event.key === THEME_STORAGE_KEY) onChange();
  };
  window.addEventListener("storage", handleStorage);
  window.addEventListener(LOCAL_THEME_CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", handleStorage);
    window.removeEventListener(LOCAL_THEME_CHANGE_EVENT, onChange);
  };
}

function applyTheme(theme: Theme): void {
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const isDark = theme === "dark" || (theme === "system" && prefersDark);
  document.documentElement.classList.toggle("dark", isDark);
}

export function useThemePreference(): ThemePreferenceState {
  const [pageTheme, setPageTheme] = React.useState<Theme | null>(null);
  const storedTheme: Theme = React.useSyncExternalStore(
    subscribeToStoredTheme,
    getStoredTheme,
    getServerTheme,
  );
  const theme: Theme = pageTheme ?? storedTheme;

  React.useEffect(() => {
    const clearPageTheme = (event: StorageEvent): void => {
      if (event.key === null || event.key === THEME_STORAGE_KEY) {
        setPageTheme(null);
      }
    };
    window.addEventListener("storage", clearPageTheme);
    return () => window.removeEventListener("storage", clearPageTheme);
  }, []);

  React.useEffect(() => {
    applyTheme(theme);

    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const handleSystemChange = (): void => {
      if (theme === "system") applyTheme("system");
    };
    mediaQuery.addEventListener("change", handleSystemChange);
    return () => mediaQuery.removeEventListener("change", handleSystemChange);
  }, [theme]);

  const selectTheme = React.useCallback((nextTheme: Theme): void => {
    const didPersist: boolean = writeThemePreference(
      getBrowserThemeStorage(),
      nextTheme,
    );
    if (didPersist) {
      setPageTheme(null);
      window.dispatchEvent(new Event(LOCAL_THEME_CHANGE_EVENT));
    } else {
      setPageTheme(nextTheme);
    }
    applyTheme(nextTheme);
  }, []);

  return { theme, selectTheme };
}

import { describe, expect, it } from "vitest";

import {
  readThemePreference,
  THEME_STORAGE_KEY,
  type ThemePreferenceStorage,
  writeThemePreference,
} from "./ThemeToggle.storage";

describe("theme preference storage", () => {
  it("falls back to system when storage is missing or throws while reading", () => {
    const throwingStorage: ThemePreferenceStorage = {
      getItem: () => {
        throw new Error("storage denied");
      },
      setItem: () => undefined,
    };

    expect(readThemePreference(undefined)).toBe("system");
    expect(readThemePreference(throwingStorage)).toBe("system");
  });

  it("accepts only supported stored themes", () => {
    expect(readThemePreference(storageWithValue("dark"))).toBe("dark");
    expect(readThemePreference(storageWithValue("unsupported"))).toBe("system");
  });

  it("reports a denied write without throwing", () => {
    const throwingStorage: ThemePreferenceStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("storage denied");
      },
    };

    expect(writeThemePreference(throwingStorage, "dark")).toBe(false);
    expect(writeThemePreference(undefined, "dark")).toBe(false);
  });

  it("persists a supported theme when storage is available", () => {
    const values: Map<string, string> = new Map();
    const storage: ThemePreferenceStorage = {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    };

    expect(writeThemePreference(storage, "light")).toBe(true);
    expect(values.get(THEME_STORAGE_KEY)).toBe("light");
  });
});

function storageWithValue(value: string): ThemePreferenceStorage {
  return {
    getItem: () => value,
    setItem: () => undefined,
  };
}

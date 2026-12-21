import { useSyncExternalStore } from "react";

export type Theme = "dark" | "light";
type ThemeMode = Theme | "auto";
type TerminalThemeMode = Theme | "follow";

export interface AppearancePreferences {
  theme: ThemeMode;
  timeZone: string;
  terminal: TerminalThemeMode;
}

const appearanceStorageKey = "controller-center:appearance";
const themeStorageKey = "controller-center:theme";
const timeZoneStorageKey = "controller-center:theme-time-zone";
const terminalStorageKey = "controller-center:terminal-theme";
export const defaultThemeTimeZone = "Asia/Shanghai";
export const themeTimeZones = [...new Set([
  defaultThemeTimeZone,
  "UTC",
  Intl.DateTimeFormat().resolvedOptions().timeZone,
  ...(Intl.supportedValuesOf?.("timeZone") ?? []),
])];

const toolbarColors: Record<Theme, string> = { dark: "#10151e", light: "#f4f7fb" };
const listeners = new Set<() => void>();
let preferences: AppearancePreferences = { theme: "auto", timeZone: defaultThemeTimeZone, terminal: "follow" };
let currentTheme: Theme = "dark";
let currentTerminalTheme: Theme = "dark";
let themeTimer: number | undefined;
const defaultClock = clockForTimeZone(defaultThemeTimeZone);
let themeClock = defaultClock;

function clockForTimeZone(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" });
}

function refreshTheme(): void {
  window.clearTimeout(themeTimer);
  const now = Date.now();
  const hour = preferences.theme === "auto" ? Number(themeClock.format(now)) : 0;
  currentTheme = preferences.theme === "auto" ? (hour >= 7 && hour < 19 ? "light" : "dark") : preferences.theme;
  currentTerminalTheme = preferences.terminal === "follow" ? currentTheme : preferences.terminal;
  const { dataset } = document.documentElement;
  if (dataset.theme !== currentTheme) {
    dataset.theme = currentTheme;
    document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute("content", toolbarColors[currentTheme]);
  }
  if (dataset.terminalTheme !== currentTerminalTheme) dataset.terminalTheme = currentTerminalTheme;
  if (preferences.theme === "auto") themeTimer = window.setTimeout(refreshTheme, 60_000 - (now % 60_000));
  for (const listener of listeners) listener();
}

function readPreference(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function applyPreferences(next: AppearancePreferences): void {
  if (next.timeZone !== preferences.timeZone) {
    try {
      themeClock = clockForTimeZone(next.timeZone);
    } catch {
      next = { ...next, timeZone: defaultThemeTimeZone };
      themeClock = defaultClock;
    }
  }
  preferences = next;
  refreshTheme();
}

function readPreferences(): AppearancePreferences {
  let saved: Partial<AppearancePreferences> | null = null;
  const stored = readPreference(appearanceStorageKey);
  if (stored) {
    try { saved = JSON.parse(stored) as Partial<AppearancePreferences> | null; }
    catch { /* Fall back to the previous settings format. */ }
  }
  const theme = saved?.theme ?? readPreference(themeStorageKey);
  const timeZone = saved?.timeZone ?? readPreference(timeZoneStorageKey);
  const terminal = saved?.terminal ?? readPreference(terminalStorageKey);
  return {
    theme: theme === "dark" || theme === "light" ? theme : "auto",
    timeZone: typeof timeZone === "string" ? timeZone : defaultThemeTimeZone,
    terminal: terminal === "dark" || terminal === "light" ? terminal : "follow",
  };
}

export function initializeTheme(): void {
  applyPreferences(readPreferences());
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key === appearanceStorageKey || event.key === themeStorageKey
      || event.key === timeZoneStorageKey || event.key === terminalStorageKey) {
      applyPreferences(readPreferences());
    }
  });
  window.addEventListener("focus", refreshTheme);
  document.addEventListener("visibilitychange", refreshTheme);
}

export function saveAppearancePreferences(changes: Partial<AppearancePreferences>): void {
  const next = { ...readPreferences(), ...changes };
  window.localStorage.setItem(appearanceStorageKey, JSON.stringify(next));
  applyPreferences(next);
}

export function setTheme(theme: ThemeMode): void {
  try { saveAppearancePreferences({ theme }); }
  catch { applyPreferences({ ...preferences, theme }); }
}

function getAppearancePreferences(): AppearancePreferences {
  return preferences;
}

function getTheme(): Theme {
  return currentTheme;
}

export function getTerminalTheme(): Theme {
  return currentTerminalTheme;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, getTheme);
}

export function useAppearancePreferences(): AppearancePreferences {
  return useSyncExternalStore(subscribe, getAppearancePreferences);
}

export function useTerminalTheme(): Theme {
  return useSyncExternalStore(subscribe, getTerminalTheme);
}

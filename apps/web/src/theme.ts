import { useSyncExternalStore } from "react";

export type Theme = "dark" | "light";

const storageKey = "controller-center:theme";
const toolbarColors: Record<Theme, string> = { dark: "#10151e", light: "#f4f7fb" };
const listeners = new Set<() => void>();
let currentTheme: Theme = "dark";

function applyTheme(theme: Theme): void {
  currentTheme = theme;
  document.documentElement.dataset.theme = theme;
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute("content", toolbarColors[theme]);
  for (const listener of listeners) listener();
}

function readTheme(): Theme {
  try {
    return window.localStorage.getItem(storageKey) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

export function initializeTheme(): void {
  applyTheme(readTheme());
  window.addEventListener("storage", (event) => {
    if (event.key === storageKey || event.key === null) applyTheme(readTheme());
  });
}

export function setTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(storageKey, theme);
  } catch {
    // Apply the selection to this page if browser storage is unavailable.
  }
  applyTheme(theme);
}

export function getTheme(): Theme {
  return currentTheme;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, getTheme);
}

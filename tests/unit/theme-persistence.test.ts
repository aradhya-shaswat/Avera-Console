import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { THEME_STORAGE_KEY, useUIStore } from "@/store";

describe("Theme Persistence (Bone / Graphite)", () => {
  const storageMap = new Map<string, string>();
  const classes = new Set<string>();

  beforeEach(() => {
    storageMap.clear();
    classes.clear();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storageMap.set(k, v);
      },
      removeItem: (k: string) => {
        storageMap.delete(k);
      },
    });
    vi.stubGlobal("document", {
      documentElement: {
        classList: {
          toggle: (cls: string, force?: boolean) => {
            if (force === undefined) {
              if (classes.has(cls)) classes.delete(cls);
              else classes.add(cls);
            } else if (force) {
              classes.add(cls);
            } else {
              classes.delete(cls);
            }
          },
          contains: (cls: string) => classes.has(cls),
        },
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("persists darkMode changes to localStorage and document root class", () => {
    useUIStore.getState().setDarkMode(true);
    expect(useUIStore.getState().darkMode).toBe(true);
    expect(storageMap.get(THEME_STORAGE_KEY)).toBe("dark");
    expect(classes.has("dark")).toBe(true);

    useUIStore.getState().setDarkMode(false);
    expect(useUIStore.getState().darkMode).toBe(false);
    expect(storageMap.get(THEME_STORAGE_KEY)).toBe("light");
    expect(classes.has("dark")).toBe(false);
  });
});

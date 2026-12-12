"use client";

import { useEffect } from "react";
import { THEME_STORAGE_KEY, useUIStore } from "@/store";

export function ThemeSync() {
  useEffect(() => {
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      const isDark = saved === "dark";
      document.documentElement.classList.toggle("dark", isDark);
      useUIStore.getState().setDarkMode(isDark);
    } catch {
      // Ignore storage access errors in restricted contexts
    }
  }, []);

  return null;
}

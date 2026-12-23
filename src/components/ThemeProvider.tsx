"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";

export type ColorSchemePreference = "system" | "light" | "dark";

interface ThemeContextValue {
  preference: ColorSchemePreference;
  systemScheme: "light" | "dark";
  resolvedScheme: "light" | "dark";
  setPreference: (pref: ColorSchemePreference) => void;
  toggleTwoState: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<ColorSchemePreference>("system");
  const [systemScheme, setSystemScheme] = useState<"light" | "dark">("light");

  const applyMeta = useCallback((pref: ColorSchemePreference) => {
    if (typeof document === "undefined") return;
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) {
      meta.setAttribute("content", pref === "system" ? "light dark" : pref);
    }
  }, []);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    setSystemScheme(mq.matches ? "dark" : "light");

    const onMqChange = (ev: MediaQueryListEvent) => {
      setSystemScheme(ev.matches ? "dark" : "light");
    };
    mq.addEventListener("change", onMqChange);

    try {
      const saved = localStorage.getItem("color-scheme");
      if (saved === "light" || saved === "dark") {
        setPreferenceState(saved);
        applyMeta(saved);
      } else {
        setPreferenceState("system");
        applyMeta("system");
      }
    } catch {
      // Ignore storage restrictions
    }

    const onStorage = (ev: StorageEvent) => {
      if (ev.key !== "color-scheme") return;
      const next: ColorSchemePreference =
        ev.newValue === "light" || ev.newValue === "dark" ? ev.newValue : "system";
      setPreferenceState(next);
      applyMeta(next);
    };
    window.addEventListener("storage", onStorage);

    return () => {
      mq.removeEventListener("change", onMqChange);
      window.removeEventListener("storage", onStorage);
    };
  }, [applyMeta]);

  const setPreference = useCallback(
    (pref: ColorSchemePreference) => {
      setPreferenceState(pref);
      applyMeta(pref);
      try {
        if (pref === "system") {
          localStorage.removeItem("color-scheme");
        } else {
          localStorage.setItem("color-scheme", pref);
        }
      } catch {
        // ignore
      }
    },
    [applyMeta]
  );

  const resolvedScheme: "light" | "dark" =
    preference === "system" ? systemScheme : preference;

  const toggleTwoState = useCallback(() => {
    const target = resolvedScheme === "dark" ? "light" : "dark";
    if (target === systemScheme) {
      setPreference("system");
    } else {
      setPreference(target);
    }
  }, [resolvedScheme, systemScheme, setPreference]);

  return (
    <ThemeContext.Provider
      value={{
        preference,
        systemScheme,
        resolvedScheme,
        setPreference,
        toggleTwoState,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error("useTheme must be used inside ThemeProvider");
  }
  return ctx;
}

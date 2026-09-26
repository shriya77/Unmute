"use client";

import { useEffect, useState } from "react";
import { applyTheme, loadTheme, saveTheme, type ThemeChoice } from "@/lib/client/theme";
import { AutoThemeIcon, MoonIcon, SunIcon } from "./icons";

const NEXT: Record<ThemeChoice, ThemeChoice> = { auto: "light", light: "dark", dark: "auto" };
const LABEL: Record<ThemeChoice, string> = { auto: "Auto", light: "Light", dark: "Dark" };

/** One tap cycles Auto → Light → Dark. Auto follows the device setting. */
export function ThemeToggle() {
  // null until mounted: the saved choice only exists in the browser.
  const [choice, setChoice] = useState<ThemeChoice | null>(null);

  useEffect(() => setChoice(loadTheme()), []);

  // While on Auto, follow the system as it changes (e.g. at sunset).
  useEffect(() => {
    if (choice !== "auto") return;
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => applyTheme("auto");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [choice]);

  const current = choice ?? "auto";
  const next = NEXT[current];

  return (
    <button
      type="button"
      className="theme-toggle"
      data-choice={current}
      onClick={() => {
        setChoice(next);
        saveTheme(next);
        applyTheme(next);
      }}
      aria-label={`Theme: ${LABEL[current]}. Switch to ${LABEL[next]}.`}
      title={`Theme: ${LABEL[current]}`}
    >
      {/* Keyed so the icon re-runs its entrance animation on each change. */}
      <span key={current} className="theme-toggle__icon">
        {current === "light" ? <SunIcon size={20} /> : current === "dark" ? <MoonIcon size={20} /> : <AutoThemeIcon size={20} />}
      </span>
      <span className="theme-toggle__label">{LABEL[current]}</span>
    </button>
  );
}

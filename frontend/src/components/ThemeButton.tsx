import { useCallback, useState } from "react";
import type { Theme } from "../map/tripMap";

/** Starts from the system theme (set in index.html) and remembers a choice made here. */
export function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState(
    () => (document.documentElement.dataset.theme as Theme | undefined) ?? "light",
  );
  const toggle = useCallback(() => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("theme", next);
    } catch {
      // Private windows can refuse storage. The choice then lasts for this visit.
    }
    setTheme(next);
  }, []);
  return [theme, toggle];
}

export function ThemeButton({ theme, onToggle }: { theme: Theme; onToggle: () => void }) {
  const other = theme === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      className="icon-button"
      onClick={onToggle}
      aria-label={`Use ${other} theme`}
      title={`Use ${other} theme`}
    >
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
        <circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" strokeWidth="2" />
        <path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" />
      </svg>
    </button>
  );
}

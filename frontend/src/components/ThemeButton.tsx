import type { Theme } from "../map/tripMap";

/** Switches between light and dark, and remembers the choice for the next visit. */
export function ThemeButton({ theme, onChange }: { theme: Theme; onChange(theme: Theme): void }) {
  const other = theme === "dark" ? "light" : "dark";
  const change = () => {
    document.documentElement.dataset.theme = other;
    try {
      localStorage.setItem("theme", other);
    } catch {
      // Private windows can refuse storage. The choice then lasts for this visit.
    }
    onChange(other);
  };
  return (
    <button
      type="button"
      className="icon-button"
      onClick={change}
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

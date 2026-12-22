import { useEffect, useId, useState } from "react";
import { type Place, searchPlaces } from "../api";

interface Props {
  label: string;
  value: Place;
  error?: string | null;
  placeholder: string;
  onChange(place: Place): void;
}

/**
 * A text box with suggestions, following the ARIA combobox pattern. Picking a suggestion is
 * optional: free text is sent as typed and the server finds the best match.
 */
export function PlaceInput({ label, value, error, placeholder, onChange }: Props) {
  const id = useId();
  const [matches, setMatches] = useState<Required<Place>[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const text = value.label;
  // Nothing to suggest once a suggestion is picked, or before there is enough to search for.
  const searching = value.lat === undefined && text.trim().length >= 3;

  useEffect(() => {
    if (!searching) return;
    const request = new AbortController();
    const timer = setTimeout(async () => {
      try {
        setMatches((await searchPlaces(text.trim(), request.signal)).places);
        setActive(-1);
      } catch {
        // Suggestions are a convenience. If they fail, typing still works.
        if (!request.signal.aborted) setMatches([]);
      }
    }, 300);
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [text, searching]);

  const showing = open && searching && matches.length > 0;
  const pick = (place: Place) => {
    onChange(place);
    setOpen(false);
  };

  function onKeyDown(event: React.KeyboardEvent) {
    if (!showing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((active + step + matches.length) % matches.length);
    } else if (event.key === "Enter" && active >= 0) {
      event.preventDefault();
      pick(matches[active]!);
    } else if (event.key === "Escape") {
      setOpen(false);
    }
  }

  return (
    <div className="field place">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        role="combobox"
        aria-expanded={showing}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={showing && active >= 0 ? `${id}-${active}` : undefined}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : undefined}
        autoComplete="off"
        spellCheck={false}
        required
        placeholder={placeholder}
        value={text}
        onChange={(event) => {
          onChange({ label: event.target.value });
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      <ul id={`${id}-list`} role="listbox" aria-label={`${label} suggestions`} hidden={!showing}>
        {matches.map((place, index) => (
          <li
            key={place.label}
            id={`${id}-${index}`}
            role="option"
            aria-selected={index === active}
            // Mouse down, not click: a click would first blur the input and close the list.
            onMouseDown={(event) => {
              event.preventDefault();
              pick(place);
            }}
          >
            {place.label}
          </li>
        ))}
      </ul>
      {error && (
        <p id={`${id}-error`} className="field-error">
          {error}
        </p>
      )}
    </div>
  );
}

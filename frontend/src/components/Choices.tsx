import { useId } from "react";

interface Props<T> {
  options: [T, string][];
  value: T;
  onChange(value: T): void;
}

/** Radio buttons drawn as one segmented control. The fieldset around it gives the group its name. */
export function Choices<T>({ options, value, onChange }: Props<T>) {
  const name = useId();
  return (
    <div className="choices">
      {options.map(([option, text]) => (
        <label key={text}>
          <input type="radio" name={name} checked={option === value} onChange={() => onChange(option)} />
          <span>{text}</span>
        </label>
      ))}
    </div>
  );
}

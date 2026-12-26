interface Props<T extends string> {
  value: T;
  /** Usually a closed set from @cloudmail/spec, so a new value shows up here by itself. */
  options: readonly T[];
  onPick: (value: T) => void;
}

/** A menu over a closed set of values, which keeps their type. */
export function Choice<T extends string>({ value, options, onPick }: Props<T>) {
  return (
    <select value={value} onChange={(e) => { const picked = options[(e.target as HTMLSelectElement).selectedIndex]; if (picked !== undefined) onPick(picked); }}>
      {options.map((o) => <option>{o}</option>)}
    </select>
  );
}

// Pick one of a few options that each need a sentence, as cards with a radio button. The classes are those of Rekeningen.css.

export interface RadioCard<K extends string> {
  key: K;
  title: string;
  sub: string;
}

/** `value` is `null` while nothing is chosen. The arrows pick and focus the next card. */
export function RadioCards<K extends string>({
  options,
  value,
  onChange,
  autoFocus,
  ...group
}: {
  options: RadioCard<K>[];
  value: K | null;
  onChange: (key: K) => void;
  /** The first card gets the focus of the sheet around it. */
  autoFocus?: boolean;
  'aria-labelledby': string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
}) {
  return (
    <div className="rk-kinds" role="radiogroup" {...group}>
      {options.map((o, i) => (
        <button
          key={o.key}
          type="button"
          className="rk-kind"
          role="radio"
          aria-checked={value === o.key}
          tabIndex={value === o.key || (value === null && i === 0) ? 0 : -1}
          data-autofocus={(autoFocus && i === 0) || undefined}
          onClick={() => onChange(o.key)}
          onKeyDown={(e) => {
            const step = ({ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number>)[e.key];
            if (!step) return;
            e.preventDefault();
            const next = (i + step + options.length) % options.length;
            onChange(options[next].key);
            (e.currentTarget.parentElement!.children[next] as HTMLElement).focus();
          }}
        >
          <span className="rk-kind-dot" aria-hidden="true" />
          <span className="rk-kind-main">
            <span className="rk-kind-title">{o.title}</span>
            <span className="rk-kind-sub">{o.sub}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

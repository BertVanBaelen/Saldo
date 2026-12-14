// A labelled on/off switch: the name and an optional description on the left, the shared track on the right (components.css).
// A native checkbox with role="switch", not the React Aria Switch of ui/: that would pull the Planning/Meldingen chunk into the main bundle (see App.tsx).
import { useId } from 'react';

interface Props {
  label: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}

export function FeatureSwitch({ label, description, checked, disabled, onChange }: Props) {
  const id = useId();
  return (
    <label className="feature-switch">
      {/* First, so its focus and disabled state style the track after it. */}
      <input
        type="checkbox"
        role="switch"
        className="visually-hidden"
        checked={checked}
        disabled={disabled}
        aria-labelledby={id + '-label'}
        aria-describedby={description ? id + '-desc' : undefined}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="feature-switch-text">
        <span id={id + '-label'} className="feature-switch-label">
          {label}
        </span>
        {description && (
          <span id={id + '-desc'} className="feature-switch-desc">
            {description}
          </span>
        )}
      </span>
      <span className="switch-track" data-selected={checked || undefined} aria-hidden="true" />
    </label>
  );
}

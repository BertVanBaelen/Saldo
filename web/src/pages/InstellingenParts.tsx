// Shared by the sections of Instellingen that explain how to get a key (Enable Banking, Koersen).
import type { ReactNode } from 'react';

export interface Step {
  title: ReactNode;
  text: ReactNode;
  extra?: ReactNode;
}

/** The numbered steps to get a key. */
export function Steps({ list }: { list: Step[] }) {
  return (
    <ol className="in-steps">
      {list.map((s, i) => (
        <li className="in-step" key={i}>
          <span className="in-step-num" aria-hidden="true">
            {i + 1}
          </span>
          <div className="in-step-body">
            <span className="in-step-title">{s.title}</span>
            <span className="in-step-text">{s.text}</span>
            {s.extra}
          </div>
        </li>
      ))}
    </ol>
  );
}

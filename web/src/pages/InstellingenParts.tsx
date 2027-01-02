// Shared by the sections of Instellingen that explain how to get a key (Enable Banking, Koersen, Saxo).
import type { ReactNode } from 'react';
import { useApp } from '../app/AppContext';
import { Icon } from '../components/Icon';
import { InlineNotice } from '../components/ui';

const RETURN_TO = {
  bank: { name: 'Redirect-URL', after: 'Daarna staat de redirect-URL hier, en kan je je bank koppelen.' },
  saxo: { name: 'Terugkeeradres', after: 'Daarna staat het terugkeeradres hier, en kan je Saxo koppelen.' },
};

/** The address to register with the app at Enable Banking or Saxo, with a copy button; without `public_url`, how to set one. */
export function RedirectUrl({ of, url }: { of: keyof typeof RETURN_TO; url: string | null }) {
  const { toast } = useApp();
  const { name, after } = RETURN_TO[of];
  if (!url) {
    return (
      <InlineNotice tone="warn" icon="warning" title="Saldo kent zijn publieke adres nog niet.">
        Vul <code>public_url</code> in bij de opties van de Saldo-add-on (in Docker: <code>SALDO_PUBLIC_URL</code>) en herstart Saldo. {after}
      </InlineNotice>
    );
  }
  const copy = () =>
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(url))
      .then(
        () => toast(name + ' gekopieerd'),
        () => toast('Kopiëren lukt niet. Selecteer het adres en kopieer het zelf.'),
      );
  return (
    <div className="in-copy">
      <code className="in-copy-text">{url}</code>
      <button type="button" className="in-copy-btn" aria-label={name + ' kopiëren'} onClick={copy}>
        <Icon name="copy" size={18} />
      </button>
    </div>
  );
}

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

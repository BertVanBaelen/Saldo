// First sign-in (1.3-4): which features to use. AppRoutes shows it instead of the routes while the viewer has never saved a tab list (`tabs === null`).
// Bare page, no navigation. Spec: plan/v1.3-app-features-and-transfers/04-first-login-picker.md.
import { useEffect, useRef, useState } from 'react';
import { useApp } from '../app/AppContext';
import { FEATURES } from '../app/features';
import { DEFAULT_TABS } from '../app/nav';
import { FeatureSwitch } from '../components/FeatureSwitch';
import { Bare, useTitle } from '../components/ui';
import type { FeatureId } from '../lib/types';
import './FirstRun.css';

export function FirstRun() {
  const { setTabs, online } = useApp();
  const [off, setOff] = useState<FeatureId[]>([]);
  const heading = useRef<HTMLHeadingElement>(null);
  useTitle('Welkom bij Saldo');
  useEffect(() => heading.current?.focus(), []);

  return (
    <Bare>
      <section className="fr anim-in" aria-labelledby="fr-title">
        <div className="fr-head">
          <h1 id="fr-title" tabIndex={-1} ref={heading}>
            Welkom bij Saldo
          </h1>
          <p>Kies wat je wilt gebruiken. Later wijzigen kan bij Onderdelen. Op je telefoon tik je daarvoor rechtsboven op je profiel.</p>
          <p className="fr-always">Altijd aan: Start en Transacties.</p>
        </div>
        <div className="fr-list">
          {FEATURES.map((f) => (
            <FeatureSwitch
              key={f.id}
              label={f.name}
              description={f.explanation}
              checked={!off.includes(f.id)}
              onChange={(on) => setOff((list) => (on ? list.filter((id) => id !== f.id) : [...list, f.id]))}
            />
          ))}
        </div>
        {!online && (
          <p className="fr-offline" role="status">
            Je bent offline. Kies zodra je weer verbinding hebt.
          </p>
        )}
        <button
          type="button"
          className="btn btn--primary btn--block fr-go"
          disabled={!online}
          onClick={() => {
            setTabs({ order: DEFAULT_TABS.order, disabled: FEATURES.map((f) => f.id).filter((id) => off.includes(id)) });
            // The picker is gone after this render: without this the focus falls to <body>.
            requestAnimationFrame(() => document.getElementById('main')?.focus());
          }}
        >
          Doorgaan
        </button>
      </section>
    </Bare>
  );
}

// The page of a feature the user switched off (1.3-1, decision 7): a link or a bookmark lands here instead of on the page.
import { Link } from 'react-router-dom';
import { useApp } from '../app/AppContext';
import { FEATURES } from '../app/features';
import { navItem, resolveTabs } from '../app/nav';
import { AppPageHeader } from '../components/AppPageHeader';
import { Icon } from '../components/Icon';
import { delay, useTitle } from '../components/ui';
import type { FeatureId } from '../lib/types';

export function FeatureOff({ id }: { id: FeatureId }) {
  const { tabs, setTabs, online } = useApp();
  const name = FEATURES.find((f) => f.id === id)!.name;
  useTitle(name);
  const turnOn = () => {
    const t = resolveTabs(tabs);
    setTabs({ ...t, disabled: t.disabled.filter((d) => d !== id) });
  };

  return (
    <div className="page">
      <AppPageHeader title={name} scope={false} />
      <section className="state-card anim-in" style={delay(40)} aria-labelledby="off-title">
        <span className="state-icon state-icon--soon" aria-hidden="true">
          <Icon name={navItem(id)!.icon} size={26} stroke={2.2} />
        </span>
        <h2 id="off-title">{name} staat uit</h2>
        <p>Je hebt dit onderdeel uitgezet. Zet het weer aan om het te gebruiken.</p>
        <button type="button" className="btn btn--primary" onClick={turnOn} disabled={!online}>
          Aanzetten
        </button>
        <Link className="btn btn--secondary" to="/">
          Naar Start
        </Link>
      </section>
    </div>
  );
}

// Start: the "Sparen en beleggen" card (2.0): what you save and invest in the chosen scope and what it earned since the beginning, together
// and per kind. The same figures as on top of Vermogen, where it leads. Design: design/project/sparen-en-beleggen/Start-Kaart.
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '../app/AppContext';
import { delay, ErrorState, Skel } from '../components/ui';
import { accColour, grows } from '../lib/accounts';
import { api } from '../lib/api';
import { eur } from '../lib/format';
import type { Account, Scope } from '../lib/types';
import { useAsync } from '../lib/useAsync';
import { totalText } from '../lib/wealth';

/** The growth of the sum or of investments. For who does not see it it needs the word that savings have on screen: "rente". */
const grown = (total: number, unknown: boolean) => (
  <>
    {!(unknown && total === 0) && <span className="visually-hidden">groei </span>}
    {totalText(total, null, 'investment', unknown)}
  </>
);

function Kind({ name, colour, value, total, gain }: { name: string; colour: string; value: number; total: number; gain: ReactNode }) {
  return (
    <span className="start-wealth-row">
      <i style={{ background: accColour(colour) }} />
      <span className="start-wealth-name">{name}</span>
      <span className="mono">{eur(value)}</span>
      {gain && <span className={'mono start-wealth-gain ' + (total > 0 ? 'pos' : total < 0 ? 'neg' : 'muted')}>{gain}</span>}
    </span>
  );
}

/**
 * `accounts`: the savings and investments in the scope, at least one; the answer does not say their kind.
 * Inside Start's keyed fragment, so a scope switch mounts it afresh and never shows another scope's answer.
 */
export function WealthCard({ scope, accounts }: { scope: Scope; accounts: Account[] }) {
  const { dataVersion } = useApp();
  const { data: w, error, reload } = useAsync((signal) => api.wealth(scope, 'all', signal), [scope, dataVersion], 'start:wealth:' + scope);
  if (!w && !error) {
    return (
      <section className="section" role="status" aria-label="Sparen en beleggen laden">
        <div className="section-head start-col-head">
          <Skel w={150} h={16} />
        </div>
        <div className="card">
          <Skel w="60%" h={24} />
          <Skel w="100%" h={14} />
        </div>
      </section>
    );
  }
  let body;
  if (!w) body = <ErrorState message={error!} onRetry={reload} />;
  else {
    const { investments, savings } = w;
    const saved = accounts.filter((a) => a.type === 'savings');
    const invested = accounts.filter((a) => a.type !== 'savings');
    // As in Vermogen: nothing to say without an amount, or about the savings account of a bank with only one balance.
    const earns = (list: Account[]) => list.some((a) => grows(a) && a.balanceDate);
    // The sum has no growth of 0 when that is only not known: the line of the kind says so.
    const grew = w.total !== 0 || (earns(accounts) && !w.totalUnknown);
    body = (
      <Link className="card" to="/vermogen">
        <span className="start-wealth-total">
          <span className="mono">{eur(w.value)}</span>
          {grew && <span className={'mono chip ' + (w.total > 0 ? 'chip--ok' : w.total < 0 ? 'chip--neg' : 'muted')}>{grown(w.total, w.totalUnknown)}</span>}
        </span>
        {invested.length > 0 && <Kind name="Beleggen" colour="blue" value={investments.value} total={investments.total} gain={(investments.totalUnknown || earns(invested)) && grown(investments.total, investments.totalUnknown)} />}
        {saved.length > 0 && <Kind name="Sparen" colour="orange" value={savings.value} total={savings.total} gain={(savings.totalUnknown || earns(saved)) && totalText(savings.total, null, 'savings', savings.totalUnknown)} />}
      </Link>
    );
  }
  return (
    <section className="section anim-in" style={delay(190)} aria-labelledby="start-wealth-title">
      <div className="section-head start-col-head">
        <h2 className="section-title" id="start-wealth-title">
          Sparen en beleggen
        </h2>
        <Link className="section-link" to="/vermogen">
          Vermogen
        </Link>
      </div>
      {body}
    </section>
  );
}

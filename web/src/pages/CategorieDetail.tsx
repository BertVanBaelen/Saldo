// The detail page of one category (0.9.2-12): this month, the average, the number of transactions, the budget per group of accounts, the
// category's own rules with their place in the whole list, its subcategories and its latest transactions. The phone shows it instead of
// the list (with a back control), the desktop in the side panel. The page owns the tree and the rules (one request each, the rules with
// `applied`); each block here loads its own numbers and fails on its own, so a failing report never hides the rules. Every number is the
// viewer's own at scope `alles`, whatever the app's scope is, as the tree's counts are.
// Design: plan/v0.9.2-improvements/design/Categorie-Beheer.dc.html:91-121 (phone) and Desktop-Categorieen.dc.html:122-153 (desktop).
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '../app/AppContext';
import { CatEmoji, CatIcon } from '../components/CatIcon';
import { Icon } from '../components/Icon';
import { Skel } from '../components/ui';
import { api } from '../lib/api';
import { catColours, lowerFirst, plural, ruleConditions } from '../lib/categories';
import { appliedText, averageOf, budgetView, drill, hasAverage, monthFigure, pathText, recentSub, ruleRows } from '../lib/categoryDetail';
import { branchCount } from '../lib/categoryOps';
import { eur, eur0 } from '../lib/format';
import { spikeNote } from '../lib/planning';
import { sumDetail } from '../lib/reports';
import type { Account, Rule, TreeCategory } from '../lib/types';
import { useAsync, type AsyncState } from '../lib/useAsync';
import { OwnerChip, ReadOnlyChip } from './CategorieenEditors';

interface Props {
  cat: TreeCategory;
  tree: TreeCategory[];
  /** The viewer's visible rules in evaluation order, with `applied` (the page loads them once). */
  rules: Rule[];
  accounts: Account[];
  /** The viewer has accounts: the figures and the transactions show. */
  hasTx: boolean;
  desktop: boolean;
  /** The phone's back control to the list. */
  onBack: () => void;
  /** Another category's detail: a subcategory, or the main category of this one. */
  onOpen: (id: number) => void;
  onMenu: () => void;
  onEdit: () => void;
  onRule: (r: Rule) => void;
  onNewRule: () => void;
  /** "De volgorde van alle regels pas je aan in Regels": the page's tab switch. */
  onRules: () => void;
}

/** One block's loading, error or content: its own skeleton and retry, so one failing request leaves the others on screen. */
function gate(states: Pick<AsyncState<unknown>, 'data' | 'error' | 'reload'>[], label: string, h: number, body: () => ReactNode): ReactNode {
  const bad = states.find((s) => s.error && s.data === undefined);
  if (bad) {
    return (
      <p className="ct-d-err" role="alert">
        <span>{bad.error}</span>
        <button type="button" onClick={() => states.forEach((s) => s.error && s.reload())}>
          Opnieuw proberen
        </button>
      </p>
    );
  }
  if (states.some((s) => s.data === undefined)) {
    return (
      <div role="status" aria-label={label}>
        <Skel w="100%" h={h} />
      </div>
    );
  }
  return body();
}

export function CategorieDetail({ cat: c, tree, rules, accounts, hasTx, desktop, onBack, onOpen, onMenu, onEdit, onRule, onNewRule, onRules }: Props) {
  const { today, dataVersion } = useApp();
  const month = today.slice(0, 7);
  const parent = tree.find((x) => x.id === c.parentId);
  const avg = hasAverage(c);
  const look = catColours(c.colour);
  // The name is the page's heading on the phone and under the page's own h1 on the desktop; the blocks sit one level below it.
  const Name = desktop ? 'h2' : 'h1';
  const H = desktop ? 'h3' : 'h2';
  const drilled = drill(c);

  // Scope `alles` everywhere (as the tree's count): the app's "Persoonlijk" must not turn one tile into a different sum than the others.
  const spent = useAsync((signal) => (hasTx ? api.reportMonths({ scope: 'alles', from: month, to: month, detail: true }, signal) : Promise.resolve(null)), [hasTx, month, dataVersion]);
  const average = useAsync((signal) => (hasTx && avg ? api.reportBudgets({ scope: 'alles', from: month, to: month, average: true }, signal) : Promise.resolve(null)), [hasTx, avg, month, dataVersion]);
  const budgets = useAsync((signal) => api.planningBudgets('alles', signal), [dataVersion]);
  const recent = useAsync((signal) => (hasTx ? api.transactions({ scope: 'alles', category: drilled.api, limit: 3 }, signal) : Promise.resolve(null)), [hasTx, c.id, dataVersion]);

  const section = (title: string, children: ReactNode) => (
    <section className="ct-group">
      <div className="ct-group-head">
        <H className="label">{title}</H>
      </div>
      {children}
    </section>
  );

  const tiles = gate([spent, average], 'Cijfers laden', 60, () => {
    const figure = monthFigure(sumDetail([month], spent.data?.months ?? []), tree, c);
    const mean = average.data ? averageOf(average.data, c.id) : null;
    const list: [string, string][] = [['Deze maand', eur0(figure)], ...(mean ? [['Gemiddeld', eur0(mean.cents)] as [string, string]] : []), ['Transacties', String(branchCount(tree, c))]];
    const spike = mean ? spikeNote(mean.capped) : null;
    return (
      <>
        <dl className={'ct-d-tiles ct-d-tiles--' + list.length}>
          {list.map(([label, value]) => (
            <div className="ct-d-tile" key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        {spike && <p className="ct-help">Gemiddeld: {spike}</p>}
      </>
    );
  });

  const budget = gate([budgets], 'Budget laden', 96, () => {
    const v = budgetView(budgets.data!.budgets, accounts, month, tree, c);
    return (
      <ul className="ct-d-card">
        {v.note && <li className="ct-d-row ct-d-row--note">{v.note}</li>}
        {v.lines.map((l) => (
          <li className="ct-d-row" key={l.group}>
            <i className={'ct-d-dot' + (l.group === 'Gedeeld' ? ' ct-d-dot--shared' : '')} aria-hidden="true" />
            <span className="ct-d-grow">{l.group}</span>
            <span className={l.own ? 'ct-d-strong' : undefined}>{l.text}</span>
          </li>
        ))}
        {v.lines.length > 0 && (
          <li className="ct-d-row">
            <Link className="ct-d-linkrow" to="/planning/instellen#budgetten">
              Budgetten aanpassen in Planning instellen
            </Link>
          </li>
        )}
      </ul>
    );
  });

  const mine = ruleRows(rules, c);
  const subs = tree.filter((x) => x.parentId === c.id && !x.archived);

  const latest = gate([recent], 'Transacties laden', 120, () => {
    const items = recent.data?.items ?? [];
    if (!items.length) return null;
    return section(
      'Recente transacties',
      <>
        <ul className="ct-d-card">
          {items.map((t) => (
            <li className="ct-d-row ct-d-row--tx" key={t.id}>
              <span className="ct-d-grow ct-d-tx">
                <span className="ct-d-tx-name">{t.counterparty || t.communication}</span>
                <span className="ct-crow-sub">{recentSub(t.bookingDate, t.accountId, accounts)}</span>
              </span>
              <span className="ct-d-amount">{eur(t.amount, true)}</span>
            </li>
          ))}
        </ul>
        <Link className="ct-strip-all" to={'/transacties?categorie=' + drilled.url}>
          Alle transacties
        </Link>
      </>,
    );
  });

  return (
    <div className="ct-detail">
      <div className="ct-d-top">
        {!desktop && (
          <button type="button" className="ct-d-back" data-key="dback" onClick={onBack}>
            <Icon name="back" size={20} stroke={2.4} />
            Categorieën
          </button>
        )}
        <button type="button" className="ct-more ct-d-more" data-key="dmenu" aria-label={'Acties voor ' + c.name} aria-haspopup="dialog" onClick={onMenu}>
          <Icon name="more" size={20} stroke={3} />
        </button>
      </div>
      <div className="ct-ed-head">
        <span className="ct-ed-icon" style={{ background: look.bg, color: look.fg }}>
          <CatEmoji icon={c.icon} className="ct-ed-emoji" />
        </span>
        <div className="ct-ed-title">
          <Name className="ct-ed-name">{c.name}</Name>
          <span className="ct-ed-sub">{pathText(tree, c)}</span>
          {c.saving && <span className="ct-saving-chip">Telt als gespaard{parent ? ' via ' + parent.name : ''}</span>}
        </div>
      </div>
      {c.saving && <p className="ct-help">Wat je in deze categorie boekt, telt in Overzicht mee als gespaard, niet als uitgave.</p>}
      {parent && (
        <button type="button" className="ct-d-pill" data-key="dparent" onClick={() => onOpen(parent.id)}>
          Naar {parent.name}
        </button>
      )}
      {hasTx && tiles}
      {section('Budget', budget)}
      {section(
        'Regels · ' + mine.length,
        <>
          {mine.length > 0 ? (
            <ol className="ct-rules">
              {mine.map(({ r, prio }) => {
                const cs = ruleConditions(r);
                const ro = r.permission !== 'edit';
                const n = appliedText(r);
                return (
                  <li key={r.id} className={'ct-rule' + (ro ? ' ct-rule--ro' : '')}>
                    <span className="ct-prio" aria-hidden="true">
                      {prio}
                    </span>
                    <button type="button" className="ct-rule-main" data-key={'drule-' + r.id} aria-haspopup={desktop ? undefined : 'dialog'} onClick={() => onRule(r)}>
                      <span className="visually-hidden">Prioriteit {prio}: </span>
                      <span className="ct-rule-cond">{cs[0] ?? ''}</span>
                      {cs.slice(1).map((x) => (
                        <span className="ct-rule-more" key={x}>
                          <span className="visually-hidden">, </span>en {lowerFirst(x)}
                        </span>
                      ))}
                      <span className="ct-rule-meta">
                        <span className="visually-hidden">, geldt voor </span>
                        <OwnerChip accountId={r.accountId} accounts={accounts} />
                        {ro && <ReadOnlyChip />}
                        {n && <span className="ct-rule-n">{n}</span>}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="ct-box">Nog geen regels. Transacties komen hier alleen als je ze zelf kiest.</p>
          )}
          <button type="button" className="btn btn--dashed btn--block ct-add-phone" data-key="drule-add" aria-haspopup={desktop ? undefined : 'dialog'} onClick={onNewRule}>
            <Icon name="plus" size={16} stroke={2.6} />
            Regel toevoegen
          </button>
          {mine.length > 0 && (
            <>
              <p className="ct-help">Het nummer is de plaats van de regel onder al je regels.</p>
              <Link
                className="ct-strip-all"
                to="/categorieen?tab=regels"
                onClick={(e) => {
                  e.preventDefault(); // the page's tab switch also clears the desktop panel
                  onRules();
                }}
              >
                De volgorde van alle regels pas je aan in Regels
              </Link>
            </>
          )}
        </>,
      )}
      {subs.length > 0 &&
        section(
          'Subcategorieën',
          <ul className="ct-d-card">
            {subs.map((s) => (
              <li key={s.id}>
                <button type="button" className="ct-d-sub" data-key={'dsub-' + s.id} onClick={() => onOpen(s.id)}>
                  <CatIcon icon={s.icon} colour={s.colour} size="sm" />
                  <span className="ct-d-grow">{s.name}</span>
                  {hasTx && <span className="ct-crow-sub">{plural(s.count, 'transactie', 'transacties')}</span>}
                </button>
              </li>
            ))}
          </ul>,
        )}
      {hasTx && latest}
      <button type="button" className="ct-btn ct-btn--ghost" data-key="dedit" aria-haspopup={desktop ? undefined : 'dialog'} onClick={onEdit}>
        Bewerken
      </button>
    </div>
  );
}

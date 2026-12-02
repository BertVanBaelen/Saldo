// The ⋯ menu of a category (0.9.2-10a, completed by 0.9.2-11): the head and a list of entries, shown in the page's one Sheet (phone sheet,
// desktop centred dialog, as the board: Desktop-Categorieen.dc.html:157-168). The entries are data; the notes under them are the board's
// texts, changed where the app differs (a subcategory has no budget, a copy gets none: README decision 18).
import { useApp } from '../app/AppContext';
import { Icon } from '../components/Icon';
import { catColours } from '../lib/categories';
import { categoryEmoji } from '../lib/emoji';
import type { TreeCategory } from '../lib/types';
import { Head } from './CategorieenEditors';

export interface MenuEntry {
  key: string;
  label: string;
  note: string;
  danger?: boolean;
  disabled?: boolean;
  run: () => void;
}

/** What each entry does is the page's: a dialog swaps the menu in the same Sheet, a direct action (promote, archive) sends its request. */
export interface MenuActions {
  edit: () => void;
  addSub: () => void;
  move: () => void;
  copy: () => void;
  promote: () => void;
  demote: () => void;
  merge: () => void;
  archive: () => void;
  remove: () => void;
}

/** Offline only the entries that write at once are off; the dialogs say so themselves next to their own button. */
export function menuEntries(c: TreeCategory, tree: TreeCategory[], to: MenuActions, online = true): MenuEntry[] {
  const top = c.parentId === null;
  const parent = tree.find((x) => x.id === c.parentId);
  const subs = tree.filter((x) => x.parentId === c.id && !x.archived).length;
  return [
    { key: 'edit', label: 'Bewerken', note: top ? 'Naam, emoji, kleur en soort' : 'Naam, emoji', run: to.edit },
    ...(top ? [{ key: 'add-sub', label: 'Subcategorie toevoegen', note: 'Onder ' + c.name, run: to.addSub }] : []),
    ...(top
      ? []
      : [
          { key: 'move', label: 'Verplaats naar…', note: 'Knippen: transacties en regels gaan mee', run: to.move },
          { key: 'copy', label: 'Kopieer naar…', note: 'Nieuwe subcategorie met dezelfde naam en emoji', run: to.copy },
          { key: 'promote', label: 'Maak hoofdcategorie', note: 'Haalt ' + c.name + ' uit ' + (parent?.name ?? 'haar hoofdcategorie'), disabled: !online, run: to.promote },
        ]),
    ...(top && !subs ? [{ key: 'demote', label: 'Maak subcategorie van…', note: 'Wordt een subcategorie onder een andere hoofdcategorie', run: to.demote }] : []),
    { key: 'merge', label: 'Samenvoegen met…', note: 'Alles van ' + c.name + ' gaat naar een andere categorie', run: to.merge },
    {
      key: 'archive',
      label: 'Archiveren',
      note: (top && subs ? 'Verbergen in de kiezer, met de subcategorieën. ' : 'Verbergen in de kiezer. ') + 'Regels en budget pauzeren, ook die van anderen.',
      disabled: !online,
      run: to.archive,
    },
    { key: 'remove', label: 'Verwijderen', note: top && subs ? 'Met de subcategorieën. Kies waar de transacties naartoe gaan' : 'Kies waar de transacties naartoe gaan', danger: true, run: to.remove },
  ];
}

export function CatMenu({ cat: c, parent, entries, onClose }: { cat: TreeCategory; parent?: TreeCategory; entries: MenuEntry[]; onClose: () => void }) {
  const { online } = useApp();
  return (
    <div className="ct-editor">
      <Head look={catColours(c.colour)} emoji={categoryEmoji(c.icon)} title={c.name} sub={parent ? 'in ' + parent.name : 'Hoofdcategorie'} inSheet onClose={onClose} />
      <div className="ct-menu-list">
        {entries.map((e) => (
          <button key={e.key} type="button" className={'ct-menu-act' + (e.danger ? ' ct-menu-act--danger' : '')} data-key={'act-' + e.key} disabled={e.disabled} onClick={e.run}>
            <span className="ct-menu-label">{e.label}</span>
            <span className="ct-menu-note">{e.note}</span>
          </button>
        ))}
      </div>
      {!online && (
        <p className="ct-offline">
          <Icon name="cloudOff" size={16} stroke={2.2} />
          <span>Je bent offline. Wijzigen kan weer zodra je verbinding hebt.</span>
        </p>
      )}
    </div>
  );
}

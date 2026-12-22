import { afterEach, describe, expect, it, vi } from 'vitest';
import { catColours, categoryLabel, fold, groupTree, offered, offerFor, plural, ruleConditions, ruleLabel, searchCategories, skippedText, splitState, suggestionFor, suggestionId, toParts } from './categories';
import type { Rule, Suggestion, TreeCategory } from './types';

const cat = (id: number, name: string, parentId: number | null = null, type: TreeCategory['type'] = 'expense'): TreeCategory => ({
  id,
  name,
  type,
  colour: type === 'income' ? 'soft' : 'c1',
  icon: null,
  parentId,
  count: 0,
  saving: false,
});

// Server order: expense tops each followed by their subcategories, then the income tops.
const TREE = [cat(1, 'Wonen'), cat(11, 'Huur', 1), cat(12, 'Energie', 1), cat(2, 'Boodschappen'), cat(7, 'Salaris', null, 'income'), cat(13, 'Bonus', 7, 'income')];

const rule = (over: Partial<Rule>): Rule => ({
  id: 3,
  accountId: null,
  priority: 0,
  counterparty: null,
  counterpartyExact: false,
  counterpartyIban: null,
  communication: null,
  communicationRegex: false,
  amountMin: null,
  amountMax: null,
  categoryId: 2,
  permission: 'edit',
  ...over,
});

afterEach(() => vi.unstubAllGlobals());

describe('catColours', () => {
  it('uses the pastel with the right text colour', () => {
    expect(catColours('c2')).toEqual({ bg: 'var(--c2)', fg: 'var(--onPastel)', line: 'var(--c2)' });
    expect(catColours('c6')).toEqual({ bg: 'var(--c6)', fg: 'var(--onC6)', line: 'var(--c6)' });
    expect(catColours('soft')).toEqual({ bg: 'var(--soft)', fg: 'var(--greenText)', line: 'var(--softChip)' });
  });

  it('knows the sixteen palette keys', () => {
    for (let i = 7; i <= 16; i++) expect(catColours(('c' + i) as 'c7')).toEqual({ bg: 'var(--c' + i + ')', fg: 'var(--onPastel)', line: 'var(--c' + i + ')' });
  });

  it('turns a custom hex into a clamped pastel with the same readable text', () => {
    const bg = 'oklch(from #12ab34 clamp(var(--tint-l-min), l, var(--tint-l-max)) min(c, var(--tint-c-max)) h)';
    expect(catColours('#12ab34')).toEqual({ bg, fg: 'var(--onPastel)', line: bg });
    // Unitless: relative colour syntax with percentages or hsl() is not supported.
    expect(bg).not.toMatch(/%|hsl/);
  });

  it('mixes the hex with the surface when relative colours are not supported (older Safari)', async () => {
    vi.stubGlobal('CSS', { supports: () => false });
    vi.resetModules();
    const { catColours: fallback } = await import('./categories');
    const bg = 'color-mix(in srgb, #12ab34 40%, var(--surface))';
    expect(fallback('#12ab34')).toEqual({ bg, fg: 'var(--text)', line: bg });
    // Palette keys do not depend on it.
    expect(fallback('c2')).toEqual({ bg: 'var(--c2)', fg: 'var(--onPastel)', line: 'var(--c2)' });
  });

  it('keeps the relative colour when CSS.supports says yes', async () => {
    vi.stubGlobal('CSS', { supports: () => true });
    vi.resetModules();
    const { catColours: modern } = await import('./categories');
    expect(modern('#12ab34').bg).toMatch(/^oklch\(from #12ab34 /);
  });

  it('falls back to the c6 look for anything that is not a palette key or #rrggbb', () => {
    const grey = { bg: 'var(--c6)', fg: 'var(--onC6)', line: 'var(--c6)' };
    for (const bad of ['#fff', '#12AB34', '#12ab3', '#12ab34ff', 'red', 'c17', 'c0', 'c7);color:red', '']) {
      expect(catColours(bad as 'c1'), bad).toEqual(grey);
    }
  });
});

describe('groupTree and categoryLabel', () => {
  it('groups tops with their subcategories per type, in server order', () => {
    const g = groupTree(TREE);
    expect(g.expense.map((x) => [x.top.name, x.subs.map((s) => s.name)])).toEqual([
      ['Wonen', ['Huur', 'Energie']],
      ['Boodschappen', []],
    ]);
    expect(g.income.map((x) => [x.top.name, x.subs.map((s) => s.name)])).toEqual([['Salaris', ['Bonus']]]);
    expect(groupTree([])).toEqual({ expense: [], income: [] });
  });

  it('labels a subcategory with its parent and a top category plainly', () => {
    const byId = new Map(TREE.map((c) => [c.id, c]));
    expect(categoryLabel(TREE[2], byId)).toBe('Wonen › Energie');
    expect(categoryLabel(TREE[0], byId)).toBe('Wonen');
    // A transaction's own category has no parentId: it is looked up in the tree.
    expect(categoryLabel({ id: 12, name: 'Energie' }, byId)).toBe('Wonen › Energie');
    expect(categoryLabel({ id: 99, name: 'Verwijderd' }, byId)).toBe('Verwijderd');
  });

  it('skips archived categories, and the subcategories of an archived top, unless asked to keep them', () => {
    const tree = TREE.map((c) => (c.id === 12 || c.id === 7 ? { ...c, archived: true } : c));
    const g = groupTree(tree);
    expect(g.expense.map((x) => [x.top.name, x.subs.map((s) => s.name)])).toEqual([
      ['Wonen', ['Huur']],
      ['Boodschappen', []],
    ]);
    expect(g.income).toEqual([]); // Salaris is archived, so is its Bonus along with it
    expect(groupTree(tree, true).income.map((x) => [x.top.name, x.subs.map((s) => s.name)])).toEqual([['Salaris', ['Bonus']]]);
    expect(groupTree(tree, true).expense[0].subs.map((s) => s.name)).toEqual(['Huur', 'Energie']);
  });

  it('offers what a picker shows: live categories that pass the filter, tops with their subs, expense first', () => {
    const tree = TREE.map((c) => (c.id === 2 ? { ...c, archived: true } : c));
    expect(offered(tree).map((c) => c.name)).toEqual(['Wonen', 'Huur', 'Energie', 'Salaris', 'Bonus']);
    expect(offered(tree, (c) => c.type === 'income').map((c) => c.name)).toEqual(['Salaris', 'Bonus']);
    expect(offered(tree, (c) => c.id !== 1).map((c) => c.name)).toEqual(['Salaris', 'Bonus']); // a refused top takes its subs along
  });
});

describe('fold', () => {
  // categorise_test.go TestNormalise: the same four cases, the same results.
  it.each([
    ['  Winkel Voorbeeld   Antwerpen ', 'winkel voorbeeld antwerpen'],
    ['Café Ölçer\tBRÛSSEL', 'cafe olcer brussel'],
    ['Straße & Søn, ŁÓDŹ', 'strasse & son, lodz'],
    ['', ''],
  ])('folds %j like categorise.Normalise', (input, want) => {
    expect(fold(input)).toBe(want);
  });

  // Built from code points: invisible characters in a test source are lost on the first edit.
  const NBSP = String.fromCodePoint(0xa0);
  const NEL = String.fromCodePoint(0x85);
  const IDEOGRAPHIC = String.fromCodePoint(0x3000);
  const BOM = String.fromCodePoint(0xfeff);
  const ACUTE = String.fromCodePoint(0x301);

  it('collapses every kind of white space Go collapses: a no-break space, U+0085 and an ideographic space', () => {
    expect(fold(`Café${NBSP}${NBSP}Ölçer`)).toBe('cafe olcer');
    expect(fold(`a${NEL}b${IDEOGRAPHIC}c`)).toBe('a b c');
    expect(fold(`${NBSP} x ${NBSP}`)).toBe('x');
  });

  it('does what the server does beyond that: no NFD step, no stripping of ASCII marks, the table letters only', () => {
    expect(fold('Æther œuvre Đorđe þing ħ ŧ ı ŉ ŀ')).toBe('aether oeuvre dorde thing h t i n l');
    expect(fold('a^b`c')).toBe('a^b`c');
    // U+FEFF is not white space to Go, and a name typed with a combining mark is left as it is (as on the server).
    expect(fold(`a${BOM}b`)).toBe(`a${BOM}b`);
    expect(fold(`e${ACUTE}`)).toBe(`e${ACUTE}`);
    expect(fold('Ελλάδα')).toBe('ελλάδα');
  });
});

describe('searchCategories', () => {
  const list = [cat(1, 'Café'), cat(2, 'Boodschappen'), cat(3, 'Vrije tijd'), cat(4, 'Huur', 1)];

  it('finds a name with the query folded for case and accents, in the list order', () => {
    expect(searchCategories(list, 'cafe').map((c) => c.name)).toEqual(['Café']);
    expect(searchCategories(list, 'CAFÉ').map((c) => c.name)).toEqual(['Café']);
    expect(searchCategories(list, 'boodsch').map((c) => c.name)).toEqual(['Boodschappen']);
    expect(searchCategories(list, 'e').map((c) => c.name)).toEqual(['Café', 'Boodschappen', 'Vrije tijd']);
    expect(searchCategories(list, 'je  tijd').map((c) => c.name)).toEqual(['Vrije tijd']);
  });

  it('matches the own name only, and finds nothing for an empty or blank query', () => {
    expect(searchCategories(list, 'caf huur')).toEqual([]);
    expect(searchCategories(list, '')).toEqual([]);
    expect(searchCategories(list, '   ')).toEqual([]);
    expect(searchCategories(list, 'zzz')).toEqual([]);
  });
});

const sug = (key: string, categoryId: number): Suggestion => ({ counterpartyKey: key, counterparty: key, categoryId, confidence: 90, level: 'high', seen: 5, open: 1 });
// home-ai (1.4): an add-on answer is per key and direction.
const aiSug = (key: string, categoryId: number, direction: 'in' | 'out'): Suggestion => ({ ...sug(key, categoryId), confidence: 0, level: 'low', seen: 0, source: 'ai', direction });

describe('suggestionFor', () => {
  const list = [sug('cafe olcer', 4), sug('bakkerij de graankorrel', 2)];

  it('finds the entry of a name that differs from its key in case, diacritics and spacing', () => {
    expect(suggestionFor(list, 'Café  Ölçer', -450)).toBe(4);
    expect(suggestionFor(list, ' Bakkerij  DE Graankörrel ', -450)).toBe(2);
  });

  it('is null for no match, an empty name and no list', () => {
    expect(suggestionFor(list, 'Colruyt', -450)).toBeNull();
    expect(suggestionFor(list, '', -450)).toBeNull();
    expect(suggestionFor(list, '   ', -450)).toBeNull();
    expect(suggestionFor(undefined, 'Café Ölçer', -450)).toBeNull();
    expect(suggestionFor([], 'Café Ölçer', -450)).toBeNull();
  });

  // The sign of the amount is the direction (negative: out): an AI item of the other direction is not offered.
  it('offers an AI item only for rows of its own direction, and a frequency item for either', () => {
    const both = [aiSug('winkel proef', 2, 'out'), aiSug('winkel proef', 3, 'in')];
    expect(suggestionFor(both, 'Winkel Proef', -450)).toBe(2);
    expect(suggestionFor(both, 'Winkel Proef', 450)).toBe(3);
    expect(suggestionFor([aiSug('winkel proef', 3, 'in')], 'Winkel Proef', -450)).toBeNull();
    expect(suggestionFor([aiSug('winkel proef', 2, 'out')], 'Winkel Proef', 450)).toBeNull();
    expect(suggestionFor([sug('winkel proef', 5)], 'Winkel Proef', -450)).toBe(5);
    expect(suggestionFor([sug('winkel proef', 5)], 'Winkel Proef', 450)).toBe(5);
  });
});

// The row of the transaction list needs the whole item (its `source`), the detail only the id: same match, two answers.
describe('offerFor', () => {
  const list = [sug('cafe olcer', 4), sug('bakkerij de graankorrel', 2)];

  it('returns the item where suggestionFor returns its id, whatever the spelling and spacing of the name', () => {
    expect(offerFor(list, 'Café  Ölçer', -450)).toBe(list[0]);
    expect(offerFor(list, ' Bakkerij  DE Graankörrel ', -450)).toBe(list[1]);
    expect(offerFor(list, 'Café  Ölçer', -450)?.categoryId).toBe(suggestionFor(list, 'Café  Ölçer', -450));
  });

  it('is null where suggestionFor is null: no match, an empty name, no list', () => {
    expect(offerFor(list, 'Colruyt', -450)).toBeNull();
    expect(offerFor(list, '', -450)).toBeNull();
    expect(offerFor(list, '   ', -450)).toBeNull();
    expect(offerFor(undefined, 'Café Ölçer', -450)).toBeNull();
    expect(offerFor([], 'Café Ölçer', -450)).toBeNull();
  });

  it('keeps the source of an AI item and matches its direction only; a frequency item fits both', () => {
    const out = aiSug('winkel proef', 2, 'out');
    const inn = aiSug('winkel proef', 3, 'in');
    expect(offerFor([out, inn], 'Winkel Proef', -450)).toBe(out);
    expect(offerFor([out, inn], 'Winkel Proef', -450)?.source).toBe('ai');
    expect(offerFor([out, inn], 'Winkel Proef', 450)).toBe(inn);
    expect(offerFor([inn], 'Winkel Proef', -450)).toBeNull();
    expect(offerFor([out], 'Winkel Proef', 450)).toBeNull();
    const freq = sug('winkel proef', 5);
    expect(offerFor([freq], 'Winkel Proef', -450)).toBe(freq);
    expect(offerFor([freq], 'Winkel Proef', 450)).toBe(freq);
  });
});

describe('suggestionId', () => {
  // The separator is a tab, which `fold` never leaves in a key: a key that ends in " in" is not an AI item of the shorter key.
  it('is the key for a frequency item and the key, a tab and the direction for an AI item', () => {
    expect(suggestionId(sug('winkel proef', 1))).toBe('winkel proef');
    expect(suggestionId(aiSug('winkel proef', 1, 'in'))).toBe('winkel proef\tin');
    expect(suggestionId(aiSug('winkel', 1, 'in'))).not.toBe(suggestionId(sug('winkel in', 1)));
  });
});

describe('ruleLabel', () => {
  it('names a rule by its counterparty, else its IBAN, else its communication, else "regel"', () => {
    expect(ruleLabel(rule({ counterparty: 'Colruyt', counterpartyIban: 'BE68 •••• •••• 4821' }))).toBe('Colruyt');
    expect(ruleLabel(rule({ counterpartyIban: 'BE68 •••• •••• 4821', communication: 'huur' }))).toBe('BE68 •••• •••• 4821');
    expect(ruleLabel(rule({ communication: 'huur' }))).toBe('huur');
    expect(ruleLabel(rule({ amountMin: 100 }))).toBe('regel');
  });
});

describe('skippedText and plural', () => {
  it('says nothing when nothing was skipped, else counts the reasons that occur', () => {
    expect(skippedText({ manual: 0, import: 0, split: 0, rule: 0 })).toBe('');
    expect(skippedText({ manual: 2, import: 0, split: 1, rule: 0 })).toBe('3 overgeslagen: 2 zelf gekozen, 1 gesplitst');
    expect(skippedText({ manual: 0, import: 1, split: 0, rule: 4 })).toBe('5 overgeslagen: 1 uit een import, 4 een andere regel wint');
    expect(skippedText({ manual: 1, import: 0, split: 0, rule: 0 })).toBe('1 overgeslagen: 1 zelf gekozen');
  });

  it('pluralises with the count in front', () => {
    expect(plural(1, 'transactie', 'transacties')).toBe('1 transactie');
    expect(plural(3, 'transactie', 'transacties')).toBe('3 transacties');
    expect(plural(0, 'transactie', 'transacties')).toBe('0 transacties');
  });
});

describe('splitState and toParts', () => {
  const part = (categoryId: number | null, input: string) => ({ categoryId, input });

  it('gives the hints in priority order, and ok only when the whole amount is divided', () => {
    // Expense of 86,42: the rest is a magnitude whatever the sign.
    expect(splitState(-8642, [part(3, '64,92'), part(null, '')])).toEqual({ rest: 2150, hint: 'Verdeel het hele bedrag om op te slaan.', ok: false });
    expect(splitState(-8642, [part(3, '64,92'), part(1, '30')])).toEqual({ rest: -850, hint: 'Samen is dat meer dan het bedrag van de transactie.', ok: false });
    expect(splitState(-8642, [part(3, '64,92'), part(null, '21,50')])).toEqual({ rest: 0, hint: 'Kies voor elk deel een categorie.', ok: false });
    expect(splitState(-8642, [part(3, '86,42'), part(1, '0')])).toEqual({ rest: 0, hint: 'Geef elk deel een bedrag.', ok: false });
    expect(splitState(-8642, [part(3, '64,92'), part(1, '21,50')])).toEqual({ rest: 0, hint: '', ok: true });
  });

  it('reads typed amounts leniently: empty or garbage counts as nothing, a minus sign is ignored', () => {
    expect(splitState(1850, [part(1, ''), part(2, 'abc')]).rest).toBe(1850);
    expect(splitState(1850, [part(1, '€ 10,00'), part(2, '−8,50')])).toMatchObject({ rest: 0, ok: true });
    expect(splitState(1850, [part(1, '1.000,00')]).rest).toBe(1850 - 100000);
  });

  it('needs at least two parts', () => {
    expect(splitState(-8642, [part(3, '86,42')])).toEqual({ rest: 0, hint: '', ok: false });
  });

  it('turns typed parts into parts with the sign of the transaction', () => {
    expect(toParts(-8642, [part(3, '64,92'), part(1, '21,50')])).toEqual([
      { categoryId: 3, amount: -6492 },
      { categoryId: 1, amount: -2150 },
    ]);
    expect(toParts(1850, [part(8, '10'), part(7, '8,50')])).toEqual([
      { categoryId: 8, amount: 1000 },
      { categoryId: 7, amount: 850 },
    ]);
  });
});

describe('rule conditions and suggestion confidence', () => {
  it('writes the conditions of a rule as the mockup does', () => {
    expect(ruleConditions(rule({ counterparty: 'Colruyt', amountMin: 2000, amountMax: 20000 }))).toEqual(['Tegenpartij bevat ‘Colruyt’', 'Bedrag tussen € 20 en € 200']);
    expect(ruleConditions(rule({ counterparty: 'Kinepolis', counterpartyExact: true }))).toEqual(['Tegenpartij is gelijk aan ‘Kinepolis’']);
    expect(ruleConditions(rule({ counterpartyIban: 'BE90 •••• •••• 0453', communication: 'bijdrage' }))).toEqual(['IBAN tegenpartij is BE90 •••• •••• 0453', 'Mededeling bevat ‘bijdrage’']);
    expect(ruleConditions(rule({ communication: 'netflix|spotify', communicationRegex: true }))).toEqual(['Mededeling past op /netflix|spotify/']);
    expect(ruleConditions(rule({ amountMin: 1999 }))).toEqual(['Bedrag vanaf € 19,99']);
    expect(ruleConditions(rule({ amountMax: 0 }))).toEqual(['Bedrag tot € 0']);
    // Names with commas and ampersands are plain text.
    expect(ruleConditions(rule({ counterparty: 'Eten & Drinken, Gent' }))).toEqual(['Tegenpartij bevat ‘Eten & Drinken, Gent’']);
  });
});

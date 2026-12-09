// The receivables helpers (plan 1.1-7). `equalShares` must give the cases of `EqualShares` in the Go ledger:
// remainder cents go to the people in list order, never to the payer (who is the last position).
import { describe, expect, it } from 'vitest';
import { receivablesPath } from './api';
import { byPerson, divisionPreview, equalShares, ownShare, progress, stateLabel } from './receivables';
import type { Receivable, ReceivableShare, ShareState } from './types';

describe('equalShares', () => {
  it('50,00 over 3 friends and the payer: 12,50 each', () => {
    expect(equalShares(5000, 4)).toEqual([1250, 1250, 1250, 1250]);
  });

  it('10,00 over 3 gives 3,34 / 3,33 / 3,33', () => {
    expect(equalShares(1000, 3)).toEqual([334, 333, 333]);
  });

  it('1 ct over 2 gives 1 and 0', () => {
    expect(equalShares(1, 2)).toEqual([1, 0]);
  });

  it('always adds up to the total, and is empty without positions', () => {
    for (const [t, n] of [[1001, 7], [999, 20], [5, 3]] as const) {
      expect(equalShares(t, n).reduce((a, b) => a + b, 0)).toBe(t);
    }
    expect(equalShares(1000, 0)).toEqual([]);
  });
});

describe('divisionPreview', () => {
  const anna = { id: 1, name: 'Anna' };
  const bram = { id: 2, name: 'Bram' };
  const chris = { id: 3, name: 'Chris' };

  it('marks the +1 ct of 10,00 over three people, the payer keeps 0', () => {
    const p = divisionPreview({ total: 1000, people: [anna, bram, chris], payerIncluded: false });
    expect(p.rows.map((r) => [r.name, r.amount, r.extraCent])).toEqual([
      ['Anna', 334, true],
      ['Bram', 333, false],
      ['Chris', 333, false],
    ]);
    expect(p.ownShare).toBe(0);
    expect(p.valid).toBe(true);
  });

  it('payer included: 50,00 over three friends is 12,50 each and the payer keeps 12,50', () => {
    const p = divisionPreview({ total: 5000, people: [anna, bram, chris], payerIncluded: true });
    expect(p.rows.map((r) => r.amount)).toEqual([1250, 1250, 1250]);
    expect(p.rows.some((r) => r.extraCent)).toBe(false);
    expect(p.ownShare).toBe(1250);
  });

  it('payer included never gets the remainder cent: 10,00 over two friends and the payer', () => {
    const p = divisionPreview({ total: 1000, people: [anna, bram], payerIncluded: true });
    expect(p.rows.map((r) => [r.amount, r.extraCent])).toEqual([[334, true], [333, false]]);
    expect(p.ownShare).toBe(333);
  });

  it('a repayable amount below the total leaves the rest to the payer: 10,00 of 12,00 over 3', () => {
    const p = divisionPreview({ total: 1200, repayable: 1000, people: [anna, bram, chris], payerIncluded: false });
    expect(p.rows.map((r) => r.amount)).toEqual([334, 333, 333]);
    expect(p.ownShare).toBe(200);
  });

  it('is not valid without people, with a zero share or with a repayable amount above the total', () => {
    expect(divisionPreview({ total: 1000, people: [], payerIncluded: false }).valid).toBe(false);
    expect(divisionPreview({ total: 1, people: [anna, bram], payerIncluded: false }).valid).toBe(false);
    expect(divisionPreview({ total: 1000, repayable: 1100, people: [anna], payerIncluded: false }).valid).toBe(false);
  });
});

describe('ownShare', () => {
  it('is the amount minus the shares, negative when they are too much', () => {
    expect(ownShare(5000, [1250, 1250])).toBe(2500);
    expect(ownShare(1000, [600, 500])).toBe(-100);
  });
});

function share(id: number, personId: number, name: string, amount: number, outstanding: number, state: ShareState = 'open'): ReceivableShare {
  return { id, person: { id: personId, name }, amount, linked: amount - outstanding, paid: 0, forgiven: 0, outstanding, state, links: [] };
}

function receivable(id: number, bookingDate: string, shares: ReceivableShare[]): Receivable {
  const owed = shares.reduce((a, s) => a + s.amount, 0);
  const linked = shares.reduce((a, s) => a + s.linked, 0);
  const outstanding = shares.reduce((a, s) => a + s.outstanding, 0);
  return {
    id,
    transactionId: id * 10,
    accountId: 1,
    bookingDate,
    counterparty: 'Restaurant De Gans',
    amount: -owed,
    mode: 'custom',
    payerIncluded: false,
    owed,
    ownShare: 0,
    ownExpense: 0,
    linked,
    paid: 0,
    forgiven: 0,
    outstanding,
    canEdit: true,
    shares,
  };
}

describe('byPerson', () => {
  const list = [
    receivable(2, '2026-12-05', [share(21, 1, 'Anna', 2000, 500), share(22, 2, 'Bram', 2000, 0, 'repaid')]),
    receivable(1, '2026-12-02', [share(11, 1, 'Anna', 2000, 2000), share(12, 3, 'Chris', 1000, 1000)]),
  ];

  it('groups the shares per person, oldest expense first, most outstanding first', () => {
    const groups = byPerson(list);
    expect(groups.map((g) => [g.person.name, g.outstanding, g.expenses])).toEqual([
      ['Anna', 2500, 2],
      ['Chris', 1000, 1],
      ['Bram', 0, 1],
    ]);
    expect(groups[0].owed).toBe(4000);
    expect(groups[0].shares.map((s) => s.receivable.id)).toEqual([1, 2]);
  });

  it('openOnly drops closed shares and the people who have none left', () => {
    expect(byPerson(list, { openOnly: true }).map((g) => g.person.name)).toEqual(['Anna', 'Chris']);
  });
});

describe('progress and stateLabel', () => {
  it('counts linked and paid cents against what is owed', () => {
    const p = progress({ owed: 8000, linked: 1000, paid: 500 });
    expect([p.now, p.max, p.ratio]).toEqual([1500, 8000, 1500 / 8000]);
    expect(p.text).toBe('€ 15,00 van € 80,00 terug');
    expect(p.line).toBe('€ 15,00 van € 80,00 terugbetaald');
    expect(progress({ owed: 0, linked: 0 }).ratio).toBe(0);
  });

  it('labels the four states', () => {
    expect(stateLabel({ state: 'open', outstanding: 1500 })).toBe('Open');
    expect(stateLabel({ state: 'open', outstanding: 2500, amount: 2500 })).toBe('Open');
    expect(stateLabel({ state: 'open', outstanding: 1500, amount: 2500 })).toBe('Nog € 15,00 open');
    expect(stateLabel({ state: 'repaid', outstanding: 0 })).toBe('Terugbetaald');
    expect(stateLabel({ state: 'paid', outstanding: 0 })).toBe('Betaald (contant)');
    expect(stateLabel({ state: 'forgiven', outstanding: 0 })).toBe('Kwijtgescholden');
  });
});

describe('receivablesPath', () => {
  it('leaves out empty values and the default scope', () => {
    expect(receivablesPath()).toBe('/api/receivables');
    expect(receivablesPath({ scope: 'alles', state: 'open' })).toBe('/api/receivables?state=open');
    expect(receivablesPath({ scope: 'gedeeld', account: 3, state: 'all' })).toBe('/api/receivables?scope=gedeeld&account=3&state=all');
  });
});

import { describe, expect, it } from 'vitest';
import { gainLine, interest, overText, ownOver, percentText, proposal, totalText } from './wealth';

const transfers = [
  { date: '2026-10-02', amount: 5000, count: 1 },
  { date: '2026-10-05', amount: 20000, count: 1 },
  { date: '2026-11-18', amount: -7500, count: 2 },
];

describe('proposal', () => {
  it('counts the end day and not the begin day, money out as a minus', () => {
    expect(proposal(transfers, '2026-10-02', '2026-11-18')).toBe(12500);
    expect(proposal(transfers, '2026-10-02', '2026-11-17')).toBe(20000);
    expect(proposal(transfers, '2026-10-05', '2026-11-18')).toBe(-7500);
  });

  it('is null without a transfer in between, which is not a sum of 0', () => {
    expect(proposal(transfers, '2026-10-05', '2026-11-17')).toBeNull();
    expect(proposal([], '2026-10-02', '2026-11-18')).toBeNull();
    expect(proposal([{ date: '2026-10-05', amount: 0, count: 2 }], '2026-10-02', '2026-11-18')).toBe(0);
  });

  it('proposes nothing for the first balance: the transfers do not say what was already there', () => {
    expect(proposal(transfers, null, '2026-11-18')).toBeNull();
  });
});

describe('interest', () => {
  it('is what the balance rose above the own money, null while that is unknown', () => {
    expect(interest(163600, 100000, 60000)).toBe(3600);
    expect(interest(163600, 100000, null)).toBeNull();
    // A withdrawal of € 200.
    expect(interest(80100, 100000, -20000)).toBe(100);
  });
});

describe('gainLine', () => {
  it('says what a typed balance gives', () => {
    expect(gainLine(3600, 'savings', 'je zelf stortte')).toBe('Dat geeft € 36,00 rente.');
    expect(gainLine(-1200, 'savings', 'je zelf stortte')).toBe('Dat is € 12,00 minder dan je zelf stortte.');
    expect(gainLine(-1200, 'savings', 'jullie samen stortten')).toBe('Dat is € 12,00 minder dan jullie samen stortten.');
    expect(gainLine(0, 'savings', 'je zelf stortte')).toBe('Dat geeft geen rente.');
    expect(gainLine(3600, 'investment', 'je zelf stortte')).toBe('Dat geeft € 36,00 winst.');
    expect(gainLine(-1200, 'investment', 'je zelf stortte')).toBe('Dat geeft € 12,00 verlies.');
    expect(gainLine(0, 'investment', 'je zelf stortte')).toBe('Dat geeft geen winst of verlies.');
  });
});

describe('percentText', () => {
  it('writes tenths of a percent with a sign and a comma', () => {
    expect(percentText(104)).toBe('+ 10,4 %');
    expect(percentText(-38)).toBe('− 3,8 %');
    expect(percentText(0)).toBe('0,0 %');
  });
});

describe('overText', () => {
  it('names the period, the first day when the first account began later, or the beginning', () => {
    expect(overText('6m', '2026-05-18', '2026-11-18')).toBe('in 6 maanden');
    expect(overText('6m', '2026-05-19', '2026-11-18')).toBe('sinds 19 mei 2026');
    expect(overText('1y', '2025-11-18', '2026-11-18')).toBe('in 1 jaar');
    expect(overText('1y', '2026-06-03', '2026-11-18')).toBe('sinds 3 juni 2026');
    expect(overText('all', '2024-01-01', '2026-11-18')).toBe('sinds het begin');
  });

  it('starts on the last day of a shorter month, as the server does', () => {
    expect(overText('6m', '2026-02-28', '2026-08-31')).toBe('in 6 maanden');
    expect(overText('6m', '2026-03-01', '2026-08-31')).toBe('sinds 1 maart 2026');
    expect(overText('1y', '2027-02-28', '2028-02-29')).toBe('in 1 jaar');
  });
});

describe('ownOver', () => {
  const points = (first: string) => [
    { date: first, value: 500000, own: 450000 },
    { date: '2026-11-18', value: 800000, own: 700000 },
  ];

  it('is the own money at the end minus that at the start of the period', () => {
    expect(ownOver('1y', points('2025-11-18'))).toBe(250000);
    expect(ownOver('6m', points('2026-05-18'))).toBe(250000);
  });

  it('is all of it when nothing came before: everything, or a first account that began inside the period', () => {
    expect(ownOver('all', points('2024-01-01'))).toBe(700000);
    expect(ownOver('1y', points('2026-06-03'))).toBe(700000);
    // The first day itself, with one point.
    expect(ownOver('6m', points('2026-11-18').slice(1))).toBe(700000);
  });
});

describe('totalText', () => {
  it('gives savings in euro and an investment in percent too, with a word for a loss', () => {
    expect(totalText(30000, null, 'savings', false)).toBe('+€ 300,00 rente');
    expect(totalText(10000, 91, 'investment', false)).toBe('+€ 100,00 · +\u00a09,1\u00a0%');
    expect(totalText(-5000, -45, 'investment', false)).toBe('−€ 50,00 verlies · −\u00a04,5\u00a0%');
    // No own money was ever in: there is nothing to take a percentage of.
    expect(totalText(5000, null, 'investment', false)).toBe('+€ 50,00');
  });

  it('says unknown instead of 0 when a balance has no own money filled in', () => {
    expect(totalText(0, null, 'savings', true)).toBe('rente onbekend');
    expect(totalText(0, 0, 'investment', true)).toBe('groei onbekend');
    expect(totalText(0, null, 'savings', false)).toBe('€ 0,00 rente');
  });

  it('says that an amount is only a part, and gives no percentage of it', () => {
    expect(totalText(3600, null, 'savings', true)).toBe('+€ 36,00 rente · deels\u00a0onbekend');
    expect(totalText(10000, 91, 'investment', true)).toBe('+€ 100,00 · deels\u00a0onbekend');
    expect(totalText(-5000, -45, 'investment', true)).toBe('−€ 50,00 verlies · deels\u00a0onbekend');
  });
});

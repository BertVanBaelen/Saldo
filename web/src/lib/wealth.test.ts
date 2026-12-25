import { describe, expect, it } from 'vitest';
import { gainLine, interest, overText, percentText, proposal, totalText } from './wealth';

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
    expect(gainLine(3600, 'savings')).toBe('Dat geeft € 36,00 rente.');
    expect(gainLine(-1200, 'savings')).toBe('Dat is € 12,00 minder dan je zelf stortte.');
    expect(gainLine(0, 'savings')).toBe('Dat geeft geen rente.');
    expect(gainLine(3600, 'investment')).toBe('Dat geeft € 36,00 winst.');
    expect(gainLine(-1200, 'investment')).toBe('Dat geeft € 12,00 verlies.');
    expect(gainLine(0, 'investment')).toBe('Dat geeft geen winst of verlies.');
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
  it('names the period, or the first day when the first account began later', () => {
    expect(overText('6m', '2026-05-18', '2026-11-18')).toBe('in 6 maanden');
    expect(overText('6m', '2026-05-19', '2026-11-18')).toBe('sinds 19 mei 2026');
    expect(overText('1y', '2025-11-18', '2026-11-18')).toBe('in 1 jaar');
    expect(overText('1y', '2026-06-03', '2026-11-18')).toBe('sinds 3 juni 2026');
    expect(overText('all', '2024-01-01', '2026-11-18')).toBe('sinds 1 januari 2024');
  });

  it('starts on the last day of a shorter month, as the server does', () => {
    expect(overText('6m', '2026-02-28', '2026-08-31')).toBe('in 6 maanden');
    expect(overText('6m', '2026-03-01', '2026-08-31')).toBe('sinds 1 maart 2026');
    expect(overText('1y', '2027-02-28', '2028-02-29')).toBe('in 1 jaar');
  });
});

describe('totalText', () => {
  it('gives savings in euro and an investment in percent too, with a word for a loss', () => {
    expect(totalText(30000, null, 'savings')).toBe('+€ 300,00 rente');
    expect(totalText(10000, 91, 'investment')).toBe('+€ 100,00 · +\u00a09,1\u00a0%');
    expect(totalText(-5000, -45, 'investment')).toBe('−€ 50,00 verlies · −\u00a04,5\u00a0%');
    // No own money was ever in: there is nothing to take a percentage of.
    expect(totalText(5000, null, 'investment')).toBe('+€ 50,00');
  });
});

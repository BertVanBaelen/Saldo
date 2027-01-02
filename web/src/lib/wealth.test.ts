import { describe, expect, it } from 'vitest';
import { averageCost, gainLine, interest, overText, ownOver, parseScaled, percentText, proposal, scaledProblem, scaledText, totalText, tradeTotal, validIsin } from './wealth';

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

describe('parseScaled', () => {
  it('reads a quantity in millionths and a price in hundredths of a cent, as Belgians type them', () => {
    expect(parseScaled('12,5', 6)).toBe(12500000);
    expect(parseScaled('0,333333', 6)).toBe(333333);
    expect(parseScaled('1250', 6)).toBe(1250000000);
    expect(parseScaled('1.250,5', 6)).toBe(1250500000);
    expect(parseScaled('1 250', 6)).toBe(1250000000);
    expect(parseScaled('1.250.000', 6)).toBe(1250000000000);
    expect(parseScaled('118,40', 4)).toBe(1184000);
    expect(parseScaled('€ 1.184,00', 4)).toBe(11840000);
    expect(parseScaled('0', 4)).toBe(0);
  });

  it('takes a dot as a comma only where it cannot mean thousands', () => {
    expect(parseScaled('12.5', 6)).toBe(12500000);
    expect(parseScaled('0.250', 6)).toBe(250000);
    expect(parseScaled('1.2500', 6)).toBe(1250000);
    // 1250 or 1,25? A factor 1000 apart, so neither.
    expect(parseScaled('1.250', 6)).toBeNaN();
    expect(parseScaled('1.250', 4)).toBeNaN();
  });

  it('takes white space only where a dot for thousands may stand, and never joins two numbers', () => {
    for (const space of [' ', '\u00a0', '\u202f']) {
      expect(parseScaled('1' + space + '250', 6)).toBe(1250000000);
      expect(parseScaled('1' + space + '250,5', 6)).toBe(1250500000);
      expect(parseScaled('€' + space + '118,40', 4)).toBe(1184000);
    }
    expect(parseScaled(' 12,5 ', 6)).toBe(12500000);
    for (const text of ['12 5', '1 25', '5 118,40', '10\t118,40', '1\t250', '1250 000', '1 250.000', '12, 5', '1  250']) {
      expect(parseScaled(text, 6)).toBeNaN();
      expect(parseScaled(text, 4)).toBeNaN();
    }
  });

  it('refuses more decimals than are kept, and what is not a number', () => {
    for (const text of ['0,1234567', '', 'vijf', '-5', '1,250.5', '12.50,5', '1,2,3', '12,']) expect(parseScaled(text, 6)).toBeNaN();
    expect(parseScaled('118,40555', 4)).toBeNaN();
  });
});

describe('scaledProblem', () => {
  it('gives both ways to write an unclear number, and says what is wrong with another', () => {
    expect(scaledProblem('1.250', 6, 'het aantal')).toBe('Schrijf 1250 of 1,25.');
    expect(scaledProblem('10.000', 6, 'het aantal')).toBe('Schrijf 10000 of 10.');
    expect(scaledProblem('0,1234567', 6, 'het aantal')).toBe('Hoogstens 6 cijfers na de komma.');
    expect(scaledProblem('', 6, 'het aantal')).toBe('Vul het aantal in, bijvoorbeeld 12,5.');
    expect(scaledProblem('x', 4, 'de prijs')).toBe('Vul de prijs in, bijvoorbeeld 118,40.');
    expect(scaledProblem('12 5', 6, 'het aantal')).toBe('Schrijf het aantal zonder spaties, bijvoorbeeld 12,5.');
    expect(scaledProblem('5 118,40', 4, 'de prijs')).toBe('Schrijf de prijs zonder spaties, bijvoorbeeld 118,40.');
  });
});

describe('scaledText', () => {
  it('writes what parseScaled reads back', () => {
    expect(scaledText(12500000, 6)).toBe('12,5');
    expect(scaledText(333333, 6)).toBe('0,333333');
    expect(scaledText(1250000000, 6)).toBe('1250');
    expect(scaledText(1184000, 4)).toBe('118,40');
    expect(scaledText(1005, 4)).toBe('0,1005');
    expect(scaledText(11840000, 4)).toBe('1.184,00');
    for (const n of [1, 1000000, 1250000000, 1234567890123456]) expect(parseScaled(scaledText(n, 6), 6)).toBe(n);
    for (const n of [0, 1, 11840000, 100000000000]) expect(parseScaled(scaledText(n, 4), 4)).toBe(n);
  });
});

describe('validIsin', () => {
  it('checks the shape and the check digit', () => {
    expect(validIsin('IE00B4L5Y983')).toBe(true);
    expect(validIsin('XS0000000009')).toBe(true);
    for (const text of ['IE00B4L5Y984', 'IE00B4L5Y98', 'ie00b4l5y983', 'IE00B4L5Y9833', '']) expect(validIsin(text)).toBe(false);
  });
});

describe('averageCost', () => {
  it('is what one piece cost with the costs, in whole cents', () => {
    expect(averageCost(601000, 62000000)).toBe(9694);
    expect(averageCost(125295, 12500000)).toBe(10024);
    expect(averageCost(0, 333333)).toBe(0);
  });
});

describe('tradeTotal', () => {
  it('is what the server stores: whole cents, half a cent up', () => {
    expect(tradeTotal(2500000, 1184000)).toBe(29600);
    // Half a piece at € 100,01 is 5000,5 cents; one piece at € 1,005 is 100,5, which a float makes 100.
    expect(tradeTotal(500000, 1000100)).toBe(5001);
    expect(tradeTotal(1000000, 10050)).toBe(101);
    expect(tradeTotal(1000000, 10049)).toBe(100);
    expect(tradeTotal(5000000, 0)).toBe(0);
    // Too big on the way for a float, which makes it a cent more.
    expect(tradeTotal(74673135273060, 93441)).toBe(69775324330);
  });
});

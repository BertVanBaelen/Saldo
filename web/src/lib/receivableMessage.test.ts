// The message that asks for a repayment (1.1, CLAIM-5): the phone digits, the Dutch text for one and for several advances, and the three
// links with their encoding. Pure functions; invented names only.
import { describe, expect, it } from 'vitest';
import { dayMonth } from './format';
import { mailLink, phoneDigits, reminderItemOf, reminderSubject, reminderText, smsLink, whatsappLink, type ReminderItem } from './receivableMessage';

describe('phoneDigits', () => {
  it('gives the international digits of a Belgian number in every way it is written', () => {
    expect(phoneDigits('+32 471 23 45 67')).toBe('32471234567');
    expect(phoneDigits('0032 471 23 45 67')).toBe('32471234567');
    expect(phoneDigits('0471 23 45 67')).toBe('32471234567');
    expect(phoneDigits('0471 23.45.67')).toBe('32471234567');
    expect(phoneDigits('(0471) 23-45-67')).toBe('32471234567');
    expect(phoneDigits('  +32 (0)471 23 45 67 ')).toBe('32471234567');
  });
  it('keeps a foreign number as it is and takes the demo number', () => {
    expect(phoneDigits('+31 6 12345678')).toBe('31612345678');
    expect(phoneDigits('+32 000 00 00 00')).toBe('32000000000');
  });
  it('is null for nothing usable: empty, too short, too long, letters', () => {
    for (const bad of [null, undefined, '', '   ', '12345', '0123', '+32 12', '+1234567890123456', 'geen nummer', '0471 23 4x 67', '12+34 5678 90']) {
      expect(phoneDigits(bad)).toBeNull();
    }
  });
});

const ONE: ReminderItem = { what: 'Restaurant De Gans', date: '2026-11-17', outstanding: 1000, amount: 1000 };
const PART: ReminderItem = { what: 'Pizzeria Roma', date: '2026-11-03', outstanding: 600, amount: 1000 };
const OTHER: ReminderItem = { what: 'Camping Zon', date: '2026-10-09', outstanding: 12550, amount: 12550 };

describe('reminderText', () => {
  it('says the share when nothing is repaid yet, without "Er staat nog"', () => {
    expect(reminderText({ name: 'Anna', items: [ONE] })).toBe(
      'Hoi Anna, ik schoot € 10,00 voor je voor bij Restaurant De Gans op 17 november. Jouw deel is € 10,00. Kan je dat naar me overschrijven? Alvast bedankt!',
    );
  });
  it('says what is still open when part is repaid', () => {
    expect(reminderText({ name: 'Anna', items: [PART] })).toBe(
      'Hoi Anna, ik schoot € 10,00 voor je voor bij Pizzeria Roma op 3 november. Er staat nog € 6,00 open. Kan je dat naar me overschrijven? Alvast bedankt!',
    );
  });
  it('lists several advances with the total and one line each', () => {
    const text = reminderText({ name: 'Bram', items: [ONE, PART, OTHER] });
    expect(text).toBe(
      [
        'Hoi Bram, er staat nog € 141,50 open bij mij:',
        '- Restaurant De Gans (17 november): € 10,00',
        '- Pizzeria Roma (3 november): € 6,00',
        '- Camping Zon (9 oktober): € 125,50',
        '',
        'Kan je dat naar me overschrijven? Alvast bedankt!',
      ].join('\n'),
    );
  });

  const IBAN = 'BE68 5390 0754 7034';
  it('ends one advance with a blank line and the account number, and changes nothing else', () => {
    const plain = reminderText({ name: 'Anna', items: [ONE] });
    expect(reminderText({ name: 'Anna', items: [ONE], iban: IBAN })).toBe(plain + '\n\nRekeningnummer: BE68 5390 0754 7034');
  });
  it('ends a list of advances with the account number after the closing sentence', () => {
    const plain = reminderText({ name: 'Bram', items: [ONE, PART] });
    const text = reminderText({ name: 'Bram', items: [ONE, PART], iban: IBAN });
    expect(text).toBe(plain + '\n\nRekeningnummer: BE68 5390 0754 7034');
    expect(text.endsWith('Alvast bedankt!\n\nRekeningnummer: BE68 5390 0754 7034')).toBe(true);
  });
  it('is the text as before without an account number: absent, null or empty', () => {
    for (const items of [[ONE], [ONE, PART]]) {
      const plain = reminderText({ name: 'Anna', items });
      for (const iban of [undefined, null, '', '   ']) expect(reminderText({ name: 'Anna', items, iban })).toBe(plain);
    }
  });
});

describe('reminderSubject', () => {
  it('names the advance for one and is general for several', () => {
    expect(reminderSubject([ONE])).toBe('Terugbetaling Restaurant De Gans');
    expect(reminderSubject([ONE, PART])).toBe('Openstaand bedrag');
  });
});

describe('reminderItemOf', () => {
  it('takes the counterparty and date of the advance and the amounts of the share', () => {
    expect(reminderItemOf({ counterparty: 'Restaurant De Gans', bookingDate: '2026-11-17' }, { amount: 1000, outstanding: 600 })).toEqual({ what: 'Restaurant De Gans', date: '2026-11-17', outstanding: 600, amount: 1000 });
  });
});

describe('dayMonth', () => {
  it('is the day and the month in words', () => {
    expect(dayMonth('2026-12-04')).toBe('4 december');
    expect(dayMonth('2027-01-12')).toBe('12 januari');
  });
});

describe('the links', () => {
  const text = 'Hoi Anna, ik schoot € 10,00 voor je voor.\nKan je dat naar me overschrijven? Alvast bedankt!';
  const enc = 'Hoi%20Anna%2C%20ik%20schoot%20%E2%82%AC%2010%2C00%20voor%20je%20voor.%0AKan%20je%20dat%20naar%20me%20overschrijven%3F%20Alvast%20bedankt!';

  it('opens WhatsApp on the digits with the text encoded (spaces as %20, a newline as %0A, € as %E2%82%AC)', () => {
    expect(whatsappLink('0471 23 45 67', text)).toBe('https://wa.me/32471234567?text=' + enc);
    expect(whatsappLink('+32 471 23 45 67', 'a b')).toBe('https://wa.me/32471234567?text=a%20b');
  });
  it('opens SMS on +digits in the "?&body=" form', () => {
    expect(smsLink('0471 23 45 67', text)).toBe('sms:+32471234567?&body=' + enc);
  });
  it('opens the mail app with a subject and a body', () => {
    expect(mailLink('anna@example.com', 'Terugbetaling Restaurant De Gans', text)).toBe('mailto:anna@example.com?subject=Terugbetaling%20Restaurant%20De%20Gans&body=' + enc);
    expect(mailLink(' anna+saldo@example.com ', 'A&B', 'x')).toBe('mailto:anna%2Bsaldo@example.com?subject=A%26B&body=x');
  });
  it('is null without a usable contact detail', () => {
    expect(whatsappLink(null, text)).toBeNull();
    expect(whatsappLink('12', text)).toBeNull();
    expect(smsLink('', text)).toBeNull();
    expect(smsLink(undefined, text)).toBeNull();
    expect(mailLink(null, 's', text)).toBeNull();
    expect(mailLink('geen adres', 's', text)).toBeNull();
    expect(mailLink('anna@', 's', text)).toBeNull();
  });
});

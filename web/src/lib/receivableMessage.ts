// The prepared message that asks someone to pay back (1.1, CLAIM-5). Pure helpers, no React and no requests: Saldo sends nothing itself.
// The text and the links (WhatsApp, SMS, e-mail) are built here; the user's own app opens them and the user reads the message first.
// Amounts are integer cents.
import { dayMonth, eur } from './format';
import type { Receivable, ReceivableShare } from './types';

/** One advance a person still owes on: what it was, when, what the share is and what of it is still open. */
export interface ReminderItem {
  /** The counterparty of the advance ("Restaurant De Gans"). */
  what: string;
  /** The booking date of the advance, `YYYY-MM-DD`. */
  date: string;
  /** Cents still open on the share. */
  outstanding: number;
  /** Cents of the whole share. */
  amount: number;
}

/** The item of one share of one receivable. */
export const reminderItemOf = (r: Pick<Receivable, 'counterparty' | 'bookingDate'>, s: Pick<ReceivableShare, 'amount' | 'outstanding'>): ReminderItem => ({
  what: r.counterparty,
  date: r.bookingDate,
  outstanding: s.outstanding,
  amount: s.amount,
});

/**
 * A phone number as the international digits WhatsApp and SMS want: spaces, dots, dashes and brackets go, "+32" and "0032" lose their
 * prefix, and a number that starts with a single 0 is Belgian ("0471 23 45 67" gives 32471234567). `null` when no 8 to 15 digits are left.
 */
export function phoneDigits(phone: string | null | undefined): string | null {
  if (!phone) return null;
  let s = phone.trim().replace(/\(0\)/g, '').replace(/[\s.\-()]/g, '');
  if (s.startsWith('+')) s = s.slice(1);
  else if (s.startsWith('00')) s = s.slice(2);
  else if (s.startsWith('0')) s = '32' + s.slice(1);
  return /^\d{8,15}$/.test(s) ? s : null;
}

/**
 * The text of the message, Dutch and informal: one advance in a sentence, several as a list with the total. With an `iban` (as the server
 * formatted it) a blank line and "Rekeningnummer: <iban>" close the message; without one (or an empty one) the text is as it was.
 */
export function reminderText({ name, items, iban }: { name: string; items: ReminderItem[]; iban?: string | null }): string {
  const ask = 'Kan je dat naar me overschrijven? Alvast bedankt!';
  const account = iban?.trim() ? '\n\nRekeningnummer: ' + iban.trim() : '';
  if (items.length === 1) {
    const i = items[0];
    const open = i.outstanding === i.amount ? 'Jouw deel is ' + eur(i.amount) + '.' : 'Er staat nog ' + eur(i.outstanding) + ' open.';
    return 'Hoi ' + name + ', ik schoot ' + eur(i.amount) + ' voor je voor bij ' + i.what + ' op ' + dayMonth(i.date) + '. ' + open + ' ' + ask + account;
  }
  const total = items.reduce((sum, i) => sum + i.outstanding, 0);
  const lines = items.map((i) => '- ' + i.what + ' (' + dayMonth(i.date) + '): ' + eur(i.outstanding));
  return 'Hoi ' + name + ', er staat nog ' + eur(total) + ' open bij mij:\n' + lines.join('\n') + '\n\n' + ask + account;
}

/** The subject of the e-mail: the advance for one, a general line for several. */
export const reminderSubject = (items: ReminderItem[]): string => (items.length === 1 ? 'Terugbetaling ' + items[0].what : 'Openstaand bedrag');

/** `https://wa.me/<digits>?text=<text>`; `null` without a usable phone number. */
export function whatsappLink(phone: string | null | undefined, text: string): string | null {
  const d = phoneDigits(phone);
  return d ? 'https://wa.me/' + d + '?text=' + encodeURIComponent(text) : null;
}

/** `sms:+<digits>?&body=<text>` (the `?&body=` form opens on iOS and on Android); `null` without a usable phone number. */
export function smsLink(phone: string | null | undefined, text: string): string | null {
  const d = phoneDigits(phone);
  return d ? 'sms:+' + d + '?&body=' + encodeURIComponent(text) : null;
}

/** A plausible address: something@something.tld, no spaces. The mail app has the last word. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** `mailto:<address>?subject=<subject>&body=<text>`; `null` without a plausible e-mail address. */
export function mailLink(email: string | null | undefined, subject: string, text: string): string | null {
  const a = email?.trim();
  if (!a || !EMAIL.test(a)) return null;
  return 'mailto:' + encodeURIComponent(a).replace(/%40/g, '@') + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(text);
}

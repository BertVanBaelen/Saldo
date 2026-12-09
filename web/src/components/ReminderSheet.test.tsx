// "Stuur een bericht" (1.1, CLAIM-5): the links use the text as it was edited, a channel without a contact detail is off and says why,
// the share button exists only where the browser has one, and copy goes through the clipboard. Saldo sends nothing: only the people read
// of the account and its payment IBAN are asked (reads only); the message names that IBAN, or says why it does not. The API is stubbed per
// call; invented names and an example IBAN only.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProvider, useApp } from '../app/AppContext';
import { api } from '../lib/api';
import type { ReminderItem } from '../lib/receivableMessage';
import type { ReceivablePerson } from '../lib/types';
import { ME, stubApi } from '../test/helpers';
import { ReminderSheet, type ReminderSheetProps } from './ReminderSheet';

const person = (over: Partial<ReceivablePerson> = {}): ReceivablePerson => ({ id: 1, accountId: 1, name: 'Anna', phone: '0471 23 45 67', email: 'anna@example.com', shares: 1, senders: [], ...over });
const ITEM: ReminderItem = { what: 'Restaurant De Gans', date: '2026-11-17', outstanding: 1000, amount: 1000 };

/** The toasts on screen (the Shell that shows them is not rendered here). */
function Toasts() {
  const { toasts } = useApp();
  return (
    <ul aria-label="Toasts">
      {toasts.map((t) => (
        <li key={t.id}>{t.title}</li>
      ))}
    </ul>
  );
}

const IBAN = 'BE68 5390 0754 7034';
/** What the payment-iban read does: an IBAN, `null` (the account has none), an error, or never an answer. */
type IbanRead = string | null | Error | 'pending';
const NO_IBAN = 'Deze rekening heeft geen rekeningnummer in Saldo: het bericht noemt er geen.';
const IBAN_FAILED = 'Het rekeningnummer kon niet worden geladen: het bericht noemt er geen.';

function setup(people: ReceivablePerson[] = [person()], props: Partial<ReminderSheetProps> = {}, ibanRead: IbanRead = null) {
  stubApi();
  const read = vi.spyOn(api, 'receivablePeople').mockResolvedValue({ people });
  const iban = vi.spyOn(api, 'paymentIban');
  if (ibanRead === 'pending') iban.mockReturnValue(new Promise(() => undefined));
  else if (ibanRead instanceof Error) iban.mockRejectedValue(ibanRead);
  else iban.mockResolvedValue({ iban: ibanRead });
  const onClose = vi.fn();
  const onAddContacts = vi.fn();
  const tree = (extra: Partial<ReminderSheetProps> = {}) => (
    <AppProvider me={ME}>
      <MemoryRouter>
        <ReminderSheet accountId={1} person={{ id: 1, name: 'Anna' }} items={[ITEM]} onAddContacts={onAddContacts} onClose={onClose} {...props} {...extra} />
        <Toasts />
      </MemoryRouter>
    </AppProvider>
  );
  const view = render(tree());
  /** Renders the sheet again with other props, like the page does when the people of the account were edited. */
  const again = (extra: Partial<ReminderSheetProps>) => view.rerender(tree(extra));
  return { read, iban, onClose, onAddContacts, again };
}

const define = (key: 'clipboard' | 'share', value: unknown) => Object.defineProperty(navigator, key, { value, configurable: true, writable: true });
afterEach(() => {
  delete (navigator as unknown as Record<string, unknown>).clipboard;
  delete (navigator as unknown as Record<string, unknown>).share;
});

/** The hint under a disabled channel, found through the button's aria-describedby. */
const hintOf = (name: string) => document.getElementById(screen.getByRole('button', { name }).getAttribute('aria-describedby') ?? '')?.textContent;
/** The message appears once the people and the IBAN have been read; `message()` is that textarea. */
const message = () => screen.getByLabelText('Bericht') as HTMLTextAreaElement;
const messageShown = async () => (await screen.findByLabelText('Bericht')) as HTMLTextAreaElement;

describe('ReminderSheet', () => {
  it('shows the message for the person, the note that Saldo sends nothing, and reads only the people and the IBAN of the account', async () => {
    const s = setup();
    const sheet = screen.getByRole('dialog', { name: 'Stuur een bericht' });
    expect(within(sheet).getByText('Anna')).toBeTruthy();
    await messageShown();
    expect(message().value).toBe('Hoi Anna, ik schoot € 10,00 voor je voor bij Restaurant De Gans op 17 november. Jouw deel is € 10,00. Kan je dat naar me overschrijven? Alvast bedankt!');
    expect(within(sheet).getByText('Saldo verstuurt niets zelf: je kiest een app en leest het bericht eerst.')).toBeTruthy();
    await screen.findByRole('link', { name: 'WhatsApp' });
    expect(s.read).toHaveBeenCalledWith(1, expect.anything());
    expect(s.iban).toHaveBeenCalledWith(1, expect.anything());
  });

  it('builds real links that open in a new tab, and builds them from the text as the user edited it', async () => {
    setup();
    const wa = (await screen.findByRole('link', { name: 'WhatsApp' })) as HTMLAnchorElement;
    const sms = screen.getByRole('link', { name: 'SMS' }) as HTMLAnchorElement;
    const mail = screen.getByRole('link', { name: 'E-mail' }) as HTMLAnchorElement;
    // WhatsApp is a web link and opens in a new tab; sms: and mailto: go straight to the system, so no empty tab stays behind.
    expect(wa.getAttribute('target')).toBe('_blank');
    expect(wa.getAttribute('rel')).toBe('noopener noreferrer');
    for (const a of [sms, mail]) expect(a.getAttribute('target')).toBeNull();
    expect(wa.getAttribute('href')).toMatch(/^https:\/\/wa\.me\/32471234567\?text=Hoi%20Anna/);
    expect(sms.getAttribute('href')).toMatch(/^sms:\+32471234567\?&body=Hoi%20Anna/);
    expect(mail.getAttribute('href')).toMatch(/^mailto:anna@example\.com\?subject=Terugbetaling%20Restaurant%20De%20Gans&body=Hoi%20Anna/);

    fireEvent.change(message(), { target: { value: 'Hallo!\nBetaal je me € 10 terug?' } });
    const encoded = 'Hallo!%0ABetaal%20je%20me%20%E2%82%AC%2010%20terug%3F';
    expect(wa.getAttribute('href')).toBe('https://wa.me/32471234567?text=' + encoded);
    expect(sms.getAttribute('href')).toBe('sms:+32471234567?&body=' + encoded);
    expect(mail.getAttribute('href')).toBe('mailto:anna@example.com?subject=Terugbetaling%20Restaurant%20De%20Gans&body=' + encoded);
  });

  it('writes one list for several advances and a general subject', async () => {
    setup(undefined, { items: [ITEM, { what: 'Pizzeria Roma', date: '2026-11-03', outstanding: 600, amount: 1000 }] });
    expect((await messageShown()).value).toBe('Hoi Anna, er staat nog € 16,00 open bij mij:\n- Restaurant De Gans (17 november): € 10,00\n- Pizzeria Roma (3 november): € 6,00\n\nKan je dat naar me overschrijven? Alvast bedankt!');
    const mail = (await screen.findByRole('link', { name: 'E-mail' })) as HTMLAnchorElement;
    expect(mail.getAttribute('href')).toContain('?subject=Openstaand%20bedrag&body=');
  });

  it('turns WhatsApp and SMS off without a phone number, says why, and offers to add the contact details', async () => {
    const { onAddContacts } = setup([person({ phone: null })]);
    await screen.findByRole('link', { name: 'E-mail' });
    for (const name of ['WhatsApp', 'SMS']) {
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
      expect(screen.queryByRole('link', { name })).toBeNull();
    }
    // Each off channel carries its own hint, tied to the button.
    for (const name of ['WhatsApp', 'SMS']) expect(hintOf(name)).toBe('Geen telefoonnummer');
    expect(screen.queryByText('Geen e-mailadres')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Contactgegevens toevoegen' }));
    expect(onAddContacts).toHaveBeenCalledTimes(1);
  });

  it('turns the e-mail off without an address, and everything off for a number that cannot be dialled; copy still works', async () => {
    setup([person({ phone: 'geen nummer', email: null })]);
    await screen.findAllByText('Telefoonnummer niet bruikbaar');
    for (const name of ['WhatsApp', 'SMS']) expect(hintOf(name)).toBe('Telefoonnummer niet bruikbaar');
    expect(hintOf('E-mail')).toBe('Geen e-mailadres');
    for (const name of ['WhatsApp', 'SMS', 'E-mail']) expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    expect((screen.getByRole('button', { name: 'Kopieer' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('offers no "Contactgegevens toevoegen" when everything is there, nor without a way to open the people', async () => {
    setup();
    await screen.findByRole('link', { name: 'WhatsApp' });
    expect(screen.queryByRole('button', { name: 'Contactgegevens toevoegen' })).toBeNull();
  });

  it('shows no message and no app while the details or the IBAN still load (so nothing is copied without the account number)', async () => {
    setup(undefined, undefined, 'pending');
    expect(await screen.findByText('Bericht wordt klaargezet…')).toBeTruthy();
    // The people are in, the IBAN is not: still no message.
    await waitFor(() => expect(api.receivablePeople).toHaveBeenCalled());
    expect(screen.queryByLabelText('Bericht')).toBeNull();
    expect(screen.queryByRole('button', { name: 'WhatsApp' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'WhatsApp' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Kopieer' })).toBeNull();
  });

  it('keeps the apps off when the details cannot be read, says so, and still lets the user copy', async () => {
    stubApi();
    vi.spyOn(api, 'receivablePeople').mockRejectedValue(new Error('boom'));
    vi.spyOn(api, 'paymentIban').mockResolvedValue({ iban: IBAN });
    render(
      <AppProvider me={ME}>
        <MemoryRouter>
          <ReminderSheet accountId={1} person={{ id: 1, name: 'Anna' }} items={[ITEM]} onClose={() => undefined} />
        </MemoryRouter>
      </AppProvider>,
    );
    expect(await screen.findByText(/De contactgegevens konden niet geladen worden/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'WhatsApp' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Kopieer' }) as HTMLButtonElement).disabled).toBe(false);
    expect(message().value).toContain('Rekeningnummer: ' + IBAN);
  });

  it('has no "Deel…" button when the browser cannot share', async () => {
    setup();
    await screen.findByRole('link', { name: 'WhatsApp' });
    expect(screen.queryByRole('button', { name: 'Deel…' })).toBeNull();
  });

  it('copies the text as it stands and says so; when the clipboard is missing it selects the text instead', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    define('clipboard', { writeText });
    setup();
    await screen.findByRole('link', { name: 'WhatsApp' });
    fireEvent.change(message(), { target: { value: 'Mijn eigen tekst' } });
    fireEvent.click(screen.getByRole('button', { name: 'Kopieer' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Mijn eigen tekst'));
    expect(await screen.findByText('Gekopieerd')).toBeTruthy();

    // A refusal of the clipboard: no "Gekopieerd", the text is selected for a manual copy.
    writeText.mockRejectedValueOnce(new Error('denied'));
    fireEvent.click(screen.getByRole('button', { name: 'Kopieer' }));
    expect(await screen.findByText(/Kopiëren lukte niet/)).toBeTruthy();
    expect(document.activeElement).toBe(message());
    expect(message().selectionStart).toBe(0);
    expect(message().selectionEnd).toBe('Mijn eigen tekst'.length);
  });

  it('does not crash without a clipboard at all', async () => {
    setup();
    await screen.findByRole('link', { name: 'WhatsApp' });
    fireEvent.click(screen.getByRole('button', { name: 'Kopieer' }));
    expect(await screen.findByText(/Kopiëren lukte niet/)).toBeTruthy();
  });
});

describe('ReminderSheet: the account number', () => {
  it('puts the IBAN at the end of the message and in the text of all three links, without a note', async () => {
    const s = setup(undefined, undefined, IBAN);
    const text = (await messageShown()).value;
    expect(text).toBe(
      'Hoi Anna, ik schoot € 10,00 voor je voor bij Restaurant De Gans op 17 november. Jouw deel is € 10,00. Kan je dat naar me overschrijven? Alvast bedankt!\n\nRekeningnummer: BE68 5390 0754 7034',
    );
    expect(screen.queryByText(NO_IBAN)).toBeNull();
    expect(screen.queryByText(IBAN_FAILED)).toBeNull();
    const enc = encodeURIComponent('Rekeningnummer: ' + IBAN);
    for (const name of ['WhatsApp', 'SMS', 'E-mail']) {
      const href = (await screen.findByRole('link', { name })).getAttribute('href') ?? '';
      expect(href).toContain(enc);
      expect(href.endsWith(enc)).toBe(true);
    }
    // The IBAN is only asked for the account of the advance, once.
    expect(s.iban).toHaveBeenCalledTimes(1);
    expect(s.iban).toHaveBeenCalledWith(1, expect.anything());
  });

  it('puts it after the closing sentence of a list of advances too, and copies it along', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    define('clipboard', { writeText });
    setup(undefined, { items: [ITEM, { what: 'Pizzeria Roma', date: '2026-11-03', outstanding: 600, amount: 1000 }] }, IBAN);
    const text = (await messageShown()).value;
    expect(text.endsWith('Alvast bedankt!\n\nRekeningnummer: ' + IBAN)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Kopieer' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(text));
  });

  it('keeps what the user typed when the people are read again (after "Contactgegevens toevoegen"); the IBAN is not asked again', async () => {
    const s = setup(undefined, undefined, IBAN);
    fireEvent.change(await messageShown(), { target: { value: 'Mijn eigen tekst' } });
    s.again({ reloadKey: 1 });
    await waitFor(() => expect(s.read).toHaveBeenCalledTimes(2));
    expect(message().value).toBe('Mijn eigen tekst');
    const wa = (await screen.findByRole('link', { name: 'WhatsApp' })) as HTMLAnchorElement;
    expect(wa.getAttribute('href')).toBe('https://wa.me/32471234567?text=' + encodeURIComponent('Mijn eigen tekst'));
    expect(s.iban).toHaveBeenCalledTimes(1);
  });

  it('says so when the account has no IBAN in Saldo: no line, the apps work', async () => {
    setup(undefined, undefined, null);
    expect((await messageShown()).value).not.toContain('Rekeningnummer');
    expect(screen.getByText(NO_IBAN)).toBeTruthy();
    expect(screen.getByText('Saldo verstuurt niets zelf: je kiest een app en leest het bericht eerst.')).toBeTruthy();
    const wa = (await screen.findByRole('link', { name: 'WhatsApp' })) as HTMLAnchorElement;
    expect(decodeURIComponent(wa.getAttribute('href') ?? '')).not.toContain('Rekeningnummer');
  });

  it('says so when the IBAN cannot be read: no line, the apps, copy and the rest still work', async () => {
    setup(undefined, undefined, new Error('boom'));
    expect((await messageShown()).value).not.toContain('Rekeningnummer');
    expect(screen.getByText(IBAN_FAILED)).toBeTruthy();
    expect(screen.queryByText(NO_IBAN)).toBeNull();
    for (const name of ['WhatsApp', 'SMS', 'E-mail']) {
      const href = (await screen.findByRole('link', { name })).getAttribute('href') ?? '';
      expect(decodeURIComponent(href)).toContain('Hoi Anna');
    }
    expect((screen.getByRole('button', { name: 'Kopieer' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('only reads: no request goes out beyond the two stubbed reads', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    setup(undefined, undefined, IBAN);
    await screen.findByRole('link', { name: 'WhatsApp' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('ReminderSheet: share', () => {
  it('shares the edited text with the subject', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    define('share', share);
    setup();
    await screen.findByRole('link', { name: 'WhatsApp' });
    fireEvent.change(message(), { target: { value: 'Even delen' } });
    fireEvent.click(screen.getByRole('button', { name: 'Deel…' }));
    await waitFor(() => expect(share).toHaveBeenCalledWith({ title: 'Terugbetaling Restaurant De Gans', text: 'Even delen' }));
  });

  it('is quiet when the share sheet is closed, and says so when sharing fails', async () => {
    const share = vi.fn().mockRejectedValueOnce(new DOMException('closed', 'AbortError')).mockRejectedValueOnce(new Error('nope'));
    define('share', share);
    setup();
    await screen.findByRole('link', { name: 'WhatsApp' });
    fireEvent.click(screen.getByRole('button', { name: 'Deel…' }));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('Delen lukte niet')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Deel…' }));
    expect(await screen.findByText('Delen lukte niet')).toBeTruthy();
  });
});

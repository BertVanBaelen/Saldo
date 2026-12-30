import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_TABS } from '../app/nav';
import { api, ApiError } from '../lib/api';
import type { Me, UserRemovalPreview } from '../lib/types';
import { EB_OFF, EB_ON, ME, REMOVAL, renderAt, stubApi, USERS } from '../test/helpers';
import { stubNotifications } from '../test/notifications';

const content = () => document.getElementById('in-content') as HTMLElement;
const nav = () => screen.getByRole('navigation', { name: 'Instellingen' });
const toast = () => document.querySelector('.toast')?.textContent;

it('exports ordinary budgets and monthly extras as an explicit selectable part', async () => {
  stubApi();
  renderAt('/instellingen/gegevens');
  const budgets = await screen.findByRole('checkbox', { name: /Budgetten/ });
  const link = screen.getByRole('link', { name: 'Exporteren als CSV' });
  expect(link.getAttribute('href')).toContain('budgets');
  fireEvent.click(budgets);
  expect(link.getAttribute('href')).not.toContain('budgets');
});

it('says what the export holds of savings and investments, and that no key is in it', async () => {
  stubApi();
  renderAt('/instellingen/gegevens');
  const accounts = await screen.findByRole('checkbox', { name: /Rekeningen en saldi/ });
  expect(accounts.closest('label')?.textContent).toBe(
    'Rekeningen en saldiMet de saldogeschiedenis van je manuele rekeningen, wat je zelf stortte, en je posities, aankopen en verkopen',
  );
  expect(screen.getByText(/^Niet in de export:/).textContent).toBe(
    'Niet in de export: je aanmeldgegevens, toestellen, pushmeldingen, de sleutel van Enable Banking, de sleutel voor koersen, je sleutel en aanmelding bij Saxo en de bestanden die je importeerde.',
  );
});

describe('Instellingen · Vorderingen', () => {
  it('shows the weekly reminder and saves a changed day and time together', async () => {
    stubApi();
    const notif = stubNotifications();
    renderAt('/instellingen/vorderingen');

    const day = (await within(content()).findByLabelText('Dag')) as HTMLSelectElement;
    const time = within(content()).getByLabelText('Tijdstip') as HTMLSelectElement;
    expect(day.value).toBe('1');
    expect(time.value).toBe('09:00');
    expect(Array.from(day.options).map((o) => o.textContent)).toEqual(['Maandag', 'Dinsdag', 'Woensdag', 'Donderdag', 'Vrijdag', 'Zaterdag', 'Zondag']);
    expect(time.options).toHaveLength(96);
    expect(time.options[95].textContent).toBe('23:45');
    expect(within(content()).getByRole('link', { name: 'Meldingen' }).getAttribute('href')).toBe('/meldingen');

    fireEvent.change(day, { target: { value: '5' } });
    await waitFor(() => expect(notif.save).toHaveBeenCalledWith({ receivableReminder: { day: 5, time: '09:00' } }));
    fireEvent.change(time, { target: { value: '18:15' } });
    await waitFor(() => expect(notif.save).toHaveBeenLastCalledWith({ receivableReminder: { day: 5, time: '18:15' } }));
    expect(notif.server().receivableReminder).toEqual({ day: 5, time: '18:15' });

    // After a reload the saved state shows.
    cleanup();
    renderAt('/instellingen/vorderingen');
    expect(((await within(content()).findByLabelText('Dag')) as HTMLSelectElement).value).toBe('5');
    expect((within(content()).getByLabelText('Tijdstip') as HTMLSelectElement).value).toBe('18:15');
  });
});

// 1.3-3: with Vorderingen off its reminder section is gone, and its address shows the list.
describe('Instellingen · Vorderingen uit (1.3-3)', () => {
  const OFF: Me = { ...ME, preferences: { ...ME.preferences, tabs: { order: DEFAULT_TABS.order, disabled: ['vorderingen'] } } };

  it('has no Vorderingen section in the list, and /instellingen/vorderingen shows the list instead of a section', async () => {
    stubApi();
    stubNotifications();
    renderAt('/instellingen/vorderingen', OFF);
    await within(nav()).findByRole('link', { name: /Profiel/ });
    expect(screen.queryByRole('link', { name: /Vorderingen/ })).toBeNull();
    expect(screen.queryByText('Wekelijkse herinnering')).toBeNull();
    expect(screen.queryByLabelText('Dag')).toBeNull();
    expect(document.querySelector('.in-layout--index')).toBeTruthy();
    expect(document.querySelector('.in-head-sub')?.textContent).toBe('Profiel, toestellen, Enable Banking, koersen, Saxo, gegevens en gebruikers');
    // The other sections are still there.
    expect(within(nav()).getByRole('link', { name: /Gegevens/ })).toBeTruthy();
  });

  it('says in the list that the price service refuses the key', async () => {
    stubApi({ priceKey: { configured: true, outcome: 'key', day: null } });
    stubNotifications();
    renderAt('/instellingen');
    expect(await screen.findByRole('link', { name: /Koersen\s*Sleutel geweigerd/ })).toBeTruthy();
  });

  it('keeps the section when Vorderingen is on', async () => {
    stubApi();
    stubNotifications();
    renderAt('/instellingen');
    expect(await within(nav()).findByRole('link', { name: /Vorderingen/ })).toBeTruthy();
    expect(document.querySelector('.in-head-sub')?.textContent).toBe('Profiel, toestellen, Enable Banking, koersen, Saxo, vorderingen, gegevens en gebruikers');
  });
});

describe('Instellingen · Toestellen', () => {
  it('lists the devices with this one first and signs one out after confirming', async () => {
    const stub = stubApi();
    const out = vi.spyOn(api, 'signOutDevice').mockResolvedValue(null);
    renderAt('/instellingen/toestellen');

    const rows = await within(content()).findAllByText(/^(Safari|Firefox|Chrome) op/);
    expect(rows.map((r) => r.textContent)).toEqual(['Safari op iPhone', 'Chrome op Windows', 'Firefox op Ubuntu']);
    const mine = rows[0].closest('.in-device') as HTMLElement;
    expect(within(mine).getByText('Dit toestel')).toBeTruthy();
    expect(within(mine).getByText('Toegevoegd op 3 juni 2026')).toBeTruthy();
    expect(within(mine).getByText('Nu in gebruik')).toBeTruthy();
    expect(within(rows[1].closest('.in-device') as HTMLElement).getByText('Laatst gebruikt gisteren 07:41')).toBeTruthy();
    expect(within(nav()).getByRole('link', { name: /Toestellen/ }).textContent).toContain('3');

    fireEvent.click(screen.getByRole('button', { name: 'Firefox op Ubuntu afmelden' }));
    const sheet = screen.getByRole('dialog', { name: 'Firefox op Ubuntu afmelden?' });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Afmelden' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(out).toHaveBeenCalledWith(5);
    expect(within(content()).queryByText('Firefox op Ubuntu')).toBeNull();
    expect(toast()).toBe('Firefox op Ubuntu afgemeld');
    expect(stub.devices).toHaveBeenCalledTimes(1);
  });

  it('signs out every other device', async () => {
    stubApi();
    const others = vi.spyOn(api, 'signOutOthers').mockResolvedValue(null);
    renderAt('/instellingen/toestellen');
    fireEvent.click(await screen.findByRole('button', { name: 'Overal afmelden behalve hier' }));
    const sheet = screen.getByRole('dialog', { name: 'Overal afmelden behalve hier?' });
    fireEvent.click(within(sheet).getByRole('button', { name: '2 toestellen afmelden' }));
    expect(await screen.findByText('Alleen dit toestel is aangemeld.')).toBeTruthy();
    expect(others).toHaveBeenCalled();
    expect(within(content()).getByText('Safari op iPhone')).toBeTruthy();
    expect(toast()).toBe('2 toestellen afgemeld');
  });
});

describe('Instellingen · Profiel', () => {
  it('changes the password: checks the repeat, shows the server’s message, then signs out the other devices', async () => {
    const stub = stubApi();
    const change = vi.spyOn(api, 'changePassword').mockRejectedValueOnce(new ApiError(400, 'invalid', 'Je huidige wachtwoord klopt niet.')).mockResolvedValue(null);
    renderAt('/instellingen/profiel');

    const toggle = within(content()).getByRole('button', { name: 'Wijzigen' });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const current = screen.getByLabelText('Huidig wachtwoord');
    expect(document.activeElement).toBe(current);
    expect(current.getAttribute('autocomplete')).toBe('current-password');

    fireEvent.change(current, { target: { value: 'oud wachtwoord hier' } });
    fireEvent.change(screen.getByLabelText('Nieuw wachtwoord'), { target: { value: 'nieuwe zin van woorden' } });
    fireEvent.change(screen.getByLabelText('Herhaal nieuw wachtwoord'), { target: { value: 'nieuwe zin van woordenn' } });
    fireEvent.click(screen.getByRole('button', { name: 'Wachtwoord wijzigen' }));
    expect(screen.getByRole('alert').textContent).toBe('Herhaal je nieuwe wachtwoord precies hetzelfde.');
    expect(change).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Herhaal nieuw wachtwoord'), { target: { value: 'nieuwe zin van woorden' } });
    fireEvent.click(screen.getByRole('button', { name: 'Wachtwoord wijzigen' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Je huidige wachtwoord klopt niet.');

    fireEvent.click(screen.getByRole('button', { name: 'Wachtwoord wijzigen' }));
    await waitFor(() => expect(toast()).toBe('Wachtwoord gewijzigd'));
    expect(change).toHaveBeenLastCalledWith('oud wachtwoord hier', 'nieuwe zin van woorden');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    // The other devices were signed out: the list is loaded again.
    await waitFor(() => expect(stub.devices).toHaveBeenCalledTimes(2));
  });

  it('saves the name and shows it in the sidebar', async () => {
    stubApi();
    const update = vi.spyOn(api, 'updateMe').mockResolvedValue({ ...ME.user, name: 'Robin', initial: 'R' });
    renderAt('/instellingen/profiel');
    fireEvent.change(screen.getByLabelText('Naam'), { target: { value: ' Robin ' } });
    fireEvent.click(within(content()).getByRole('button', { name: 'Opslaan' }));
    await waitFor(() => expect(toast()).toBe('Naam opgeslagen'));
    expect(update).toHaveBeenCalledWith('Robin');
    expect((document.querySelector('.side-user-name') as HTMLElement).textContent).toContain('Robin');
  });
});

// An invented, truncated key: the test only checks it is sent and never shown again.
const PEM = '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC-test-only\n-----END PRIVATE KEY-----\n';
const shown = (text: string) =>
  document.body.textContent!.includes(text) || Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')).some((el) => el.value.includes(text));

describe('Instellingen · Enable Banking', () => {
  it('sets up the app: redirect URL to copy, key from a .pem file, application id; the key is never shown again', async () => {
    stubApi({ enableBanking: EB_OFF });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const save = vi.spyOn(api, 'saveEnableBanking').mockResolvedValue({ ...EB_ON, applicationId: 'app-7b0a4f' });
    renderAt('/instellingen/enable-banking');

    expect(await within(content()).findByText('Nog niet ingesteld')).toBeTruthy();
    expect(within(content()).getByText(EB_OFF.redirectUrl!)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Redirect-URL kopiëren' }));
    await waitFor(() => expect(toast()).toBe('Redirect-URL gekopieerd'));
    expect(writeText).toHaveBeenCalledWith(EB_OFF.redirectUrl);

    // Both are needed.
    fireEvent.click(screen.getByRole('button', { name: 'Opslaan en testen' }));
    expect(screen.getByRole('alert').textContent).toBe('Kies je .pem-bestand of plak de sleutel.');
    fireEvent.change(screen.getByLabelText('Upload de privésleutel (.pem)'), { target: { files: [new File([PEM], 'saldo.pem', { type: 'application/x-pem-file' })] } });
    expect(await screen.findByText('saldo.pem')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Opslaan en testen' }));
    expect(screen.getByRole('alert').textContent).toBe('Vul je application ID in.');
    expect(save).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Vul het application ID in'), { target: { value: ' app-7b0a4f ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Opslaan en testen' }));
    expect(await within(content()).findByText('Ingesteld')).toBeTruthy();
    expect(save).toHaveBeenCalledWith('app-7b0a4f', PEM.trim());
    expect(within(content()).getByText('Opgeslagen · versleuteld')).toBeTruthy();
    expect(within(content()).getByText('app-7b0a4f')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Enable Banking is ingesteld/ }).getAttribute('href')).toBe('/bankkoppelingen');
    expect(toast()).toBe('Opgeslagen · verbinding werkt');
    expect(shown('BEGIN PRIVATE KEY')).toBe(false);
  });

  it('shows the server’s message when the key does not work, and keeps the form', async () => {
    stubApi({ enableBanking: EB_OFF });
    vi.spyOn(api, 'saveEnableBanking').mockRejectedValue(new ApiError(400, 'invalid', 'Enable Banking kent deze sleutel niet. Kijk het application ID na.'));
    renderAt('/instellingen/enable-banking');

    fireEvent.change(await screen.findByLabelText('Privésleutel plakken'), { target: { value: PEM } });
    fireEvent.change(screen.getByLabelText('Vul het application ID in'), { target: { value: 'app-7b0a4f' } });
    fireEvent.click(screen.getByRole('button', { name: 'Opslaan en testen' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Enable Banking kent deze sleutel niet. Kijk het application ID na.');
    expect(within(content()).getByText('Nog niet ingesteld')).toBeTruthy();
  });

  it('shows a configured app without its key, says how to set public_url, and replaces the key', async () => {
    stubApi({ enableBanking: { ...EB_ON, redirectUrl: null } });
    const save = vi.spyOn(api, 'saveEnableBanking').mockResolvedValue({ ...EB_ON, redirectUrl: null });
    renderAt('/instellingen/enable-banking');

    expect(await within(content()).findByText('Ingesteld')).toBeTruthy();
    expect(within(content()).getByText(EB_ON.applicationId!)).toBeTruthy();
    expect(within(content()).getByText('Opgeslagen · versleuteld')).toBeTruthy();
    expect(content().textContent).toContain('Vul public_url in bij de opties van de Saldo-add-on');
    expect(screen.queryByRole('button', { name: 'Redirect-URL kopiëren' })).toBeNull();

    const replace = screen.getByRole('button', { name: 'Sleutel vervangen' });
    fireEvent.click(replace);
    expect((screen.getByLabelText('Application ID') as HTMLInputElement).value).toBe(EB_ON.applicationId);
    fireEvent.click(screen.getByRole('button', { name: 'Annuleren' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Sleutel vervangen' }));

    fireEvent.click(screen.getByRole('button', { name: 'Sleutel vervangen' }));
    fireEvent.change(screen.getByLabelText('Privésleutel plakken'), { target: { value: PEM } });
    fireEvent.click(screen.getByRole('button', { name: 'Opslaan en testen' }));
    await waitFor(() => expect(toast()).toBe('Sleutel vervangen · verbinding werkt'));
    expect(save).toHaveBeenCalledWith(EB_ON.applicationId, PEM.trim());
    expect(shown('BEGIN PRIVATE KEY')).toBe(false);
    expect(within(nav()).getByRole('link', { name: /Enable Banking/ })).toBeTruthy();
  });
});

describe('Instellingen · Gebruikers', () => {
  it('is not there for a user who is not an admin', async () => {
    const stub = stubApi();
    const user: Me = { ...ME, user: { ...ME.user, role: 'user' } };
    renderAt('/instellingen/gebruikers', user);
    expect(await within(nav()).findByRole('link', { name: /Toestellen/ })).toBeTruthy();
    expect(within(nav()).queryByRole('link', { name: /Gebruikers/ })).toBeNull();
    expect(screen.queryByText('Gebruiker uitnodigen')).toBeNull();
    // The section falls back to Profiel.
    expect(within(content()).getByRole('heading', { level: 2, name: 'Profiel' })).toBeTruthy();
    expect(stub.users).not.toHaveBeenCalled();
  });

  it('lists users and invitations for an admin, and invites by e-mail with a role', async () => {
    stubApi();
    const invite = vi.spyOn(api, 'invite').mockResolvedValue({ id: 8, email: 'kim@example.com', role: 'admin', expiresAt: '2026-11-25T20:14:00+01:00' });
    renderAt('/instellingen/gebruikers');

    const partner = (await screen.findByText('partner@example.com')).closest('article') as HTMLElement;
    expect(within(partner).getByRole('button', { name: /Nieuwe wachtwoordlink sturen/ })).toBeTruthy();
    const sam = screen.getByText('sam@example.com').closest('article') as HTMLElement;
    expect(within(sam).getByText('Uitgenodigd als gebruiker · geldig tot 25 november 2026')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Gebruiker uitnodigen' }));
    const sheet = screen.getByRole('dialog', { name: 'Gebruiker uitnodigen' });
    fireEvent.change(within(sheet).getByLabelText('E-mailadres'), { target: { value: 'kim@example.com' } });
    fireEvent.click(within(sheet).getByLabelText(/Beheerder/));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Uitnodiging versturen' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(invite).toHaveBeenCalledWith('kim@example.com', 'admin');
    expect(screen.getByText('kim@example.com')).toBeTruthy();
    expect(toast()).toBe('Uitnodiging verstuurd · 7 dagen geldig');
  });
});

describe('Instellingen · Gebruikers verwijderen', () => {
  const open = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Partner verwijderen' }));
    return screen.findByRole('dialog', { name: 'Partner verwijderen?' });
  };

  it('offers it per other user for an admin: not on yourself, and not at all for a user who is not an admin', async () => {
    const stub = stubApi();
    const first = renderAt('/instellingen/gebruikers');
    expect(await screen.findByRole('button', { name: 'Partner verwijderen' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Bert verwijderen' })).toBeNull();
    expect(screen.getAllByRole('button', { name: /verwijderen$/ })).toHaveLength(1);
    first.unmount();

    renderAt('/instellingen/gebruikers', { ...ME, user: { ...ME.user, role: 'user' } });
    expect(await within(nav()).findByRole('link', { name: /Toestellen/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /verwijderen$/ })).toBeNull();
    expect(stub.userRemovalPreview).not.toHaveBeenCalled();
  });

  it('shows what goes, what stays and what is cut, and only then lets the admin confirm', async () => {
    const stub = stubApi();
    let answer!: (p: UserRemovalPreview) => void;
    stub.userRemovalPreview.mockImplementation(() => new Promise((r) => (answer = r)));
    renderAt('/instellingen/gebruikers');
    const dialog = await open();
    expect(stub.userRemovalPreview).toHaveBeenCalledWith(2, expect.anything());
    // Nothing to confirm while the preview loads.
    expect(within(dialog).getByText('Even kijken wat er verdwijnt…')).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Verwijder Partner' }) as HTMLButtonElement).disabled).toBe(true);

    answer(REMOVAL);
    expect(await within(dialog).findByText('1 rekening van Partner wordt met haar geschiedenis verwijderd.')).toBeTruthy();
    expect(within(dialog).getByText('1 gedeelde rekening blijft bestaan voor de andere leden.')).toBeTruthy();
    expect(within(dialog).getByText('1 bankkoppeling wordt verbroken.')).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Verwijder Partner' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('words the other cases in the plural, leaves out a part that is zero, and says so when nothing goes', async () => {
    const stub = stubApi({ removal: { deletedAccounts: 2, leftAccounts: 2, connections: 2 } });
    const first = renderAt('/instellingen/gebruikers');
    let dialog = await open();
    expect(await within(dialog).findByText('2 rekeningen van Partner worden met hun geschiedenis verwijderd.')).toBeTruthy();
    expect(within(dialog).getByText('2 gedeelde rekeningen blijven bestaan voor de andere leden.')).toBeTruthy();
    expect(within(dialog).getByText('2 bankkoppelingen worden verbroken.')).toBeTruthy();
    first.unmount();

    // Only shared accounts: no line about deleted accounts or links.
    stub.userRemovalPreview.mockResolvedValue({ deletedAccounts: 0, leftAccounts: 1, connections: 0 });
    const second = renderAt('/instellingen/gebruikers');
    dialog = await open();
    expect(await within(dialog).findByText('1 gedeelde rekening blijft bestaan voor de andere leden.')).toBeTruthy();
    expect(within(dialog).queryByText(/geschiedenis verwijderd/)).toBeNull();
    expect(within(dialog).queryByText(/verbroken/)).toBeNull();
    expect(within(dialog).queryByText(/geen rekeningen/)).toBeNull();
    second.unmount();

    stub.userRemovalPreview.mockResolvedValue({ deletedAccounts: 0, leftAccounts: 0, connections: 0 });
    renderAt('/instellingen/gebruikers');
    dialog = await open();
    expect(await within(dialog).findByText('Deze gebruiker heeft geen rekeningen of bankkoppelingen.')).toBeTruthy();
    expect(within(dialog).queryByText(/geschiedenis verwijderd/)).toBeNull();
    expect(within(dialog).queryByText(/blijft bestaan|blijven bestaan/)).toBeNull();
    expect(within(dialog).queryByText(/verbroken/)).toBeNull();
    expect((within(dialog).getByRole('button', { name: 'Verwijder Partner' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('never shows an account name of the user, and the note says only counts are shown when removing', async () => {
    stubApi();
    renderAt('/instellingen/gebruikers');
    const note = (await screen.findByText(/Een beheerder beheert alleen gebruikers/)).closest('.notice') as HTMLElement;
    expect(note.textContent).toContain('Je ziet nooit de rekeningen, saldi of transacties van een andere gebruiker.');
    expect(note.textContent).toContain('Alleen bij het verwijderen van een gebruiker zie je hoeveel rekeningen en bankkoppelingen er meegaan.');
    const dialog = await open();
    await within(dialog).findByText(/1 rekening van Partner/);
    expect(dialog.textContent).not.toMatch(/Zichtrekening|Gedeelde rekening|Spaarrekening/);
  });

  it('deletes the user, says so and reloads the list', async () => {
    const stub = stubApi();
    renderAt('/instellingen/gebruikers');
    const dialog = await open();
    await within(dialog).findByText(/1 rekening van Partner/);
    expect(stub.deleteUser).not.toHaveBeenCalled();
    // The server's list after the deletion.
    stub.users.mockImplementation(async () => ({ ...structuredClone(USERS), users: [ME.user] }));
    const before = stub.users.mock.calls.length;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Verwijder Partner' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(stub.deleteUser).toHaveBeenCalledWith(2);
    expect(toast()).toBe('Partner is verwijderd');
    await waitFor(() => expect(stub.users.mock.calls.length).toBeGreaterThan(before));
    await waitFor(() => expect(screen.queryByText('partner@example.com')).toBeNull());
  });

  it('shows the server message when deleting is refused and keeps the sheet', async () => {
    const stub = stubApi();
    stub.deleteUser.mockRejectedValue(new ApiError(400, 'invalid', 'Je kunt de laatste beheerder niet verwijderen.'));
    renderAt('/instellingen/gebruikers');
    const dialog = await open();
    await within(dialog).findByText(/1 rekening van Partner/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Verwijder Partner' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Je kunt de laatste beheerder niet verwijderen.');
    expect(toast()).toBeUndefined();
    expect((within(dialog).getByRole('button', { name: 'Verwijder Partner' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows the server message when the preview fails, cannot confirm, and tries again', async () => {
    const stub = stubApi();
    stub.userRemovalPreview.mockRejectedValueOnce(new ApiError(404, 'not_found', 'Deze gebruiker bestaat niet.'));
    renderAt('/instellingen/gebruikers');
    const dialog = await open();
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Deze gebruiker bestaat niet.');
    expect((within(dialog).getByRole('button', { name: 'Verwijder Partner' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Opnieuw proberen' }));
    expect(await within(dialog).findByText(/1 rekening van Partner/)).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Verwijder Partner' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

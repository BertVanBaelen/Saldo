// Instellingen → Koersen: the key for the closing prices, never shown, and how the last night went.
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../lib/api';
import { PRICE_KEY, renderAt, stubApi } from '../test/helpers';

const KEY = 'verzonnen-sleutel-123';
const content = () => within(document.getElementById('in-content') as HTMLElement);
const toast = () => document.querySelector('.toast')?.textContent;
const shown = () => document.body.innerHTML.includes(KEY) || Array.from(document.querySelectorAll('input')).some((i) => i.value.includes(KEY));
const open = (stub: Parameters<typeof stubApi>[0] = {}) => {
  const api = stubApi(stub);
  renderAt('/instellingen/koersen');
  return api;
};

describe('Koersen', () => {
  it('explains how to get a free key, saves it, and never shows it again', async () => {
    const api = open();
    expect(await content().findByText('Nog niet ingesteld')).toBeTruthy();
    const link = content().getByRole('link', { name: 'EODHD openen' }) as HTMLAnchorElement;
    expect([link.getAttribute('href'), link.target, link.rel]).toEqual(['https://eodhd.com/register', '_blank', 'noopener noreferrer']);
    expect(content().getByText("Met een gratis sleutel volg je tot 18 ETF's of aandelen.")).toBeTruthy();
    expect(content().getByText("De koersdienst EODHD ziet welke ETF's je opvraagt en het adres van je server. Nooit hoeveel je ervan hebt.")).toBeTruthy();
    expect(content().getByText('Elke gebruiker gebruikt een eigen sleutel.')).toBeTruthy();

    const input = content().getByLabelText('Plak je sleutel') as HTMLInputElement;
    expect(input.type).toBe('password');
    // Neither filled in with the password of Saldo nor offered to be kept as one.
    expect(input.getAttribute('autocomplete')).toBe('one-time-code');
    const save = () => fireEvent.click(content().getByRole('button', { name: 'Opslaan en testen' }));
    save();
    expect(content().getByRole('alert').textContent).toBe('Plak eerst je sleutel.');
    expect(document.activeElement).toBe(input);
    expect(api.savePriceKey).not.toHaveBeenCalled();

    // A refusal keeps what was typed: demo mode, or too many tries.
    fireEvent.change(input, { target: { value: ' ' + KEY + ' ' } });
    for (const [status, text] of [[400, 'Niet beschikbaar in de demo.'], [429, 'Even geduld: probeer het straks opnieuw.']] as const) {
      api.savePriceKey.mockRejectedValueOnce(new ApiError(status, 'x', text));
      save();
      await waitFor(() => expect(content().getByRole('alert').textContent).toBe(text));
      expect(input.getAttribute('aria-describedby')).toBe(content().getByRole('alert').id);
      expect(input.value).toContain(KEY);
    }

    save();
    expect(await content().findByText('Je sleutel is opgeslagen. Saldo haalt de koersen elke nacht na 4 uur op.')).toBeTruthy();
    expect(api.savePriceKey).toHaveBeenLastCalledWith(KEY);
    expect(toast()).toBe('Sleutel opgeslagen');
    expect(shown()).toBe(false);
    expect(document.activeElement).toBe(content().getByRole('heading', { name: 'Sleutel voor koersen' }));
  });

  it('says how the last night went', async () => {
    const nights = [
      ['ok', 'Koersen opgehaald op 24 dec'],
      ['key', 'De koersdienst weigert je sleutel'],
      ['limit', 'Daglimiet bereikt'],
      ['offline', 'De koersdienst was niet bereikbaar. Saldo probeert het later opnieuw.'],
    ] as const;
    for (const [outcome, text] of nights) {
      open({ priceKey: { ...PRICE_KEY, outcome } });
      expect(await content().findByText(text)).toBeTruthy();
      cleanup();
    }
  });

  it('replaces the key with an empty field, and can go back', async () => {
    const api = open({ priceKey: PRICE_KEY });
    fireEvent.click(await content().findByRole('button', { name: 'Sleutel vervangen' }));
    expect(content().queryByRole('link', { name: 'EODHD openen' })).toBeNull();
    fireEvent.click(content().getByRole('button', { name: 'Annuleren' }));
    fireEvent.click(content().getByRole('button', { name: 'Sleutel vervangen' }));
    const input = content().getByLabelText('Plak je nieuwe sleutel') as HTMLInputElement;
    expect(input.value).toBe('');
    fireEvent.change(input, { target: { value: KEY } });
    fireEvent.click(content().getByRole('button', { name: 'Opslaan en testen' }));
    await waitFor(() => expect(toast()).toBe('Sleutel vervangen'));
    expect(api.savePriceKey).toHaveBeenCalledWith(KEY);
    expect(shown()).toBe(false);
  });

  it('removes the key after asking, and says what stays', async () => {
    const api = open({ priceKey: PRICE_KEY });
    fireEvent.click(await content().findByRole('button', { name: 'Sleutel verwijderen' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Sleutel verwijderen?' }));
    expect(sheet.getByText('Saldo haalt dan geen nieuwe koersen meer op. De koersen die er al zijn, blijven.')).toBeTruthy();
    fireEvent.click(sheet.getByRole('button', { name: 'Verwijderen' }));
    expect(await content().findByText('Nog niet ingesteld')).toBeTruthy();
    expect(api.removePriceKey).toHaveBeenCalledTimes(1);
    expect(toast()).toBe('Sleutel verwijderd');
  });
});

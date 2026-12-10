// Kassabon koppelen (1.2): a PDF in, the rows it could belong to out, a tap opens the review. API stubbed per call; invented names and amounts only.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '../lib/api';
import type { ReceiptCandidate, ReceiptMatch } from '../lib/types';
import { RECEIPT_VIEW, renderAt, stubApi } from '../test/helpers';

const pdf = (name = 'appel.pdf') => new File(['%PDF-1.4'], name, { type: 'application/pdf' });
const cand = (over: Partial<ReceiptCandidate> = {}): ReceiptCandidate => ({
  transactionId: 112,
  accountId: 1,
  accountName: 'Zichtrekening',
  bookingDate: '2026-11-17',
  counterparty: 'Winkel De Appel',
  amount: -1000,
  categoryId: null,
  dateFits: true,
  ...over,
});
const MATCH: ReceiptMatch = { fileName: 'appel.pdf', merchant: 'Winkel De Appel', date: '2026-11-17', totalCents: 1000, candidates: [cand(), cand({ transactionId: 113, bookingDate: '2026-12-02', dateFits: false })] };

async function choose(file: File) {
  await screen.findByRole('button', { name: 'PDF kiezen' });
  fireEvent.change(screen.getByLabelText('PDF van een kassabon kiezen'), { target: { files: [file] } });
}

afterEach(() => vi.unstubAllGlobals());

describe('Kassabon koppelen', () => {
  it('reads the PDF, lists the rows, marks another date, and opens the review on a tap', async () => {
    stubApi();
    const match = vi.spyOn(api, 'matchReceipt').mockResolvedValue(MATCH);
    const upload = vi.spyOn(api, 'uploadReceipt').mockResolvedValue({ ...RECEIPT_VIEW, totalCents: 1000 });
    renderAt('/kassabon');
    const file = pdf();
    await choose(file);
    await waitFor(() => expect(match).toHaveBeenCalledWith(file));

    const list = await screen.findByRole('list', { name: 'Betalingen' });
    const rows = within(list).getAllByRole('button');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).queryByText(/andere datum/)).toBeNull();
    expect(within(rows[1]).getByText(/andere datum/)).toBeTruthy();

    fireEvent.click(rows[0]);
    await waitFor(() => expect(upload).toHaveBeenCalledWith(112, file));
    // The ticket fits the row, so the review opens on the first line to do.
    const sheet = await screen.findByRole('dialog', { name: 'Winkel De Appel' });
    expect(within(sheet).getByText(/^Regel 1 van/)).toBeTruthy();
  });

  it('says so when no row has the amount, and when the PDF has no total', async () => {
    stubApi();
    const match = vi.spyOn(api, 'matchReceipt').mockResolvedValue({ ...MATCH, candidates: [] });
    renderAt('/kassabon');
    await choose(pdf());
    expect(await screen.findByText(/Er is geen geboekte betaling van € 10,00 zonder kassabon/)).toBeTruthy();

    match.mockResolvedValue({ ...MATCH, totalCents: null, date: null });
    fireEvent.change(screen.getByLabelText('PDF van een kassabon kiezen'), { target: { files: [pdf('twee.pdf')] } });
    expect(await screen.findByText(/geen totaal/)).toBeTruthy();
  });

  it('shows the server\'s refusal and can try again', async () => {
    stubApi();
    const match = vi.spyOn(api, 'matchReceipt').mockRejectedValueOnce(new ApiError(400, 'invalid', 'Dit is geen PDF-bestand.')).mockResolvedValue(MATCH);
    renderAt('/kassabon');
    await choose(pdf());
    expect(await screen.findByText('Dit is geen PDF-bestand.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Opnieuw proberen' }));
    expect(await screen.findByRole('list', { name: 'Betalingen' })).toBeTruthy();
    expect(match).toHaveBeenCalledTimes(2);
  });

  it('takes a PDF shared to the app out of its cache once and reads it', async () => {
    stubApi();
    const match = vi.spyOn(api, 'matchReceipt').mockResolvedValue(MATCH);
    const del = vi.fn(async () => true);
    const entry = { headers: { get: (k: string) => (k === 'X-File-Name' ? 'okay%20nov.pdf' : null) }, blob: async () => new Blob(['%PDF-1.4']) };
    let kept: typeof entry | undefined = entry;
    vi.stubGlobal('caches', { open: async () => ({ match: async () => kept, delete: async () => ((kept = undefined), del()) }) });
    renderAt('/kassabon?delen=1', undefined, true); // StrictMode: the effect runs twice, the file is taken once
    await waitFor(() => expect(match).toHaveBeenCalledTimes(1));
    expect((match.mock.calls[0][0] as File).name).toBe('okay nov.pdf');
    expect(await screen.findByRole('list', { name: 'Betalingen' })).toBeTruthy();
    expect(del).toHaveBeenCalledTimes(1);
  });

  it('explains a share that was no PDF, or that is gone', async () => {
    stubApi();
    renderAt('/kassabon?delen=fout');
    expect(await screen.findByText(/Het gedeelde bestand is geen bruikbare PDF/)).toBeTruthy();
  });

  it('is in the Meer menu', async () => {
    stubApi();
    renderAt('/meer');
    expect(await screen.findByRole('link', { name: /^Kassabon koppelen/ })).toBeTruthy();
  });
});

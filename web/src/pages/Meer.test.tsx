// Meer › Onderdelen (1.3-1): a plain link row to the Onderdelen screen (its tests: Onderdelen.test.tsx).
import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderAt, stubApi } from '../test/helpers';

describe('Meer · Onderdelen', () => {
  it('is a link row with its sub line, after Meldingen and before Weergave, without an inline panel', async () => {
    stubApi();
    renderAt('/meer');
    await screen.findByRole('heading', { name: 'Meer' });
    // The sidebar links to Onderdelen too (Beheer): look in the page.
    const page = within(document.querySelector('.mr-page') as HTMLElement);
    const row = page.getByRole('link', { name: /Onderdelen/ });
    expect(row.getAttribute('href')).toBe('/onderdelen');
    expect(row.textContent).toContain('Wat je gebruikt en in welke volgorde');
    expect(screen.queryAllByRole('switch')).toHaveLength(0);
    const meldingen = page.getByRole('link', { name: /^Meldingen/ });
    const weergave = page.getByRole('button', { name: /Weergave/ });
    expect(meldingen.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row.compareDocumentPosition(weergave) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('opens the Onderdelen screen', async () => {
    stubApi();
    renderAt('/meer');
    await screen.findByRole('heading', { name: 'Meer' });
    fireEvent.click(within(document.querySelector('.mr-page') as HTMLElement).getByRole('link', { name: /Onderdelen/ }));
    expect(await screen.findByRole('heading', { name: 'Onderdelen' }, { timeout: 5000 })).toBeTruthy();
  });
});

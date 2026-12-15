import { afterEach, vi } from 'vitest';
import { cleanup, configure } from '@testing-library/react';

// Busy machines and CI runners are slower than a developer laptop: give findBy/waitFor more time.
configure({ asyncUtilTimeout: 8000 });

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-theme');
});

// Since 31.1 jsdom has a matchMedia that answers for its 1024 px window (a desktop). The tests are written for a
// phone without reduced motion by default and stub matchMedia where they need otherwise: no query matches.
window.matchMedia = ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addEventListener: () => {},
  removeEventListener: () => {},
  addListener: () => {},
  removeListener: () => {},
  dispatchEvent: () => false,
})) as typeof window.matchMedia;

// jsdom does not implement scrolling.
window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;

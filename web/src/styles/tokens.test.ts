/// <reference types="node" />
// The category colours of tokens.css (phase 0.5.1-3): c1 … c16 in both themes, readable text on each, and the unitless
// tint tokens that catColours clamps a custom colour with. The colours are written once as light-dark(light, dark) in
// `:root`; only the tint numbers (light-dark() takes colours only) are repeated for the dark theme.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Read from disk (vitest runs from the web folder): with `css: false` vitest turns a `?raw` import of a stylesheet into an empty string.
const css = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8');
const source = css.replace(/\/\*[\s\S]*?\*\//g, '');

/** The body of the block that starts with `open`. */
function body(open: string): string {
  const start = source.indexOf(open);
  expect(start, open + ' is in tokens.css').toBeGreaterThanOrEqual(0);
  return source.slice(start + open.length, source.indexOf('}', start));
}

const declarations = (text: string) => new Map([...text.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()] as const));

const root = declarations(body(':root {'));
// The tint numbers of the dark theme: the chosen one and the one that follows the system.
const darkTint = {
  chosen: declarations(body(':root[data-theme="dark"] {')),
  system: declarations(body(':root:not([data-theme="light"]) {')),
};

type Theme = 'light' | 'dark';

/** A token as one theme sees it: light-dark(a, b) resolves to a or b, a plain value is the same in both. */
function resolveToken(name: string, theme: Theme): string {
  const raw = theme === 'dark' && darkTint.chosen.has(name) ? darkTint.chosen.get(name)! : root.get(name);
  expect(raw, '--' + name + ' is declared').toBeDefined();
  const pair = raw!.match(/^light-dark\(\s*(#[0-9A-Fa-f]{6})\s*,\s*(#[0-9A-Fa-f]{6})\s*\)$/);
  return pair ? pair[theme === 'light' ? 1 : 2] : raw!;
}

const channel = (hex: string, i: number) => {
  const v = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string) => 0.2126 * channel(hex, 0) + 0.7152 * channel(hex, 1) + 0.0722 * channel(hex, 2);
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe.each(['light', 'dark'] as Theme[])('tokens.css, %s theme', (theme) => {
  const v = (name: string) => resolveToken(name, theme);

  it('has --c1 … --c16, each a distinct hex colour', () => {
    const colours = Array.from({ length: 16 }, (_, i) => v('c' + (i + 1)));
    for (const c of colours) expect(c).toMatch(/^#[0-9A-Fa-f]{6}$/);
    expect(new Set(colours.map((c) => c.toLowerCase())).size).toBe(16);
  });

  it('keeps the text readable on every pastel (contrast of at least 4.5)', () => {
    for (let i = 1; i <= 16; i++) {
      const text = v(i === 6 ? 'onC6' : 'onPastel');
      expect(contrast(v('c' + i), text), '--c' + i + ' on ' + text).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('has the Overzicht bar colours: saved as hex, income the green', () => {
    expect(v('ov-sav')).toMatch(/^#[0-9A-Fa-f]{6}$/);
    expect(root.get('ov-inc')).toBe('var(--green)');
  });

  it('has the unitless tint tokens of a custom colour', () => {
    const [lMin, lMax, cMax] = ['tint-l-min', 'tint-l-max', 'tint-c-max'].map(v);
    for (const n of [lMin, lMax, cMax]) expect(n).toMatch(/^\d*\.?\d+$/);
    expect(Number(lMin)).toBeLessThan(Number(lMax));
    expect(Number(lMax)).toBeLessThanOrEqual(1);
    expect(Number(cMax)).toBeGreaterThan(0);
  });

  // WCAG 1.4.11: the border of a field and the track of an off switch must stand out from the page and from a card.
  it('keeps --ctrl at 3:1 against the page and the card', () => {
    expect(contrast(v('ctrl'), v('bg')), '--ctrl on --bg').toBeGreaterThanOrEqual(3);
    expect(contrast(v('ctrl'), v('surface')), '--ctrl on --surface').toBeGreaterThanOrEqual(3);
  });

  // The knob of an off switch is --surface on the --ctrl track.
  it('keeps the knob of an off switch at 3:1 against its track', () => {
    expect(contrast(v('surface'), v('ctrl'))).toBeGreaterThanOrEqual(3);
  });
});

describe('tokens.css, dark theme', () => {
  it('has the same tint tokens when the system decides as when the user chose dark', () => {
    for (const k of ['tint-l-min', 'tint-l-max', 'tint-c-max']) expect(darkTint.system.get(k), k).toBe(darkTint.chosen.get(k));
  });

  it('follows the system by default and is fixed by data-theme', () => {
    expect(body(':root {')).toMatch(/color-scheme:\s*light dark;/);
    expect(source).toMatch(/:root\[data-theme="light"\]\s*\{\s*color-scheme:\s*light;\s*\}/);
    expect(source).toMatch(/:root\[data-theme="dark"\]\s*\{\s*color-scheme:\s*dark;/);
  });
});

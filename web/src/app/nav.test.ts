import { describe, expect, it } from 'vitest';
import type { Tabs } from '../lib/types';
import { DEFAULT_TABS, featureOfScreen, orderedTabs, resolveTabs } from './nav';

const ids = (t: Tabs | null) => orderedTabs(t).map((n) => n.id);

describe('resolveTabs', () => {
  it('is the default list when the user never chose', () => {
    expect(resolveTabs(null)).toEqual(DEFAULT_TABS);
    expect(DEFAULT_TABS).toEqual({ order: ['start', 'transacties', 'overzicht', 'planning', 'vorderingen', 'vermogen'], disabled: [] });
  });

  it('keeps a saved order and the disabled features', () => {
    const saved: Tabs = { order: ['vorderingen', 'planning', 'overzicht', 'transacties', 'start', 'vermogen'], disabled: ['planning'] };
    expect(resolveTabs(saved)).toEqual(saved);
  });

  // Review Focus 1: a list saved before a feature existed must not silently turn that feature off.
  it('appends an id the saved list lacks, in default order and on', () => {
    expect(resolveTabs({ order: ['start', 'transacties', 'overzicht', 'planning', 'vorderingen'], disabled: [] })).toEqual(DEFAULT_TABS);
    expect(resolveTabs({ order: ['planning', 'start'], disabled: [] }).order).toEqual(['planning', 'start', 'transacties', 'overzicht', 'vorderingen', 'vermogen']);
  });

  it('drops an unknown id from the order and a non-feature id from the disabled list', () => {
    const odd = { order: ['kassabon', 'start', 'transacties', 'overzicht', 'planning', 'vorderingen'], disabled: ['start', 'planning'] } as unknown as Tabs;
    expect(resolveTabs(odd)).toEqual({ order: DEFAULT_TABS.order, disabled: ['planning'] });
  });

  it('counts an id once', () => {
    const twice = { order: ['start', 'start', 'transacties'], disabled: ['planning', 'planning'] } as Tabs;
    expect(resolveTabs(twice)).toEqual({ order: ['start', 'transacties', 'overzicht', 'planning', 'vorderingen', 'vermogen'], disabled: ['planning'] });
  });
});

describe('orderedTabs', () => {
  it('lists the main tabs in the saved order', () => {
    expect(ids(null)).toEqual(['start', 'transacties', 'overzicht', 'planning', 'vorderingen', 'vermogen']);
    expect(ids({ order: ['vorderingen', 'planning', 'overzicht', 'transacties', 'start', 'vermogen'], disabled: [] })).toEqual(['vorderingen', 'planning', 'overzicht', 'transacties', 'start', 'vermogen']);
  });

  it('leaves out a disabled feature, and all four when all are off', () => {
    expect(ids({ ...DEFAULT_TABS, disabled: ['planning'] })).toEqual(['start', 'transacties', 'overzicht', 'vorderingen', 'vermogen']);
    expect(ids({ ...DEFAULT_TABS, disabled: ['overzicht', 'planning', 'vorderingen', 'vermogen'] })).toEqual(['start', 'transacties']);
  });

  it('returns the nav items (label, route) of the shell', () => {
    expect(orderedTabs(null)[3]).toMatchObject({ id: 'planning', label: 'Planning', to: '/planning' });
  });
});

describe('featureOfScreen', () => {
  it('names the feature of a switchable screen, and nothing for the others', () => {
    expect(featureOfScreen('planning')).toBe('planning');
    expect(featureOfScreen('overzicht')).toBe('overzicht');
    expect(featureOfScreen('vorderingen')).toBe('vorderingen');
    expect(featureOfScreen('transacties')).toBeNull();
    expect(featureOfScreen('meer')).toBeNull();
    expect(featureOfScreen(null)).toBeNull();
  });
});

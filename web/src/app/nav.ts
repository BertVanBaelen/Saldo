import type { IconName } from '../components/Icon';
import type { FeatureId, TabId, Tabs } from '../lib/types';
import { FEATURES } from './features';

export type ScreenId =
  | 'start'
  | 'transacties'
  | 'overzicht'
  | 'planning'
  | 'vorderingen'
  | 'vermogen'
  | 'meer'
  | 'rekeningen'
  | 'bankkoppelingen'
  | 'categorieen'
  | 'importeren'
  | 'meldingen'
  | 'onderdelen'
  | 'instellingen';

export interface NavItem {
  id: ScreenId;
  label: string;
  to: string;
  icon: IconName;
  /** Shown in the phone tab bar. */
  tab?: boolean;
  /** Sidebar group on desktop. */
  side?: 'main' | 'beheer';
  /** The tab marked current for a sub page (phone). */
  tabParent?: ScreenId;
  stroke?: number;
}

// Main destinations (analysis 12, "Navigation"; analysis/concepts/app-shell.md).
// Meldingen sits in the Beheer group on desktop (decision 3 Nov 2026).
export const NAV: NavItem[] = [
  { id: 'start', label: 'Start', to: '/', icon: 'home', tab: true, side: 'main' },
  { id: 'transacties', label: 'Transacties', to: '/transacties', icon: 'list', tab: true, side: 'main' },
  { id: 'overzicht', label: 'Overzicht', to: '/overzicht', icon: 'chart', tab: true, side: 'main' },
  { id: 'planning', label: 'Planning', to: '/planning', icon: 'calendar', tab: true, side: 'main' },
  { id: 'vorderingen', label: 'Vorderingen', to: '/vorderingen', icon: 'people', tab: true, side: 'main' },
  { id: 'vermogen', label: 'Vermogen', to: '/vermogen', icon: 'coins', tab: true, side: 'main' },
  { id: 'meer', label: 'Meer', to: '/meer', icon: 'more', tab: true, stroke: 3 },
  { id: 'rekeningen', label: 'Rekeningen', to: '/rekeningen', icon: 'card', side: 'beheer', tabParent: 'meer' },
  { id: 'bankkoppelingen', label: 'Bankkoppelingen', to: '/bankkoppelingen', icon: 'link', side: 'beheer', tabParent: 'meer' },
  { id: 'categorieen', label: 'Categorieën', to: '/categorieen', icon: 'tag', side: 'beheer', tabParent: 'meer' },
  { id: 'importeren', label: 'Importeren', to: '/importeren', icon: 'upload', side: 'beheer', tabParent: 'meer' },
  { id: 'meldingen', label: 'Meldingen', to: '/meldingen', icon: 'bell', side: 'beheer', tabParent: 'meer' },
  { id: 'onderdelen', label: 'Onderdelen', to: '/onderdelen', icon: 'grid', side: 'beheer', tabParent: 'meer' },
  { id: 'instellingen', label: 'Instellingen', to: '/instellingen', icon: 'sliders', side: 'beheer', tabParent: 'meer' },
];

export const navItem = (id: ScreenId) => NAV.find((n) => n.id === id);

/** Today's order, nothing off. */
export const DEFAULT_TABS: Tabs = { order: ['start', 'transacties', 'overzicht', 'planning', 'vorderingen', 'vermogen'], disabled: [] };

/** A saved list as the app uses it: unknown ids dropped, an id the list lacks appended in default order and on (a feature of a later version is not silently off). */
export function resolveTabs(tabs: Tabs | null): Tabs {
  if (!tabs) return DEFAULT_TABS;
  const order = [...new Set(tabs.order.filter((id) => DEFAULT_TABS.order.includes(id)))];
  return {
    order: [...order, ...DEFAULT_TABS.order.filter((id) => !order.includes(id))],
    disabled: [...new Set(tabs.disabled.filter((id) => FEATURES.some((f) => f.id === id)))],
  };
}

/** The enabled main tabs in the saved order, without Meer (which is always last). */
export function orderedTabs(tabs: Tabs | null): NavItem[] {
  const { order, disabled } = resolveTabs(tabs);
  const off: TabId[] = disabled;
  return order.filter((id) => !off.includes(id)).map((id) => navItem(id)!);
}

/** A phone's tab bar holds this many main tabs, plus Meer. */
export const BAR_TABS = 5;
export const barTabs = (tabs: Tabs | null): NavItem[] => orderedTabs(tabs).slice(0, BAR_TABS);
/** The enabled tabs that do not fit in the bar: they are on top in Meer. */
export const moreTabs = (tabs: Tabs | null): NavItem[] => orderedTabs(tabs).slice(BAR_TABS);

/** The feature a screen belongs to; null for the screens that are always on. */
export const featureOfScreen = (id: ScreenId | null): FeatureId | null => FEATURES.find((f) => f.id === id)?.id ?? null;

/** The screen of a path: "/" → start, "/transacties" → transacties. */
export function screenOf(pathname: string): ScreenId | null {
  const seg = pathname.replace(/^\/+/, '').split('/')[0] || 'start';
  return NAV.some((n) => n.id === seg) ? (seg as ScreenId) : null;
}

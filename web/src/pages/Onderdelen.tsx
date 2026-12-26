// Onderdelen (1.3-1): the tabs in use, each with a drag handle, its icon, name and explanation and its switch; below them the
// features that are off, in a section of their own (no handle); then the way back to the default. Saved at once, like the theme;
// every control is disabled offline (the banner promises "Wijzigen kan weer zodra je verbinding hebt"). The list in use is a React
// Aria GridList with drag and drop: mouse, touch (the handle), keyboard (Enter on the handle, arrows, Enter) and screen-reader
// announcements. A lazy chunk (App.tsx), so React Aria stays out of the main bundle. Spec: analysis/screens/onderdelen.md.
import { useEffect, useRef, useState } from 'react';
import { Button, GridList, GridListItem, I18nProvider, useDragAndDrop } from 'react-aria-components';
import { Link } from 'react-router-dom';
import { useApp } from '../app/AppContext';
import { FEATURES } from '../app/features';
import { BAR_TABS, DEFAULT_TABS, moreTabs, navItem, resolveTabs } from '../app/nav';
import { FeatureSwitch } from '../components/FeatureSwitch';
import { Icon } from '../components/Icon';
import { delay, useTitle } from '../components/ui';
import type { FeatureId, TabId, Tabs } from '../lib/types';
import './Onderdelen.css';

/**
 * The order after dropping the dragged tabs before or after the target, among the tabs in use. The off tabs keep their slots in
 * `order`, so switching one on again puts it back where it was; the dragged tabs keep their own order.
 */
export function reorder({ order, disabled }: Tabs, moved: TabId[], target: TabId, position: 'before' | 'after'): TabId[] {
  const off: TabId[] = disabled;
  const on = order.filter((id) => !off.includes(id));
  if (moved.includes(target)) return order;
  const rest = on.filter((id) => !moved.includes(id));
  const at = rest.indexOf(target) + (position === 'after' ? 1 : 0);
  const next = [...rest.slice(0, at), ...on.filter((id) => moved.includes(id)), ...rest.slice(at)];
  let i = 0;
  return order.map((id) => (off.includes(id) ? id : next[i++]));
}

function Row({ id, on, online, onToggle }: { id: TabId; on: boolean; online: boolean; onToggle: (id: FeatureId, on: boolean) => void }) {
  const item = navItem(id)!;
  const feature = FEATURES.find((f) => f.id === id);
  return (
    <>
      <span className="mr-tile od-tile" aria-hidden="true">
        <Icon name={item.icon} size={18} stroke={2} />
      </span>
      <FeatureSwitch
        label={item.label}
        description={feature ? feature.explanation : 'Altijd aan'}
        checked={on}
        disabled={!online || !feature}
        onChange={(v) => feature && onToggle(feature.id, v)}
      />
    </>
  );
}

export function Onderdelen() {
  useTitle('Onderdelen');
  const { tabs, setTabs, online } = useApp();
  const resolved = resolveTabs(tabs);
  const { order, disabled } = resolved;
  const off: TabId[] = disabled;
  const inUse = order.filter((id) => !off.includes(id));
  const offList = order.filter((id) => off.includes(id));

  // A switched row moves to the other section and remounts, which drops the focus: put it back on that row's switch. The GridList
  // updates its rows a commit later than the page, so wait a frame until the switch stands in its new section.
  const page = useRef<HTMLDivElement>(null);
  const refocus = useRef<{ label: string; on: boolean } | null>(null);
  const [said, setSaid] = useState('');
  useEffect(() => {
    const want = refocus.current;
    if (!want) return;
    const find = () => {
      const section = page.current?.querySelector(want.on ? '[role="grid"]' : 'ul[aria-labelledby="od-off"]');
      return [...(section?.querySelectorAll<HTMLInputElement>('input[role="switch"]') ?? [])].find(
        (s) => document.getElementById(s.getAttribute('aria-labelledby')!)?.textContent === want.label,
      );
    };
    const put = () => {
      const sw = find();
      if (sw && refocus.current === want) {
        refocus.current = null;
        // Into the list: its row first, so the GridList takes this row as its focused one; otherwise (keyboard modality) it sends
        // the focus that enters from outside on to its first row.
        sw.closest<HTMLElement>('[role="row"]')?.focus();
        sw.focus();
      }
      return !!sw;
    };
    if (put()) return;
    const id = requestAnimationFrame(put);
    return () => cancelAnimationFrame(id);
  });

  // A change is said with what it leaves under Meer: the line in the list is not heard by someone who drags with the keyboard.
  const change = (what: string, next: Tabs) => {
    const more = moreTabs(next).map((n) => n.label);
    setSaid(more.length ? what + '. Onder Meer op je telefoon: ' + more.join(', ') + '.' : what);
    setTabs(next);
  };

  const toggle = (id: FeatureId, on: boolean) => {
    const label = navItem(id)!.label;
    refocus.current = { label, on };
    change(label + (on ? ' staat aan' : ' staat uit'), {
      order,
      disabled: on ? disabled.filter((d) => d !== id) : [...disabled, id],
    });
  };

  const { dragAndDropHooks } = useDragAndDrop({
    getItems: (keys) => [...keys].map((key) => ({ 'text/plain': navItem(key as TabId)!.label })),
    onReorder: (e) => {
      if (e.target.dropPosition === 'on') return;
      const moved = [...e.keys] as TabId[];
      change(moved.map((id) => navItem(id)!.label).join(', ') + ' verplaatst', {
        order: reorder(resolved, moved, e.target.key as TabId, e.target.dropPosition),
        disabled,
      });
    },
    isDisabled: !online,
  });

  return (
    <div className="page od-page" ref={page}>
      <div className="od-head anim-fade">
        <Link className="page-back only-phone" to="/meer" aria-label="Terug naar Meer">
          <Icon name="back" size={22} stroke={2.4} />
        </Link>
        <h1>Onderdelen</h1>
      </div>
      <p className="od-intro anim-fade">Kies wat je gebruikt en sleep om de volgorde van de tabs te wijzigen.</p>
      <section className="mr-section anim-in" style={delay(30)} aria-labelledby="od-on">
        <h2 className="label mr-section-title" id="od-on">
          In gebruik
        </h2>
        {/* Dutch drag-and-drop labels and announcements whatever the browser's language (like ui/DatePicker). */}
        <I18nProvider locale="nl-BE">
          <GridList aria-labelledby="od-on" className="mr-list od-list" items={inUse.map((id) => ({ id }))} dragAndDropHooks={dragAndDropHooks}>
            {({ id }: { id: TabId }) => (
              <GridListItem id={id} textValue={navItem(id)!.label} className="od-row">
                {id === inUse[BAR_TABS] && <p className="od-more">Vanaf hier onder Meer op je telefoon.</p>}
                <Button slot="drag" className="od-handle" aria-label={'Verplaats ' + navItem(id)!.label} isDisabled={!online}>
                  <Icon name="drag" size={20} stroke={2} />
                </Button>
                <Row id={id} on online={online} onToggle={toggle} />
              </GridListItem>
            )}
          </GridList>
        </I18nProvider>
      </section>
      {offList.length > 0 && (
        <section className="mr-section anim-in" aria-labelledby="od-off">
          <div className="od-section-head">
            <h2 className="label mr-section-title" id="od-off">
              Uitgeschakeld
            </h2>
            <p className="od-section-sub">Tab, widgets en meldingen staan uit.</p>
          </div>
          <ul className="mr-list od-list" aria-labelledby="od-off">
            {offList.map((id) => (
              <li key={id} className="od-row od-row--off">
                <span className="od-spacer" aria-hidden="true" />
                <Row id={id} on={false} online={online} onToggle={toggle} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="visually-hidden" role="status">
        {said}
      </p>
      <div className="od-foot anim-in" style={delay(60)}>
        <p className="od-note">Meer staat altijd onderaan</p>
        <button type="button" className="btn btn--ghost" disabled={!online} onClick={() => setTabs(DEFAULT_TABS)}>
          Standaard herstellen
        </button>
      </div>
    </div>
  );
}

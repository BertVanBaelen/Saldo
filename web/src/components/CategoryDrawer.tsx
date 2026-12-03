// "Categorie kiezen" around the panel (phase 0.9.2-5a): a Sheet on a phone or tablet, a popover under the anchor from
// 1024 px, and no field of its own, so the Throw Deck of a later version can mount it open with `open`, `onPick`,
// `suggestions`, `recents` and `title` alone. Design: plan/v0.9.2-improvements/design/.
//
// Contract:
// - `onPick` never closes the drawer by itself: the drawer calls the owner's `onPick`, then closes. While `disabled`
//   (offline, a save running) it stays open: the owner toasts and the user keeps their place. Budget mode records no recents.
// - Focus goes to the panel's `data-autofocus` element on open (the current tile, else the selected tab; never the search
//   box) and back to `anchor` after Escape, a pick and the close button, not after an outside click or Tab.
// - A drawer that is mounted open together with its parent Sheet (`defaultOpen`) must open from an effect, not in the same
//   render: a Sheet registers in a layout effect, and a child's runs first, which would put the item sheet on top of the
//   drawer. CategoryField does that.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useRecentCategories } from '../lib/recentCategories';
import { CategoryPicker, type CategoryPickerProps } from './CategoryPicker';
import { Icon } from './Icon';
import { Sheet, useSheetClose } from './Sheet';
import { SheetHeader, useIsDesktop } from './ui';
import './CategoryField.css';

type PanelProps = Omit<CategoryPickerProps, 'orientation' | 'autoFocus' | 'label' | 'labelledBy'>;

export interface CategoryDrawerProps extends PanelProps {
  open: boolean;
  onClose: () => void;
  /** Where the popover sits and where focus returns. */
  anchor: RefObject<HTMLElement | null>;
  title?: string;
}

const GAP = 8; // anchor to popover
const MARGIN = 16; // popover to viewport edge

/** Head (title and close button) and panel. `close` is the sheet's animated exit on a phone, the plain close in the popover. */
function Content({ head, close, vertical, ...panel }: PanelProps & { head: ReactNode; close: () => void; vertical: boolean }) {
  const { recents, remember } = useRecentCategories();
  const budget = panel.mode === 'budget';
  const done = (id?: number) => {
    if (panel.disabled) return;
    if (id !== undefined && !budget) remember(id);
    close();
  };
  const none = panel.none;
  return (
    <>
      {head}
      <div className="cat-drawer-body">
        <CategoryPicker
          {...panel}
          orientation={vertical ? 'vertical' : 'horizontal'}
          autoFocus
          recents={panel.recents ?? recents}
          onPick={(id) => {
            panel.onPick(id);
            done(id);
          }}
          none={
            none && {
              onPick: () => {
                none.onPick();
                done();
              },
            }
          }
        />
      </div>
      {vertical && !budget && <p className="cat-drawer-hint">Pijltjes wisselen van hoofdcategorie · Esc sluit</p>}
    </>
  );
}

/** Inside the Sheet, so `useSheetClose` (and SheetHeader's ×) is this drawer's own exit (never the item sheet's below it). */
function PhoneContent({ title, ...props }: PanelProps & { title: string; close: () => void }) {
  const exit = useSheetClose();
  return <Content {...props} head={<SheetHeader title={title} onClose={props.close} />} close={exit ?? props.close} vertical={false} />;
}

/** The popover's own head: its × must not reach a Sheet the drawer sits in, so no SheetX here. */
function PopoverHead({ title, close }: { title: string; close: () => void }) {
  return (
    <div className="cat-drawer-head">
      <h2 className="cat-drawer-title">{title}</h2>
      <button type="button" className="cat-drawer-x" aria-label="Sluiten" onClick={close}>
        <Icon name="close" size={18} stroke={2.4} />
      </button>
    </div>
  );
}

/** Not modal; placed like Select's list: under the anchor, above it when that fits better, following scroll and resize. */
function Popover({ anchor, title, close, leave, children }: { anchor: RefObject<HTMLElement | null>; title: string; close: () => void; leave: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const leaveRef = useRef(leave);
  leaveRef.current = leave;
  // The item sheet is aria-modal: everything outside it is inert to assistive technology, so the popover lives inside it.
  // The anchor is only attached after the first render, hence the state.
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setTarget(anchor.current?.closest<HTMLElement>('[role="dialog"]') ?? document.body), [anchor]);

  useLayoutEffect(() => {
    if (!target) return;
    const place = () => {
      const el = ref.current;
      const a = anchor.current;
      if (!el || !a) return;
      const r = a.getBoundingClientRect();
      const w = Math.min(660, window.innerWidth - 2 * MARGIN);
      const below = window.innerHeight - r.bottom - GAP - MARGIN;
      const above = r.top - GAP - MARGIN;
      el.style.width = w + 'px';
      const natural = el.scrollHeight + el.offsetHeight - el.clientHeight; // border box, whatever max-height says
      const up = natural > below && above > below;
      const room = Math.max(up ? above : below, 160);
      el.style.maxHeight = room + 'px';
      el.style.left = Math.max(MARGIN, Math.min(r.right - w, window.innerWidth - w - MARGIN)) + 'px';
      el.style.top = (up ? r.top - GAP - Math.min(natural, room) : r.bottom + GAP) + 'px';
    };
    const onScroll = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) place(); // scrolling the popover itself must not reset it
    };
    const outside = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !anchor.current?.contains(t)) leaveRef.current(); // a click on the anchor is the anchor's: it toggles
    };
    place();
    // The tabs are built one render after the first, and a sheet that is still sliding in has a transform that moves `fixed` children.
    const grow = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    if (ref.current) grow?.observe(ref.current);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', onScroll, true);
    target.addEventListener('animationend', place);
    document.addEventListener('mousedown', outside);
    return () => {
      grow?.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', onScroll, true);
      target.removeEventListener('animationend', place);
      document.removeEventListener('mousedown', outside);
    };
  }, [anchor, target]);

  if (!target) return null;
  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={title}
      tabIndex={-1}
      className="cat-pop"
      // A React handler on the popover, never a document listener: a Sheet below listens to Escape on the document and must stay open.
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        close();
      }}
      // Tab (or a click) to another control closes it; a click on the anchor is left to the anchor.
      onBlur={(e) => {
        const to = e.relatedTarget as Node | null;
        if (to && !e.currentTarget.contains(to) && !anchor.current?.contains(to)) leave();
      }}
    >
      {children}
    </div>,
    target,
  );
}

export function CategoryDrawer({ open, onClose, anchor, title = 'Categorie kiezen', ...panel }: CategoryDrawerProps) {
  const desktop = useIsDesktop();
  const back = useRef(false);
  const was = useRef(false);
  const shut = (focus: boolean) => {
    back.current = focus;
    onClose();
  };

  // After the Sheet's own cleanup (it returns focus to whatever had it before, which is not the anchor when it opened with its parent).
  useEffect(() => {
    if (open) {
      was.current = true;
      return;
    }
    if (!was.current) return;
    was.current = false;
    if (back.current) anchor.current?.focus();
    back.current = false;
  }, [open, anchor]);

  if (!open) return null;
  if (!desktop) {
    return (
      <Sheet className="cat-drawer" label={title} onClose={() => shut(true)}>
        <PhoneContent {...panel} title={title} close={() => shut(true)} />
      </Sheet>
    );
  }
  return (
    <Popover anchor={anchor} title={title} close={() => shut(true)} leave={() => shut(false)}>
      <Content {...panel} head={<PopoverHead title={title} close={() => shut(true)} />} close={() => shut(true)} vertical />
    </Popover>
  );
}

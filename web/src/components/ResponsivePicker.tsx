// A picker over the page: a popover under its trigger from 1024 px, the shared Sheet on a phone. It owns the breakpoint, the
// placement, the outside click, Escape and the focus return; the caller owns the state (`open`, `onClose`) and the content,
// head included (a SheetHeader where the picker wants one). Used by the filter dropdowns of Transacties and the pickers of Overzicht.
//
// Contract:
// - Focus goes to the content's `data-autofocus` element (else its first button) on open, and back to `anchor` after Escape,
//   a pick and a close button, not after a click or Tab elsewhere (that goes where the user went).
// - The popover is not modal and has no backdrop; a click on `anchor` is the anchor's own (it toggles).
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { Sheet } from './Sheet';
import { useIsDesktop } from './ui';
import './ResponsivePicker.css';

export interface ResponsivePickerProps {
  open: boolean;
  /** The trigger: the popover hangs under it and focus returns to it. */
  anchor: HTMLElement | null;
  /** The dialog's accessible name. */
  label: string;
  onClose: () => void;
  children: ReactNode;
  /** Classes of the phone sheet and of the desktop popover (its width and padding). */
  sheetClassName?: string;
  popoverClassName?: string;
}

const GAP = 8; // anchor to popover
const MARGIN = 16; // popover to viewport edge

/** `onLeave`: a click or Tab to anything but the anchor, which must not take focus back. */
function Popover({ anchor, label, className, onClose, onLeave, children }: { anchor: HTMLElement | null; label: string; className?: string; onClose: () => void; onLeave: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const leaveRef = useRef(onLeave);
  leaveRef.current = onLeave;

  useLayoutEffect(() => {
    const pop = ref.current;
    if (!pop) return;
    const place = () => {
      if (!anchor) return;
      const r = anchor.getBoundingClientRect();
      pop.style.left = Math.max(MARGIN, Math.min(r.left, window.innerWidth - pop.offsetWidth - MARGIN)) + 'px';
      pop.style.top = r.bottom + GAP + 'px';
      pop.style.maxHeight = window.innerHeight - r.bottom - GAP - MARGIN + 'px';
    };
    place();
    (pop.querySelector<HTMLElement>('[data-autofocus]') || pop.querySelector<HTMLElement>('button'))?.focus();
    const outside = (e: Event) => {
      const t = e.target as Node;
      if (!pop.contains(t) && !anchor?.contains(t)) leaveRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    const onScroll = (e: Event) => {
      if (!pop.contains(e.target as Node)) place(); // scrolling the popover itself must not move it
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [anchor]);

  return (
    <div ref={ref} className={'rp-pop' + (className ? ' ' + className : '')} role="dialog" aria-label={label}>
      {children}
    </div>
  );
}

export function ResponsivePicker({ open, anchor, label, onClose, children, sheetClassName, popoverClassName }: ResponsivePickerProps) {
  const desktop = useIsDesktop();
  const anchorRef = useRef(anchor); // the page drops the anchor together with the picker
  if (anchor) anchorRef.current = anchor;
  const was = useRef(false);
  const left = useRef(false);

  // After the close, and so after the Sheet's own cleanup (it returns focus to whatever had it before, not always the trigger).
  useEffect(() => {
    if (open) {
      was.current = true;
      left.current = false;
    } else if (was.current) {
      was.current = false;
      if (!left.current) anchorRef.current?.focus();
    }
  }, [open]);

  if (!open) return null;
  if (!desktop) {
    return (
      <Sheet onClose={onClose} label={label} className={sheetClassName}>
        {children}
      </Sheet>
    );
  }
  return (
    <Popover
      anchor={anchor}
      label={label}
      className={popoverClassName}
      onClose={onClose}
      onLeave={() => {
        left.current = true;
        onClose();
      }}
    >
      {children}
    </Popover>
  );
}

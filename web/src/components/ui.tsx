// Small shared pieces: scope switch, page title, breakpoint, error and empty states, skeletons.
import { useEffect, useSyncExternalStore, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from 'react';
import { useApp } from '../app/AppContext';
import type { Scope } from '../lib/types';
import { useMutationGuard } from '../lib/useMutationGuard';
import { Icon, type IconName } from './Icon';
import { useSheetClose } from './Sheet';

const SCOPES: { id: Scope; label: string; icon: IconName }[] = [
  { id: 'alles', label: 'Alles', icon: 'grid' },
  { id: 'persoonlijk', label: 'Persoonlijk', icon: 'person' },
  { id: 'gedeeld', label: 'Gedeeld', icon: 'people' },
];

/** Segmented scope switch Alles · Persoonlijk · Gedeeld: a filter on accounts (analysis/concepts/scope.md). */
export function ScopeSwitch({ className, style }: { className?: string; style?: CSSProperties }) {
  const { scope, setScope } = useApp();
  return (
    <div className={'scope' + (className ? ' ' + className : '')} style={style} role="group" aria-label="Welke rekeningen">
      {SCOPES.map((s) => (
        <button key={s.id} type="button" className="scope-btn" data-scope={s.id} aria-pressed={scope === s.id} onClick={() => setScope(s.id)}>
          <Icon name={s.icon} size={16} stroke={2.2} />
          {s.label}
        </button>
      ))}
    </div>
  );
}

/** Pages without navigation (boot, sign-in, links from e-mails): a centred column (analysis/concepts/app-shell.md). */
export function Bare({ children }: { children: ReactNode }) {
  return (
    <div className="app app--bare">
      <main className="main main--bare" id="main">
        <div className="page">{children}</div>
      </main>
    </div>
  );
}

export function useTitle(title: string) {
  useEffect(() => {
    document.title = title + ' · Saldo';
  }, [title]);
}

const DESKTOP = '(min-width: 1024px)';

function subscribe(cb: () => void) {
  if (typeof window === 'undefined' || !window.matchMedia) return () => undefined;
  const mq = window.matchMedia(DESKTOP);
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
}
const snapshot = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(DESKTOP).matches : false);

/** True from 1024 px (sidebar layout). */
export function useIsDesktop(): boolean {
  return useSyncExternalStore(subscribe, snapshot, () => false);
}

/** `style={delay(40)}` for the staggered entry animation (`--d`). */
export const delay = (ms: number) => ({ '--d': ms + 'ms' }) as CSSProperties;

/**
 * The × of a sheet: it plays the sheet's exit like Escape does and `onClose` runs when that ends; outside a Sheet it calls
 * `onClose` at once. It must sit inside the `<Sheet>`, as its own component: a plain button in the component that renders
 * the `<Sheet>` cannot reach the sheet's close. SheetHeader disables it while a request runs.
 */
export function SheetX({ onClose, ...rest }: { onClose: () => void } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'type' | 'children'>) {
  const close = useSheetClose();
  return (
    <button type="button" aria-label="Sluiten" {...rest} onClick={close ?? onClose}>
      <Icon name="close" size={18} stroke={2.4} />
    </button>
  );
}

/** The head of every sheet: optional lead (icon, back button), the title (`id` for the Sheet's `labelledBy`), a description, an `aside` at the end (a total) and the ×, disabled while busy. */
export function SheetHeader({ id, title, description, lead, aside, busy, onClose }: { id?: string; title: string; description?: ReactNode; lead?: ReactNode; aside?: ReactNode; busy?: boolean; onClose?: () => void }) {
  return (
    <div className="sheet-head">
      {lead}
      <div className="sheet-head-text">
        <h2 className="sheet-title" id={id}>{title}</h2>
        {description && <div className="sheet-desc">{description}</div>}
      </div>
      {aside}
      {/* data-key: the pages' focus return can aim at the × */}
      {onClose && <SheetX className="sheet-close" data-key="close" onClose={onClose} disabled={busy} />}
    </div>
  );
}

/** The action row of a sheet: secondary first, primary last; one child takes the full width. */
export function SheetActions({ children }: { children: ReactNode }) {
  return <FormActions>{children}</FormActions>;
}

/** Cancel or back, then the primary action. `one`: always stacked; `mobileStack`: stacked on a phone only. */
export function FormActions({ children, one, mobileStack }: { children: ReactNode; one?: boolean; mobileStack?: boolean }) {
  return <div className={'sheet-actions' + (one ? ' form-actions--one' : '') + (mobileStack ? ' form-actions--stack' : '')}>{children}</div>;
}

/** The one style of a failed save or request. */
export function FormError({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p className="form-error" role="alert" id={id}>
      {children}
    </p>
  );
}

/** Why an action waits while offline; nothing while online. */
export function OfflineHint({ action }: { action: string }) {
  const { online } = useApp();
  if (online) return null;
  return (
    <p className="offline-hint">
      <Icon name="cloudOff" size={14} stroke={2.2} />
      <span>Je bent offline. {action} kan weer zodra je verbinding hebt.</span>
    </p>
  );
}

/**
 * A quiet note beside the content: an icon, a bold title, the text, an `action` at the end (a small button) and, with `onDismiss`, a ×.
 * `warn` and `neg` tint it. Not for Start's urgent financial alerts, which stay `.alert`. Text lines are `<p>`s; a button goes after them.
 */
export function InlineNotice({ tone = 'info', icon, title, children, action, onDismiss }: { tone?: 'info' | 'warn' | 'neg'; icon?: IconName; title?: string; children?: ReactNode; action?: ReactNode; onDismiss?: () => void }) {
  return (
    <div className={'notice notice--' + tone}>
      {icon && (
        <span className="notice-icon" aria-hidden="true">
          <Icon name={icon} size={17} stroke={2.2} />
        </span>
      )}
      <div className="notice-text">
        {title && <strong className="notice-title">{title}</strong>}
        {children && <div className="notice-body">{children}</div>}
      </div>
      {action}
      {onDismiss && (
        <button type="button" className="notice-x" aria-label="Melding sluiten" onClick={onDismiss}>
          <Icon name="close" size={16} stroke={2.4} />
        </button>
      )}
    </div>
  );
}

/** A button for one request: disabled and `aria-busy` while it runs, a short vibration when it succeeded. Its errors are the caller's. */
export function AsyncButton({ onClick, busyText = 'Opslaan…', disabled, children, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> & { onClick: () => Promise<unknown> | void; busyText?: string }) {
  const [busy, run] = useMutationGuard();
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      onClick={() =>
        void run(async () => {
          await onClick();
          navigator.vibrate?.(8);
        })
      }
    >
      {busy ? busyText : children}
    </button>
  );
}

export function ErrorState({ message, onRetry, title = 'Laden lukt niet' }: { message: string; onRetry: () => void; title?: string }) {
  return (
    <section className="state-card anim-in" role="alert">
      <span className="state-icon state-icon--err" aria-hidden="true">
        <Icon name="warning" size={24} stroke={2.2} />
      </span>
      <h2>{title}</h2>
      <p>{message}</p>
      <button type="button" className="btn btn--secondary" onClick={onRetry}>
        <Icon name="sync" size={18} stroke={2.2} />
        Opnieuw proberen
      </button>
    </section>
  );
}

export function Skel({ w, h, round, className }: { w: number | string; h: number; round?: boolean; className?: string }) {
  return <span className={'skel' + (round ? ' skel--round' : '') + (className ? ' ' + className : '')} style={{ width: w, height: h }} />;
}

/** A row-shaped skeleton list inside a card. */
export function SkelList({ rows = 3, label = 'Laden' }: { rows?: number; label?: string }) {
  return (
    <div className="list skel-list" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div className="row" key={i}>
          <Skel w={36} h={36} round />
          <span className="skel-lines">
            <Skel w={['58%', '46%', '64%', '52%'][i % 4]} h={13} />
            <Skel w={['38%', '30%', '42%', '34%'][i % 4]} h={10} />
          </span>
          <Skel w={72} h={13} />
        </div>
      ))}
    </div>
  );
}

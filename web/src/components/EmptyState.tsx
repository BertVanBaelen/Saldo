// The one empty state: the full one for a first-run screen (usually with the StackedCards picture), `compact` for an empty list
// inside a screen. Slots: visual, title, description, steps, actions, note.
// StackedCards adapts Kokonut UI's Stacked Empty State (FB-06 v1.0.0, MIT, 28 Nov 2026), the drawing only: Saldo's account and
// category rows on the back cards and an icon tile in the green of the app instead of the social-post artwork, `tw:` utilities
// on Saldo's tokens, no lucide icon. The cards rest fanned out and hover only spreads them a bit, so nothing hangs on hover.
// Source, licence and changes: docs/third-party-ui.md.
import { useId, type ReactNode } from 'react';
import { cx } from '../ui/cx';
import '../ui/ui.css';
import { Icon, type IconName } from './Icon';
import './EmptyState.css';

const BACK = 'tw:absolute tw:top-4 tw:flex tw:h-[78px] tw:w-[128px] tw:flex-col tw:justify-between tw:rounded-xl tw:border tw:border-line tw:bg-bg tw:p-3 tw:motion-safe:transition-[rotate,translate] tw:motion-safe:duration-300 tw:motion-safe:ease-out';
const LINE = 'tw:h-2 tw:rounded-full tw:bg-track';
const DOT = 'tw:size-4 tw:rounded-full tw:ring-2 tw:ring-surface';

/** Three cards, one on top of two others: an account, a category and a new one with the page's icon on it. */
export function StackedCards({ icon }: { icon: IconName }) {
  return (
    <div aria-hidden="true" className="es-stack tw:relative tw:h-[104px] tw:w-[208px]">
      <div className={cx(BACK, 'tw:left-1 tw:-rotate-6 tw:group-hover/empty:-translate-x-1 tw:group-hover/empty:-rotate-9')}>
        <span className={cx(DOT, 'tw:bg-a-violet')} />
        <span className={cx(LINE, 'tw:w-16')} />
      </div>
      <div className={cx(BACK, 'tw:right-1 tw:rotate-6 tw:group-hover/empty:translate-x-1 tw:group-hover/empty:rotate-9')}>
        <span className="tw:size-4 tw:rounded-md tw:bg-warn-soft" />
        <span className={cx(LINE, 'tw:w-14')} />
      </div>
      <div className="tw:absolute tw:top-0 tw:left-1/2 tw:flex tw:h-[96px] tw:w-[144px] tw:-translate-x-1/2 tw:flex-col tw:justify-between tw:rounded-xl tw:border tw:border-dashed tw:border-line-strong tw:bg-surface tw:p-3 tw:group-hover/empty:-translate-y-0.5 tw:motion-safe:transition-[translate] tw:motion-safe:duration-300 tw:motion-safe:ease-out">
        <div className="tw:flex tw:items-center tw:justify-between">
          <span className="tw:flex tw:size-8 tw:items-center tw:justify-center tw:rounded-lg tw:bg-green tw:text-on-green">
            <Icon name={icon} size={16} stroke={2.5} />
          </span>
          <span className="tw:flex tw:-space-x-1.5">
            <span className={cx(DOT, 'tw:bg-a-green')} />
            <span className={cx(DOT, 'tw:bg-a-violet')} />
            <span className={cx(DOT, 'tw:bg-a-orange')} />
          </span>
        </div>
        <div className="tw:flex tw:flex-col tw:gap-1.5">
          <span className={cx(LINE, 'tw:w-20')} />
          <span className={cx(LINE, 'tw:w-12')} />
        </div>
      </div>
    </div>
  );
}

/** `steps`: a list under the text (left-aligned); `actions`: buttons, primary first; `note`: small print under them. */
export function EmptyState({
  visual,
  title,
  description,
  actions,
  note,
  steps,
  compact,
}: {
  visual?: ReactNode;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  note?: ReactNode;
  steps?: ReactNode;
  compact?: boolean;
}) {
  const id = useId();
  const body = (
    <>
      {visual}
      {compact ? <strong className="es-title">{title}</strong> : <h2 className="es-title" id={id}>{title}</h2>}
      {description && <p className="es-desc">{description}</p>}
      {steps && <div className="es-steps">{steps}</div>}
      {actions && <div className="es-actions">{actions}</div>}
      {note && <p className="es-note">{note}</p>}
    </>
  );
  return compact ? (
    <div className="es es--compact anim-in">{body}</div>
  ) : (
    <section className="es tw:group/empty anim-in" aria-labelledby={id}>
      {body}
    </section>
  );
}

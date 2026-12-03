import { accColour } from '../lib/accounts';
import { Icon, type IconName } from './Icon';

/** An account's mark: a round tile in its colour with its icon or initial. Transaction and category avatars are separate. */
export function AccountMark({ colour, icon, initial, size = 36 }: { colour: string; icon?: IconName; initial?: string; size?: number }) {
  return (
    <span className="acc-mark" style={{ background: accColour(colour), width: size, height: size }} aria-hidden="true">
      {icon ? <Icon name={icon} size={Math.max(11, Math.round(size / 2))} stroke={2.2} /> : initial}
    </span>
  );
}

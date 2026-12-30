// What AI says about one open line of a till receipt (1.4.4): its suggestion with "Gebruik voorstel", that it found none, or that it agrees,
// and the ↻ AI button to ask (again). Pure: the sheet owns the requests.
import { categoryLabel } from '../lib/categories';
import { canAskAgain, isOpen } from '../lib/till';
import type { ReceiptItem, TreeCategory } from '../lib/types';
import { Icon } from './Icon';

export interface ReceiptAIProps {
  item: ReceiptItem;
  /** The live categories: a suggestion for another one is not shown. */
  byId: ReadonlyMap<number, TreeCategory>;
  /** Home AI can be asked now; a stored suggestion shows without it. */
  ready: boolean;
  disabled: boolean;
  /** Another question runs: ↻ AI waits, "Gebruik voorstel" does not. */
  round: boolean;
  /** AI is thinking about this line. */
  asking: boolean;
  onUse: (categoryId: number) => void;
  onAsk: () => void;
}

export function ReceiptAI({ item, byId, ready, disabled, round, asking, onUse, onAsk }: ReceiptAIProps) {
  if (!isOpen(item)) return null;
  const cat = item.aiCategoryId === null ? undefined : byId.get(item.aiCategoryId);
  const same = cat !== undefined && cat.id === item.categoryId;
  const again = ready && canAskAgain(item);
  const text = same ? 'AI stelt hetzelfde voor.' : cat ? 'Voorstel van AI: ' + categoryLabel(cat, byId) : item.aiAsked && item.aiCategoryId === null ? 'AI vond geen voorstel.' : '';
  if (!text && !again) return null;
  const offer = cat !== undefined && !same;
  const textId = 'rcp-ai-' + item.id;
  return (
    <div className={'rcp-ai' + (offer ? ' rcp-ai--offer' : '')}>
      <span className="rcp-ai-text" role="status" id={textId}>
        {text}
      </span>
      {again && (
        <button
          type="button"
          className="rcp-ai-btn"
          data-key={'ask-' + item.id}
          aria-label={asking ? 'AI denkt na…' : 'Vraag AI opnieuw'}
          title="Vraag AI opnieuw"
          aria-disabled={disabled || round || undefined}
          aria-busy={asking || undefined}
          onClick={() => !disabled && !round && onAsk()}
        >
          <span className={asking ? 'spin' : undefined}>
            <Icon name="sync" size={16} stroke={2.2} />
          </span>
          AI
        </button>
      )}
      {offer && (
        <button type="button" className="rcp-ai-btn" data-key={'use-' + item.id} aria-describedby={textId} aria-disabled={disabled || undefined} onClick={() => !disabled && onUse(cat.id)}>
          Gebruik voorstel
        </button>
      )}
    </div>
  );
}

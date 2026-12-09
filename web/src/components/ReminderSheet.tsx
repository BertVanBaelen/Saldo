// "Stuur een bericht" (1.1, CLAIM-5): a prepared message that asks one person to pay back, shared through the user's OWN apps.
// Saldo sends nothing: the sheet only builds the text and links (WhatsApp, SMS, e-mail) that open the user's app, and offers copy and the
// phone's share sheet. The text can be edited first; the links always use the text as it stands. The contact details come from the
// existing people read of the account, are used for the links only, and are never logged or sent anywhere.
import { useId, useRef, useState } from 'react';
import { useApp } from '../app/AppContext';
import { api } from '../lib/api';
import { mailLink, phoneDigits, reminderSubject, reminderText, smsLink, whatsappLink, type ReminderItem } from '../lib/receivableMessage';
import type { ReceivablePersonRef } from '../lib/types';
import { useAsync } from '../lib/useAsync';
import { Icon, type IconName } from './Icon';
import './ReminderSheet.css';
import { Sheet } from './Sheet';
import { SheetActions, SheetHeader } from './ui';

export interface ReminderSheetProps {
  /** The account of the advance(s): the person's contact details are read from it. */
  accountId: number;
  person: ReceivablePersonRef;
  /** What the person still owes: one advance, or all their open shares. */
  items: ReminderItem[];
  /** Changes when the people of the account were edited: the contact details are read again. */
  reloadKey?: number;
  /** "Contactgegevens toevoegen": the page opens the people sheet for the account. Without it the button is left out. */
  onAddContacts?: () => void;
  onClose: () => void;
}

export function ReminderSheet(props: ReminderSheetProps) {
  const titleId = useId() + '-title';
  return (
    <Sheet onClose={props.onClose} labelledBy={titleId} className="rm-sheet">
      <Body {...props} titleId={titleId} />
    </Sheet>
  );
}

const canShare = () => typeof navigator !== 'undefined' && typeof navigator.share === 'function';

function Body({ accountId, person, items, reloadKey = 0, onAddContacts, onClose, titleId }: ReminderSheetProps & { titleId: string }) {
  const { toast } = useApp();
  const [text, setText] = useState(() => reminderText({ name: person.name, items }));
  const area = useRef<HTMLTextAreaElement>(null);
  const textId = useId();
  const hintId = useId();

  // The contact details of the person: `undefined` while they load, `null` when the person is not (or no longer) in the account.
  const contacts = useAsync(async (signal) => (await api.receivablePeople(accountId, signal)).people.find((p) => p.id === person.id) ?? null, [accountId, person.id, reloadKey]);
  const loaded = contacts.data !== undefined;
  const phone = contacts.data?.phone?.trim() ?? '';
  const email = contacts.data?.email?.trim() ?? '';

  const subject = reminderSubject(items);
  const whatsapp = loaded ? whatsappLink(phone, text) : null;
  const sms = loaded ? smsLink(phone, text) : null;
  const mail = loaded ? mailLink(email, subject, text) : null;
  // Why a channel is off (nothing while the details still load).
  const noPhone = loaded && !phoneDigits(phone) ? (phone ? 'Telefoonnummer niet bruikbaar' : 'Geen telefoonnummer') : null;
  const noMail = loaded && !mail ? (email ? 'E-mailadres niet bruikbaar' : 'Geen e-mailadres') : null;

  const copy = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('no clipboard');
      await navigator.clipboard.writeText(text);
      toast('Gekopieerd');
    } catch {
      // No clipboard (an insecure page, an old browser, a refusal): select the text so the user can copy it by hand.
      area.current?.focus();
      area.current?.select();
      toast('Kopiëren lukte niet · de tekst is geselecteerd, kopieer hem zelf');
    }
  };
  const share = async () => {
    try {
      await navigator.share({ title: subject, text });
    } catch (e) {
      // Closing the share sheet is not an error.
      if (!(e instanceof DOMException && e.name === 'AbortError')) toast('Delen lukte niet');
    }
  };

  const channel = (key: string, label: string, icon: IconName, href: string | null, why: string | null) => (
    <div className="rm-cell" key={key}>
      {href ? (
        <a className="btn btn--secondary rm-chan" href={href} {...(href.startsWith('https:') ? { target: '_blank', rel: 'noopener noreferrer' } : {})} data-key={'send-' + key}>
          <Icon name={icon} size={18} stroke={2.2} />
          {label}
        </a>
      ) : (
        <button type="button" className="btn btn--secondary rm-chan" disabled aria-describedby={why ? hintId + key : undefined} data-key={'send-' + key}>
          <Icon name={icon} size={18} stroke={2.2} />
          {label}
        </button>
      )}
      {!href && why && (
        <span className="rm-hint" id={hintId + key}>
          {why}
        </span>
      )}
    </div>
  );

  return (
    <div className="rm-root">
      <SheetHeader id={titleId} title="Stuur een bericht" description={person.name} onClose={onClose} />
      <div className="field">
        <label className="field-label" htmlFor={textId}>
          Bericht
        </label>
        <textarea ref={area} id={textId} className="input rm-text" rows={7} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      <p className="rm-note">Saldo verstuurt niets zelf: je kiest een app en leest het bericht eerst.</p>
      <div className="rm-chans" role="group" aria-label="Kies een app" aria-busy={!loaded && !contacts.error ? true : undefined}>
        {channel('whatsapp', 'WhatsApp', 'message', whatsapp, noPhone)}
        {channel('sms', 'SMS', 'phone', sms, noPhone)}
        {channel('mail', 'E-mail', 'mail', mail, noMail)}
      </div>
      {contacts.error && !loaded && <p className="rm-note">De contactgegevens konden niet geladen worden. Kopiëren en delen werken wel.</p>}
      {onAddContacts && (noPhone || noMail) && (
        <button type="button" className="btn btn--ghost rm-add" aria-haspopup="dialog" onClick={onAddContacts}>
          <Icon name="userPlus" size={18} stroke={2.2} />
          Contactgegevens toevoegen
        </button>
      )}
      <SheetActions>
        <button type="button" className="btn btn--ghost" onClick={() => void copy()}>
          <Icon name="copy" size={18} stroke={2.2} />
          Kopieer
        </button>
        {canShare() && (
          <button type="button" className="btn btn--ghost" onClick={() => void share()}>
            <Icon name="upload" size={18} stroke={2.2} />
            Deel…
          </button>
        )}
      </SheetActions>
    </div>
  );
}

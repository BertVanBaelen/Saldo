import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '../app/AppContext';
import { ScopeSwitch } from './ui';

/** On top of every main tab on a phone: the profile, and all that is no tab (Profiel en beheer). */
export function ProfileLink() {
  const { me } = useApp();
  return (
    <Link className="avatar only-phone" to="/meer" aria-label="Profiel en beheer" style={{ background: 'var(--c2)' }}>
      {me.user.initial}
    </Link>
  );
}

/**
 * The head of Start, Overzicht, Planning and Vermogen: the title, a date or subtitle (desktop), the scope switch unless `scope={false}`,
 * `children` after it (Overzicht's period), the page's tools and, on a phone, the profile link.
 */
export function AppPageHeader({ title, subtitle, actions, scope = true, className, children }: { title: string; subtitle?: ReactNode; actions?: ReactNode; scope?: boolean; className?: string; children?: ReactNode }) {
  return (
    <div className={'page-head' + (className ? ' ' + className : '')}>
      <div className="page-head-title">
        <h1>{title}</h1>
        {subtitle && <span className="page-date only-desktop">{subtitle}</span>}
      </div>
      {scope && <ScopeSwitch />}
      {children}
      {/* Without tools only the phone's profile link is in it: hidden on a desktop, so the grid keeps no empty actions cell. */}
      <div className={'page-head-actions' + (actions ? '' : ' only-phone')}>
        {actions}
        <ProfileLink />
      </div>
    </div>
  );
}

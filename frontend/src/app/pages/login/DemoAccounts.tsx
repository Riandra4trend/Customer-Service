import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '../../../lib/api/client';
import type { DemoAccount, DemoAccountsResponse } from '../../../lib/api/types';
import { commonMessages } from '../../../lib/i18n/common';
import { useT } from '../../../lib/i18n/I18nProvider';
import { useLabels } from '../../../lib/i18n/labels';
import { Avatar, Badge } from '../../../ui';
import styles from './LoginPage.module.css';
import { SAMPLE_PACK_CUSTOMERS, samplePackMessages } from './samplePackAccounts';

export const demoAccountsKey = ['auth', 'demo-accounts'] as const;

/** Customer notes start with "Customer: " / "Customer (English): " (contract/auth.md 5.5). */
function splitNote(note: string | null): { english: boolean; text: string } {
  if (!note) return { english: false, text: '' };
  const english = /^Customer \(English\):\s*/i.test(note) || /^English:\s*/i.test(note);
  const text = note.replace(/^Customer( \(English\))?:\s*/i, '').replace(/^English:\s*/i, '');
  return { english, text };
}

/**
 * The visible content is the accessible name (prefixed with a hidden "Fill in the form with"), so screen-reader
 * users also hear the role, email and scenario note that tell the accounts apart.
 */
function AccountButton({ account, selected, onPick }: { account: DemoAccount; selected: boolean; onPick: (a: DemoAccount) => void }) {
  const t = useT(commonMessages);
  const labels = useLabels();
  const note = splitNote(account.note);
  return (
    <button
      type="button"
      className={[styles.account, selected ? styles.accountSelected : ''].join(' ')}
      onClick={() => onPick(account)}
      aria-pressed={selected}
    >
      <Avatar name={account.name} size="md" />
      <span className={styles.accountText}>
        <span className={styles.accountName}>
          <span className="visually-hidden">{t('demo.fillPrefix')} </span>
          {account.name}
        </span>
        {account.role !== 'CUSTOMER' || note.english ? (
          <span className={styles.accountBadges}>
            {account.role !== 'CUSTOMER' ? <Badge tone="brand">{labels.role(account.role)}</Badge> : null}
            {note.english ? <Badge tone="neutral">{t('lang.en')}</Badge> : null}
          </span>
        ) : null}
        <span className={styles.accountEmail}>{account.email}</span>
        {note.text ? <span className={styles.accountNote}>{note.text}</span> : null}
      </span>
    </button>
  );
}

export interface DemoAccountsProps {
  selectedEmail: string;
  onPick: (email: string, password: string) => void;
}

/**
 * Development aid fed by GET /api/auth/demo-accounts. Renders nothing when the endpoint 404s (production or
 * seeding disabled) or fails. Picking an account fills the form; it never submits.
 */
export function DemoAccounts({ selectedEmail, onPick }: DemoAccountsProps) {
  const t = useT(commonMessages);
  const tp = useT(samplePackMessages);
  const query = useQuery({
    queryKey: demoAccountsKey,
    queryFn: ({ signal }) =>
      apiFetch<DemoAccountsResponse>('/api/auth/demo-accounts', { signal, auth: false, handleUnauthorized: false }),
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  if (!query.data) return null;
  const { password, accounts } = query.data;
  const staff = accounts.filter((a) => a.role !== 'CUSTOMER');
  const customers = accounts.filter((a) => a.role === 'CUSTOMER');
  const listed = new Set(accounts.map((a) => a.email.toLowerCase()));
  const samplePack: DemoAccount[] = SAMPLE_PACK_CUSTOMERS.filter((a) => !listed.has(a.email.toLowerCase())).map((a) => ({
    email: a.email,
    name: a.name,
    role: 'CUSTOMER',
    note: `${a.english ? 'English: ' : ''}${tp(a.noteKey)}`,
  }));
  const pick = (a: DemoAccount) => onPick(a.email, password);

  const group = (title: string, list: readonly DemoAccount[], id: string) =>
    list.length === 0 ? null : (
      <section className={styles.group} aria-labelledby={id}>
        <h3 id={id}>{title}</h3>
        <ul className={styles.accounts}>
          {list.map((a) => (
            <li key={a.email}>
              <AccountButton account={a} selected={selectedEmail.trim().toLowerCase() === a.email} onPick={pick} />
            </li>
          ))}
        </ul>
      </section>
    );

  return (
    <aside className={styles.demo} aria-labelledby="demo-accounts-title">
      <div className={styles.demoHeader}>
        <h2 id="demo-accounts-title">{t('demo.title')}</h2>
        <p className={styles.demoHint}>{t('demo.hint')}</p>
        <p className={styles.demoPassword}>
          <Badge tone="neutral" icon="lock" size="md">
            {t('demo.password', { password })}
          </Badge>
        </p>
      </div>
      {group(t('demo.staff'), staff, 'demo-staff')}
      {group(t('demo.customers'), customers, 'demo-customers')}
      {group(t('demo.samplePack'), samplePack, 'demo-sample-pack')}
    </aside>
  );
}

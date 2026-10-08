import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '../../../lib/api/client';
import type { DemoAccount, DemoAccountsResponse } from '../../../lib/api/types';
import { commonMessages } from '../../../lib/i18n/common';
import { useLang, useT } from '../../../lib/i18n/I18nProvider';
import { useLabels } from '../../../lib/i18n/labels';
import type { Lang } from '../../../lib/i18n/types';
import { Avatar, Badge } from '../../../ui';
import styles from './LoginPage.module.css';

export const demoAccountsKey = ['auth', 'demo-accounts'] as const;

/**
 * Seed notes of customers who write in English start with the language ("English: …", "Bahasa Inggris, …");
 * older backends prefixed customer notes with "Customer: " / "Customer (English): ".
 */
const LANGUAGE_PREFIX = /^(?:english|bahasa inggris)\s*[:,]\s*/i;
const LEGACY_PREFIX = /^customer(\s*\(english\))?:\s*/i;

export interface DemoNote {
  /** The note in the UI language (the other language when that one is missing), without the language prefix. */
  text: string;
  /** The customer writes in English (shown as a badge instead of inside the note). */
  english: boolean;
}

/** The note to show for `account` in `lang`: GET /api/auth/demo-accounts sends `note` (en) and `note_id` (id). */
export function demoNote(account: Pick<DemoAccount, 'note' | 'note_id'>, lang: Lang): DemoNote {
  const en = account.note?.trim() || null;
  const id = account.note_id?.trim() || null;
  const picked = (lang === 'id' ? (id ?? en) : (en ?? id)) ?? '';
  const legacy = LEGACY_PREFIX.exec(picked);
  const english = !!legacy?.[1] || [en, id].some((n) => !!n && LANGUAGE_PREFIX.test(n));
  const text = picked.replace(LEGACY_PREFIX, '').replace(LANGUAGE_PREFIX, '');
  return { text: text.charAt(0).toUpperCase() + text.slice(1), english };
}

/** Staff first, then customers (the endpoint's `group`; older backends only send the role). */
export function groupAccounts(accounts: readonly DemoAccount[]): { staff: DemoAccount[]; customers: DemoAccount[] } {
  const isCustomer = (a: DemoAccount) => (a.group ? a.group === 'customer' : a.role === 'CUSTOMER');
  return { staff: accounts.filter((a) => !isCustomer(a)), customers: accounts.filter(isCustomer) };
}

/**
 * The visible content is the accessible name (prefixed with a hidden "Fill in the form with"), so screen-reader
 * users also hear the role, email and scenario note that tell the accounts apart.
 */
function AccountButton({ account, selected, onPick }: { account: DemoAccount; selected: boolean; onPick: (a: DemoAccount) => void }) {
  const t = useT(commonMessages);
  const { lang } = useLang();
  const labels = useLabels();
  const customer = account.role === 'CUSTOMER';
  const note = demoNote(account, lang);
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
        {!customer || note.english ? (
          <span className={styles.accountBadges}>
            {!customer ? <Badge tone="brand">{labels.role(account.role)}</Badge> : null}
            {note.english ? <Badge tone="neutral">{t('lang.en')}</Badge> : null}
          </span>
        ) : null}
        <span className={styles.accountEmail}>
          {customer && account.customer_id ? (
            <>
              <span className={styles.accountId}>{account.customer_id}</span>
              <span aria-hidden="true"> · </span>
            </>
          ) : null}
          {account.email}
        </span>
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
 * Development aid fed by GET /api/auth/demo-accounts: every staff account and every customer in the database
 * (base demo data and, when loaded, the sample pack) with the seed's note in the UI language. Renders nothing
 * when the endpoint 404s (production or seeding disabled) or fails. Picking an account fills the form; it never
 * submits.
 */
export function DemoAccounts({ selectedEmail, onPick }: DemoAccountsProps) {
  const t = useT(commonMessages);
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
  const { staff, customers } = groupAccounts(accounts);
  const selected = selectedEmail.trim().toLowerCase();
  const pick = (a: DemoAccount) => onPick(a.email, password);

  const group = (title: string, list: readonly DemoAccount[], id: string, listClass: string) =>
    list.length === 0 ? null : (
      <section className={styles.group} aria-labelledby={id}>
        <h3 id={id}>
          {title} <span className={styles.groupCount}>({list.length})</span>
        </h3>
        <ul className={listClass}>
          {list.map((a) => (
            <li key={a.email}>
              <AccountButton account={a} selected={selected === a.email.toLowerCase()} onPick={pick} />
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
      {group(t('demo.staff'), staff, 'demo-staff', styles.accounts)}
      {group(t('demo.customers'), customers, 'demo-customers', styles.customerAccounts)}
    </aside>
  );
}

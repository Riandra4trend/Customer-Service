import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { isApiError } from '../../../lib/api/client';
import { describeError } from '../../../lib/api/errors';
import type { AuthUser } from '../../../lib/api/types';
import { useAuth } from '../../../lib/auth/AuthProvider';
import { canAccessPath, homePathFor, safeNextPath } from '../../../lib/auth/permissions';
import { useDocumentTitle } from '../../../lib/documentTitle';
import type { SignOutReason } from '../../../lib/auth/session';
import { commonMessages, type CommonMessageKey } from '../../../lib/i18n/common';
import { useLang, useT } from '../../../lib/i18n/I18nProvider';
import { Button, Icon, IconButton, TextField } from '../../../ui';
import { SettingsMenu } from '../../shell/SettingsMenu';
import { DemoAccounts } from './DemoAccounts';
import styles from './LoginPage.module.css';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RATE_LIMIT_MS = 60_000;

const REASON_KEY: Record<SignOutReason, CommonMessageKey> = {
  manual: 'auth.reason.manual',
  expired: 'auth.reason.expired',
  unauthorized: 'auth.reason.unauthorized',
  disabled: 'auth.reason.disabled',
  role_changed: 'auth.reason.roleChanged',
  other_tab: 'auth.reason.otherTab',
};

/** Where to go after sign-in: an allowed `?next=` path, else the role's landing page. */
export function postLoginPath(user: AuthUser, next: string | null): string {
  const safe = safeNextPath(next);
  return safe && canAccessPath(user, safe) ? safe : homePathFor(user);
}

type FormError = { kind: 'message'; text: string } | { kind: 'rateLimited' } | null;

export function LoginPage() {
  const t = useT(commonMessages);
  useDocumentTitle(t('auth.signIn'));
  const { lang } = useLang();
  const { user, login, signOutReason, clearSignOutReason } = useAuth();
  const [params] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({});
  const [formError, setFormError] = useState<FormError>(null);
  const [submitting, setSubmitting] = useState(false);
  const [lockedUntil, setLockedUntil] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [reasonDismissed, setReasonDismissed] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);

  // 429 countdown: submit stays disabled for 60 s (the backend sends no Retry-After).
  useEffect(() => {
    if (!lockedUntil) return undefined;
    const id = window.setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= lockedUntil) {
        setLockedUntil(null);
        setFormError(null);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [lockedUntil]);

  if (user) return <Navigate to={postLoginPath(user, params.get('next'))} replace />;

  const secondsLeft = lockedUntil ? Math.max(0, Math.ceil((lockedUntil - now) / 1000)) : 0;
  const locked = secondsLeft > 0;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (locked || submitting) return;
    const nextErrors: { email?: string; password?: string } = {};
    if (!email.trim()) nextErrors.email = t('auth.emailRequired');
    else if (!EMAIL_RE.test(email.trim())) nextErrors.email = t('auth.emailInvalid');
    if (!password) nextErrors.password = t('auth.passwordRequired');
    setErrors(nextErrors);
    setFormError(null);
    if (nextErrors.email) {
      emailRef.current?.focus();
      return;
    }
    if (nextErrors.password) {
      passwordRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setReasonDismissed(true);
    clearSignOutReason();
    try {
      await login(email, password);
      // Navigation happens on the next render (user is set).
    } catch (error) {
      if (isApiError(error) && error.status === 429) {
        const until = Date.now() + RATE_LIMIT_MS;
        setNow(Date.now());
        setLockedUntil(until);
        setFormError({ kind: 'rateLimited' });
      } else if (isApiError(error) && error.status === 401) {
        setFormError({ kind: 'message', text: t('auth.invalidCredentials') });
        setPassword('');
        passwordRef.current?.focus();
      } else if (isApiError(error) && error.code === 'network') {
        setFormError({ kind: 'message', text: t('auth.network') });
      } else if (isApiError(error) && error.status >= 500) {
        setFormError({ kind: 'message', text: t('auth.serverError') });
      } else {
        setFormError({ kind: 'message', text: describeError(error, lang) });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const reason = !reasonDismissed ? signOutReason : null;
  const errorText =
    formError?.kind === 'rateLimited' ? (locked ? t('auth.rateLimited', { seconds: secondsLeft }) : null) : (formError?.text ?? null);

  return (
    <div className={styles.page}>
      <header className={styles.top}>
        <span className={styles.wordmark}>{t('app.name')}</span>
        <SettingsMenu />
      </header>
      <main id="main-content" className={styles.main}>
        <section className={styles.formCard} aria-labelledby="login-title">
          <h1 id="login-title" className={styles.title}>
            {t('auth.title')}
          </h1>
          <p className={styles.subtitle}>{t('auth.subtitle')}</p>
          {reason ? (
            <p className={[styles.notice, reason === 'manual' || reason === 'other_tab' ? styles.noticeNeutral : ''].join(' ')} role="status">
              <Icon name={reason === 'manual' || reason === 'other_tab' ? 'info' : 'clock'} size={18} />
              <span>{t(REASON_KEY[reason])}</span>
            </p>
          ) : null}
          <form className={styles.form} onSubmit={(e) => void onSubmit(e)} noValidate>
            <TextField
              ref={emailRef}
              label={t('auth.email')}
              type="email"
              name="email"
              autoComplete="username"
              inputMode="email"
              maxLength={255}
              required
              value={email}
              error={errors.email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (errors.email) setErrors((prev) => ({ ...prev, email: undefined }));
              }}
            />
            <TextField
              ref={passwordRef}
              label={t('auth.password')}
              type={showPassword ? 'text' : 'password'}
              name="password"
              autoComplete="current-password"
              maxLength={200}
              required
              value={password}
              error={errors.password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (errors.password) setErrors((prev) => ({ ...prev, password: undefined }));
              }}
              endSlot={
                <IconButton
                  label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                  icon={showPassword ? 'eye-off' : 'eye'}
                  pressed={showPassword}
                  onClick={() => setShowPassword((s) => !s)}
                  tooltip={false}
                />
              }
            />
            {errorText ? (
              <div className={styles.alert} role="alert">
                <Icon name="warning" size={18} />
                <span>{errorText}</span>
              </div>
            ) : null}
            <Button ref={submitRef} type="submit" variant="primary" size="lg" fullWidth loading={submitting} disabled={locked}>
              {submitting ? t('auth.signingIn') : t('auth.signIn')}
            </Button>
          </form>
        </section>
        <DemoAccounts
          selectedEmail={email}
          onPick={(pickedEmail, pickedPassword) => {
            setEmail(pickedEmail);
            setPassword(pickedPassword);
            setErrors({});
            if (formError?.kind !== 'rateLimited') setFormError(null);
            submitRef.current?.focus();
          }}
        />
      </main>
    </div>
  );
}

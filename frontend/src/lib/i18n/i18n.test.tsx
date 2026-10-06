import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { commonMessages } from './common';
import { formatMessage } from './format-message';
import { I18nProvider, useLang, useT } from './I18nProvider';
import { defineMessages } from './types';

describe('formatMessage', () => {
  it('interpolates variables and keeps unknown ones visible', () => {
    expect(formatMessage('Halo, {name}', { name: 'Budi' }, 'id')).toBe('Halo, Budi');
    expect(formatMessage('Halo, {name}', {}, 'id')).toBe('Halo, {name}');
  });

  it('groups numbers per locale', () => {
    expect(formatMessage('{n} pesan', { n: 12345 }, 'id')).toBe('12.345 pesan');
    expect(formatMessage('{n} messages', { n: 12345 }, 'en')).toBe('12,345 messages');
  });

  it('supports plural with # and exact matches', () => {
    const tpl = '{count, plural, =0 {no messages} one {# message} other {# messages}}';
    expect(formatMessage(tpl, { count: 0 }, 'en')).toBe('no messages');
    expect(formatMessage(tpl, { count: 1 }, 'en')).toBe('1 message');
    expect(formatMessage(tpl, { count: 5 }, 'en')).toBe('5 messages');
    // Indonesian has only "other"
    expect(formatMessage('{count, plural, other {# pesan}}', { count: 1 }, 'id')).toBe('1 pesan');
  });

  it('supports nested variables inside plural branches and select', () => {
    expect(formatMessage('{count, plural, one {{name} has # case} other {{name} has # cases}}', { count: 2, name: 'Rina' }, 'en')).toBe(
      'Rina has 2 cases',
    );
    expect(formatMessage('{role, select, agent {Agent} other {Someone}}', { role: 'agent' }, 'en')).toBe('Agent');
    expect(formatMessage('{role, select, agent {Agent} other {Someone}}', { role: 'x' }, 'en')).toBe('Someone');
  });
});

describe('defineMessages', () => {
  it('forces identical keys in both languages (compile-time)', () => {
    const ok = defineMessages({ id: { a: 'A' }, en: { a: 'A' } });
    expect(ok.en.a).toBe('A');
    // @ts-expect-error missing key "b" in en
    defineMessages({ id: { a: 'A', b: 'B' }, en: { a: 'A' } });
    // @ts-expect-error extra key "c" in en
    defineMessages({ id: { a: 'A' }, en: { a: 'A', c: 'C' } });
  });

  it('common dictionary has the same keys in both languages and no em dash', () => {
    expect(Object.keys(commonMessages.en).sort()).toEqual(Object.keys(commonMessages.id).sort());
    const emDash = String.fromCharCode(0x2014);
    for (const text of [...Object.values(commonMessages.id), ...Object.values(commonMessages.en)]) {
      expect(text).not.toContain(emDash);
    }
  });
});

function Probe() {
  const t = useT(commonMessages);
  const { setLang } = useLang();
  return (
    <div>
      <p>{t('auth.signIn')}</p>
      <button type="button" onClick={() => setLang('en')}>
        en
      </button>
    </div>
  );
}

describe('I18nProvider', () => {
  it('switches language, sets <html lang> and persists the choice', () => {
    render(
      <I18nProvider initialLang="id">
        <Probe />
      </I18nProvider>,
    );
    expect(screen.getByText('Masuk')).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('id');
    act(() => screen.getByRole('button', { name: 'en' }).click());
    expect(screen.getByText('Sign in')).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('en');
    expect(window.localStorage.getItem('cs.lang')).toBe('en');
  });
});

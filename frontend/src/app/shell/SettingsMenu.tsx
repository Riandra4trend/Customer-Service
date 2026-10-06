import { commonMessages } from '../../lib/i18n/common';
import { useLang, useT } from '../../lib/i18n/I18nProvider';
import { useTheme } from '../../lib/theme';
import { Button, Menu } from '../../ui';

/** Compact language (ID/EN) + theme (light/dark/system) menu used by both shells and the login page. */
export function SettingsMenu({ align = 'end' }: { align?: 'start' | 'end' }) {
  const t = useT(commonMessages);
  const { lang, setLang } = useLang();
  const { preference, setPreference, theme } = useTheme();
  return (
    <Menu
      label={t('settings.menu')}
      align={align}
      trigger={(props) => (
        <Button
          {...props}
          variant="ghost"
          size="sm"
          icon={theme === 'dark' ? 'moon' : 'sun'}
          aria-label={`${t('settings.menu')} (${lang === 'id' ? t('lang.idShort') : t('lang.enShort')})`}
          title={t('settings.menu')}
        >
          <span aria-hidden="true">{lang === 'id' ? t('lang.idShort') : t('lang.enShort')}</span>
        </Button>
      )}
      items={[
        { type: 'group', id: 'lang', label: t('settings.language') },
        // Each language names itself in its own language (and voice: lang attribute, WCAG 3.1.2).
        { type: 'radio', id: 'lang-id', label: <span lang="id">{t('lang.id')}</span>, checked: lang === 'id', onSelect: () => setLang('id') },
        { type: 'radio', id: 'lang-en', label: <span lang="en">{t('lang.en')}</span>, checked: lang === 'en', onSelect: () => setLang('en') },
        { type: 'group', id: 'theme', label: t('settings.theme') },
        // No icons on the radios: the check mark shows the choice and every label lines up.
        { type: 'radio', id: 'theme-light', label: t('theme.light'), checked: preference === 'light', onSelect: () => setPreference('light') },
        { type: 'radio', id: 'theme-dark', label: t('theme.dark'), checked: preference === 'dark', onSelect: () => setPreference('dark') },
        { type: 'radio', id: 'theme-system', label: t('theme.system'), checked: preference === 'system', onSelect: () => setPreference('system') },
      ]}
    />
  );
}

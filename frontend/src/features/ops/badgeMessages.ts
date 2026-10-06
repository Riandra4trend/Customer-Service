import { defineMessages } from '../../lib/i18n';

/** Kept apart from i18n.ts so the eagerly loaded nav badge does not pull the whole Ops dictionary. */
export const opsBadgeMessages = defineMessages({
  id: {
    'badge.slaBreached': '{count, plural, other {# kasus melewati SLA}}',
  },
  en: {
    'badge.slaBreached': '{count, plural, one {# case past its SLA} other {# cases past their SLA}}',
  },
});

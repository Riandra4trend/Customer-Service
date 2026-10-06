import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { NavBadgeHook } from '../../app/shell/navBadges';
import { useAuth } from '../../lib/auth';
import { defineMessages, useT } from '../../lib/i18n';
import { isCmsFrame, useStaffSocket } from '../../lib/ws';
import { ACTIVE_DOCUMENTS, cmsKeys, useDocuments } from './api';

/**
 * Amber count on the CMS navigation item: versions waiting for review, shown only to people who can approve
 * them (SUPERVISOR, ADMIN). The shell imports this module eagerly and calls the hook on every staff page, so
 * it stays light: one shared documents query (the same cache entry the library uses) and the "cms" topic to
 * keep the count live while the user works elsewhere, with a slow poll as a fallback.
 */
const badgeMessages = defineMessages({
  id: { waiting: '{count} versi menunggu tinjauan' },
  en: { waiting: '{count, plural, one {# version} other {# versions}} waiting for review' },
});

const REVIEW_EVENTS = new Set(['version.created', 'version.updated', 'version.published', 'version.deleted', 'document.archived']);

export const useCmsNavBadge: NavBadgeHook | null = function useCmsNavBadge() {
  const { can } = useAuth();
  const t = useT(badgeMessages);
  const qc = useQueryClient();
  const canApprove = can('knowledge:approve');
  const { subscribe } = useStaffSocket(canApprove ? ['cms'] : []);
  const docs = useDocuments(ACTIVE_DOCUMENTS, { enabled: canApprove, refetchInterval: canApprove ? 120_000 : false });

  useEffect(() => {
    if (!canApprove) return undefined;
    return subscribe((frame) => {
      if (isCmsFrame(frame) && REVIEW_EVENTS.has(frame.type)) {
        void qc.invalidateQueries({ queryKey: cmsKeys.documentList(ACTIVE_DOCUMENTS) });
      }
    });
  }, [canApprove, subscribe, qc]);

  if (!canApprove || !docs.data) return null;
  const count = docs.data.documents.reduce((n, d) => n + (d.status === 'ACTIVE' ? d.pending_review : 0), 0);
  return count > 0 ? { count, label: t('waiting', { count }) } : null;
};

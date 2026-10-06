import { Route, Routes } from 'react-router';
import { NotFoundContent } from '../../app';
import { commonMessages, useT } from '../../lib/i18n';
import { EmptyState, PageHeader, Panel } from '../../ui';

function CmsPlaceholder() {
  const t = useT(commonMessages);
  return (
    <>
      <PageHeader title={t('nav.cms')} />
      <Panel>
        <EmptyState icon="document" title={t('page.placeholder.title')} body={t('page.placeholder.body', { area: t('nav.cms') })} />
      </Panel>
    </>
  );
}

/**
 * Everything under /cms/* (inside <StaffShell>, guarded by knowledge:read). Nested routes are relative:
 * <Route index /> is /cms, <Route path="documents/:id" /> is /cms/documents/:id.
 * Replace the placeholder; keep the export name.
 */
export function CmsRoutes() {
  return (
    <Routes>
      <Route index element={<CmsPlaceholder />} />
      <Route path="*" element={<NotFoundContent />} />
    </Routes>
  );
}

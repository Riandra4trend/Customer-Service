import { useLocation, useNavigate, useParams } from 'react-router';
import { KnowledgeDocument, useKnowledgeVersion } from '../../components/knowledge';
import { useAuth } from '../../lib/auth/AuthProvider';
import { useDocumentTitle } from '../../lib/documentTitle';
import { commonMessages } from '../../lib/i18n/common';
import { useT } from '../../lib/i18n/I18nProvider';
import { Button } from '../../ui';
import { CustomerShell } from '../shell/CustomerShell';
import { StaffShell } from '../shell/StaffShell';

function ViewerContent({ padded }: { padded?: boolean }) {
  const t = useT(commonMessages);
  const { versionId } = useParams();
  const { hash } = useLocation();
  const navigate = useNavigate();
  const { homePath } = useAuth();
  const chunkId = hash ? decodeURIComponent(hash.slice(1)) : null;
  // Same query (and cache entry) as the document below: the tab shows the document's title once loaded.
  const doc = useKnowledgeVersion(versionId);
  useDocumentTitle(doc.data?.title);
  const goBack = () => {
    // react-router stores the history index in history.state.idx; 0 means this page was opened directly.
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) void navigate(-1);
    else void navigate(homePath);
  };
  return (
    <div
      style={{
        // One centred reading column for the back link and the document.
        width: '100%',
        maxWidth: 'calc(80ch + 2 * var(--space-4))',
        marginInline: 'auto',
        padding: padded ? 'var(--space-4)' : 0,
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--space-4)',
      }}
    >
      <div>
        <Button variant="ghost" size="sm" icon="chevron-left" onClick={goBack}>
          {t('action.back')}
        </Button>
      </div>
      {versionId ? <KnowledgeDocument versionId={versionId} highlightChunkId={chunkId} headingLevel={1} /> : null}
    </div>
  );
}

/**
 * `/knowledge/:versionId[#chunk_id]`: the public knowledge viewer for citations (any signed-in user).
 * Customers see it in their shell, staff in the staff shell.
 */
export function KnowledgeViewerPage() {
  const { user } = useAuth();
  if (user?.role === 'CUSTOMER') {
    return (
      <CustomerShell layout="scroll">
        <ViewerContent padded />
      </CustomerShell>
    );
  }
  return (
    <StaffShell>
      <ViewerContent />
    </StaffShell>
  );
}

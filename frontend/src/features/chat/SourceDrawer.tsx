import type { Citation } from '../../lib/api/types';
import { KnowledgeDocument } from '../../components/knowledge';
import { knowledgeSourcePath } from '../../components/conversation';
import { useT } from '../../lib/i18n';
import { Drawer, LinkButton } from '../../ui';
import { chatMessages } from './i18n';

/** A cited source opened next to the chat (the conversation stays where it is), with a link to the full page. */
export function SourceDrawer({ citation, onClose }: { citation: Citation | null; onClose: () => void }) {
  const t = useT(chatMessages);
  return (
    <Drawer
      open={!!citation}
      onClose={onClose}
      title={citation?.title ?? t('source.fallbackTitle')}
      width="560px"
      footer={
        citation ? (
          <LinkButton to={knowledgeSourcePath(citation)} variant="secondary" icon="document">
            {t('source.openFull')}
          </LinkButton>
        ) : undefined
      }
    >
      {citation ? <KnowledgeDocument versionId={citation.version_id} highlightChunkId={citation.chunk_id} headingLevel={2} hideTitle /> : null}
    </Drawer>
  );
}

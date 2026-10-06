import { Link } from 'react-router';
import type { Citation } from '../../lib/api/types';
import { useLabels, useT } from '../../lib/i18n';
import { Icon } from '../../ui';
import { knowledgeSourcePath } from '../markdown/SafeMarkdown';
import styles from './Conversation.module.css';
import { conversationMessages } from './i18n';

export interface CitationsProps {
  citations: readonly Citation[];
  /** Open the source in place (e.g. a Drawer with <KnowledgeDocument>); default links to /knowledge/:versionId. */
  onOpen?: (citation: Citation) => void;
  /** Start expanded (default collapsed). */
  defaultOpen?: boolean;
}

/** "Sources (n)" disclosure: title, version, section, page, snippet and a way to open the cited document. */
export function Citations({ citations, onOpen, defaultOpen }: CitationsProps) {
  const t = useT(conversationMessages);
  const labels = useLabels();
  if (citations.length === 0) return null;
  return (
    <details className={styles.citations} open={defaultOpen}>
      <summary>
        <Icon name="document" size={16} />
        {t('citations.title', { count: citations.length })}
        <span className={styles.summaryChevron}>
          <Icon name="chevron-down" size={16} />
        </span>
      </summary>
      <ol className={styles.sourceList}>
        {citations.map((c) => (
          <li key={`${c.ref}-${c.chunk_id}`} className={styles.source}>
            <span className={styles.sourceRef} aria-hidden="true">
              {c.ref}
            </span>
            <div>
              <div className={styles.sourceTitle}>{c.title}</div>
              <div className={styles.sourceMeta}>
                <span>{labels.docType(c.doc_type)}</span>
                <span>{t('citations.version', { version: c.version })}</span>
                {c.section ? <span>{t('citations.section', { section: c.section })}</span> : null}
                {c.page !== null && c.page !== '' ? <span>{t('citations.page', { page: String(c.page) })}</span> : null}
              </div>
              {c.snippet ? <p className={styles.snippet}>{c.snippet}</p> : null}
              {onOpen ? (
                <button type="button" className={styles.sourceLink} onClick={() => onOpen(c)}>
                  {t('citations.viewSource')}
                  <span className="visually-hidden">: {c.title}</span>
                </button>
              ) : (
                <Link to={knowledgeSourcePath(c)} className={styles.sourceLink}>
                  {t('citations.viewSource')}
                  <span className="visually-hidden">: {c.title}</span>
                </Link>
              )}
            </div>
          </li>
        ))}
      </ol>
    </details>
  );
}

import { memo, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import { Link } from 'react-router';
import remarkGfm from 'remark-gfm';
import type { Citation } from '../../lib/api/types';
import { commonMessages } from '../../lib/i18n/common';
import { useT } from '../../lib/i18n/I18nProvider';
import { conversationMessages } from '../conversation/i18n';
import styles from './SafeMarkdown.module.css';

const CITE_PREFIX = '#cite-';

/** Route of the public knowledge viewer for a citation (cited chunk as the hash). */
export function knowledgeSourcePath(citation: Pick<Citation, 'version_id' | 'chunk_id'>): string {
  return `/knowledge/${encodeURIComponent(citation.version_id)}#${encodeURIComponent(citation.chunk_id)}`;
}

/**
 * Turns "[S1]" markers that match a known citation into links the renderer shows as chips.
 * Markers without a matching citation stay plain text (contract/chat.md 4.14).
 */
export function linkCitationMarkers(content: string, citations: readonly Citation[] | undefined): string {
  if (!citations || citations.length === 0) return content;
  const refs = new Set(citations.map((c) => c.ref));
  return content.replace(/\[(S\d+)\](?![(:[])/g, (match, ref: string) => (refs.has(ref) ? `[${ref}](${CITE_PREFIX}${ref})` : match));
}

export interface SafeMarkdownProps {
  children: string;
  /** Citations whose "[Sx]" markers become chips. */
  citations?: readonly Citation[];
  /** Called when a citation chip is activated; without it chips link to the knowledge viewer route. */
  onCitationOpen?: (citation: Citation) => void;
  /** Styling for text on a brand-colored surface (customer bubbles). */
  tone?: 'default' | 'onBrand';
  className?: string;
  /** `lang` of the content when it differs from the UI language (e.g. an English conversation in the ID UI). */
  lang?: string;
}

function ExternalLink({ href, children }: { href?: string; children?: ReactNode }) {
  const t = useT(commonMessages);
  if (!href) return <>{children}</>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
      <span className="visually-hidden"> {t('action.opensInNewTab')}</span>
    </a>
  );
}

function CitationChip({ citation, onOpen }: { citation: Citation; onOpen?: (c: Citation) => void }) {
  const t = useT(conversationMessages);
  const label = t('citations.chip', { ref: citation.ref, title: citation.title });
  if (onOpen) {
    return (
      <button type="button" className={styles.chip} aria-label={label} title={label} onClick={() => onOpen(citation)}>
        {citation.ref}
      </button>
    );
  }
  return (
    <Link to={knowledgeSourcePath(citation)} className={styles.chip} aria-label={label} title={label}>
      {citation.ref}
    </Link>
  );
}

/**
 * Markdown for LLM/knowledge content: react-markdown + GFM, NO raw HTML, images disabled, headings flattened,
 * links open in a new tab with rel="noopener noreferrer", citation markers rendered as chips.
 */
export const SafeMarkdown = memo(function SafeMarkdown({ children, citations, onCitationOpen, tone = 'default', className, lang }: SafeMarkdownProps) {
  const byRef = new Map((citations ?? []).map((c) => [c.ref, c]));
  const heading = ({ children: content }: { children?: ReactNode }) => (
    <p className={styles.heading}>
      <strong>{content}</strong>
    </p>
  );
  const components: Components = {
    a: ({ href, children: content }) => {
      if (href?.startsWith(CITE_PREFIX)) {
        const citation = byRef.get(href.slice(CITE_PREFIX.length));
        if (citation) return <CitationChip citation={citation} onOpen={onCitationOpen} />;
      }
      return <ExternalLink href={href}>{content}</ExternalLink>;
    },
    h1: heading,
    h2: heading,
    h3: heading,
    h4: heading,
    h5: heading,
    h6: heading,
    table: ({ children: content }) => (
      <div className={styles.tableWrap}>
        <table>{content}</table>
      </div>
    ),
  };
  const classes = [styles.markdown, tone === 'onBrand' ? styles.onBrand : '', className ?? ''].filter(Boolean).join(' ');
  return (
    <div className={classes} lang={lang}>
      <Markdown remarkPlugins={[remarkGfm]} components={components} skipHtml disallowedElements={['img']} unwrapDisallowed>
        {linkCitationMarkers(children, citations)}
      </Markdown>
    </div>
  );
});

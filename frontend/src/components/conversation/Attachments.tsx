import { useState } from 'react';
import type { AttachmentRef } from '../../lib/api/types';
import { useAuthedObjectUrl } from '../../lib/api/useAuthedObjectUrl';
import { formatBytes } from '../../lib/format';
import { useLang, useT } from '../../lib/i18n';
import { Dialog, Icon, Skeleton } from '../../ui';
import styles from './Conversation.module.css';
import { conversationMessages } from './i18n';

/** Authenticated attachment URL (chat attachments are customer-only: staff get 403). */
export function attachmentPath(id: string): string {
  return `/api/chat/attachments/${encodeURIComponent(id)}`;
}

function PhotoThumb({ attachment }: { attachment: AttachmentRef }) {
  const t = useT(conversationMessages);
  const [open, setOpen] = useState(false);
  const blob = useAuthedObjectUrl(attachmentPath(attachment.id));
  if (blob.status === 'error') {
    return (
      <span className={styles.thumbPlaceholder} role="img" aria-label={t('attachment.loadError')}>
        <span>
          <Icon name="image" size={20} />
          {t('attachment.loadError')}
        </span>
      </span>
    );
  }
  if (blob.status !== 'ready') {
    return <Skeleton width={112} height={112} radius="md" />;
  }
  return (
    <>
      <button
        type="button"
        className={styles.thumbButton}
        onClick={() => setOpen(true)}
        aria-label={t('attachment.enlarge', { name: attachment.filename })}
      >
        <img src={blob.url} alt={t('attachment.photo', { name: attachment.filename })} />
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title={attachment.filename} size="lg">
        <img className={styles.photoFull} src={blob.url} alt={t('attachment.photo', { name: attachment.filename })} />
      </Dialog>
    </>
  );
}

function FileChip({ attachment }: { attachment: AttachmentRef }) {
  const t = useT(conversationMessages);
  const { lang } = useLang();
  return (
    <span className={styles.fileChip} title={t('attachment.staffOnlyMeta')}>
      <Icon name="image" size={16} />
      <span className={styles.fileName}>{attachment.filename}</span>
      <span>{formatBytes(attachment.size, lang)}</span>
    </span>
  );
}

export interface MessageAttachmentsProps {
  attachments: readonly AttachmentRef[];
  /**
   * Customers can load their photos (fetched as a blob with the bearer token). Staff cannot: no staff route
   * serves attachment bytes, so they see file name + size only.
   */
  canLoad: boolean;
}

export function MessageAttachments({ attachments, canLoad }: MessageAttachmentsProps) {
  if (attachments.length === 0) return null;
  return (
    <div className={styles.attachments}>
      {attachments.map((a) => (canLoad ? <PhotoThumb key={a.id} attachment={a} /> : <FileChip key={a.id} attachment={a} />))}
    </div>
  );
}

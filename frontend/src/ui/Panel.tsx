import { useId, type ElementType, type ReactNode } from 'react';
import styles from './Display.module.css';
import { cx } from './cx';

export interface PanelProps {
  title?: ReactNode;
  description?: ReactNode;
  /** Heading level for the title (keep headings in order on the page). Default 2. */
  headingLevel?: 2 | 3 | 4;
  actions?: ReactNode;
  footer?: ReactNode;
  children?: ReactNode;
  /** No body padding (tables, lists that run edge to edge). */
  flush?: boolean;
  /** Rendered element: section (labelled by the title) by default. */
  as?: ElementType;
  className?: string;
  bodyClassName?: string;
}

/** Bordered surface for grouping content. Also exported as `Card`. */
export function Panel({ title, description, headingLevel = 2, actions, footer, children, flush, as, className, bodyClassName }: PanelProps) {
  const headingId = useId();
  const Tag: ElementType = as ?? (title ? 'section' : 'div');
  const Heading = `h${headingLevel}` as ElementType;
  return (
    <Tag className={cx(styles.panel, className)} aria-labelledby={title ? headingId : undefined}>
      {title || actions ? (
        <div className={styles.panelHeader}>
          <div>
            {title ? (
              <Heading id={headingId} className={styles.panelTitle}>
                {title}
              </Heading>
            ) : null}
            {description ? <p className={styles.panelDescription}>{description}</p> : null}
          </div>
          {actions ? <div className={styles.panelActions}>{actions}</div> : null}
        </div>
      ) : null}
      <div className={cx(flush ? styles.panelBodyFlush : styles.panelBody, bodyClassName)}>{children}</div>
      {footer ? <div className={styles.panelFooter}>{footer}</div> : null}
    </Tag>
  );
}

export const Card = Panel;

import { useState } from 'react';
import { Link } from 'react-router';
import { isApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Button, DataTable, EmptyState, ErrorState, Icon, PageHeader, Select, TextArea, TextField, toast, type Column } from '../../ui';
import { useCategories, useCreateCategory } from './api';
import { FormDialog } from './Dialogs';
import { CATEGORY_SLUG_MAX, slugify } from './forms';
import { fillSlots, Mono, SLOTS, useCmsT } from './parts';
import styles from './CategoriesPage.module.css';
import formStyles from './Forms.module.css';
import { KNOWLEDGE_DOMAINS, type KnowledgeCategory, type KnowledgeDomain } from './types';

const MAX_NAME = 120;
const MAX_DESCRIPTION = 255;

/** New category: name (the slug is derived from it and can never change), domain, optional description. */
function CreateCategoryDialog({ onClose }: { onClose: () => void }) {
  const t = useCmsT();
  const create = useCreateCategory();
  const [name, setName] = useState('');
  const [domain, setDomain] = useState<KnowledgeDomain>('general');
  const [description, setDescription] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const trimmed = name.trim();
  const slug = trimmed ? slugify(trimmed) : '';

  return (
    <FormDialog
      open
      onClose={onClose}
      title={t('createCategory.title')}
      description={t('categories.createOnly')}
      confirmLabel={t('createCategory.submit')}
      onSubmit={() => {
        if (trimmed.length < 2) {
          setNameError(t('createCategory.nameTooShort'));
          return false;
        }
        if (slug.length > CATEGORY_SLUG_MAX) {
          setNameError(t('createCategory.slugTooLong'));
          return false;
        }
        return create
          .mutateAsync({ name: trimmed, domain, description: description.trim() || null })
          .then(() => toast.success(t('createCategory.success', { name: trimmed })))
          .catch((e: unknown) => {
            if (isApiError(e) && e.status === 409) setNameError(t('createCategory.conflict'));
            throw e;
          });
      }}
    >
      <div className={formStyles.section}>
        <TextField
          label={t('createCategory.name')}
          hint={t('createCategory.nameHint')}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setNameError(null);
          }}
          maxLength={MAX_NAME}
          required
          requiredMarker={t('common.required')}
          error={nameError}
          autoComplete="off"
        />
        {slug ? (
          <p className={formStyles.slugPreview} aria-live="polite">
            {fillSlots(t('createCategory.slug', { slug: SLOTS[0] }), [<code key="slug">{slug}</code>])}
          </p>
        ) : null}
      </div>
      <Select
        label={t('createCategory.domain')}
        hint={t('createCategory.domainHint')}
        options={KNOWLEDGE_DOMAINS.map((d) => ({ value: d, label: t(`domain.${d}`) }))}
        value={domain}
        onChange={(e) => setDomain(e.target.value as KnowledgeDomain)}
      />
      <TextArea
        label={t('createCategory.descriptionField')}
        hint={t('createCategory.descriptionHint')}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        maxLength={MAX_DESCRIPTION}
        minRows={2}
      />
    </FormDialog>
  );
}

/** /cms/categories: the topics documents are grouped by, with how many active documents each holds. */
export function CategoriesPage() {
  const t = useCmsT();
  const { can } = useAuth();
  const categories = useCategories();
  const [createOpen, setCreateOpen] = useState(false);
  const canCreate = can('knowledge:edit');
  const rows = categories.data?.categories ?? [];

  const columns: Column<KnowledgeCategory>[] = [
    {
      id: 'name',
      header: t('categories.colName'),
      mobileLabel: '',
      rowHeader: true,
      sortValue: (c) => c.name,
      cell: (c) => (
        <div className={styles.nameCell}>
          <span className={styles.name}>{c.name}</span>
          <span className={styles.description}>{c.description ?? t('categories.noDescription')}</span>
        </div>
      ),
    },
    { id: 'slug', header: t('categories.colSlug'), cell: (c) => <Mono>{c.slug}</Mono> },
    { id: 'domain', header: t('categories.colDomain'), sortValue: (c) => c.domain, cell: (c) => t(`domain.${c.domain}`) },
    {
      id: 'documents',
      header: t('categories.colDocuments'),
      sortValue: (c) => c.document_count,
      cell: (c) =>
        c.document_count > 0 ? (
          <Link to={`/cms?category=${encodeURIComponent(c.slug)}`} className={styles.docsLink}>
            {t('categories.viewDocuments', { count: c.document_count })}
          </Link>
        ) : (
          <span className={styles.muted}>{t('categories.noDocuments')}</span>
        ),
    },
  ];

  return (
    <>
      <PageHeader
        title={t('categories.title')}
        description={t('categories.description')}
        actions={
          canCreate ? (
            <Button variant="primary" icon="note" onClick={() => setCreateOpen(true)}>
              {t('categories.create')}
            </Button>
          ) : null
        }
      />
      {categories.isError ? (
        <ErrorState error={categories.error} title={t('categories.errorTitle')} onRetry={() => void categories.refetch()} retrying={categories.isFetching} />
      ) : (
        <>
          <div className={styles.tableWrap}>
            <DataTable
              columns={columns}
              rows={rows}
              getRowId={(c) => c.id}
              caption={t('categories.caption')}
              loading={categories.isPending}
              loadingRows={5}
              mobileLayout="stack"
              defaultSort={{ columnId: 'name', direction: 'asc' }}
              empty={
                <EmptyState
                  icon="document"
                  title={t('categories.emptyTitle')}
                  body={t('categories.emptyBody')}
                  action={
                    canCreate ? (
                      <Button variant="primary" icon="note" onClick={() => setCreateOpen(true)}>
                        {t('categories.create')}
                      </Button>
                    ) : null
                  }
                />
              }
            />
          </div>
          {rows.length > 0 ? (
            <p className={styles.note}>
              <Icon name="info" size={16} />
              {t('categories.createOnly')}
            </p>
          ) : null}
        </>
      )}
      {createOpen ? <CreateCategoryDialog onClose={() => setCreateOpen(false)} /> : null}
    </>
  );
}

import { useEffect, useState } from 'react';
import { ApiError } from '../../../lib/api/client';
import { useAuth } from '../../../lib/auth/AuthProvider';
import { useDocumentTitle } from '../../../lib/documentTitle';
import { defineMessages, useT } from '../../../lib/i18n';
import { toast } from '../../../lib/toast';
import { useCustomerSocket, useStaffSocket } from '../../../lib/ws/RealtimeProvider';
import { Button, ConfirmDialog, DataTable, Dialog, Drawer, IconButton, Menu, Panel, TextField } from '../../../ui';
import { SettingsMenu } from '../../shell/SettingsMenu';
import styles from './UiHarnessPage.module.css';

/**
 * DEVELOPMENT ONLY (`/__dev/ui`, not in production builds): the shared overlays, table menus and realtime hooks
 * on one page, so the foundation e2e can check what no foundation screen opens (dialog centring, toasts on top
 * of a modal, menus inside scroll containers, the app's own socket against the real backend). Feature agents
 * can use it to look at the primitives too.
 */
const messages = defineMessages({
  id: {
    title: 'Uji komponen bersama',
    openDialog: 'Buka dialog',
    dialogTitle: 'Ubah catatan kasus',
    dialogBody: 'Dialog ini harus berada di tengah layar.',
    note: 'Catatan',
    save: 'Simpan catatan',
    saveFailed: 'Catatan gagal disimpan',
    openConfirm: 'Buka konfirmasi',
    confirmTitle: 'Setujui refund Rp56.000?',
    confirm: 'Setujui refund',
    openDrawer: 'Buka panel samping',
    drawerTitle: 'Detail pesanan',
    table: 'Tabel dengan menu baris',
    name: 'Nama',
    actions: 'Aksi',
    rowMenu: 'Opsi untuk {name}',
    copy: 'Salin ID',
    open: 'Buka detail',
    socket: 'Status socket: {state}',
    frames: 'Frame terakhir: {frames}',
  },
  en: {
    title: 'Shared component check',
    openDialog: 'Open dialog',
    dialogTitle: 'Edit case note',
    dialogBody: 'This dialog must sit in the middle of the screen.',
    note: 'Note',
    save: 'Save note',
    saveFailed: 'The note could not be saved',
    openConfirm: 'Open confirmation',
    confirmTitle: 'Approve the Rp56.000 refund?',
    confirm: 'Approve refund',
    openDrawer: 'Open side panel',
    drawerTitle: 'Order detail',
    table: 'Table with row menus',
    name: 'Name',
    actions: 'Actions',
    rowMenu: 'Options for {name}',
    copy: 'Copy ID',
    open: 'Open detail',
    socket: 'Socket state: {state}',
    frames: 'Last frames: {frames}',
  },
});

const ROWS = Array.from({ length: 6 }, (_, i) => ({ id: `row-${i + 1}`, name: `ORD-5001${i}` }));

function StaffProbe() {
  const t = useT(messages);
  const { state, subscribe } = useStaffSocket(['crm']);
  const [frames, setFrames] = useState<string[]>([]);
  useEffect(() => subscribe((f) => setFrames((prev) => [...prev, 'topic' in f ? `${f.type}:${String(f.topic)}` : f.type].slice(-6))), [subscribe]);
  return (
    <>
      <p data-testid="socket-state">{t('socket', { state })}</p>
      <p data-testid="socket-frames">{t('frames', { frames: frames.join(', ') })}</p>
    </>
  );
}

function CustomerProbe() {
  const t = useT(messages);
  const { state } = useCustomerSocket();
  return <p data-testid="socket-state">{t('socket', { state })}</p>;
}

export function UiHarnessPage() {
  const t = useT(messages);
  const { user, isStaff } = useAuth();
  const [dialog, setDialog] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [drawer, setDrawer] = useState(false);
  useDocumentTitle(t('title'));

  return (
    <main id="main-content" className={styles.page}>
      <header className={styles.header}>
        <h1>{t('title')}</h1>
        <SettingsMenu />
      </header>
      <div className={styles.row}>
        <Button onClick={() => setDialog(true)}>{t('openDialog')}</Button>
        <Button onClick={() => setConfirm(true)}>{t('openConfirm')}</Button>
        <Button onClick={() => setDrawer(true)}>{t('openDrawer')}</Button>
        <IconButton label={t('copy')} icon="copy" onClick={() => undefined} />
      </div>

      <Panel title={t('table')} className={styles.tablePanel}>
        <DataTable
          caption={t('table')}
          rows={ROWS}
          getRowId={(r) => r.id}
          columns={[
            { id: 'name', header: t('name'), cell: (r) => r.name, rowHeader: true },
            {
              id: 'actions',
              header: t('actions'),
              align: 'end',
              cell: (r) => (
                <Menu
                  label={t('rowMenu', { name: r.name })}
                  trigger={(p) => <IconButton {...p} label={t('rowMenu', { name: r.name })} icon="more" size="sm" />}
                  items={[
                    { id: 'copy', label: t('copy'), icon: 'copy', onSelect: () => undefined },
                    { id: 'open', label: t('open'), onSelect: () => undefined },
                  ]}
                />
              ),
            },
          ]}
        />
      </Panel>

      {user ? isStaff ? <StaffProbe /> : <CustomerProbe /> : null}

      <Dialog
        open={dialog}
        onClose={() => setDialog(false)}
        title={t('dialogTitle')}
        description={t('dialogBody')}
        footer={
          <Button variant="primary" onClick={() => toast.error(t('saveFailed'))}>
            {t('save')}
          </Button>
        }
      >
        <TextField label={t('note')} />
      </Dialog>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={() => Promise.reject(new ApiError({ status: 409, code: 'closed', message: 'Refund already approved' }))}
        title={t('confirmTitle')}
        confirmLabel={t('confirm')}
      />
      <Drawer open={drawer} onClose={() => setDrawer(false)} title={t('drawerTitle')}>
        <p>{t('dialogBody')}</p>
      </Drawer>
    </main>
  );
}

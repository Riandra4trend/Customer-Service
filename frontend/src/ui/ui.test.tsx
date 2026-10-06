import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { toast } from '../lib/toast';
import { renderWithProviders } from '../test/render';
import {
  Avatar,
  Badge,
  Button,
  ConfirmDialog,
  CopyButton,
  DataTable,
  Dialog,
  Drawer,
  EmptyState,
  ErrorState,
  IconButton,
  initialsOf,
  Menu,
  Money,
  SegmentedControl,
  Switch,
  Tabs,
  TextArea,
  TextField,
  Toaster,
  Tooltip,
} from '.';
import { computeFloatingPosition } from './floating';
import { ApiError } from '../lib/api/client';

describe('Button', () => {
  it('shows a busy state that blocks clicks but keeps the label', async () => {
    const onClick = vi.fn();
    renderWithProviders(
      <Button loading onClick={onClick}>
        Simpan
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Simpan' });
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toBeDisabled();
    await userEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe('IconButton', () => {
  it('uses the label as the accessible name', async () => {
    const onClick = vi.fn();
    renderWithProviders(<IconButton label="Tutup" icon="close" onClick={onClick} />);
    await userEvent.click(screen.getByRole('button', { name: 'Tutup' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe('TextField / TextArea', () => {
  it('wires label, hint and error through aria attributes', () => {
    renderWithProviders(<TextField label="Email" hint="Email kantor" error="Wajib diisi" />);
    const input = screen.getByLabelText('Email');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Email kantor Wajib diisi');
  });

  it('textarea is labelled and editable', async () => {
    function Controlled() {
      const [v, setV] = useState('');
      return <TextArea label="Catatan" value={v} onChange={(e) => setV(e.target.value)} />;
    }
    renderWithProviders(<Controlled />);
    await userEvent.type(screen.getByLabelText('Catatan'), 'Halo');
    expect(screen.getByLabelText('Catatan')).toHaveValue('Halo');
  });
});

describe('Switch and SegmentedControl', () => {
  it('toggles a switch', async () => {
    function S() {
      const [on, setOn] = useState(false);
      return <Switch checked={on} onChange={setOn} label="Notifikasi" />;
    }
    renderWithProviders(<S />);
    const sw = screen.getByRole('switch', { name: 'Notifikasi' });
    await userEvent.click(sw);
    expect(sw).toHaveAttribute('aria-checked', 'true');
  });

  it('moves the segmented choice with arrow keys (native radios)', async () => {
    function S() {
      const [v, setV] = useState<'id' | 'en'>('id');
      return (
        <SegmentedControl legend="Bahasa" value={v} onChange={setV} options={[{ value: 'id', label: 'ID' }, { value: 'en', label: 'EN' }]} />
      );
    }
    renderWithProviders(<S />);
    await userEvent.click(screen.getByRole('radio', { name: 'ID' }));
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: 'EN' })).toBeChecked();
  });
});

describe('Tabs', () => {
  it('uses roving tabindex and arrow keys', async () => {
    renderWithProviders(
      <Tabs
        label="Detail"
        items={[
          { id: 'a', label: 'Ringkasan', panel: <p>Panel A</p> },
          { id: 'b', label: 'Catatan', panel: <p>Panel B</p> },
        ]}
      />,
    );
    const [first, second] = screen.getAllByRole('tab');
    expect(first).toHaveAttribute('tabindex', '0');
    expect(second).toHaveAttribute('tabindex', '-1');
    await userEvent.click(first);
    await userEvent.keyboard('{ArrowRight}');
    expect(second).toHaveAttribute('aria-selected', 'true');
    expect(second).toHaveFocus();
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Panel B');
  });
});

describe('Dialog', () => {
  it('is labelled, closes on Escape and restores focus', async () => {
    function D() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <Button onClick={() => setOpen(true)}>Buka</Button>
          <Dialog open={open} onClose={() => setOpen(false)} title="Ubah catatan">
            <TextField label="Isi" />
          </Dialog>
        </>
      );
    }
    renderWithProviders(<D />);
    const opener = screen.getByRole('button', { name: 'Buka' });
    await userEvent.click(opener);
    const dialog = screen.getByRole('dialog', { name: 'Ubah catatan' });
    expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus();
    // jsdom has no native cancel on Escape: dispatch it like the browser does.
    act(() => {
      dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    });
    expect(screen.queryByRole('dialog', { name: 'Ubah catatan' })).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it('ConfirmDialog awaits the action and closes', async () => {
    const onConfirm = vi.fn(() => Promise.resolve());
    const onClose = vi.fn();
    renderWithProviders(
      <ConfirmDialog open onClose={onClose} onConfirm={onConfirm} title="Batalkan pesanan?" confirmLabel="Batalkan pesanan" tone="danger" />,
    );
    // Danger dialogs focus Cancel first.
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Batalkan pesanan' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });
});

describe('Dialog layers and errors', () => {
  it('renders toasts inside the open modal (the page behind it is inert) and back in the page after', () => {
    function D({ open }: { open: boolean }) {
      return (
        <>
          <Toaster />
          <Dialog open={open} onClose={() => undefined} title="Setujui refund">
            <p>Isi</p>
          </Dialog>
        </>
      );
    }
    const { rerender } = renderWithProviders(<D open />);
    act(() => {
      toast.error('Gagal menyimpan catatan');
    });
    const dialog = screen.getByRole('dialog', { name: 'Setujui refund' });
    expect(within(dialog).getByText('Gagal menyimpan catatan')).toBeInTheDocument();
    rerender(<D open={false} />);
    const region = screen.getByRole('region', { name: 'Notifications' });
    expect(region.closest('dialog')).toBeNull();
    expect(region).toHaveTextContent('Gagal menyimpan catatan');
  });

  it('ConfirmDialog keeps itself open and shows why a confirm failed', async () => {
    const onConfirm = vi.fn(() => Promise.reject(new ApiError({ status: 409, code: 'closed', message: 'Case is closed' })));
    const onClose = vi.fn();
    renderWithProviders(<ConfirmDialog open onClose={onClose} onConfirm={onConfirm} title="Selesaikan kasus?" confirmLabel="Selesaikan" />);
    await userEvent.click(screen.getByRole('button', { name: 'Selesaikan' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Case is closed');
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('Drawer is labelled by its title, closes on Escape and restores focus', async () => {
    function D() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <Button onClick={() => setOpen(true)}>Detail pesanan</Button>
          <Drawer open={open} onClose={() => setOpen(false)} title="Pesanan ORD-50011">
            <p>Isi</p>
          </Drawer>
        </>
      );
    }
    renderWithProviders(<D />);
    const opener = screen.getByRole('button', { name: 'Detail pesanan' });
    await userEvent.click(opener);
    const drawer = screen.getByRole('dialog', { name: 'Pesanan ORD-50011' });
    expect(within(drawer).getByRole('button', { name: 'Close' })).toHaveFocus();
    act(() => {
      drawer.dispatchEvent(new Event('cancel', { cancelable: true }));
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });
});

describe('floating placement', () => {
  const viewport = { width: 400, height: 300 };
  it('flips to the other side when the preferred one has no room and clamps inside the viewport', () => {
    const nearTop = { top: 4, left: 380, width: 16, height: 16 };
    const pos = computeFloatingPosition(nearTop, { width: 100, height: 24 }, viewport, { side: 'top' });
    expect(pos.side).toBe('bottom');
    expect(pos.top).toBe(4 + 16 + 6);
    expect(pos.left).toBe(400 - 100 - 8);
    const menu = computeFloatingPosition({ top: 280, left: 10, width: 40, height: 16 }, { width: 200, height: 120 }, viewport, {
      side: 'bottom',
      align: 'start',
      offset: 4,
    });
    expect(menu.side).toBe('top');
    expect(menu.left).toBe(10);
  });

  it('Tooltip block stretches its trigger and shows the bubble on hover', async () => {
    renderWithProviders(
      <Tooltip content="Basis pengetahuan" placement="right" mode="label" block>
        <a href="/cms" aria-label="Basis pengetahuan">
          x
        </a>
      </Tooltip>,
    );
    const link = screen.getByRole('link', { name: 'Basis pengetahuan' });
    expect(link.parentElement).toHaveClass('block');
    await userEvent.hover(link);
    expect(document.querySelector('.tooltip')).toHaveTextContent('Basis pengetahuan');
  });
});

describe('Menu', () => {
  it('opens from the keyboard, moves with arrows, selects and restores focus', async () => {
    const onA = vi.fn();
    const onB = vi.fn();
    renderWithProviders(
      <Menu
        label="Opsi"
        trigger={(p) => <IconButton {...p} label="Opsi lainnya" icon="more" />}
        items={[
          { id: 'a', label: 'Salin ID', onSelect: onA },
          { id: 'b', label: 'Tandai selesai', onSelect: onB },
        ]}
      />,
    );
    const trigger = screen.getByRole('button', { name: 'Opsi lainnya' });
    trigger.focus();
    await userEvent.keyboard('{Enter}');
    const menu = screen.getByRole('menu', { name: 'Opsi' });
    expect(within(menu).getByRole('menuitem', { name: 'Salin ID' })).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    expect(within(menu).getByRole('menuitem', { name: 'Tandai selesai' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(onB).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    await userEvent.click(trigger);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(onA).not.toHaveBeenCalled();
  });
});

describe('Toaster', () => {
  it('announces toasts politely and dismisses them', async () => {
    renderWithProviders(<Toaster />);
    act(() => {
      toast.success('Catatan tersimpan');
    });
    const region = screen.getByRole('status');
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).toHaveTextContent('Catatan tersimpan');
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(region).not.toHaveTextContent('Catatan tersimpan');
  });
});

describe('DataTable', () => {
  const rows = [
    { id: '1', name: 'Budi', total: 38000 },
    { id: '2', name: 'Andi', total: 125000 },
  ];
  it('sorts on header click and reports aria-sort', async () => {
    renderWithProviders(
      <DataTable
        caption="Pesanan"
        rows={rows}
        getRowId={(r) => r.id}
        columns={[
          { id: 'name', header: 'Nama', cell: (r) => r.name, sortValue: (r) => r.name, rowHeader: true },
          { id: 'total', header: 'Total', cell: (r) => <Money amount={r.total} />, sortValue: (r) => r.total, align: 'end' },
        ]}
      />,
    );
    expect(screen.getByRole('table', { name: 'Pesanan' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Nama/ }));
    expect(screen.getByRole('columnheader', { name: /Nama/ })).toHaveAttribute('aria-sort', 'ascending');
    const firstRowHeader = screen.getAllByRole('rowheader')[0];
    expect(firstRowHeader).toHaveTextContent('Andi');
    expect(screen.getByText('Rp125.000')).toBeInTheDocument();
  });

  it('opens rows by click and keyboard (arrows + Enter) and renders expanded rows', async () => {
    const onRowActivate = vi.fn();
    const expanded = new Set(['2']);
    renderWithProviders(
      <DataTable
        caption="Antrean"
        rows={rows}
        getRowId={(r) => r.id}
        onRowActivate={onRowActivate}
        getRowProps={(r) => ({ 'data-testid': `row-${r.id}` })}
        isRowExpanded={(r) => expanded.has(r.id)}
        renderExpanded={(r) => <pre>detail-{r.id}</pre>}
        columns={[
          { id: 'name', header: 'Nama', cell: (r) => r.name, rowHeader: true },
          { id: 'act', header: 'Aksi', cell: (r) => <Button size="sm">Salin {r.name}</Button> },
        ]}
      />,
    );
    const first = screen.getByTestId('row-1');
    const second = screen.getByTestId('row-2');
    expect(first).toHaveAttribute('tabindex', '0');
    expect(second).toHaveAttribute('tabindex', '-1');
    expect(screen.getByText('detail-2')).toBeInTheDocument();

    await userEvent.click(screen.getByText('Budi'));
    expect(onRowActivate).toHaveBeenLastCalledWith(rows[0]);
    await userEvent.click(screen.getByRole('button', { name: 'Salin Andi' }));
    expect(onRowActivate).toHaveBeenCalledTimes(1); // buttons inside the row keep their own click

    first.focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(second).toHaveFocus();
    expect(second).toHaveAttribute('tabindex', '0');
    await userEvent.keyboard('{Enter}');
    expect(onRowActivate).toHaveBeenLastCalledWith(rows[1]);
    await userEvent.keyboard('{Home}');
    expect(first).toHaveFocus();
  });

  it('renders the empty state', () => {
    renderWithProviders(
      <DataTable caption="Kosong" rows={[]} getRowId={() => 'x'} columns={[{ id: 'a', header: 'A', cell: () => null }]} empty={<EmptyState title="Belum ada data" />} />,
    );
    expect(screen.getByRole('heading', { name: 'Belum ada data' })).toBeInTheDocument();
  });
});

describe('ErrorState', () => {
  it('explains the error and retries', async () => {
    const onRetry = vi.fn();
    renderWithProviders(<ErrorState error={new ApiError({ status: 0, code: 'network', message: 'x' })} onRetry={onRetry} />, { lang: 'id' });
    expect(screen.getByRole('alert')).toHaveTextContent('Server tidak dapat dihubungi');
    await userEvent.click(screen.getByRole('button', { name: 'Coba lagi' }));
    expect(onRetry).toHaveBeenCalled();
  });
});

describe('Avatar, Badge, CopyButton', () => {
  it('derives initials', () => {
    expect(initialsOf('Budi Santoso')).toBe('BS');
    expect(initialsOf('maya')).toBe('M');
    expect(initialsOf('Rina Dewi Wulandari')).toBe('RW');
    renderWithProviders(<Avatar name="Budi Santoso" label="Budi Santoso" />);
    expect(screen.getByRole('img', { name: 'Budi Santoso' })).toHaveTextContent('BS');
  });

  it('badges always carry text', () => {
    renderWithProviders(<Badge tone="attention">Menunggu agen</Badge>);
    expect(screen.getByText('Menunggu agen')).toBeInTheDocument();
  });

  it('copies a value and announces it', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderWithProviders(<CopyButton value="ORD-10001" />);
    await userEvent.click(screen.getByRole('button', { name: 'Copy ORD-10001' }));
    expect(writeText).toHaveBeenCalledWith('ORD-10001');
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });
});

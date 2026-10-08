import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage, Citation, SuggestedAction } from '../../lib/api/types';
import { renderWithProviders } from '../../test/render';
import { createRef, useState, type ReactNode } from 'react';
import {
  ConnectionBanner,
  HandoffBanner,
  hiddenMessageIds,
  MessageBubble,
  MessageCards,
  SuggestedActions,
  Transcript,
  linkCitationMarkers,
  shouldHideMessage,
  type TranscriptHandle,
} from '.';

function msg(overrides: Partial<ChatMessage>): ChatMessage {
  return {
    id: 'msg_1',
    conversation_id: 'cnv_1',
    seq: 1,
    role: 'customer',
    author_name: 'Budi Santoso',
    content: 'Halo',
    state: 'COMPLETED',
    client_message_id: 'c1',
    reply_to_id: null,
    citations: [],
    cards: [],
    suggested_actions: [],
    attachments: [],
    feedback: null,
    created_at: '2026-09-27T07:30:00+00:00',
    completed_at: null,
    ...overrides,
  };
}

/** Renders `render(props)` and returns a setter that re-renders the SAME tree with new props (no remount). */
function renderLive<P>(initial: P, view: (props: P) => ReactNode, options?: Parameters<typeof renderWithProviders>[1]) {
  let set: (next: P) => void = () => undefined;
  function Live() {
    const [props, setProps] = useState(initial);
    set = setProps;
    return <>{view(props)}</>;
  }
  const result = renderWithProviders(<Live />, options);
  return { ...result, update: (next: P) => act(() => set(next)) };
}

const citation: Citation = {
  ref: 'S1',
  document_id: 'doc_1',
  version_id: 'ver_1',
  chunk_id: 'chk_1',
  title: 'Kebijakan Refund',
  version: '3.1',
  doc_type: 'POLICY',
  section: 'Pengembalian dana',
  page: 2,
  source_url: null,
  effective_from: null,
  snippet: 'Refund diproses maksimal 3 hari kerja.',
  score: 0.8,
};

describe('MessageBubble', () => {
  it('renders a customer message with its delivery state', () => {
    renderWithProviders(<MessageBubble message={msg({ state: 'DELIVERED' })} viewer="customer" />, { lang: 'id' });
    expect(screen.getByText('Halo')).toBeInTheDocument();
    expect(screen.getByText('Diteruskan ke tim CS')).toBeInTheDocument();
    expect(screen.getByText('14.30')).toBeInTheDocument();
  });

  it('offers "Send again" for a failed customer message', async () => {
    const onRetry = vi.fn();
    renderWithProviders(<MessageBubble message={msg({ state: 'FAILED' })} viewer="customer" onRetry={onRetry} />, { lang: 'en' });
    expect(screen.getByText('Not sent')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Send again' }));
    expect(onRetry).toHaveBeenCalled();
  });

  it('shows the outbox "sending" state', () => {
    renderWithProviders(<MessageBubble message={{ ...msg({ state: 'RECEIVED' }), localStatus: 'sending' }} viewer="customer" />, { lang: 'en' });
    expect(screen.getByText('Sending...')).toBeInTheDocument();
  });

  it('renders AI markdown safely with citation chips and a sources list', () => {
    renderWithProviders(
      <MessageBubble
        message={msg({
          role: 'ai',
          author_name: 'AI Assistant',
          content: '**Refund** diproses 3 hari [S1]. Lihat [S9].\n\n<script>alert(1)</script>',
          citations: [citation],
        })}
        viewer="customer"
      />,
      { lang: 'id' },
    );
    expect(screen.getByText('Asisten AI')).toBeInTheDocument();
    expect(screen.getByText('Refund').tagName).toBe('STRONG');
    const chip = screen.getByRole('link', { name: 'Sumber S1: Kebijakan Refund' });
    expect(chip).toHaveAttribute('href', '/knowledge/ver_1#chk_1');
    expect(screen.getByText(/Lihat \[S9\]/)).toBeInTheDocument(); // unknown marker stays text
    expect(document.querySelector('script')).toBeNull();
    expect(screen.getByText('Sumber (1)')).toBeInTheDocument();
  });

  it('calls onCitationOpen instead of linking when provided', async () => {
    const onOpen = vi.fn();
    renderWithProviders(
      <MessageBubble message={msg({ role: 'ai', content: 'Lihat [S1]', citations: [citation] })} viewer="customer" onCitationOpen={onOpen} />,
      { lang: 'en' },
    );
    await userEvent.click(screen.getByRole('button', { name: 'Source S1: Kebijakan Refund' }));
    expect(onOpen).toHaveBeenCalledWith(citation);
  });

  it('streams text with a caret, and shows typing before the first delta', () => {
    const generating = msg({ id: 'msg_ai', role: 'ai', content: '', state: 'GENERATING' });
    const { unmount } = renderWithProviders(<MessageBubble message={generating} viewer="customer" progressLabel="Mengecek status pesanan" />, {
      lang: 'id',
    });
    expect(screen.getByText('Mengecek status pesanan')).toBeInTheDocument();
    unmount();
    renderWithProviders(<MessageBubble message={generating} viewer="customer" streamingText="Pesanan **Anda** sedang" />, { lang: 'id' });
    // Rendered as markdown while streaming, exactly like the finished reply (no reflow on completion).
    expect(screen.getByText('Anda').tagName).toBe('STRONG');
    expect(screen.getByText('Anda').closest('p')).toHaveTextContent('Pesanan Anda sedang');
  });

  it('closes half-written markdown and hides citation markers while streaming', () => {
    const generating = msg({ id: 'msg_ai', role: 'ai', content: '', state: 'GENERATING' });
    renderWithProviders(<MessageBubble message={generating} viewer="customer" streamingText={'Refund diproses 1-3 hari kerja [S1]. Dana **akan*'} />, {
      lang: 'id',
    });
    expect(screen.getByText('akan').tagName).toBe('STRONG');
    expect(screen.getByText('akan').closest('p')).toHaveTextContent('Refund diproses 1-3 hari kerja. Dana akan');
    expect(screen.queryByText(/\[S1\]/)).not.toBeInTheDocument();
  });

  it('renders agent messages with the name and a CS badge, system messages as notes', () => {
    renderWithProviders(
      <>
        <MessageBubble message={msg({ id: 'a', role: 'agent', author_name: 'Dimas', content: 'Saya bantu cek ya' })} viewer="customer" />
        <MessageBubble message={msg({ id: 's', role: 'system', author_name: 'System', content: 'Dimas bergabung' })} viewer="customer" />
      </>,
      { lang: 'id' },
    );
    expect(screen.getByText('Dimas')).toBeInTheDocument();
    expect(screen.getByText('Tim CS')).toBeInTheDocument();
    expect(screen.getByText('Dimas bergabung')).toBeInTheDocument();
  });

  it('shows attachment metadata (not the photo) to staff', () => {
    renderWithProviders(
      <MessageBubble
        message={msg({ content: '[photo]', attachments: [{ id: 'att_1', filename: 'rusak.jpg', mime_type: 'image/jpeg', size: 2048 }] })}
        viewer="staff"
      />,
      { lang: 'en' },
    );
    expect(screen.getByText('rusak.jpg')).toBeInTheDocument();
    expect(screen.queryByText('[photo]')).not.toBeInTheDocument();
  });
});

describe('hide rules and citation markers', () => {
  it('hides orphaned AI placeholders', () => {
    expect(shouldHideMessage(msg({ role: 'ai', content: '', state: 'COMPLETED' }))).toBe(true);
    expect(shouldHideMessage(msg({ role: 'ai', content: '…', state: 'FAILED' }))).toBe(true);
    expect(shouldHideMessage(msg({ role: 'ai', content: '', state: 'GENERATING' }))).toBe(false);
    expect(shouldHideMessage(msg({ role: 'customer', content: '' }))).toBe(false);
  });
  it('only links markers with a matching citation', () => {
    expect(linkCitationMarkers('A [S1] B [S2]', [citation])).toBe('A [S1](#cite-S1) B [S2]');
  });
});

describe('MessageCards', () => {
  it('renders order (market and food), refund and voucher cards and skips queue and unknown kinds', () => {
    renderWithProviders(
      <MessageCards
        cards={[
          {
            kind: 'order',
            order_id: 'ORD-10001',
            vertical: 'MARKET',
            merchant: 'Lumo Gadget Official',
            merchant_badge: 'OFFICIAL',
            status: 'SHIPPED',
            status_label: 'Sedang dikirim',
            total: 425000,
            items: [{ item_id: 'itm_1', name: 'Mouse Wireless Lumo M2', variant: 'Hitam', quantity: 2, price: 119000 }],
            subtotal: 238000,
            delivery_fee: 24000,
            service_fee: 1000,
            discount: 0,
            shipping_discount: 20000,
            eta_at: '2026-09-28T08:00:00+00:00',
            eta_minutes: null,
            delivered_at: null,
            courier: { name: 'Kilat Kirim', service: 'Reguler', tracking_number: 'KLT2610064471' },
            driver: null,
            timeline: [{ at: '2026-09-27T07:00:00+00:00', event: 'IN_TRANSIT', description: 'Paket tiba di hub Kilat Kirim Bandung' }],
          },
          {
            kind: 'order',
            order_id: 'ORD-11001',
            vertical: 'FOOD',
            merchant: 'Ayam Geprek Juara',
            merchant_badge: null,
            status: 'SHIPPED',
            status_label: 'Pesanan sedang diantar',
            total: 52000,
            items: [{ item_id: 'itm_2', name: 'Ayam Geprek', variant: 'Level 3', quantity: 2, price: 21000 }],
            subtotal: 42000,
            delivery_fee: 8000,
            service_fee: 2000,
            discount: 0,
            shipping_discount: 0,
            eta_at: '2026-09-27T08:00:00+00:00',
            eta_minutes: 12,
            delivered_at: null,
            courier: null,
            driver: { name: 'Joko', vehicle: 'Honda Beat', plate: 'B 4821 KJT' },
            timeline: [{ at: '2026-09-27T07:30:00+00:00', event: 'PICKED_UP', description: 'Driver mengambil pesanan' }],
          },
          {
            kind: 'refund',
            refund_id: 'rfd_1',
            order_id: 'ORD-10001',
            amount: 119000,
            status: 'PENDING_APPROVAL',
            status_label: 'menunggu persetujuan',
            method: 'WALLET_CREDIT',
            reason_code: 'DAMAGED_ITEM',
            items: [{ name: 'Mouse Wireless Lumo M2', quantity: 1, amount: 119000 }],
          },
          {
            kind: 'voucher',
            code: 'HEMAT10',
            title: 'Diskon 10%',
            valid: false,
            failed_condition: 'MIN_SPEND',
            conditions: [
              { condition: 'ACTIVE', passed: true, detail: 'Voucher aktif' },
              { condition: 'MIN_SPEND', passed: false, detail: 'Minimal Rp50.000' },
              { condition: 'PAYMENT_METHOD', passed: null, detail: 'Belum ada data keranjang' },
            ],
          },
          {
            kind: 'queue',
            queue_position: 2,
            eta_minutes: 8,
            cs_hours_open: true,
            cs_opens_at: null,
            cs_hours: '06.00-24.00 WIB',
            case_reference: 'CS-ABC123',
          },
          { kind: 'mystery' } as never,
        ]}
      />,
      { lang: 'id' },
    );
    const order = screen.getByRole('article', { name: 'Pesanan ORD-10001' });
    expect(within(order).getByText('Sedang dikirim')).toBeInTheDocument();
    expect(within(order).getByText('Official Store')).toBeInTheDocument();
    expect(within(order).getByText('Hitam')).toBeInTheDocument();
    expect(within(order).getByText('Rp425.000')).toBeInTheDocument();
    expect(within(order).getByText('Ongkos kirim')).toBeInTheDocument();
    expect(within(order).getByText('-Rp20.000')).toBeInTheDocument();
    expect(within(order).getByText('Biaya layanan')).toBeInTheDocument();
    expect(within(order).queryByText('Diskon voucher')).not.toBeInTheDocument();
    expect(within(order).getByText('Kilat Kirim (Reguler)')).toBeInTheDocument();
    expect(within(order).getByText('KLT2610064471')).toBeInTheDocument();
    expect(within(order).getByText('28 Sep 2026')).toBeInTheDocument();
    expect(within(order).getByText('Dalam perjalanan')).toBeInTheDocument();
    const food = screen.getByRole('article', { name: 'Pesanan ORD-11001' });
    expect(within(food).getByText('Pesanan sedang diantar')).toBeInTheDocument();
    expect(within(food).getByText('Biaya pengantaran')).toBeInTheDocument();
    expect(within(food).getByText('Joko, Honda Beat, B 4821 KJT')).toBeInTheDocument();
    expect(within(food).getByText('15.00 WIB (sekitar 12 menit lagi)')).toBeInTheDocument();
    expect(within(food).getByText('Driver mengambil pesanan', { selector: 'strong' })).toBeInTheDocument();
    const refund = screen.getByRole('article', { name: 'Refund' });
    expect(within(refund).getByText('Menunggu persetujuan')).toBeInTheDocument();
    expect(within(refund).getByText('Saldo akun')).toBeInTheDocument();
    expect(within(refund).getByText('Barang rusak')).toBeInTheDocument();
    expect(within(refund).getByText('Jumlah: 1')).toBeInTheDocument();
    const voucher = screen.getByRole('article', { name: 'Voucher HEMAT10' });
    expect(within(voucher).getByText('Tidak bisa dipakai')).toBeInTheDocument();
    expect(within(voucher).getByText('Tidak terpenuhi')).toBeInTheDocument();
    expect(within(voucher).getByText('Belum bisa dicek')).toBeInTheDocument();
    expect(screen.getAllByRole('article')).toHaveLength(4);
  });

  it('words a food refund reason per service (from the card, or the order card next to it); a due ETA shows no minutes', () => {
    const refund = (patch: Record<string, unknown>) => ({
      kind: 'refund' as const,
      refund_id: null,
      order_id: 'ORD-6000001',
      amount: 6000,
      status: 'COMPLETED',
      status_label: 'dana sudah dikembalikan',
      method: 'ORIGINAL_PAYMENT' as const,
      reason_code: 'MISSING_ITEM',
      items: [],
      ...patch,
    });
    const { unmount } = renderWithProviders(<MessageCards cards={[refund({ refund_id: 'rfd_a', vertical: 'FOOD' })]} />, { lang: 'id' });
    expect(screen.getByText('Menu kurang')).toBeInTheDocument();
    unmount();
    renderWithProviders(
      <MessageCards
        cards={[
          refund({ refund_id: 'rfd_b' }),
          {
            kind: 'order',
            order_id: 'ORD-6000001',
            vertical: 'FOOD',
            merchant: 'Ayam Geprek Juara',
            merchant_badge: null,
            status: 'SHIPPED',
            status_label: 'Pesanan sedang diantar',
            total: 42000,
            items: [],
            subtotal: 32000,
            delivery_fee: 8000,
            service_fee: 2000,
            discount: 0,
            shipping_discount: 0,
            eta_at: '2026-09-27T08:00:00+00:00',
            eta_minutes: 0,
            delivered_at: null,
            courier: null,
            driver: null,
            timeline: [],
          },
        ]}
      />,
      { lang: 'id' },
    );
    expect(within(screen.getByRole('article', { name: 'Refund' })).getByText('Menu kurang')).toBeInTheDocument();
    // an ETA that is due (or already passed) shows the time only, never 'sekitar 0 menit lagi'
    expect(within(screen.getByRole('article', { name: 'Pesanan ORD-6000001' })).getByText('15.00 WIB')).toBeInTheDocument();
  });
});

describe('SuggestedActions', () => {
  const actions: SuggestedAction[] = [
    { label: 'Ya, batalkan', action: { type: 'confirm', action_id: 'pa_1', intent: 'CANCEL_ORDER' } },
    { label: 'Hubungi Customer Service', action: { type: 'handoff' } },
  ];
  it('sends the action once and disables the set', async () => {
    const onAction = vi.fn();
    renderWithProviders(<SuggestedActions actions={actions} onAction={onAction} />);
    await userEvent.click(screen.getByRole('button', { name: 'Ya, batalkan' }));
    await userEvent.click(screen.getByRole('button', { name: 'Hubungi Customer Service' }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledWith(actions[0], { viaKeyboard: false });
    expect(screen.getByRole('button', { name: 'Hubungi Customer Service' })).toBeDisabled();
  });
  it('tells whether a chip was activated from the keyboard', () => {
    const onAction = vi.fn();
    renderWithProviders(<SuggestedActions actions={actions} onAction={onAction} />);
    // Enter or Space on a button fires a click with detail 0.
    fireEvent.click(screen.getByRole('button', { name: 'Hubungi Customer Service' }), { detail: 0 });
    expect(onAction).toHaveBeenCalledWith(actions[1], { viaKeyboard: true });
  });
  it('enables the chips again when the send fails or the resetKey changes', async () => {
    let fail: (e: Error) => void = () => undefined;
    const onAction = vi.fn(() => new Promise<void>((_, reject) => (fail = reject)));
    const { update } = renderLive({ resetKey: 1, pendingIndex: undefined as number | null | undefined }, (p) => (
      <SuggestedActions actions={actions} onAction={onAction} resetKey={p.resetKey} pendingIndex={p.pendingIndex} />
    ));
    await userEvent.click(screen.getByRole('button', { name: 'Ya, batalkan' }));
    expect(screen.getByRole('button', { name: 'Ya, batalkan' })).toBeDisabled();
    await act(async () => {
      fail(new Error('offline'));
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: 'Ya, batalkan' })).toBeEnabled();

    onAction.mockImplementation(() => new Promise<void>(() => undefined));
    await userEvent.click(screen.getByRole('button', { name: 'Hubungi Customer Service' }));
    expect(screen.getByRole('button', { name: 'Ya, batalkan' })).toBeDisabled();
    update({ resetKey: 2, pendingIndex: undefined });
    expect(screen.getByRole('button', { name: 'Ya, batalkan' })).toBeEnabled();
    update({ resetKey: 2, pendingIndex: 0 });
    expect(screen.getByRole('button', { name: 'Ya, batalkan' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Hubungi Customer Service' })).toBeDisabled();
  });
  it('renders nothing for staff', () => {
    const { container } = renderWithProviders(<SuggestedActions actions={actions} onAction={() => undefined} viewer="staff" />);
    expect(container.querySelector('button')).toBeNull();
  });
});

describe('banners', () => {
  it('handoff banner per status, never showing the queue', () => {
    const { rerender } = renderWithProviders(<HandoffBanner status="WAITING_FOR_AGENT" caseReference="CS-7F2A91" viewer="customer" />, {
      lang: 'id',
    });
    expect(screen.getByRole('status')).toHaveTextContent('menghubungkan Anda');
    expect(screen.getByText('CS-7F2A91')).toBeInTheDocument();
    rerender(<HandoffBanner status="AI_ACTIVE" viewer="customer" />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('resolved banner offers a new conversation', async () => {
    const onStartNew = vi.fn();
    renderWithProviders(<HandoffBanner status="CLOSED" viewer="customer" onStartNew={onStartNew} />, { lang: 'en' });
    await userEvent.click(screen.getByRole('button', { name: 'Start a new conversation' }));
    expect(onStartNew).toHaveBeenCalled();
  });

  it('connection banner only while reconnecting or stopped', async () => {
    const onRetry = vi.fn();
    const { rerender } = renderWithProviders(<ConnectionBanner state="open" />, { lang: 'en' });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    rerender(<ConnectionBanner state="reconnecting" onRetry={onRetry} />);
    await userEvent.click(screen.getByRole('button', { name: 'Reconnect now' }));
    expect(onRetry).toHaveBeenCalled();
  });
});

describe('Transcript', () => {
  it('orders by the given list, adds WIB day separators and hides placeholders', () => {
    renderWithProviders(
      <Transcript
        label="Percakapan"
        viewer="customer"
        messages={[
          msg({ id: 'm1', seq: 1, created_at: '2026-01-05T03:00:00+00:00', content: 'Senin' }),
          msg({ id: 'm2', seq: 2, created_at: '2026-01-06T03:00:00+00:00', content: 'Selasa' }),
          msg({ id: 'm3', seq: 3, role: 'ai', content: '', state: 'COMPLETED', created_at: '2026-01-06T03:00:01+00:00' }),
        ]}
      />,
      { lang: 'en' },
    );
    const region = screen.getByRole('region', { name: 'Percakapan' });
    const items = within(region).getAllByRole('listitem');
    expect(items).toHaveLength(4); // 2 day separators + 2 visible messages
    expect(items[0]).toHaveTextContent('Monday, 5 January 2026');
    expect(items[2]).toHaveTextContent('Tuesday, 6 January 2026');
    expect(region.querySelector('[data-message-id="m3"]')).toBeNull();
  });

  it('renders the empty state and footers for the latest AI message', () => {
    const { unmount } = renderWithProviders(<Transcript label="x" viewer="customer" messages={[]} empty={<p>Selamat datang</p>} />);
    expect(screen.getByText('Selamat datang')).toBeInTheDocument();
    unmount();
    renderWithProviders(
      <Transcript
        label="x"
        viewer="customer"
        messages={[msg({ id: 'a1', role: 'ai', content: 'Satu' }), msg({ id: 'a2', seq: 2, role: 'ai', content: 'Dua' })]}
        renderMessageFooter={(m, { isLatestAi }) => (isLatestAi ? <span>footer-{m.id}</span> : null)}
      />,
    );
    expect(screen.getByText('footer-a2')).toBeInTheDocument();
    expect(screen.queryByText('footer-a1')).not.toBeInTheDocument();
  });

  it('hides an orphaned AI placeholder (crashed turn) but never a live one', () => {
    const customer = msg({ id: 'c1', seq: 1, state: 'FAILED' });
    const orphanByReply = msg({ id: 'a1', seq: 2, role: 'ai', content: '', state: 'GENERATING', reply_to_id: 'c1' });
    const c2 = msg({ id: 'c2', seq: 3, content: 'Halo lagi', state: 'PROCESSING' });
    const orphanByLater = msg({ id: 'a2', seq: 4, role: 'ai', content: '', state: 'GENERATING', reply_to_id: 'c2' });
    const apology = msg({ id: 'a3', seq: 5, role: 'ai', content: 'Maaf, ada gangguan.', state: 'COMPLETED' });
    const live = msg({ id: 'a4', seq: 6, role: 'ai', content: '', state: 'GENERATING' });
    const list = [customer, orphanByReply, c2, orphanByLater, apology, live];
    expect([...hiddenMessageIds(list)].sort()).toEqual(['a1', 'a2']);
    // A placeholder that starts streaming shows again.
    expect([...hiddenMessageIds(list, { a2: 'Sebentar' })]).toEqual(['a1']);

    renderWithProviders(<Transcript label="Percakapan" viewer="staff" messages={list} />, { lang: 'en' });
    const region = screen.getByRole('region', { name: 'Percakapan' });
    expect(region.querySelector('[data-message-id="a1"]')).toBeNull();
    expect(region.querySelector('[data-message-id="a2"]')).toBeNull();
    expect(region.querySelector('[data-message-id="a4"]')).not.toBeNull();
  });

  it('marks content with the conversation language when it differs from the UI', () => {
    renderWithProviders(
      <Transcript
        label="Percakapan"
        viewer="staff"
        contentLang="en"
        messages={[msg({ id: 'm1', content: 'Where is my order?' }), msg({ id: 'm2', seq: 2, role: 'ai', content: 'On its way.' })]}
      />,
      { lang: 'id' },
    );
    expect(screen.getByText('Where is my order?')).toHaveAttribute('lang', 'en');
    expect(screen.getByText('On its way.').closest('[lang]')).toHaveAttribute('lang', 'en');
  });

  it('jumps to the bottom on pinToBottomKey and through the ref handle', async () => {
    const ref = createRef<TranscriptHandle>();
    const two = [msg({ id: 'm1' }), msg({ id: 'm2', seq: 2 })];
    const three = [...two, msg({ id: 'm3', seq: 3 })];
    const { update } = renderLive({ messages: two, pin: 0 }, (p) => (
      <Transcript ref={ref} label="Percakapan" viewer="customer" messages={p.messages} pinToBottomKey={p.pin} />
    ));
    const scroller = screen.getByRole('region', { name: 'Percakapan' });
    const top = mockScroller(scroller, { scrollHeight: 2000, clientHeight: 300 });
    fireEvent.scroll(scroller);
    // Away from the bottom: a round "jump to latest" button, but nothing is new yet.
    expect(screen.getByRole('button', { name: 'Jump to the latest message' })).toBeInTheDocument();
    expect(screen.queryByText(/new message/)).not.toBeInTheDocument();
    update({ messages: three, pin: 0 });
    expect(top.value).toBe(0); // the reader scrolled up: no auto-scroll, a count of new messages instead
    expect(screen.getByRole('button', { name: '1 new message, jump to the latest' })).toHaveTextContent('1 new message');
    update({ messages: three, pin: 1 });
    expect(top.value).toBe(2000);
    expect(screen.queryByRole('button', { name: /jump to the latest/i })).not.toBeInTheDocument();
    top.value = 0;
    act(() => ref.current?.scrollToBottom());
    expect(top.value).toBe(2000);
    await waitFor(() => expect(screen.queryByRole('button', { name: /jump to the latest/i })).not.toBeInTheDocument());
  });

  it('shows the empty state from its top and pins again once the first message arrives', () => {
    const { update } = renderLive({ messages: [] as ChatMessage[], tick: 0 }, (p) => (
      <Transcript
        label="Percakapan"
        viewer="customer"
        messages={p.messages}
        empty={<h2>Halo Budi</h2>}
        after={<span>tick {p.tick}</span>}
        afterKey="idle"
      />
    ));
    const scroller = screen.getByRole('region', { name: 'Percakapan' });
    const top = mockScroller(scroller, { scrollHeight: 900, clientHeight: 600 });
    // A re-render (a clock tick, an order card that loads) never scrolls the welcome down.
    update({ messages: [], tick: 1 });
    expect(top.value).toBe(0);
    expect(screen.queryByRole('button', { name: /jump to the latest/i })).not.toBeInTheDocument();
    update({ messages: [msg({ id: 'm1' })], tick: 1 });
    expect(top.value).toBe(900);
  });

  it('re-pins when afterKey changes, not when only the after element is new', () => {
    const two = [msg({ id: 'm1' }), msg({ id: 'm2', seq: 2 })];
    const { update } = renderLive({ key: 'a', tick: 0 }, (p) => (
      <Transcript label="Percakapan" viewer="customer" messages={two} after={<span>tick {p.tick}</span>} afterKey={p.key} />
    ));
    const scroller = screen.getByRole('region', { name: 'Percakapan' });
    const top = mockScroller(scroller, { scrollHeight: 2000, clientHeight: 300 });
    top.value = 1700;
    fireEvent.scroll(scroller); // at the bottom
    Object.defineProperty(scroller, 'scrollHeight', { value: 2400, configurable: true });
    update({ key: 'a', tick: 1 });
    expect(top.value).toBe(1700);
    update({ key: 'b', tick: 1 });
    expect(top.value).toBe(2400);
  });
});

/** jsdom has no layout: fake the scroller's geometry and record scrollTop writes. */
function mockScroller(el: HTMLElement, size: { scrollHeight: number; clientHeight: number }) {
  const top = { value: 0 };
  Object.defineProperty(el, 'scrollHeight', { value: size.scrollHeight, configurable: true });
  Object.defineProperty(el, 'clientHeight', { value: size.clientHeight, configurable: true });
  Object.defineProperty(el, 'scrollTop', {
    get: () => top.value,
    set: (v: number) => {
      top.value = v;
    },
    configurable: true,
  });
  return top;
}

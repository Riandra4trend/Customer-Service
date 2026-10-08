import { act, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { unseenAgentReplies } from '../../features/help/navBadge';
import { markConversationSeen } from '../../features/help/seen';
import type { ConversationListItem } from '../../lib/api/types';
import { addMarketLine, cartStorageKey, EMPTY_CART, resetCartStoresForTest, useCart } from '../../lib/cart';
import { jsonResponse, mockFetch, renderWithProviders } from '../../test/render';
import { CustomerShell } from './CustomerShell';

const profile = {
  customer_id: 'CUS-1001',
  name: 'Budi Santoso',
  tier: 'GOLD',
  email: 'budi@example.com',
  phone: '0812****890',
  default_address: 'Jl. Kemang Raya No. 12',
  wallet_balance: 0,
  order_counts: { all: 21, active: 8, delivered: 7, complaints: 1 },
};

function conversation(id: string, patch: Partial<ConversationListItem>): ConversationListItem {
  return {
    id,
    customer_id: 'CUS-1001',
    status: 'HUMAN_ACTIVE',
    handler: 'HUMAN',
    ai_paused: true,
    current_order_id: null,
    language: 'id',
    last_seq: 5,
    created_at: '2026-10-08T10:00:00+00:00',
    last_activity_at: '2026-10-08T10:05:00+00:00',
    pending_action: null,
    csat: null,
    case_reference: 'CS-ABC123',
    queue_position: null,
    eta_minutes: null,
    cs_hours_open: null,
    cs_opens_at: null,
    cs_hours: '06.00-24.00 WIB',
    case: null,
    preview: { role: 'agent', content: 'Halo Budi', at: '2026-10-08T10:05:00+00:00' },
    ...patch,
  };
}

function AddToCart() {
  const { addMarket } = useCart();
  return (
    <button type="button" onClick={() => addMarket({ id: 'MER-01', name: 'Lumo' }, { productId: 'PRD-1', name: 'Mouse', unitPrice: 119000, quantity: 2 })}>
      add
    </button>
  );
}

afterEach(() => {
  window.localStorage.clear();
  resetCartStoresForTest();
  vi.unstubAllGlobals();
});

describe('CustomerShell navigation', () => {
  it('lists the eight areas with live badges (active orders, cart, agent replies)', async () => {
    mockFetch(
      (url) => (url.pathname === '/api/shop/profile' ? jsonResponse(profile) : undefined),
      (url) => (url.pathname === '/api/chat/conversations' ? jsonResponse({ conversations: [conversation('cnv_1', {})] }) : undefined),
    );
    renderWithProviders(
      <CustomerShell>
        <AddToCart />
      </CustomerShell>,
      { user: 'CUSTOMER', route: '/orders', lang: 'id' },
    );
    const nav = screen.getAllByRole('navigation', { name: 'Navigasi utama' })[0];
    const names = within(nav)
      .getAllByRole('link')
      .map((a) => a.textContent?.replace(/,.*$/, '').replace(/\d+$/, '').trim());
    expect(names).toEqual(['Beranda', 'Belanja', 'Makanan', 'Keranjang', 'Pesanan', 'Komplain', 'Bantuan', 'Akun']);
    expect(await within(nav).findByRole('link', { name: /Pesanan.*8 pesanan berjalan/ })).toHaveAttribute('aria-current', 'page');
    expect(await within(nav).findByRole('link', { name: /Bantuan.*1 balasan baru dari tim CS/ })).toBeInTheDocument();

    act(() => screen.getByRole('button', { name: 'add' }).click());
    expect(within(nav).getByRole('link', { name: /Keranjang.*2 barang di keranjang/ })).toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem(cartStorageKey('CUS-1001')) ?? '{}').market).toHaveLength(1);
  });

  it('restores the cart saved for this customer', () => {
    mockFetch();
    window.localStorage.setItem(cartStorageKey('CUS-1001'), JSON.stringify(addMarketLine(EMPTY_CART, { id: 'MER-03', name: 'Arka' }, { productId: 'P', name: 'Sepatu', unitPrice: 1, quantity: 3 })));
    renderWithProviders(<CustomerShell />, { user: 'CUSTOMER', route: '/', lang: 'id' });
    const nav = screen.getAllByRole('navigation', { name: 'Navigasi utama' })[0];
    expect(within(nav).getByRole('link', { name: /Keranjang.*3 barang/ })).toBeInTheDocument();
  });
});

describe('Bantuan badge', () => {
  it('counts agent replies the customer has not seen', () => {
    const list = [
      conversation('cnv_1', {}),
      conversation('cnv_2', { preview: { role: 'customer', content: 'ok', at: '2026-10-08T10:06:00+00:00' } }),
      conversation('cnv_3', { status: 'AI_ACTIVE', preview: { role: 'ai', content: 'x', at: '2026-10-08T10:06:00+00:00' } }),
      conversation('cnv_4', { status: 'RESOLVED', preview: { role: 'agent', content: 'Selesai', at: '2026-10-08T11:00:00+00:00' } }),
    ];
    expect(unseenAgentReplies(list, {})).toBe(2);
    expect(unseenAgentReplies(list, { cnv_1: '2026-10-08T10:05:00+00:00' })).toBe(1);
    markConversationSeen('CUS-1001', 'cnv_4', '2026-10-08T11:00:00+00:00');
    markConversationSeen('CUS-1001', 'cnv_4', '2026-10-08T09:00:00+00:00'); // never moves backwards
    expect(JSON.parse(window.localStorage.getItem('cs.help.seen:CUS-1001') ?? '{}')).toEqual({ cnv_4: '2026-10-08T11:00:00+00:00' });
  });
});

import { describe, expect, it } from 'vitest';
import type { DemoAccount } from '../../../lib/api/types';
import { demoNote, groupAccounts } from './DemoAccounts';

describe('demoNote', () => {
  // Notes exactly as the seed sends them (app/seed/data.py DEMO_USERS, sample_data.py CUSTOMERS).
  const maya = {
    note: 'English, 3-day-old account: new-user voucher refused, cancel within the 60-minute grace period',
    note_id: 'Bahasa Inggris, akun baru: voucher pengguna baru ditolak, batal dalam 60 menit pertama',
  };

  it('picks the note in the UI language', () => {
    const budi = { note: 'Showcase for Shopping and Food', note_id: 'Pembeli utama Belanja dan Makanan' };
    expect(demoNote(budi, 'id')).toEqual({ text: 'Pembeli utama Belanja dan Makanan', english: false });
    expect(demoNote(budi, 'en')).toEqual({ text: 'Showcase for Shopping and Food', english: false });
  });

  it('turns the language prefix of English-speaking customers into a flag', () => {
    expect(demoNote(maya, 'en')).toEqual({
      text: '3-day-old account: new-user voucher refused, cancel within the 60-minute grace period',
      english: true,
    });
    expect(demoNote(maya, 'id')).toEqual({ text: 'Akun baru: voucher pengguna baru ditolak, batal dalam 60 menit pertama', english: true });
    expect(demoNote({ note: 'English: missing item refund', note_id: 'Bahasa Inggris: refund barang kurang' }, 'id').text).toBe('Refund barang kurang');
  });

  it('falls back to the other language and to empty text', () => {
    expect(demoNote({ note: 'Read-only', note_id: null }, 'id')).toEqual({ text: 'Read-only', english: false });
    expect(demoNote({ note: null, note_id: 'Hanya bisa melihat' }, 'en')).toEqual({ text: 'Hanya bisa melihat', english: false });
    expect(demoNote({ note: null }, 'en')).toEqual({ text: '', english: false });
  });

  it('still reads the older "Customer:" prefixes', () => {
    expect(demoNote({ note: 'Customer: status, wrong item' }, 'en')).toEqual({ text: 'Status, wrong item', english: false });
    expect(demoNote({ note: 'Customer (English): new account' }, 'id')).toEqual({ text: 'New account', english: true });
  });
});

describe('groupAccounts', () => {
  const account = (email: string, role: DemoAccount['role'], group?: DemoAccount['group']): DemoAccount => ({
    email,
    name: email,
    role,
    note: null,
    group,
  });

  it('splits staff and customers by the endpoint group, or by role for older backends', () => {
    const { staff, customers } = groupAccounts([
      account('admin@cs.local', 'ADMIN', 'staff'),
      account('budi@example.com', 'CUSTOMER', 'customer'),
      account('agent@cs.local', 'CUSTOMER_SERVICE_AGENT'),
      account('rudi@example.com', 'CUSTOMER'),
    ]);
    expect(staff.map((a) => a.email)).toEqual(['admin@cs.local', 'agent@cs.local']);
    expect(customers.map((a) => a.email)).toEqual(['budi@example.com', 'rudi@example.com']);
  });
});

import { defineMessages } from '../../../lib/i18n/types';

/**
 * Sample-pack customers (backend/app/seed/sample_data.py CUSTOMERS). GET /api/auth/demo-accounts lists only the
 * base demo users, so these are shown separately, only when that endpoint answers (i.e. never in production).
 * Names and emails are copied from the seed; they share the endpoint's demo password. The scenario notes are
 * UI text (not backend data), so they live in both languages here.
 */
export interface SamplePackCustomer {
  email: string;
  name: string;
  /** The customer writes in English. */
  english?: boolean;
  noteKey: SamplePackNoteKey;
}

export const samplePackMessages = defineMessages({
  id: {
    rudi: 'Refund COD ke saldo akun, barang rusak yang perlu foto, pembatalan COD, status refund',
    dewi: 'Pesanan sangat terlambat, klaim bernilai tinggi, refund menunggu persetujuan supervisor',
    fajar: 'Pembayaran e-wallet gagal dan klaim tagihan ganda yang ternyata dua pesanan',
    kevin: 'Refund barang yang kurang, klaim di luar batas waktu, kuota voucher habis',
    hendra: 'Akun sedang ditinjau dengan kasus dugaan penipuan terbuka: klaim ditinjau petugas',
    putri: 'Akun baru tanpa pesanan: voucher pengguna baru, tanya jawab, keamanan akun',
  },
  en: {
    rudi: 'COD refund to the account balance, damaged item needing a photo, COD cancellation, refund status',
    dewi: 'Severely late order, high-value claim, refund waiting for supervisor approval',
    fajar: 'Failed e-wallet payments and a double-charge claim that is really two orders',
    kevin: 'Missing item refund, claim outside the window, voucher quota used up',
    hendra: 'Account under review with an open fraud-review case: claims go to human review',
    putri: 'Brand-new account with no orders: new-user voucher, FAQ, account security',
  },
});

export type SamplePackNoteKey = keyof (typeof samplePackMessages)['id'];

export const SAMPLE_PACK_CUSTOMERS: readonly SamplePackCustomer[] = [
  { email: 'rudi@example.com', name: 'Rudi Hermawan', noteKey: 'rudi' },
  { email: 'dewi@example.com', name: 'Dewi Anggraini', noteKey: 'dewi' },
  { email: 'fajar@example.com', name: 'Fajar Nugroho', noteKey: 'fajar' },
  { email: 'kevin@example.com', name: 'Kevin Tan', english: true, noteKey: 'kevin' },
  { email: 'hendra@example.com', name: 'Hendra Saputra', noteKey: 'hendra' },
  { email: 'putri@example.com', name: 'Putri Maharani', noteKey: 'putri' },
];

import { describe, expect, it } from 'vitest';
import { closePartialMarkdown, hidePendingCitationMarkers, streamingMarkdown } from './streamingMarkdown';

describe('closePartialMarkdown', () => {
  it('leaves complete markdown alone', () => {
    for (const text of ['Pesanan **Anda** sedang dikemas.', '- **Satu**\n- Dua', 'Total 2 * 3 = 6', 'Lihat [halaman bantuan](https://contoh.id).']) {
      expect(closePartialMarkdown(text)).toBe(text);
    }
  });

  it('closes emphasis opened on the last line, innermost first', () => {
    expect(closePartialMarkdown('Refund **akan')).toBe('Refund **akan**');
    expect(closePartialMarkdown('Refund *akan')).toBe('Refund *akan*');
    expect(closePartialMarkdown('***Penting')).toBe('***Penting***');
    expect(closePartialMarkdown('- **Satu**\n- **Dua')).toBe('- **Satu**\n- **Dua**');
  });

  it('drops a dangling run of stars (half of a closing **) and the spaces before a closer', () => {
    expect(closePartialMarkdown('Refund **akan*')).toBe('Refund **akan**');
    expect(closePartialMarkdown('Refund **')).toBe('Refund');
    expect(closePartialMarkdown('**Penting [S1')).toBe('**Penting**');
  });

  it('never treats bullets or arithmetic as emphasis', () => {
    expect(closePartialMarkdown('* satu\n* dua')).toBe('* satu\n* dua');
    expect(closePartialMarkdown('Harga 2 * Rp10.000')).toBe('Harga 2 * Rp10.000');
  });

  it('drops a last line that holds only a list, heading or rule marker', () => {
    expect(closePartialMarkdown('Langkahnya:\n-')).toBe('Langkahnya:');
    expect(closePartialMarkdown('Langkahnya:\n1.')).toBe('Langkahnya:');
    expect(closePartialMarkdown('Ringkasan\n---')).toBe('Ringkasan');
    expect(closePartialMarkdown('#')).toBe('');
    expect(closePartialMarkdown('Harga naik 1.5 persen')).toBe('Harga naik 1.5 persen');
  });

  it('keeps the text of an unfinished link and drops an unfinished bracket', () => {
    expect(closePartialMarkdown('Lihat [halaman bantuan](https://cont')).toBe('Lihat halaman bantuan');
    expect(closePartialMarkdown('Sesuai kebijakan [S')).toBe('Sesuai kebijakan');
  });

  it('closes inline code and code fences', () => {
    expect(closePartialMarkdown('Kode `HEMAT50')).toBe('Kode `HEMAT50`');
    expect(closePartialMarkdown('**Kode `a*b')).toBe('**Kode `a*b`**');
    expect(closePartialMarkdown('```\nconst a = 1')).toBe('```\nconst a = 1\n```');
    expect(closePartialMarkdown('```\nx\n```\nSelesai **ya')).toBe('```\nx\n```\nSelesai **ya**');
  });
});

describe('hidePendingCitationMarkers', () => {
  it('hides markers without a citation yet and keeps known ones', () => {
    expect(hidePendingCitationMarkers('Refund 1-3 hari kerja [S1].', new Set())).toBe('Refund 1-3 hari kerja.');
    expect(hidePendingCitationMarkers('Refund 1-3 hari kerja [S1].', new Set(['S1']))).toBe('Refund 1-3 hari kerja [S1].');
    expect(hidePendingCitationMarkers('Lihat [S2](#x)', new Set())).toBe('Lihat [S2](#x)');
  });

  it('streamingMarkdown applies both steps', () => {
    expect(streamingMarkdown('Dana kembali **1-3 hari kerja [S1', new Set())).toBe('Dana kembali **1-3 hari kerja**');
  });
});

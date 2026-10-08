/**
 * The readable `content` of a complaint-wizard message (the structured `claim` action travels next to it, but
 * messages come back without their action). One format, written by the wizard and recognised by the transcript,
 * which renders it as a compact claim card for customers and staff alike:
 *
 *   Komplain ORD-10008 · Barang rusak
 *   • Mouse Wireless Lumo M2 (Hitam) ×1
 *   Catatan: Scroll wheel patah
 *
 * NOT_RECEIVED claims have no item lines. English conversations use "Complaint" / "Note".
 */

export interface ClaimSummaryLine {
  name: string;
  quantity: number;
}

export interface ClaimSummary {
  orderId: string;
  /** Reason as written (already localized by the wizard). */
  reason: string;
  lines: ClaimSummaryLine[];
  note: string | null;
}

const HEAD = /^(?:Komplain|Complaint) (ORD-\d{4,8}) · (.+)$/;
const LINE = /^• (.+) ×(\d{1,2})$/;
const NOTE = /^(?:Catatan|Note): ([\s\S]*)$/;

export function buildClaimSummary(summary: ClaimSummary, lang: 'id' | 'en'): string {
  const head = `${lang === 'en' ? 'Complaint' : 'Komplain'} ${summary.orderId} · ${summary.reason.trim()}`;
  const lines = summary.lines.map((l) => `• ${l.name.replace(/\s+/g, ' ').trim()} ×${l.quantity}`);
  const note = summary.note?.trim() ? [`${lang === 'en' ? 'Note' : 'Catatan'}: ${summary.note.trim()}`] : [];
  return [head, ...lines, ...note].join('\n');
}

/** The claim summary in a customer message, or null when the text is anything else. */
export function parseClaimSummary(content: string | null | undefined): ClaimSummary | null {
  if (!content) return null;
  const rows = content.replace(/\r\n/g, '\n').split('\n');
  const head = HEAD.exec(rows[0]?.trim() ?? '');
  if (!head?.[1] || !head[2]) return null;
  const lines: ClaimSummaryLine[] = [];
  let note: string | null = null;
  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i] ?? '';
    const line = LINE.exec(row.trim());
    if (line?.[1] && line[2] && note === null) {
      lines.push({ name: line[1], quantity: Number(line[2]) });
      continue;
    }
    const n = NOTE.exec(row.trim());
    if (n && note === null) {
      note = [n[1] ?? '', ...rows.slice(i + 1)].join('\n').trim() || null;
      break;
    }
    if (row.trim()) return null; // free text after the head: not a wizard summary
  }
  return { orderId: head[1], reason: head[2].trim(), lines, note };
}

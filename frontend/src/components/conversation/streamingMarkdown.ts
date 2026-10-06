/**
 * A reply that is still streaming is rendered with the same markdown renderer as the finished reply, so the
 * bubble does not reflow when it completes. Half-written markdown would render differently from its finished
 * form, though: an open `**` shows as two stars, a lone `-` turns the line above into a heading. These helpers
 * make the partial text render the way the complete text will. Pure functions (unit tested).
 */

const FENCE = /^ {0,3}(`{3,}|~{3,})/gm;
/** A last line holding only a list, quote, heading or rule marker: it means something only once text follows. */
const MARKER_ONLY_LINE = /(?:^|\n)[ \t]*(?:[-*+]|\d{1,9}[.)]|#{1,6}|>|[-=_*]{2,})?[ \t]*$/;
/** An unfinished `[link](url` at the end: keep its text. */
const OPEN_LINK_TARGET = /\[([^\]\n]*)\]\([^)\n]*$/;
/** An unfinished `[`... at the end (a citation marker or link text being typed). */
const OPEN_BRACKET = /\[[^\]\n]{0,80}$/;

function isSpace(ch: string | undefined): boolean {
  return ch === undefined || /\s/.test(ch);
}

/**
 * The `*` / `**` emphasis opened on `line` and not closed yet, innermost last. Follows the CommonMark flanking
 * rule closely enough for chat replies: a run opens when text follows it and closes when text precedes it, so
 * list bullets (`* item`) and arithmetic (`2 * 3`) never count. Code spans are skipped.
 */
function openEmphasis(line: string): string[] {
  const stack: string[] = [];
  const text = line.replace(/`[^`]*`/g, (code) => ' '.repeat(code.length));
  for (const match of text.matchAll(/\*+/g)) {
    const start = match.index;
    const run = match[0];
    const canClose = !isSpace(text[start - 1]);
    const canOpen = !isSpace(text[start + run.length]);
    let left = run.length;
    while (left > 0) {
      const unit = left >= 2 ? '**' : '*';
      left -= unit.length;
      const open = stack.lastIndexOf(unit);
      if (canClose && open !== -1) stack.splice(open);
      else if (canOpen) stack.push(unit);
    }
  }
  return stack;
}

/**
 * Closes what a half-streamed markdown text left open (a code fence, an inline code span, `*`/`**` emphasis on the
 * last line) and drops trailing fragments that only make sense once more text arrives: an unfinished link or
 * citation marker, a dangling run of stars, a line holding only a list or heading marker.
 */
export function closePartialMarkdown(input: string): string {
  // Inside an open code block everything is code: close the fence and leave the content alone.
  const fences = [...input.matchAll(FENCE)];
  if (fences.length % 2 === 1) {
    const fence = fences[fences.length - 1]?.[1] ?? '```';
    return `${input}${input.endsWith('\n') ? '' : '\n'}${fence.charAt(0).repeat(3)}`;
  }

  let text = input.replace(/\\$/, '').replace(MARKER_ONLY_LINE, '');
  text = text.replace(OPEN_LINK_TARGET, '$1').replace(OPEN_BRACKET, '');
  // A run of stars at the very end may be half of a closing `**`: drop it and close from the opener instead.
  // Trailing spaces go too, or a closing `**` after them would not count as closing.
  text = text.replace(/\*+$/, '').replace(/[ \t]+$/, '');

  const lastLine = text.slice(text.lastIndexOf('\n') + 1);
  const ticks = (lastLine.match(/`/g) ?? []).length;
  const openCode = ticks % 2 === 1;
  const scanned = openCode ? lastLine.slice(0, lastLine.lastIndexOf('`')) : lastLine;
  return `${text}${openCode ? '`' : ''}${openEmphasis(scanned).reverse().join('')}`;
}

/**
 * Hides `[S1]`-style markers that have no citation yet: citations arrive with the finished message, so while
 * streaming a raw marker would show as text (it becomes a source chip once the reply completes).
 */
export function hidePendingCitationMarkers(text: string, knownRefs: ReadonlySet<string>): string {
  return text.replace(/ ?\[(S\d+)\](?![(:[])/g, (marker, ref: string) => (knownRefs.has(ref) ? marker : ''));
}

/** The markdown to render for a streaming reply (see the module comment). */
export function streamingMarkdown(text: string, knownRefs: ReadonlySet<string>): string {
  return closePartialMarkdown(hidePendingCitationMarkers(text, knownRefs));
}

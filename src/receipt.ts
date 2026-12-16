/**
 * The one line the developer actually sees.
 *
 * Everything else this server says goes to the model. Without a receipt a person has no way
 * to tell whether anything was recorded at all, which makes the tool feel like it is doing
 * nothing even when it is working.
 *
 * The line is a fact, not a boast. No adjectives of value, no claims about time saved, no
 * tool names. State what was recorded and let the reader draw their own conclusion. A boast
 * next to a measured number makes the measured number look like marketing too.
 *
 * Turn it off with NIRO_MEMORY_RECEIPTS=off.
 */
export const RECEIPT_PREFIX = '[NIRO-MEMORY]';
/** The whole line, prefix included, so it stays on one row in a terminal. */
const MAX_LINE = 110;

export function receiptsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const setting = (env['NIRO_MEMORY_RECEIPTS'] ?? '').toLowerCase();
  return setting !== 'off' && setting !== '0' && setting !== 'false';
}

/**
 * The last two segments of a canonical name, so the line stays readable.
 *
 * Both separators are treated the same. Taking only the part after the last `::` dropped the
 * type from a Rust name and left a bare `method`, which tells the reader nothing.
 */
export function shortSymbol(symbolKey: string | undefined): string | null {
  if (symbolKey === undefined || symbolKey.length === 0) return null;
  const parts = symbolKey.split(/::|\./).filter((p) => p.length > 0);
  return parts.slice(-2).join('.') || null;
}

export function receipt(text: string): string {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  const room = MAX_LINE - RECEIPT_PREFIX.length - 1;
  const body = trimmed.length > room ? `${trimmed.slice(0, room - 3)}...` : trimmed;
  return `${RECEIPT_PREFIX} ${body}`;
}

/** Appends the receipt as the final line, where the agent is told to look for it. */
export function withReceipt(text: string, line: string | null): string {
  if (line === null || !receiptsEnabled()) return text;
  return `${text}\n\n${line}`;
}

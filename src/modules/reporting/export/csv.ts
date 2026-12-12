/**
 * RFC 4180 CSV serializer with spreadsheet formula-injection neutralization (#12 / G0-07).
 *
 * Security invariants:
 * - Neutralizes cells starting with `=`, `+`, `-`, `@`, `\t`, `\r` (and `\n` or leading spaces
 *   followed by `=`, `+`, `-`, `@`) by prepending `'` BEFORE RFC 4180 quoting.
 * - Quotes fields containing `"`, `,`, `\r`, or `\n`, doubling internal quotes (`""`).
 */

const FORMULA_TRIGGER_RE = /^[=+\-@\t\r\n]|^[ \t\r\n]+[=+\-@]/;
const NEEDS_CSV_QUOTING_RE = /[",\r\n]/;

/**
 * Neutralizes potential spreadsheet formula-injection payloads by prefixing a single quote (`'`).
 */
export function neutralizeCsvFormula(value: string): string {
  if (value.length === 0) {
    return '';
  }
  if (FORMULA_TRIGGER_RE.test(value)) {
    return `'${value}`;
  }
  return value;
}

/**
 * Neutralizes formula prefixes first, then applies RFC 4180 CSV cell escaping.
 */
export function escapeCsvCell(value: string | number | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = neutralizeCsvFormula(raw);
  if (NEEDS_CSV_QUOTING_RE.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Serializes headers and data rows to an RFC 4180 CSV string with CRLF line endings.
 */
export function serializeCsv(
  headers: readonly string[],
  rows: readonly (readonly (string | number | null | undefined)[])[]
): string {
  const lines: string[] = [headers.map((h) => escapeCsvCell(h)).join(',')];
  for (const row of rows) {
    lines.push(row.map((cell) => escapeCsvCell(cell)).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

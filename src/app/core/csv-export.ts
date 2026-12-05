/**
 * Protects exported CSV cells against formula/spreadsheet injection.
 * Any cell starting with '=', '+', '-', '@' (or control tab/CR) is prefixed with a single quote.
 */
export function sanitizeCsvCell(value: string | number | boolean | null | undefined): string {
  const str = value === null || value === undefined ? '' : String(value);
  let safe = str;
  if (safe.length > 0) {
    const first = safe[0];
    if (first === '=' || first === '+' || first === '-' || first === '@' || first === '\t' || first === '\r') {
      safe = `'${safe}`;
    }
  }
  if (safe.includes('"') || safe.includes(',') || safe.includes('\n') || safe.includes('\r')) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

export function buildCsvContent(headers: string[], rows: (string | number | boolean | null | undefined)[][]): string {
  const lines: string[] = [];
  lines.push(headers.map((h) => sanitizeCsvCell(h)).join(','));
  for (const row of rows) {
    lines.push(row.map((cell) => sanitizeCsvCell(cell)).join(','));
  }
  return lines.join('\r\n');
}

export function makeSafeDownloadName(rawName: string, extension: string): string {
  let out = '';
  for (let i = 0; i < rawName.length && out.length < 80; i++) {
    const ch = rawName[i];
    const code = ch.charCodeAt(0);
    const isUpper = code >= 65 && code <= 90;
    const isLower = code >= 97 && code <= 122;
    const isDigit = code >= 48 && code <= 57;
    if (isUpper || isLower || isDigit || ch === '.' || ch === '-' || ch === '_') {
      out += ch;
    } else {
      out += '_';
    }
  }
  const base = out.replace(/^\.+/, '') || 'catalog';
  const cleanExt = extension.startsWith('.') ? extension.slice(1) : extension;
  return `${base}.${cleanExt}`;
}

import { HttpError, uuid } from './core.js';

export function parseCsv(bytes) {
  const fail = (code, message) => {
    throw new HttpError(400, message, code);
  };
  if (bytes.length > 1_000_000) fail('CSV_TOO_LARGE', 'The CSV exceeds 1 MB');
  if (
    bytes.includes(0) ||
    (bytes[0] === 255 && bytes[1] === 254) ||
    (bytes[0] === 254 && bytes[1] === 255)
  )
    fail('CSV_ENCODING_UNSUPPORTED', 'Use UTF-8 or Shift_JIS');
  let source;
  for (const encoding of ['utf-8', 'shift_jis']) {
    try {
      source = new TextDecoder(encoding, { fatal: true }).decode(bytes);
      break;
    } catch {
      /* Try the other supported encoding. */
    }
  }
  if (source === undefined) fail('CSV_ENCODING_UNSUPPORTED', 'Use UTF-8 or Shift_JIS');
  const records = [];
  let record = [],
    field = '',
    quoted = false,
    closed = false;
  function endRow() {
    record.push(field);
    if (record.some((v) => v !== '')) records.push(record);
    if (records.length > 1001) fail('CSV_TOO_LARGE', 'Upload at most 1,000 rows');
    record = [];
    field = '';
    closed = false;
  }
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
        closed = true;
      } else field += ch;
    } else if (ch === ',') {
      record.push(field);
      field = '';
      closed = false;
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i++;
      endRow();
    } else if (ch === '"' && !field && !closed) quoted = true;
    else if (closed || ch === '"') fail('ANSWERS_INVALID', 'Invalid quoting in the CSV');
    else field += ch;
  }
  if (quoted) fail('ANSWERS_INVALID', 'A quoted CSV field is incomplete');
  endRow();
  const header = (records.shift() || []).map((v) => v.trim().toLowerCase());
  if (!header.includes('email') || !header.includes('ticket_type'))
    fail('CSV_MISSING_COLUMN', 'Include email and ticket_type columns');
  if (!records.length) fail('CSV_EMPTY', 'Include at least one recipient');
  return records.map((row) =>
    Object.fromEntries(
      ['email', 'ticket_type', 'name', 'suggested_org_name'].map((key) => [
        key,
        row[header.indexOf(key)]?.trim() || '',
      ]),
    ),
  );
}

export async function csvUpload(request) {
  const headers = request.headers;
  const order = uuid(headers.get('X-Order-Id')),
    requestKey = uuid(headers.get('Idempotency-Key'));
  const reader = request.body?.getReader();
  const chunks = [];
  let length = 0;
  if (reader)
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 1_000_000) {
        await reader.cancel();
        throw new HttpError(413, 'The CSV exceeds 1 MB', 'CSV_TOO_LARGE');
      }
      chunks.push(value);
    }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  const rows = parseCsv(bytes);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return {
    order,
    requestKey,
    rows,
    fileHash: Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join(''),
  };
}

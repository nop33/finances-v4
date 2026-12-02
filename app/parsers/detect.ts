export type BankFormat =
  | 'cembra'
  | 'swisscard'
  | 'neon'
  | 'revolut-csv'
  | 'revolut-xlsx'
  | 'sbb'
  | 'splitwise'
  | 'unknown';

function looksLikeXlsx(bytes: Buffer): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

function csvCells(line: string): string[] {
  return line.split(',').map((h) => h.trim().replace(/^"|"$/g, ''));
}

function looksLikeSplitwise(text: string): boolean {
  for (const line of text.split(/\r?\n/).slice(0, 40)) {
    if (!line.trim()) continue;
    const header = csvCells(line);
    const first = header[0];
    const hasDate = first === 'Date' || first === 'Datum';
    const hasCost = header.includes('Cost') || header.includes('Kosten');
    const hasCurrency = header.includes('Currency') || header.includes('Währung');
    if (hasDate && hasCost && hasCurrency) return true;
  }
  return false;
}

export function detectFormat(content: string | Buffer, filename?: string): BankFormat {
  if (filename?.toLowerCase().endsWith('.xlsx')) return 'revolut-xlsx';
  if (Buffer.isBuffer(content)) {
    return looksLikeXlsx(content) ? 'revolut-xlsx' : detectFormat(content.toString('utf8'), filename);
  }

  const text = content.toString();
  if (text.includes('EasyRide purchase receipt') || text.includes('EasyRide Kaufbeleg')) {
    return 'sbb';
  }

  const firstLine = text.split(/\r?\n/).find((line) => line.trim() !== '') || '';
  if (firstLine.includes('Account number')) return 'cembra';
  if (firstLine.includes('Transaction date')) return 'swisscard';
  if (firstLine.includes('"Date";"Amount"')) return 'neon';
  if (firstLine.includes('Type,Product') || firstLine.includes('Started Date')) return 'revolut-csv';
  if (looksLikeSplitwise(text)) return 'splitwise';
  return 'unknown';
}

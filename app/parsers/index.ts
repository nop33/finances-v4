import { detectFormat } from './detect.js';
import { ParseError } from './error.js';
import { parseCembra } from './cembra.js';
import { parseNeon } from './neon.js';
import { parseRevolutCsv, parseRevolutXlsx } from './revolut.js';
import { parseSbb } from './sbb.js';
import { parseSplitwise } from './splitwise.js';
import { parseSwisscard } from './swisscard.js';
import { ParseOptions, ParsedRow } from './types.js';

export { ParseError } from './error.js';
export { detectFormat } from './detect.js';
export { parseCembra } from './cembra.js';
export { parseSwisscard } from './swisscard.js';
export { parseNeon } from './neon.js';
export { parseRevolutCsv, parseRevolutXlsx } from './revolut.js';
export { parseSbb } from './sbb.js';
export { parseSplitwise } from './splitwise.js';
export type { KindHint, ParsedRow, ParseOptions, Source } from './types.js';

function asText(input: string | Buffer): string {
  return Buffer.isBuffer(input) ? input.toString('utf8') : input;
}

function asBuffer(input: string | Buffer): Buffer {
  return Buffer.isBuffer(input) ? input : Buffer.from(input);
}

export function parseExport(input: string | Buffer, options: ParseOptions = {}): ParsedRow[] {
  const format = detectFormat(input, options.filename);
  switch (format) {
    case 'cembra':
      return parseCembra(asText(input));
    case 'swisscard':
      return parseSwisscard(asText(input));
    case 'neon':
      return parseNeon(asText(input));
    case 'revolut-csv':
      return parseRevolutCsv(asText(input));
    case 'revolut-xlsx':
      return parseRevolutXlsx(asBuffer(input));
    case 'sbb':
      return parseSbb(asText(input));
    case 'splitwise':
      return parseSplitwise(asText(input), options.me);
    default:
      throw new ParseError(1, `unknown format${options.filename ? ` for ${options.filename}` : ''}`);
  }
}

import { toParsedRows } from './boundary.js';
import { ParseError } from './error.js';
import { parseCents, parseDmyDate } from './money.js';
import { ParsedRow } from './types.js';

type Scan = {
  orderNumber?: string;
  orderLine?: number;
  travelDate?: string;
  travelLine?: number;
  amount?: number;
  amountLine?: number;
  paymentMethod?: string;
  firstItem?: string;
};

function readChfAmount(amountLine: string, row: number, result: Scan): void {
  const amountMatch = amountLine.match(/CHF\s+(\S+)/i);
  if (!amountMatch) return;
  const cents = parseCents(amountMatch[1]);
  if (cents == null) throw new ParseError(row, `invalid amount ${amountLine}`);
  result.amount = cents;
  result.amountLine = row;
}

export function parseSbb(content: string): ParsedRow[] {
  const lines = content.split(/\r?\n/);
  const result: Scan = {};

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const row = i + 1;

    if (!result.travelDate) {
      const englishMatch = line.match(/your journeys? on (\d{2}\.\d{2}\.\d{4})/i);
      if (englishMatch) {
        const date = parseDmyDate(englishMatch[1], '.');
        if (!date) throw new ParseError(row, `invalid travel date ${englishMatch[1]}`);
        result.travelDate = date;
        result.travelLine = row;
      }
      const germanMatch = line.match(/Ihre Fahrten? am (\d{2}\.\d{2}\.\d{4})/i);
      if (germanMatch) {
        const date = parseDmyDate(germanMatch[1], '.');
        if (!date) throw new ParseError(row, `invalid travel date ${germanMatch[1]}`);
        result.travelDate = date;
        result.travelLine = row;
      }
    }

    if (!result.orderNumber) {
      const orderMatch = line.match(/^(?:Order number|Bestellnummer)\s+(\d+)/i);
      if (orderMatch) {
        result.orderNumber = orderMatch[1];
        result.orderLine = row;
      }
    }

    if (!result.amount && /^(?:Amount|Betrag)$/i.test(line) && i + 1 < lines.length) {
      readChfAmount(lines[i + 1].trim(), row + 1, result);
    }

    if (/^Total$/i.test(line) && i + 1 < lines.length) {
      readChfAmount(lines[i + 1].trim(), row + 1, result);
    }

    if (!result.paymentMethod && /^(?:Payment method|Zahlungsart)$/i.test(line) && i + 1 < lines.length) {
      result.paymentMethod = lines[i + 1].trim();
    }

    if (!result.firstItem && /^Item$/i.test(line)) {
      for (let j = i + 1; j < lines.length; j++) {
        const nextLine = lines[j].trim();
        if (nextLine) {
          result.firstItem = nextLine;
          break;
        }
      }
    }
  }

  if (!result.orderNumber) {
    throw new ParseError(result.orderLine ?? 1, 'missing order number');
  }
  if (result.amount == null) {
    throw new ParseError(result.amountLine ?? 1, 'missing amount');
  }
  if (!result.travelDate) {
    throw new ParseError(result.travelLine ?? 1, 'missing travel date');
  }

  let merchant = 'SBB EasyRide';
  if (result.firstItem) merchant += ` - ${result.firstItem}`;

  return toParsedRows(
    [
      {
        row: result.orderLine ?? 1,
        date: result.travelDate,
        source: 'sbb',
        account: result.orderNumber,
        merchantRaw: merchant,
        description: result.paymentMethod ?? '',
        originalAmountCents: result.amount,
        originalCurrency: 'CHF',
        kindHint: 'expense'
      }
    ],
    'sbb'
  );
}

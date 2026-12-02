const CP1252_EXTRA: Record<number, number> = {
  0x20ac: 0x80,
  0x201a: 0x82,
  0x0192: 0x83,
  0x201e: 0x84,
  0x2026: 0x85,
  0x2020: 0x86,
  0x2021: 0x87,
  0x02c6: 0x88,
  0x2030: 0x89,
  0x0160: 0x8a,
  0x2039: 0x8b,
  0x0152: 0x8c,
  0x017d: 0x8e,
  0x2018: 0x91,
  0x2019: 0x92,
  0x201c: 0x93,
  0x201d: 0x94,
  0x2022: 0x95,
  0x2013: 0x96,
  0x2014: 0x97,
  0x02dc: 0x98,
  0x2122: 0x99,
  0x0161: 0x9a,
  0x203a: 0x9b,
  0x0153: 0x9c,
  0x017e: 0x9e,
  0x0178: 0x9f
};

export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function collapseMerchantWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function bytesFromMisdecoded(text: string): Buffer | null {
  const bytes: number[] = [];
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code < 256) bytes.push(code);
    else if (CP1252_EXTRA[code] !== undefined) bytes.push(CP1252_EXTRA[code]);
    else return null;
  }
  return Buffer.from(bytes);
}

function utf8IfClean(bytes: Buffer, original: string): string | null {
  const repaired = bytes.toString('utf8');
  if (repaired === original || /\uFFFD/.test(repaired)) return null;
  if (!Buffer.from(repaired, 'utf8').equals(bytes)) return null;
  return repaired;
}

function isLatin1String(text: string): boolean {
  for (const ch of text) {
    if (ch.codePointAt(0)! > 255) return false;
  }
  return true;
}

export function repairMojibake(text: string): string {
  if (!text) return text;
  try {
    if (isLatin1String(text)) {
      const fromLatin1 = utf8IfClean(Buffer.from(text, 'latin1'), text);
      if (fromLatin1) return fromLatin1;
    }
    const cp1252 = bytesFromMisdecoded(text);
    if (cp1252) {
      const fromCp1252 = utf8IfClean(cp1252, text);
      if (fromCp1252) return fromCp1252;
    }
  } catch {
    return text;
  }
  return text;
}

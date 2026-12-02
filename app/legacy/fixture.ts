import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { OLD_SCHEMA_SQL } from './old-db.js';

export const SYNTHETIC_MONTH = '2024-10';
export const SYNTHETIC_LATER_MONTH = '2024-11';
export const SYNTHETIC_INSURANCE_OLD_CHF = 8;
export const SYNTHETIC_INSURANCE_CONFIG_CHF = 10;

export const SYNTHETIC_MERCHANTS = [
  'Cafe Example',
  'Shop Example',
  'Example Landlord',
  'Example Wallet',
  'Missing Example Shop',
  'Example Space',
  'Example Family Plan',
  'Example Insurer',
  'Example Carrier'
] as const;

export const SYNTHETIC_PATTERNS = [
  'example wallet',
  'Example Space',
  'Example Landlord',
  'Example Insurer',
  'Example Carrier',
  'Example Family Plan'
] as const;

export const SYNTHETIC_CATEGORY_CONFIG = {
  columns: [
    { column: 'A', header: 'Year', group: null, role: 'year' },
    { column: 'B', header: 'Date', group: null, role: 'month_date' },
    { column: 'C', header: 'Snacks', group: 'Meals', role: 'leaf_category' },
    { column: 'D', header: 'Purchases', group: 'Shopping', role: 'leaf_category' },
    { column: 'E', header: 'Rent', group: 'Living', role: 'leaf_category' },
    { column: 'F', header: 'Coverage', group: 'Protection', role: 'leaf_category' },
    { column: 'G', header: 'Mobile', group: 'Devices', role: 'leaf_category' },
    { column: 'H', header: 'Events', group: 'Fun', role: 'leaf_category' }
  ],
  tierGroups: {
    need: ['Meals', 'Living', 'Protection', 'Devices'],
    want: ['Shopping', 'Fun'],
    gifting: [],
    savings: []
  }
};

export const SYNTHETIC_EXCLUDE_RULES = [
  { pattern: 'example wallet', description: 'Synthetic wallet transfer', kind: 'transfer' }
];

export const SYNTHETIC_OWN_ACCOUNTS = ['Example Space'];

export const SYNTHETIC_FIXED_BILLS = {
  bills: [
    {
      id: 'example-rent',
      label: 'Example Rent',
      category: 'Living/Rent',
      monthlyAmount: 1000,
      merchantPatterns: ['Example Landlord']
    },
    {
      id: 'example-insurance',
      label: 'Example Insurance',
      category: 'Protection/Coverage',
      monthlyAmount: SYNTHETIC_INSURANCE_CONFIG_CHF,
      renewalMonth: 3,
      periodMonths: 12,
      merchantPatterns: ['Example Insurer']
    },
    {
      id: 'example-phone',
      label: 'Example Phone',
      category: 'Devices/Mobile',
      monthlyAmount: 20,
      activeFrom: '2023-01',
      activeUntil: '2024-05',
      merchantPatterns: ['Example Carrier']
    },
    {
      id: 'example-family',
      label: 'Example Family Plan',
      category: 'Fun/Events',
      monthlyAmount: 15,
      shareOf: true,
      merchantPatterns: ['Example Family Plan']
    }
  ]
};

export type SyntheticFixture = {
  dir: string;
  oldDb: string;
  newDb: string;
  categories: string;
  neonCsv: string;
  neonFlatCsv: string;
  splitwiseCsv: string;
  excludeRules: string;
  ownAccounts: string;
  fixedBills: string;
  month: string;
  laterMonth: string;
  merchants: readonly string[];
};

function neonCsv(cafeMerchant: string): string {
  const header =
    '"Date";"Amount";"Original amount";"Original currency";"Exchange rate";"Description";"Subject";"Category"';
  const rows = [
    ['2024-10-15', '-12.34', cafeMerchant],
    ['2024-10-16', '-20.00', 'Shop Example'],
    ['2024-10-17', '-50.00', 'Example Wallet'],
    ['2024-10-01', '-1000.00', 'Example Landlord'],
    ['2024-10-20', '-40.00', 'Example Space'],
    ['2024-10-12', '-60.00', 'Example Family Plan']
  ];
  const body = rows.map(
    ([date, amount, merchant]) => `${date};${amount};${amount};CHF;1.00;${merchant};item;Food`
  );
  return [header, ...body].join('\n');
}

function splitwiseNewlineCsv(): string {
  return [
    'Date,Description,Category,Cost,Currency,Alex Example,Friend Example',
    '2024-10-15,"Cafe',
    'Example",Food,10.00,CHF,5.00,-5.00'
  ].join('\n');
}

function insertTx(
  db: Database.Database,
  row: {
    id: string;
    date: string;
    source: string;
    merchant: string;
    amount: number;
    category?: string;
    reviewed?: number;
    kind?: string;
    excluded?: number;
    covered?: string;
    description?: string;
    fileRowIndex: number;
  }
): void {
  db.prepare(
    `INSERT INTO transactions (
      id, date, source, merchant, description, original_amount, original_currency, chf_amount,
      file_row_index, imported_at, category, reviewed, kind, excluded, covered_by_fixed_bill
    ) VALUES (?, ?, ?, ?, ?, ?, 'CHF', ?, ?, '2024-10-20T08:00:00.000Z', ?, ?, ?, ?, ?)`
  ).run(
    row.id,
    row.date,
    row.source,
    row.merchant,
    row.description ?? null,
    row.amount,
    row.amount,
    row.fileRowIndex,
    row.category ?? null,
    row.reviewed ?? 0,
    row.kind ?? null,
    row.excluded ?? 0,
    row.covered ?? null
  );
}

export function buildSyntheticLegacy(dir: string): SyntheticFixture {
  mkdirSync(dir, { recursive: true });
  const oldDb = join(dir, 'old.sqlite');
  const newDb = join(dir, 'new.sqlite');
  const categories = join(dir, 'synthetic-legacy-categories.json');
  const neonPath = join(dir, 'neon-synthetic.csv');
  const neonFlatPath = join(dir, 'neon-synthetic-flat.csv');
  const splitwisePath = join(dir, 'splitwise-synthetic.csv');
  const excludeRules = join(dir, 'synthetic-exclude-rules.json');
  const ownAccounts = join(dir, 'synthetic-own-accounts.json');
  const fixedBills = join(dir, 'synthetic-fixed-bills.json');

  writeFileSync(categories, `${JSON.stringify(SYNTHETIC_CATEGORY_CONFIG, null, 2)}\n`);
  writeFileSync(neonPath, `${neonCsv('"Cafe\nExample"')}\n`);
  writeFileSync(neonFlatPath, `${neonCsv('Cafe Example')}\n`);
  writeFileSync(splitwisePath, `${splitwiseNewlineCsv()}\n`);
  writeFileSync(excludeRules, `${JSON.stringify(SYNTHETIC_EXCLUDE_RULES, null, 2)}\n`);
  writeFileSync(ownAccounts, `${JSON.stringify(SYNTHETIC_OWN_ACCOUNTS, null, 2)}\n`);
  writeFileSync(fixedBills, `${JSON.stringify(SYNTHETIC_FIXED_BILLS, null, 2)}\n`);

  const db = new Database(oldDb);
  db.pragma('foreign_keys = ON');
  db.exec(OLD_SCHEMA_SQL);

  insertTx(db, {
    id: 'neo-aabbcc01',
    date: '2024-10-15',
    source: 'neon',
    merchant: 'Cafe Example',
    amount: 12.34,
    category: 'Meals/Snacks',
    reviewed: 1,
    fileRowIndex: 1
  });
  insertTx(db, {
    id: 'neo-aabbcc02',
    date: '2024-10-16',
    source: 'neon',
    merchant: 'Shop Example',
    amount: 20,
    category: 'Shopping/Purchases',
    reviewed: 1,
    fileRowIndex: 2
  });
  db.prepare(
    'INSERT INTO transaction_splits (transaction_id, category, chf_amount) VALUES (?, ?, ?)'
  ).run('neo-aabbcc02', 'Meals/Snacks', 8);
  db.prepare(
    'INSERT INTO transaction_splits (transaction_id, category, chf_amount) VALUES (?, ?, ?)'
  ).run('neo-aabbcc02', 'Shopping/Purchases', 12);
  insertTx(db, {
    id: 'neo-aabbcc03',
    date: '2024-10-17',
    source: 'neon',
    merchant: 'Example Wallet',
    amount: 50,
    kind: 'transfer',
    excluded: 1,
    fileRowIndex: 3
  });
  insertTx(db, {
    id: 'neo-aabbcc04',
    date: '2024-10-01',
    source: 'neon',
    merchant: 'Example Landlord',
    amount: 1000,
    category: 'Living/Rent',
    covered: 'Example Rent',
    fileRowIndex: 4
  });
  insertTx(db, {
    id: 'neo-aabbcc06',
    date: '2024-10-20',
    source: 'neon',
    merchant: 'Example Space',
    amount: 40,
    kind: 'transfer',
    excluded: 1,
    fileRowIndex: 5
  });
  insertTx(db, {
    id: 'neo-aabbcc07',
    date: '2024-10-12',
    source: 'neon',
    merchant: 'Example Family Plan',
    amount: 60,
    category: 'Fun/Events',
    covered: 'Example Family Plan',
    fileRowIndex: 6
  });
  insertTx(db, {
    id: 'fixed:example-rent:2024-10',
    date: '2024-10-15',
    source: 'fixed',
    merchant: 'Example Rent',
    amount: 1000,
    category: 'Living/Rent',
    reviewed: 1,
    fileRowIndex: 0
  });
  insertTx(db, {
    id: 'fixed:example-insurance:2024-10',
    date: '2024-10-15',
    source: 'fixed',
    merchant: 'Example Insurance',
    amount: SYNTHETIC_INSURANCE_OLD_CHF,
    category: 'Protection/Coverage',
    reviewed: 1,
    fileRowIndex: 0
  });
  insertTx(db, {
    id: 'fixed:example-family:2024-10',
    date: '2024-10-15',
    source: 'fixed',
    merchant: 'Example Family Plan',
    amount: 15,
    category: 'Fun/Events',
    reviewed: 1,
    fileRowIndex: 0
  });
  insertTx(db, {
    id: 'twi-aabbcc05',
    date: '2024-10-18',
    source: 'twint',
    merchant: 'Cafe Example',
    amount: 6.5,
    category: 'Meals/Snacks',
    reviewed: 1,
    description: 'manual coffee',
    fileRowIndex: 0
  });
  insertTx(db, {
    id: 'neo-orphan01',
    date: '2024-10-19',
    source: 'neon',
    merchant: 'Missing Example Shop',
    amount: 9.99,
    kind: 'transfer',
    excluded: 1,
    fileRowIndex: 9
  });

  db.prepare(
    `INSERT INTO merchant_memory (normalized_merchant, category, times_used, last_used)
     VALUES ('cafe example', 'Meals/Snacks', 2, '2024-10-20T08:00:00.000Z')`
  ).run();
  db.prepare(
    `INSERT INTO categorization_rules (pattern, category, description)
     VALUES ('cafe example', 'Meals/Snacks', 'synthetic cafe rule')`
  ).run();
  db.close();

  return {
    dir,
    oldDb,
    newDb,
    categories,
    neonCsv: neonPath,
    neonFlatCsv: neonFlatPath,
    splitwiseCsv: splitwisePath,
    excludeRules,
    ownAccounts,
    fixedBills,
    month: SYNTHETIC_MONTH,
    laterMonth: SYNTHETIC_LATER_MONTH,
    merchants: SYNTHETIC_MERCHANTS
  };
}

export function bumpOldCafeAmount(oldDbPath: string, chf: number): void {
  const db = new Database(oldDbPath);
  db.prepare(
    `UPDATE transactions SET original_amount = ?, chf_amount = ? WHERE id = 'neo-aabbcc01'`
  ).run(chf, chf);
  db.close();
}

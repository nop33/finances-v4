import { categoryId, categoryKindOf, isIncome, type Category } from '../../domain/index.js';
import { runInTransaction, type Db } from '../connection.js';
import { ConflictError } from '../types.js';
import type { CategoryKind, Tier } from '../types.js';

export type StoredCategory = {
  id: string;
  group: string;
  leaf: string;
  tier: Tier;
  kind?: CategoryKind;
  active: boolean;
  sheetColumn: string | null;
  userCreated?: boolean;
};

type Row = {
  id: string;
  group: string;
  leaf: string;
  tier: Tier;
  kind: CategoryKind;
  active: number;
  sheet_column: string | null;
  user_created: number;
};

const CATEGORY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;
const TIERS = new Set<Tier>(['need', 'want', 'gifting', 'savings']);

function isTier(value: unknown): value is Tier {
  return typeof value === 'string' && TIERS.has(value as Tier);
}

function slugPart(value: string): string {
  const slug = value.replace(/[^A-Za-z0-9._/-]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'x';
}

export function categoryIdFromGroupLeaf(group: string, leaf: string): string {
  const raw = `${group}/${leaf}`;
  if (CATEGORY_ID_RE.test(raw)) return categoryId(raw);
  return categoryId(`${slugPart(group)}/${slugPart(leaf)}`);
}

export function columnIndex(letter: string): number {
  let n = 0;
  for (const ch of letter.toUpperCase()) {
    if (ch < 'A' || ch > 'Z') return Number.POSITIVE_INFINITY;
    n = n * 26 + (ch.charCodeAt(0) - 64);
  }
  return n;
}

export function columnLetter(n: number): string {
  let s = '';
  let x = n;
  while (x > 0) {
    x -= 1;
    s = String.fromCharCode(65 + (x % 26)) + s;
    x = Math.floor(x / 26);
  }
  return s;
}

/** Next spreadsheet letter after the highest mapped leaf; never below C. */
export function nextSheetColumn(rows: readonly StoredCategory[]): string {
  let max = 2;
  for (const row of rows) {
    if (!row.sheetColumn) continue;
    const index = columnIndex(row.sheetColumn);
    if (Number.isFinite(index) && index > max) max = index;
  }
  return columnLetter(max + 1);
}

function mapRow(row: Row): StoredCategory {
  return {
    id: row.id,
    group: row.group,
    leaf: row.leaf,
    tier: row.tier,
    kind: row.kind,
    active: row.active === 1,
    sheetColumn: row.sheet_column,
    userCreated: row.user_created === 1
  };
}

const CATEGORY_SELECT =
  'SELECT id, "group", leaf, tier, kind, active, sheet_column, user_created FROM category';

export function listCategories(db: Db): StoredCategory[] {
  return (db.prepare(`${CATEGORY_SELECT} ORDER BY id`).all() as Row[]).map(mapRow);
}

export function getCategory(db: Db, id: string): StoredCategory | undefined {
  const row = db.prepare(`${CATEGORY_SELECT} WHERE id = ?`).get(id) as Row | undefined;
  return row ? mapRow(row) : undefined;
}

export function upsertCategory(db: Db, input: StoredCategory): StoredCategory {
  categoryId(input.id);
  const existing = getCategory(db, input.id);
  if (existing) return existing;
  const userCreated = input.userCreated ? 1 : 0;
  const kind = input.kind ?? categoryKindOf(input.id);
  db.prepare(
    `INSERT INTO category (id, "group", leaf, tier, kind, active, sheet_column, user_created)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    input.id,
    input.group,
    input.leaf,
    input.tier,
    kind,
    input.active ? 1 : 0,
    input.sheetColumn,
    userCreated
  );
  return { ...input, kind, userCreated: userCreated === 1 };
}

export function updateCategoryTiers(
  db: Db,
  tiers: Readonly<Record<string, Tier>>
): StoredCategory[] {
  return runInTransaction(db, () => {
    const ids = Object.keys(tiers);
    const missing: string[] = [];
    for (const id of ids) {
      if (!isTier(tiers[id])) throw new Error(`invalid tier: ${String(tiers[id])}`);
      if (!getCategory(db, id)) missing.push(id);
    }
    if (missing.length > 0) throw new Error(`category not found: ${missing.join(', ')}`);

    const update = db.prepare('UPDATE category SET tier = ? WHERE id = ?');
    for (const id of ids) {
      update.run(tiers[id], id);
    }
    return listCategories(db);
  });
}

export function createUserLeaf(db: Db, input: { group: string; leaf: string }): StoredCategory {
  const group = input.group.trim();
  const leaf = input.leaf.trim();
  if (!group) throw new Error('invalid category group');
  if (!leaf) throw new Error('invalid category name');

  const rows = listCategories(db);
  const siblings = rows.filter((row) => row.group === group);
  if (siblings.length === 0) throw new Error('invalid category group');
  if (siblings.some((row) => row.leaf.toLowerCase() === leaf.toLowerCase())) {
    throw new ConflictError('duplicate category in group');
  }

  const kind = siblings[0]!.kind ?? categoryKindOf(siblings[0]!.id);
  const created: StoredCategory = {
    id: categoryIdFromGroupLeaf(group, leaf),
    group,
    leaf,
    tier: siblings[0]!.tier,
    kind,
    active: true,
    sheetColumn: kind === 'income' || isIncome(siblings[0]!.id) ? null : nextSheetColumn(rows),
    userCreated: true
  };
  if (getCategory(db, created.id)) throw new ConflictError('duplicate category in group');

  try {
    return upsertCategory(db, created);
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (message.includes('UNIQUE constraint failed')) {
      throw new ConflictError('duplicate category in group');
    }
    throw err;
  }
}

export function toDomainCategories(rows: readonly StoredCategory[]): Category[] {
  return rows.map((row) => ({
    id: categoryId(row.id),
    group: row.group,
    leaf: row.leaf,
    tier: row.tier,
    kind: row.kind ?? categoryKindOf(row.id),
    active: row.active
  }));
}

export function sheetColumnMap(rows: readonly StoredCategory[]): { [categoryId: string]: string } {
  const cols: { [categoryId: string]: string } = {};
  for (const row of rows) {
    if (row.sheetColumn) cols[row.id] = row.sheetColumn;
  }
  return cols;
}

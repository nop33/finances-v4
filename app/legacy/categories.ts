import { readFileSync } from 'node:fs';
import { categoryId, type Tier } from '../domain/index.js';
import type { StoredCategory } from '../store/index.js';

type CategoryConfig = {
  columns?: Array<{
    column?: string;
    group?: string | null;
    header: string;
    role: string;
  }>;
  tierGroups?: {
    need?: string[];
    want?: string[];
    gifting?: string[];
    savings?: string[];
  };
};

const CATEGORY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;

function slugPart(value: string): string {
  const slug = value.replace(/[^A-Za-z0-9._/-]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'x';
}

export function categoryIdFromGroupLeaf(group: string, leaf: string): string {
  const raw = `${group}/${leaf}`;
  if (CATEGORY_ID_RE.test(raw)) return categoryId(raw);
  return categoryId(`${slugPart(group)}/${slugPart(leaf)}`);
}

function tierOf(group: string, tiers: NonNullable<CategoryConfig['tierGroups']>): Tier {
  if ((tiers.need ?? []).includes(group)) return 'need';
  if ((tiers.gifting ?? []).includes(group)) return 'gifting';
  if ((tiers.savings ?? []).includes(group)) return 'savings';
  return 'want';
}

export function loadCategoryConfig(path: string): StoredCategory[] {
  let parsed: CategoryConfig;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8')) as CategoryConfig;
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === 'ENOENT') throw new Error(`category config not found: ${path}`);
    throw err;
  }
  const tiers = parsed.tierGroups ?? {};
  const out: StoredCategory[] = [];
  const seen = new Set<string>();
  for (const col of parsed.columns ?? []) {
    if (col.role !== 'leaf_category' || !col.group) continue;
    const id = categoryIdFromGroupLeaf(col.group, col.header);
    if (seen.has(id)) throw new Error(`duplicate category id ${id}`);
    seen.add(id);
    out.push({
      id,
      group: col.group,
      leaf: col.header,
      tier: tierOf(col.group, tiers),
      active: true,
      sheetColumn: col.column ?? null
    });
  }
  return out;
}

export function categoryLookup(rows: readonly StoredCategory[]): {
  byId: Map<string, StoredCategory>;
  byName: Map<string, StoredCategory>;
} {
  const byId = new Map<string, StoredCategory>();
  const byName = new Map<string, StoredCategory>();
  for (const row of rows) {
    byId.set(row.id, row);
    byName.set(`${row.group}/${row.leaf}`, row);
  }
  return { byId, byName };
}

export function resolveCategoryId(
  name: string | null | undefined,
  lookup: { byId: Map<string, StoredCategory>; byName: Map<string, StoredCategory> }
): string | undefined {
  if (!name) return undefined;
  return lookup.byId.get(name)?.id ?? lookup.byName.get(name)?.id;
}

import { categoryId } from '../../domain/index.js';
import type { CategorisationRule } from '../../domain/suggest.js';
import type { ExcludeRule, PatternMatch } from '../../domain/exclude.js';
import type { ExcludeReason } from '../../domain/types.js';
import type { Db } from '../connection.js';

export type StoredExcludeRule = ExcludeRule & { id: string; match: PatternMatch };

export type StoredCategorisationRule = CategorisationRule & {
  id: string;
  description?: string;
};

type ExcludeRow = {
  id: string;
  pattern: string;
  label: string;
  reason: ExcludeReason;
  match_mode: PatternMatch;
};

type CategoryRow = {
  id: string;
  pattern: string;
  category_id: string;
  description: string | null;
};

function mapExclude(row: ExcludeRow): StoredExcludeRule {
  return {
    id: row.id,
    pattern: row.pattern,
    label: row.label,
    reason: row.reason,
    match: row.match_mode
  };
}

function mapCategorisation(row: CategoryRow): StoredCategorisationRule {
  const rule: StoredCategorisationRule = {
    id: row.id,
    pattern: row.pattern,
    category: categoryId(row.category_id)
  };
  if (row.description != null) rule.description = row.description;
  return rule;
}

export function listExcludeRules(db: Db): StoredExcludeRule[] {
  return (db.prepare(
    'SELECT id, pattern, label, reason, match_mode FROM exclude_rule ORDER BY id'
  ).all() as ExcludeRow[]).map(mapExclude);
}

export function saveExcludeRule(db: Db, rule: StoredExcludeRule): StoredExcludeRule {
  const match = rule.match ?? 'contains';
  db.prepare(
    `INSERT INTO exclude_rule (id, pattern, label, reason, match_mode)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       pattern = excluded.pattern,
       label = excluded.label,
       reason = excluded.reason,
       match_mode = excluded.match_mode`
  ).run(rule.id, rule.pattern, rule.label, rule.reason, match);
  return { ...rule, match };
}

export function deleteExcludeRule(db: Db, id: string): void {
  db.prepare('DELETE FROM exclude_rule WHERE id = ?').run(id);
}

export function listCategorisationRules(db: Db): StoredCategorisationRule[] {
  return (db.prepare(
    'SELECT id, pattern, category_id, description FROM categorisation_rule ORDER BY id'
  ).all() as CategoryRow[]).map(mapCategorisation);
}

export function saveCategorisationRule(db: Db, rule: StoredCategorisationRule): StoredCategorisationRule {
  db.prepare(
    `INSERT INTO categorisation_rule (id, pattern, category_id, description)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       pattern = excluded.pattern,
       category_id = excluded.category_id,
       description = excluded.description`
  ).run(rule.id, rule.pattern, rule.category, rule.description ?? null);
  return rule;
}

export function deleteCategorisationRule(db: Db, id: string): void {
  db.prepare('DELETE FROM categorisation_rule WHERE id = ?').run(id);
}

export function toExcludeRules(rows: readonly StoredExcludeRule[]): ExcludeRule[] {
  return rows.map(({ pattern, label, reason, match }) => ({ pattern, label, reason, match }));
}

export function toCategorisationRules(rows: readonly StoredCategorisationRule[]): CategorisationRule[] {
  return rows.map(({ pattern, category }) => ({ pattern, category }));
}

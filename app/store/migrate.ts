import type Database from 'better-sqlite3';
import { MIGRATIONS } from './migrations.js';

export function migrate(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migration (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      applied_at TEXT NOT NULL
    )
  `);

  const applied = new Set(
    (db.prepare('SELECT id FROM schema_migration').all() as Array<{ id: number }>).map((row) => row.id)
  );

  const apply = db.transaction(() => {
    const insert = db.prepare(
      'INSERT INTO schema_migration (id, name, applied_at) VALUES (?, ?, ?)'
    );
    for (const migration of MIGRATIONS) {
      if (applied.has(migration.id)) continue;
      db.exec(migration.sql);
      insert.run(migration.id, migration.name, new Date().toISOString());
    }
  });
  apply();
}

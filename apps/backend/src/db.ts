import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { env } from './config.js';
import { withRetry } from './retry.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, '../migrations');

export const pool = new Pool({
  connectionString: env.databaseUrl,
});

pool.on('error', (err) => {
  console.error('Database pool error', err);
});

export const query = async <T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<QueryResult<T>> => withRetry(() => pool.query<T>(text, params));

const useClient = async <T>(action: (client: PoolClient) => Promise<T>) => {
  const client = await withRetry(() => pool.connect());
  try {
    return await action(client);
  } finally {
    client.release();
  }
};

const migrationFiles = async () =>
  fs.promises
    .readdir(migrationsDir)
    .then((files) =>
      files
        .filter((name) => name.endsWith('.sql'))
        .sort(),
    )
    .catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return [];
      throw err;
    });

const applyMigration = async (id: string, sql: string) =>
  withRetry(
    () =>
      useClient(async (client) => {
        await client.query('BEGIN');
        try {
          await client.query(sql);
          await client.query('INSERT INTO schema_migrations (id, applied_at) VALUES ($1, NOW())', [id]);
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw err;
        }
      }),
    { attempts: 3, baseMs: 200, maxMs: 3000 },
  );

const ensureMigrationsTable = async () => {
  await query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
};

const runMigrations = async () => {
  await ensureMigrationsTable();
  const appliedRows = await query<{ id: string }>('SELECT id FROM schema_migrations');
  const applied = new Set(appliedRows.rows.map((row) => row.id));
  const files = await migrationFiles();
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await fs.promises.readFile(path.join(migrationsDir, file), 'utf8');
    await applyMigration(file, sql);
  }
};

const waitForDatabase = async () => {
  await query('SELECT 1');
};

export const ensureDatabase = async () => {
  await waitForDatabase();
  await runMigrations();
};

export const checkDatabase = async () => {
  try {
    await waitForDatabase();
    return true;
  } catch (err) {
    console.error('Database connectivity check failed', err);
    return false;
  }
};

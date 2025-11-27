import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load .env from backend directory so it works regardless of cwd
dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config();

type Env = {
  port: number;
  databaseUrl: string;
  redisUrl: string;
};

const parseNumber = (value: string | undefined, fallback: number): number => {
  const num = value ? Number(value) : NaN;
  return Number.isFinite(num) ? num : fallback;
};

export const env: Env = {
  port: parseNumber(process.env.PORT, 3001),
  databaseUrl: process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/workflowing',
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
};

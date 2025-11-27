const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type RetryOptions = {
  attempts?: number;
  baseMs?: number;
  maxMs?: number;
};

const transientCodes = new Set([
  '57P01', // admin shutdown
  '57P02', // crash shutdown
  '57P03', // cannot connect now
  '53300', // too many connections
  '53400', // configuration limit exceeded
  '08006', // connection failure
  'ECONNRESET',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EPIPE',
]);

const transientMessages = [
  'Connection terminated unexpectedly',
  'terminating connection due to administrator command',
  'write EPIPE',
  'server closed the connection unexpectedly',
];

const isRetryableError = (err: unknown) => {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: string }).code;
  if (typeof code === 'string' && transientCodes.has(code)) return true;
  const message = (err as { message?: string }).message;
  if (typeof message === 'string') {
    return transientMessages.some((text) => message.includes(text));
  }
  return false;
};

export const withRetry = async <T>(
  operation: () => Promise<T>,
  options?: RetryOptions,
  attempt = 1,
): Promise<T> => {
  const attempts = options?.attempts ?? 5;
  const baseMs = options?.baseMs ?? 100;
  const maxMs = options?.maxMs ?? 2000;
  return operation().catch(async (err) => {
    if (!isRetryableError(err)) throw err;
    if (attempt >= attempts) throw err;
    const delay = Math.min(baseMs * 2 ** (attempt - 1), maxMs);
    await wait(delay);
    return withRetry(operation, options, attempt + 1);
  });
};

export const retryableError = isRetryableError;

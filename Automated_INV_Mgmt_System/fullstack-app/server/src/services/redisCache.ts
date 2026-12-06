import { createClient, type RedisClientType } from 'redis';

let client: RedisClientType | null = null;
let connection: Promise<void> | null = null;

function getClient() {
  if (!process.env.REDIS_URL) return null;
  if (!client) {
    client = createClient({ url: process.env.REDIS_URL });
    client.on('error', error => console.error('Redis cache error:', error.message));
  }
  return client;
}

async function connectedClient() {
  const redis = getClient();
  if (!redis) return null;
  if (!redis.isOpen) {
    connection ??= redis.connect().then(() => undefined).catch(error => {
      connection = null;
      console.error('Redis unavailable; continuing without cache:', error.message);
    });
    await connection;
  }
  return redis.isReady ? redis : null;
}

export async function getCached<T>(key: string): Promise<T | null> {
  try {
    const redis = await connectedClient();
    const value = redis ? await redis.get(key) : null;
    return value ? JSON.parse(value) as T : null;
  } catch {
    return null;
  }
}

export async function setCached(key: string, value: unknown, ttlSeconds = 30) {
  try {
    const redis = await connectedClient();
    if (redis) await redis.set(key, JSON.stringify(value), { EX: ttlSeconds });
  } catch {
    // Cache failures must never fail an inventory request.
  }
}

export async function invalidateItemCache() {
  try {
    const redis = await connectedClient();
    if (!redis) return;
    const keys = await redis.keys('aims:items:*');
    if (keys.length) await redis.del(keys);
  } catch {
    // Cache invalidation is best effort; PostgreSQL remains authoritative.
  }
}

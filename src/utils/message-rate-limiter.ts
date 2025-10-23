import { messageThreshold } from '@/config';
import { redis, redisKeys } from '@/lib/kv';
import { createLogger } from '@/lib/logger';

const logger = createLogger('message-rate-limiter');

async function getMessageCount(ctxId: string): Promise<number> {
  try {
    const key = redisKeys.messageCount(ctxId);
    const n = await redis.get(key);
    return n ? Number(n) : 0;
  } catch (err) {
    // Redis unavailable - return 0 (no messages counted)
    logger.debug(
      'Failed to get message count (Redis unavailable), defaulting to 0'
    );
    return 0;
  }
}

async function incrementMessageCount(ctxId: string): Promise<number> {
  try {
    const key = redisKeys.messageCount(ctxId);
    const pipeline = redis.pipeline();
    pipeline.incr(key);
    pipeline.expire(key, 3600);

    const results = await pipeline.exec();
    const n = (results?.[0] as [unknown, number])?.[1];
    return n || 1;
  } catch (err) {
    // Redis unavailable - return 1 (simulate first message)
    logger.debug(
      'Failed to increment message count (Redis unavailable), defaulting to 1'
    );
    return 1;
  }
}

export async function resetMessageCount(ctxId: string): Promise<void> {
  try {
    await redis.del(redisKeys.messageCount(ctxId));
  } catch (err) {
    // Redis unavailable - silently ignore
    logger.debug('Failed to reset message count (Redis unavailable)');
  }
}

export async function checkMessageQuota(ctxId: string): Promise<{
  count: number;
  hasQuota: boolean;
}> {
  const count = await getMessageCount(ctxId);
  return {
    count,
    hasQuota: count < messageThreshold,
  };
}

export async function handleMessageCount(
  ctxId: string,
  willReply: boolean
): Promise<number> {
  try {
    const key = redisKeys.messageCount(ctxId);

    if (willReply) {
      await redis.del(key);
      return 0;
    } else {
      return await incrementMessageCount(ctxId);
    }
  } catch (err) {
    // Redis unavailable - return safe defaults
    logger.debug('Failed to handle message count (Redis unavailable)');
    return willReply ? 0 : 1;
  }
}

import { keywords, messageThreshold } from '@/config';
import { storeMessage } from '@/lib/database/messages';
import { ratelimit, redisKeys } from '@/lib/kv';
import { getMessagesByChannel } from '@/lib/queries';
import { buildChatContext } from '@/utils/context';
import {
  checkMessageQuota,
  handleMessageCount,
  resetMessageCount,
} from '@/utils/message-rate-limiter';
import { Message } from 'discord.js-selfbot-v13';
import { assessRelevance } from './utils/relevance';
import { generateResponse } from './utils/respond';

import { createLogger } from '@/lib/logger';

import { handleFetchMessages } from '@/handlers/fetch-messages-handler';
import { logReply } from '@/utils/log';
import { getTrigger } from '@/utils/triggers';

const logger = createLogger('events:message');

export const name = 'messageCreate';
export const once = false;

async function canReply(ctxId: string): Promise<boolean> {
  const { success } = await ratelimit.limit(redisKeys.channelCount(ctxId));
  if (!success) {
    logger.info(`[${ctxId}] Rate limit hit. Skipping reply.`);
  }
  return success;
}

async function onSuccess(message: Message) {
  const messages = await getMessagesByChannel({
    channel: message.channel,
    limit: 5,
  });

  const data = messages
    .map((msg) => `${msg.author.username}: ${msg.content}`)
    .join('\n');
  const metadata = {
    type: 'chat' as const,
    context: data,
    createdAt: Date.now(),
    lastRetrievalTime: Date.now(),
    guild: {
      id: message.guild?.id ?? null,
      name: message.guild?.name ?? null,
    },
    channel: {
      id: message.channel.id,
      name: message.channel.type === 'DM' ? 'DM' : message.channel.name ?? '',
    },
  };

  await addMemory(data, metadata);
}

export async function execute(message: Message) {
  if (message.author.bot) return;
  if (message.author.id === message.client.user?.id) return;

  // Store message in PostgreSQL database
  try {
    await storeMessage(message);
  } catch (error) {
    logger.error(
      { error, messageId: message.id },
      'Failed to store message in database'
    );
    // Continue processing even if database storage fails
  }

  const { content, client, guild, author } = message;

  // Handle !fetch-messages command
  if (content.startsWith('!fetch-messages')) {
    const args = content.slice('!fetch-messages'.length).trim().split(/\s+/);
    await handleFetchMessages(message, args);
    return;
  }

  const isDM = !guild;
  const ctxId = isDM ? `dm:${author.id}` : guild.id;

  if (!(await canReply(ctxId))) return;

  const botId = client.user?.id;
  const trigger = await getTrigger(message, keywords, botId);

  if (trigger.type) {
    await resetMessageCount(ctxId);
    logger.info(`[${ctxId}] Triggered by ${trigger.type}`, {
      message: `${author.username}: ${content}`,
    });

    const { messages, hints } = await buildChatContext(message);
    const result = await generateResponse(message, messages, hints);
    logReply(ctxId, author.username, result, 'trigger');
    if (result.success && result.toolCalls) {
      await onSuccess(message);
    }
    return;
  }

  const { count: idleCount, hasQuota } = await checkMessageQuota(ctxId);

  if (!hasQuota) {
    logger.debug(
      `[${ctxId}] Quota exhausted (${idleCount}/${messageThreshold})`
    );
    return;
  }

  const { messages, hints } = await buildChatContext(message);
  const { probability, reason } = await assessRelevance(
    message,
    messages,
    hints
  );
  logger.info(
    { reason, probability, message: `${author.username}: ${content}` },
    `[${ctxId}] Relevance check`
  );

  const willReply = probability > 0.999;
  await handleMessageCount(ctxId, willReply);

  if (!willReply) {
    logger.debug(`[${ctxId}] Low relevance — ignoring`);
    return;
  }

  logger.info(`[${ctxId}] Replying (relevance: ${probability.toFixed(2)})`, {
    message: `${author.username}: ${content}`,
  });
  const result = await generateResponse(message, messages, hints);
  logReply(ctxId, author.username, result, 'relevance');
  if (result.success && result.toolCalls) {
    await onSuccess(message, result.toolCalls);
  }
}

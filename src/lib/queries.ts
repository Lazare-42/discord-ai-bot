import {
  NewsChannel,
  StageChannel,
  TextChannel,
  ThreadChannel,
  VoiceChannel,
  type Channel,
  type Message as DiscordMessage,
  type Guild,
} from 'discord.js-selfbot-v13';
import { createLogger } from './logger';

export async function getMessagesByChannel({
  channel,
  limit,
}: {
  channel: DiscordMessage['channel'];
  limit?: number;
}) {
  try {
    const messages = await channel.messages.fetch({ limit: limit ?? 100 });
    const sorted = messages.sort(
      (a, b) => a.createdTimestamp - b.createdTimestamp
    );
    return sorted;
  } catch (error) {
    console.error('Failed to get messages by chat id from database', error);
    throw error;
  }
}

export function getChannelName(channel: Channel): string {
  if (
    channel instanceof TextChannel ||
    channel instanceof NewsChannel ||
    channel instanceof VoiceChannel ||
    channel instanceof StageChannel ||
    channel instanceof ThreadChannel
  ) {
    return channel.name;
  }

  return 'N/A';
}

const logger = createLogger('queries');

/**
 * Delay helper for rate limiting
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Check if a channel is a text-based channel
 */
function isTextBasedChannel(
  channel: Channel
): channel is TextChannel | NewsChannel | ThreadChannel {
  return (
    channel instanceof TextChannel ||
    channel instanceof NewsChannel ||
    channel instanceof ThreadChannel
  );
}

export interface DateRangeOptions {
  after?: string; // Snowflake ID
  before?: string; // Snowflake ID
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export interface FetchMessagesOptions extends DateRangeOptions {
  channel: TextChannel | NewsChannel | ThreadChannel;
  delay?: number; // Delay between requests in ms (default: 1000)
  onProgress?: (count: number) => void; // Progress callback
}

/**
 * Fetch ALL messages from a channel within a date range with pagination
 * This will make multiple requests to handle the 100 message limit per request
 */
export async function fetchAllMessagesInRange({
  channel,
  after,
  before,
  delay = 1000,
  onProgress,
}: FetchMessagesOptions): Promise<DiscordMessage[]> {
  const allMessages: DiscordMessage[] = [];
  let lastMessageId: string | undefined = before;
  let hasMore = true;

  logger.info(
    `Starting message fetch for channel ${channel.name} (${channel.id})`
  );

  while (hasMore) {
    try {
      const options: { limit: number; before?: string; after?: string } = {
        limit: 100,
      };

      if (lastMessageId) {
        options.before = lastMessageId;
      }
      if (after) {
        options.after = after;
      }

      const messages = await channel.messages.fetch(options);

      if (messages.size === 0) {
        hasMore = false;
        break;
      }

      // Convert Collection to array and add to our results
      const messagesArray = Array.from(messages.values());
      allMessages.push(...messagesArray);

      // Update progress
      if (onProgress) {
        onProgress(allMessages.length);
      }

      // Get the oldest message ID for the next iteration
      const oldestMessage = messagesArray.reduce((oldest, msg) =>
        msg.createdTimestamp < oldest.createdTimestamp ? msg : oldest
      );

      // If we have an 'after' filter and the oldest message is older than it, stop
      if (after && oldestMessage.id <= after) {
        hasMore = false;
        break;
      }

      // If we got less than 100 messages, we've reached the end
      if (messages.size < 100) {
        hasMore = false;
        break;
      }

      lastMessageId = oldestMessage.id;

      // Rate limiting delay
      if (hasMore && delay > 0) {
        await sleep(delay);
      }
    } catch (error) {
      logger.error(`Error fetching messages from ${channel.name}: ${error}`);
      throw error;
    }
  }

  // Sort messages chronologically
  allMessages.sort((a, b) => a.createdTimestamp - b.createdTimestamp);

  logger.info(`Fetched ${allMessages.length} messages from ${channel.name}`);

  return allMessages;
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export interface FetchGuildMessagesOptions extends DateRangeOptions {
  guild: Guild;
  delay?: number; // Delay between channel requests in ms (default: 2000)
  channelDelay?: number; // Delay between message batch requests in ms (default: 1000)
  onChannelStart?: (channelName: string, channelId: string) => void;
  onChannelComplete?: (
    channelName: string,
    channelId: string,
    messageCount: number
  ) => void;
  onProgress?: (totalCount: number) => void;
}

export interface GuildMessagesResult {
  messages: DiscordMessage[];
  channelStats: {
    channelId: string;
    channelName: string;
    messageCount: number;
  }[];
  totalMessages: number;
  startTime: Date;
  endTime: Date;
  duration: number; // in milliseconds
}

/**
 * Fetch ALL messages from ALL text channels in a guild within a date range
 * This is a heavy operation and should be used carefully
 */
export async function fetchGuildMessagesInRange({
  guild,
  after,
  before,
  delay = 2000,
  channelDelay = 1000,
  onChannelStart,
  onChannelComplete,
  onProgress,
}: FetchGuildMessagesOptions): Promise<GuildMessagesResult> {
  const startTime = new Date();
  const allMessages: DiscordMessage[] = [];
  const channelStats: {
    channelId: string;
    channelName: string;
    messageCount: number;
  }[] = [];

  logger.info(
    `Starting guild-wide message fetch for ${guild.name} (${guild.id})`
  );

  // Get all text-based channels
  const channels = guild.channels.cache.filter(isTextBasedChannel);

  logger.info(`Found ${channels.size} text channels to process`);

  let channelIndex = 0;
  for (const [channelId, channel] of channels) {
    channelIndex++;
    const channelName = getChannelName(channel);

    try {
      if (onChannelStart) {
        onChannelStart(channelName, channelId);
      }

      logger.info(
        `[${channelIndex}/${channels.size}] Fetching messages from #${channelName}`
      );

      const channelMessages = await fetchAllMessagesInRange({
        channel,
        after,
        before,
        delay: channelDelay,
      });

      allMessages.push(...channelMessages);

      channelStats.push({
        channelId,
        channelName,
        messageCount: channelMessages.length,
      });

      if (onChannelComplete) {
        onChannelComplete(channelName, channelId, channelMessages.length);
      }

      if (onProgress) {
        onProgress(allMessages.length);
      }

      // Delay between channels to avoid rate limits
      if (channelIndex < channels.size && delay > 0) {
        await sleep(delay);
      }
    } catch (error) {
      logger.error(`Failed to fetch messages from #${channelName}: ${error}`);
      // Continue with other channels even if one fails
      channelStats.push({
        channelId,
        channelName,
        messageCount: 0,
      });
    }
  }

  // Sort all messages chronologically
  allMessages.sort((a, b) => a.createdTimestamp - b.createdTimestamp);

  const endTime = new Date();
  const duration = endTime.getTime() - startTime.getTime();

  logger.info(
    `Completed guild-wide fetch: ${allMessages.length} total messages in ${duration}ms`
  );

  return {
    messages: allMessages,
    channelStats,
    totalMessages: allMessages.length,
    startTime,
    endTime,
    duration,
  };
}

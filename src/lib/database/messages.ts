import { createLogger } from '@/lib/logger';
import type { Message } from 'discord.js-selfbot-v13';
import { pool } from './index';

const logger = createLogger('database:messages');

export interface StoredMessage {
  message_id: string;
  platform: string;
  sender: {
    contactId: string;
    username: string;
    displayName?: string;
    avatarUrl?: string;
  };
  recipients: {
    contactId: string;
    username: string;
    displayName?: string;
    avatarUrl?: string;
  }[];
  content: {
    text?: string;
    attachments?: Array<{
      id: string;
      filename: string;
      url: string;
      contentType: string;
      size: number;
    }>;
    embeds?: Array<{
      title?: string;
      description?: string;
      url?: string;
      color?: number;
    }>;
  };
  metadata: {
    channelId: string;
    channelName?: string;
    guildId?: string;
    guildName?: string;
    isDM: boolean;
    messageType: string;
    replyTo?: string;
    mentions?: string[];
    reactions?: Array<{
      emoji: string;
      count: number;
      users: string[];
    }>;
  };
  timestamp: Date;
  received_at?: Date;
}

export async function storeMessage(discordMessage: Message): Promise<void> {
  try {
    logger.debug(
      { messageId: discordMessage.id },
      'Attempting to store message'
    );
    const client = await pool.connect();

    const storedMessage: StoredMessage = {
      message_id: discordMessage.id,
      platform: 'discord',
      sender: {
        contactId: discordMessage.author.id,
        username: discordMessage.author.username,
        displayName: discordMessage.author.displayName || undefined,
        avatarUrl: discordMessage.author.avatarURL() || undefined,
      },
      recipients: [], // Will be populated based on channel type
      content: {
        text: discordMessage.content || undefined,
        attachments: discordMessage.attachments.map((attachment) => ({
          id: attachment.id,
          filename: attachment.name,
          url: attachment.url,
          contentType: attachment.contentType || 'unknown',
          size: attachment.size,
        })),
        embeds: discordMessage.embeds.map((embed) => ({
          title: embed.title || undefined,
          description: embed.description || undefined,
          url: embed.url || undefined,
          color: embed.color || undefined,
        })),
      },
      metadata: {
        channelId: discordMessage.channel.id,
        channelName:
          discordMessage.channel.type === 'DM'
            ? 'DM'
            : discordMessage.channel.name || undefined,
        guildId: discordMessage.guild?.id || undefined,
        guildName: discordMessage.guild?.name || undefined,
        isDM: !discordMessage.guild,
        messageType: discordMessage.type.toString(),
        replyTo: discordMessage.reference?.messageId || undefined,
        mentions: Array.from(discordMessage.mentions.users.keys()),
        reactions: [], // Could be populated if needed
      },
      timestamp: discordMessage.createdAt,
      received_at: new Date(),
    };

    // Populate recipients based on channel type
    if (discordMessage.guild) {
      // Guild channel - recipients are all members who can see the channel
      // For now, we'll leave this empty as it's complex to determine
      storedMessage.recipients = [];
    } else {
      // DM channel - recipient is the other user
      const dmChannel = discordMessage.channel;
      if (dmChannel.recipient) {
        storedMessage.recipients = [
          {
            contactId: dmChannel.recipient.id,
            username: dmChannel.recipient.username,
            displayName: dmChannel.recipient.displayName || undefined,
            avatarUrl: dmChannel.recipient.avatarURL() || undefined,
          },
        ];
      }
    }

    const query = `
      INSERT INTO messages (
        message_id, platform, sender, recipients, content, metadata, 
        timestamp, received_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (message_id) DO UPDATE SET
        content = EXCLUDED.content,
        metadata = EXCLUDED.metadata,
        updated_at = CURRENT_TIMESTAMP
    `;

    await client.query(query, [
      storedMessage.message_id,
      storedMessage.platform,
      JSON.stringify(storedMessage.sender),
      JSON.stringify(storedMessage.recipients),
      JSON.stringify(storedMessage.content),
      JSON.stringify(storedMessage.metadata),
      storedMessage.timestamp,
      storedMessage.received_at,
    ]);

    client.release();
    logger.debug(
      { messageId: discordMessage.id },
      'Message stored successfully'
    );
  } catch (error) {
    logger.error(
      { error, messageId: discordMessage.id },
      'Failed to store message'
    );
    throw error;
  }
}

export async function searchMessages(
  query: string,
  limit = 50
): Promise<StoredMessage[]> {
  try {
    const client = await pool.connect();

    const searchQuery = `
      SELECT message_id, platform, sender, recipients, content, metadata, timestamp, received_at
      FROM messages
      WHERE search_vector @@ plainto_tsquery('english', $1)
      ORDER BY ts_rank(search_vector, plainto_tsquery('english', $1)) DESC
      LIMIT $2
    `;

    const result = await client.query(searchQuery, [query, limit]);
    client.release();

    return result.rows.map((row) => ({
      message_id: row.message_id,
      platform: row.platform,
      sender: row.sender,
      recipients: row.recipients,
      content: row.content,
      metadata: row.metadata,
      timestamp: row.timestamp,
      received_at: row.received_at,
    }));
  } catch (error) {
    logger.error({ error, query }, 'Failed to search messages');
    throw error;
  }
}

export async function getMessagesByUser(
  userId: string,
  limit = 50
): Promise<StoredMessage[]> {
  try {
    const client = await pool.connect();

    const query = `
      SELECT message_id, platform, sender, recipients, content, metadata, timestamp, received_at
      FROM messages
      WHERE sender->>'contactId' = $1 OR recipients @> $2
      ORDER BY timestamp DESC
      LIMIT $3
    `;

    const result = await client.query(query, [
      userId,
      JSON.stringify([{ contactId: userId }]),
      limit,
    ]);
    client.release();

    return result.rows.map((row) => ({
      message_id: row.message_id,
      platform: row.platform,
      sender: row.sender,
      recipients: row.recipients,
      content: row.content,
      metadata: row.metadata,
      timestamp: row.timestamp,
      received_at: row.received_at,
    }));
  } catch (error) {
    logger.error({ error, userId }, 'Failed to get messages by user');
    throw error;
  }
}

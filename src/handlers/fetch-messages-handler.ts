import { createLogger } from '@/lib/logger';
import {
  fetchGuildMessagesInRange,
  type GuildMessagesResult,
} from '@/lib/queries';
import { getDateRange } from '@/utils/snowflake';
import { Message } from 'discord.js-selfbot-v13';
import * as fs from 'fs/promises';
import * as path from 'path';

const logger = createLogger('handlers:fetch-messages');

/**
 * Parse date string in YYYY-MM-DD format
 */
function parseDate(dateStr: string): Date | null {
  const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;

  const [, year, month, day] = match;
  if (!year || !month || !day) return null;
  return new Date(parseInt(year), parseInt(month) - 1, parseInt(day));
}

/**
 * Format messages as summary
 */
function formatAsSummary(result: GuildMessagesResult): string {
  const lines: string[] = [];

  lines.push('📊 **Message Fetch Summary**\n');
  lines.push(`📨 Total Messages: **${result.totalMessages.toLocaleString()}**`);
  lines.push(`⏱️  Duration: **${(result.duration / 1000).toFixed(2)}s**`);
  lines.push(
    `📅 Time Range: ${result.startTime.toLocaleDateString()} to ${result.endTime.toLocaleDateString()}\n`
  );

  lines.push('📂 **Channel Breakdown:**');
  const channelsWithMessages = result.channelStats.filter(
    (stat) => stat.messageCount > 0
  );

  if (channelsWithMessages.length === 0) {
    lines.push('_No messages found in the specified date range_');
  } else {
    channelsWithMessages
      .sort((a, b) => b.messageCount - a.messageCount)
      .slice(0, 20) // Top 20 channels
      .forEach((stat, index) => {
        lines.push(
          `${index + 1}. #${
            stat.channelName
          }: ${stat.messageCount.toLocaleString()} messages`
        );
      });

    if (channelsWithMessages.length > 20) {
      lines.push(`_...and ${channelsWithMessages.length - 20} more channels_`);
    }
  }

  return lines.join('\n');
}

/**
 * Format messages as CSV
 */
function formatAsCSV(result: GuildMessagesResult): string {
  const headers = [
    'Timestamp',
    'Date',
    'Time',
    'Channel ID',
    'Channel Name',
    'Author',
    'Author ID',
    'Content',
    'Message ID',
    'Attachments',
  ];

  const rows = result.messages.map((msg) => {
    const date = new Date(msg.createdTimestamp);
    const channelName = 'name' in msg.channel ? msg.channel.name : 'unknown';

    return [
      date.toISOString(),
      date.toLocaleDateString(),
      date.toLocaleTimeString(),
      msg.channel.id,
      channelName,
      msg.author.username,
      msg.author.id,
      msg.content.replace(/"/g, '""').replace(/\n/g, ' '), // Escape quotes and newlines
      msg.id,
      msg.attachments.size > 0
        ? msg.attachments.map((a) => a.url).join('; ')
        : '',
    ];
  });

  const csvContent =
    headers.join(',') +
    '\n' +
    rows.map((row) => row.map((cell) => `"${cell}"`).join(',')).join('\n');

  return csvContent;
}

/**
 * Handle the fetch messages command
 * Usage: !fetch-messages <start-date> [end-date] [format]
 * Example: !fetch-messages 2024-01-15
 * Example: !fetch-messages 2024-01-15 2024-01-20 csv
 */
export async function handleFetchMessages(
  message: Message,
  args: string[]
): Promise<void> {
  if (!message.guild) {
    await message.reply('This command can only be used in a server.');
    return;
  }

  if (args.length === 0) {
    await message.reply(
      '**Usage:** `!fetch-messages <start-date> [end-date] [format]`\n' +
        '**Date format:** YYYY-MM-DD\n' +
        '**Formats:** summary (default), csv, json\n\n' +
        '**Examples:**\n' +
        '• `!fetch-messages 2024-01-15` - Fetch messages from Jan 15, 2024\n' +
        '• `!fetch-messages 2024-01-15 2024-01-20` - Fetch messages from Jan 15-20\n' +
        '• `!fetch-messages 2024-01-15 2024-01-15 csv` - Export as CSV'
    );
    return;
  }

  const startDateStr = args[0];
  if (!startDateStr) {
    await message.reply(
      '❌ Please provide a start date. Usage: `!fetch-messages <start-date>`'
    );
    return;
  }

  const endDateStr =
    args.length > 1 && args[1]?.match(/^\d{4}-\d{2}-\d{2}$/) ? args[1] : null;
  const outputFormat =
    args.length > 1 && !endDateStr
      ? args[1]?.toLowerCase() ?? 'summary'
      : args.length > 2
      ? args[2]?.toLowerCase() ?? 'summary'
      : 'summary';

  const startDate = parseDate(startDateStr);
  if (!startDate) {
    await message.reply(
      '❌ Invalid start date format. Please use YYYY-MM-DD (e.g., 2024-01-15)'
    );
    return;
  }

  let endDate = startDate;
  if (endDateStr) {
    const parsed = parseDate(endDateStr);
    if (!parsed) {
      await message.reply(
        '❌ Invalid end date format. Please use YYYY-MM-DD (e.g., 2024-01-15)'
      );
      return;
    }
    endDate = parsed;
  }

  // Validate format
  if (!['summary', 'csv', 'json'].includes(outputFormat)) {
    await message.reply('❌ Invalid format. Please use: summary, csv, or json');
    return;
  }

  // Set time to end of day for endDate
  const endDateTime = new Date(endDate);
  endDateTime.setHours(23, 59, 59, 999);

  const guildName = message.guild?.name ?? 'Unknown Guild';

  logger.info(
    `[${guildName}] Fetching messages from ${startDate.toISOString()} to ${endDateTime.toISOString()}`
  );

  const { after, before } = getDateRange(startDate, endDateTime);

  let statusMsg;
  try {
    statusMsg = await message.reply(
      `🔍 Starting to fetch messages from **${startDateStr}**${
        endDateStr ? ` to **${endDateStr}**` : ''
      }...\n` +
        `⏳ This may take a while depending on server size. I'll update you on progress.`
    );
  } catch (error) {
    logger.error('Failed to send status message:', error);
    return;
  }

  try {
    let lastUpdate = Date.now();
    let lastCount = 0;

    const result = await fetchGuildMessagesInRange({
      guild: message.guild,
      after,
      before,
      delay: 2000, // 2 seconds between channels
      channelDelay: 1000, // 1 second between message batches
      onChannelStart: (channelName) => {
        logger.info(`Starting fetch from #${channelName}`);
      },
      onChannelComplete: (channelName, _, count) => {
        logger.info(`Completed #${channelName}: ${count} messages`);
      },
      onProgress: (totalCount) => {
        const now = Date.now();
        // Update every 15 seconds
        if (now - lastUpdate > 15000) {
          const newMessages = totalCount - lastCount;
          statusMsg
            .edit(
              `🔍 Fetching in progress...\n` +
                `📊 **${totalCount.toLocaleString()}** messages fetched so far (+${newMessages} in last update)`
            )
            .catch((err) =>
              logger.error('Failed to send progress update', err)
            );
          lastUpdate = now;
          lastCount = totalCount;
        }
      },
    });

    logger.info(
      `Fetch complete: ${result.totalMessages} messages in ${result.duration}ms`
    );

    // Format output based on requested format
    if (outputFormat === 'json') {
      const jsonData = JSON.stringify(
        {
          guildId: message.guild?.id ?? null,
          guildName: guildName,
          totalMessages: result.totalMessages,
          duration: result.duration,
          dateRange: {
            start: startDate.toISOString(),
            end: endDateTime.toISOString(),
          },
          channelStats: result.channelStats,
          messages: result.messages.map((msg) => ({
            id: msg.id,
            timestamp: msg.createdTimestamp,
            date: new Date(msg.createdTimestamp).toISOString(),
            channelId: msg.channel.id,
            channelName: 'name' in msg.channel ? msg.channel.name : 'unknown',
            authorId: msg.author.id,
            authorUsername: msg.author.username,
            content: msg.content,
            attachments: msg.attachments.map((att) => ({
              id: att.id,
              url: att.url,
              filename: att.name,
            })),
          })),
        },
        null,
        2
      );

      const filename = `messages_${guildName.replace(
        /[^a-z0-9]/gi,
        '_'
      )}_${startDateStr}_${endDateStr ?? startDateStr}.json`;
      const filepath = path.join(process.cwd(), filename);
      await fs.writeFile(filepath, jsonData);

      await statusMsg.edit(
        `✅ **Fetch Complete!**\n\n${formatAsSummary(result)}`
      );
      await message.reply(`📁 JSON data saved to: \`${filename}\``);
    } else if (outputFormat === 'csv') {
      const csvData = formatAsCSV(result);
      const filename = `messages_${guildName.replace(
        /[^a-z0-9]/gi,
        '_'
      )}_${startDateStr}_${endDateStr ?? startDateStr}.csv`;
      const filepath = path.join(process.cwd(), filename);
      await fs.writeFile(filepath, csvData);

      await statusMsg.edit(
        `✅ **Fetch Complete!**\n\n${formatAsSummary(result)}`
      );
      await message.reply(`📁 CSV data saved to: \`${filename}\``);
    } else {
      // Summary format
      await statusMsg.edit(
        `✅ **Fetch Complete!**\n\n${formatAsSummary(result)}`
      );
    }
  } catch (error) {
    logger.error('Error fetching messages:', error);
    await statusMsg.edit(
      `❌ **Error occurred while fetching messages:**\n\`\`\`\n${error}\n\`\`\``
    );
  }
}

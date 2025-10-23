import { createLogger } from '@/lib/logger';
import {
  fetchGuildMessagesInRange,
  type GuildMessagesResult,
} from '@/lib/queries';
import { getDateRange } from '@/utils/snowflake';
import type { ApplicationCommandData } from 'discord.js-selfbot-v13';
import { CommandInteraction } from 'discord.js-selfbot-v13';
import * as fs from 'fs/promises';
import * as path from 'path';

const logger = createLogger('commands:fetch-messages');

export const data: ApplicationCommandData = {
  name: 'fetch-messages',
  description: 'Fetch all messages from the server within a date range',
  type: 1, // ChatInput
  options: [
    {
      name: 'start-date',
      description: 'Start date (YYYY-MM-DD)',
      type: 3, // STRING
      required: true,
    },
    {
      name: 'end-date',
      description:
        'End date (YYYY-MM-DD) - defaults to start date if not provided',
      type: 3, // STRING
      required: false,
    },
    {
      name: 'output-format',
      description: 'Output format for the results',
      type: 3, // STRING
      required: false,
      choices: [
        { name: 'JSON', value: 'json' },
        { name: 'CSV', value: 'csv' },
        { name: 'Summary', value: 'summary' },
      ],
    },
  ],
};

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
 * Format messages as CSV
 */
function formatAsCSV(result: GuildMessagesResult): string {
  const headers = [
    'Timestamp',
    'Channel',
    'Author',
    'Author ID',
    'Content',
    'Message ID',
  ];

  const rows = result.messages.map((msg) => [
    new Date(msg.createdTimestamp).toISOString(),
    msg.channel.toString(),
    msg.author.username,
    msg.author.id,
    msg.content.replace(/"/g, '""'), // Escape quotes
    msg.id,
  ]);

  const csvContent =
    headers.join(',') +
    '\n' +
    rows.map((row) => row.map((cell) => `"${cell}"`).join(',')).join('\n');

  return csvContent;
}

/**
 * Format messages as summary
 */
function formatAsSummary(result: GuildMessagesResult): string {
  const lines: string[] = [];

  lines.push('=== Message Fetch Summary ===\n');
  lines.push(`Total Messages: ${result.totalMessages}`);
  lines.push(`Duration: ${(result.duration / 1000).toFixed(2)}s`);
  lines.push(
    `Time Range: ${result.startTime.toISOString()} to ${result.endTime.toISOString()}\n`
  );

  lines.push('=== Channel Breakdown ===');
  result.channelStats
    .filter((stat) => stat.messageCount > 0)
    .sort((a, b) => b.messageCount - a.messageCount)
    .forEach((stat) => {
      lines.push(`#${stat.channelName}: ${stat.messageCount} messages`);
    });

  return lines.join('\n');
}

export async function execute(interaction: CommandInteraction) {
  await interaction.deferReply();

  if (!interaction.guild) {
    await interaction.followUp('This command can only be used in a server.');
    return;
  }

  const startDateStr = interaction.options.getString('start-date');
  const endDateStr = interaction.options.getString('end-date');
  const outputFormat =
    interaction.options.getString('output-format') ?? 'summary';

  if (!startDateStr) {
    await interaction.followUp(
      'Please provide a start date in YYYY-MM-DD format.'
    );
    return;
  }

  const startDate = parseDate(startDateStr);
  if (!startDate) {
    await interaction.followUp('Invalid start date format. Use YYYY-MM-DD.');
    return;
  }

  let endDate = startDate;
  if (endDateStr) {
    const parsed = parseDate(endDateStr);
    if (!parsed) {
      await interaction.followUp('Invalid end date format. Use YYYY-MM-DD.');
      return;
    }
    endDate = parsed;
  }

  // Set time to end of day for endDate
  const endDateTime = new Date(endDate);
  endDateTime.setHours(23, 59, 59, 999);

  logger.info(
    `Fetching messages from ${startDate.toISOString()} to ${endDateTime.toISOString()}`
  );

  const { after, before } = getDateRange(startDate, endDateTime);

  await interaction.followUp(
    `Starting to fetch messages from ${startDateStr}${
      endDateStr ? ` to ${endDateStr}` : ''
    }...\nThis may take a while depending on server size.`
  );

  try {
    let lastUpdate = Date.now();
    const result = await fetchGuildMessagesInRange({
      guild: interaction.guild,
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
        // Update every 10 seconds
        if (now - lastUpdate > 10000) {
          interaction
            .followUp(`Progress: ${totalCount} messages fetched so far...`)
            .catch((err) =>
              logger.error('Failed to send progress update', err)
            );
          lastUpdate = now;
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
          totalMessages: result.totalMessages,
          duration: result.duration,
          channelStats: result.channelStats,
          messages: result.messages.map((msg) => ({
            id: msg.id,
            timestamp: msg.createdTimestamp,
            channelId: msg.channel.id,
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

      // Save to file if too large for Discord
      if (jsonData.length > 1900) {
        const filename = `messages_${startDateStr}_${
          endDateStr ?? startDateStr
        }.json`;
        const filepath = path.join(process.cwd(), filename);
        await fs.writeFile(filepath, jsonData);
        await interaction.followUp(
          `Results saved to ${filename}\n\n${formatAsSummary(result)}`
        );
      } else {
        await interaction.followUp(`\`\`\`json\n${jsonData}\n\`\`\``);
      }
    } else if (outputFormat === 'csv') {
      const csvData = formatAsCSV(result);
      const filename = `messages_${startDateStr}_${
        endDateStr ?? startDateStr
      }.csv`;
      const filepath = path.join(process.cwd(), filename);
      await fs.writeFile(filepath, csvData);
      await interaction.followUp(
        `Results saved to ${filename}\n\n${formatAsSummary(result)}`
      );
    } else {
      // Summary format
      await interaction.followUp(formatAsSummary(result));
    }
  } catch (error) {
    logger.error('Error fetching messages:', error);
    await interaction.followUp(
      `Error occurred while fetching messages: ${error}`
    );
  }
}

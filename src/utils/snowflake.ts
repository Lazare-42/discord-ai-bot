/**
 * Utility functions for working with Discord snowflakes and timestamps
 * Discord snowflakes are 64-bit integers that encode timestamp information
 */

const DISCORD_EPOCH = 1420070400000; // Discord epoch (2015-01-01T00:00:00.000Z)

/**
 * Convert a Date object to a Discord snowflake ID
 * @param date The date to convert
 * @returns A Discord snowflake string
 */
export function dateToSnowflake(date: Date): string {
  const timestamp = date.getTime() - DISCORD_EPOCH;
  return (BigInt(timestamp) << 22n).toString();
}

/**
 * Convert a Discord snowflake ID to a Date object
 * @param snowflake The snowflake ID to convert
 * @returns A Date object
 */
export function snowflakeToDate(snowflake: string): Date {
  const timestamp = Number(BigInt(snowflake) >> 22n) + DISCORD_EPOCH;
  return new Date(timestamp);
}

/**
 * Create date range snowflakes for a specific day
 * @param year The year (e.g., 2024)
 * @param month The month (1-12)
 * @param day The day of month (1-31)
 * @returns Object with 'after' and 'before' snowflakes for the day
 */
export function getDayRange(year: number, month: number, day: number) {
  const startOfDay = new Date(year, month - 1, day, 0, 0, 0, 0);
  const endOfDay = new Date(year, month - 1, day, 23, 59, 59, 999);

  return {
    after: dateToSnowflake(startOfDay),
    before: dateToSnowflake(endOfDay),
  };
}

/**
 * Create date range snowflakes for a custom time range
 * @param startDate Start of the range
 * @param endDate End of the range
 * @returns Object with 'after' and 'before' snowflakes
 */
export function getDateRange(startDate: Date, endDate: Date) {
  return {
    after: dateToSnowflake(startDate),
    before: dateToSnowflake(endDate),
  };
}

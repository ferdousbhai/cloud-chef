type DateInput = Date | number;

const SECOND_MS = 1_000;
const MINUTE_SECONDS = 60;
const HOUR_SECONDS = 3_600;
const DAY_SECONDS = 86_400;
const MONTH_SECONDS = 30 * DAY_SECONDS;
const YEAR_SECONDS = 365 * DAY_SECONDS;

const mediumDateFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
const shortTimeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric',
  minute: '2-digit',
});

function toTimestamp(value: DateInput): number {
  return value instanceof Date ? value.getTime() : value;
}

function pluralize(count: number, unit: string): string {
  return `${count} ${count === 1 ? unit : `${unit}s`}`;
}

/** Strict single-unit distance between two dates, matching `date-fns`'s `formatDistanceStrict`. */
export function formatDistanceStrict(date: DateInput, baseDate: DateInput, options?: { addSuffix?: boolean }): string {
  const diffMs = toTimestamp(baseDate) - toTimestamp(date);
  const seconds = Math.round(Math.abs(diffMs) / SECOND_MS);

  let text: string;
  if (seconds < MINUTE_SECONDS) {
    text = pluralize(seconds, 'second');
  } else if (seconds < HOUR_SECONDS) {
    text = pluralize(Math.round(seconds / MINUTE_SECONDS), 'minute');
  } else if (seconds < DAY_SECONDS) {
    text = pluralize(Math.round(seconds / HOUR_SECONDS), 'hour');
  } else if (seconds < MONTH_SECONDS) {
    text = pluralize(Math.round(seconds / DAY_SECONDS), 'day');
  } else if (seconds < YEAR_SECONDS) {
    text = pluralize(Math.max(1, Math.round(seconds / MONTH_SECONDS)), 'month');
  } else {
    text = pluralize(Math.max(1, Math.round(seconds / YEAR_SECONDS)), 'year');
  }

  if (!options?.addSuffix) {
    return text;
  }
  return diffMs >= 0 ? `${text} ago` : `in ${text}`;
}

export function formatDistanceToNowStrict(date: DateInput, options?: { addSuffix?: boolean }): string {
  return formatDistanceStrict(date, Date.now(), options);
}

/** Localized medium date such as "Apr 29, 2026". */
export function formatMediumDate(date: DateInput): string {
  return mediumDateFormatter.format(toTimestamp(date));
}

/** Localized short time such as "3:45 PM". */
export function formatShortTime(date: DateInput): string {
  return shortTimeFormatter.format(toTimestamp(date));
}

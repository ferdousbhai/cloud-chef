type Bin<T> = { category: string; items: T[] };

const DAY_MS = 24 * 60 * 60 * 1_000;
const weekdayFormatter = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
const monthFormatter = new Intl.DateTimeFormat('en-US', { month: 'long' });
const monthYearFormatter = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' });

export function binDates<T extends { timestamp: string }>(items: T[]) {
  const list = [...items].sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  const now = new Date();
  const bins = new Map<string, Bin<T>>();

  for (const item of list) {
    const category = dateCategory(new Date(item.timestamp), now);
    let bin = bins.get(category);
    if (!bin) {
      bin = { category, items: [] };
      bins.set(category, bin);
    }
    bin.items.push(item);
  }

  return [...bins.values()];
}

function sameCalendarDay(left: Date, right: Date): boolean {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function dateCategory(date: Date, now: Date) {
  if (sameCalendarDay(date, now)) {
    return 'Today';
  }

  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (sameCalendarDay(date, yesterday)) {
    return 'Yesterday';
  }

  const weekStart = startOfDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay()));
  const weekEnd = new Date(weekStart.getTime() + 7 * DAY_MS);
  if (date >= weekStart && date < weekEnd) {
    // Include the date so weekday headings cannot be mistaken for project names.
    return weekdayFormatter.format(date);
  }

  if (date.getTime() > now.getTime() - 30 * DAY_MS) {
    return 'Past 30 Days';
  }

  if (date.getFullYear() === now.getFullYear()) {
    return monthFormatter.format(date);
  }

  return monthYearFormatter.format(date);
}

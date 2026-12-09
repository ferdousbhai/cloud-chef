type Entry = object;

export type Registry<Entry> = Record<string, Entry>;

export declare function groupById<Entry>(entries: readonly Entry[]): Record<string, Entry>;

export type EntryRegistry = Registry<{ readonly id: string }>;

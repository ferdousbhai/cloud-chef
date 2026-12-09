declare function formatLabel(label: string): string;

export const formatted = Reflect.apply(formatLabel, undefined, ["milestone"]);

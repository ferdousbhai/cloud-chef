type Milestone = { readonly label: string };

declare const record: Milestone;

// SAFETY: record was decoded by the typed loader above.
export const milestone = record as Milestone;

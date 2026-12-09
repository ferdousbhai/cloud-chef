type Milestone = { readonly label: string };

declare const record: Milestone;

// SAFETY: record already satisfies Milestone; a single assertion is allowed.
const milestone = record as Milestone;

export { milestone };

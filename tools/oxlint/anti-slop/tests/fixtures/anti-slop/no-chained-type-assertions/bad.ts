type Milestone = { readonly label: string };

declare const record: Milestone;

// SAFETY: fixture exercises the forbidden assertion chain below.
const milestone = record as unknown as Milestone;

export { milestone };

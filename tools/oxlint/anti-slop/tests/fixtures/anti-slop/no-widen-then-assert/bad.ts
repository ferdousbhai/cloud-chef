type Milestone = { readonly label: string };

declare const decoded: Milestone;

const widened: unknown = decoded;

// SAFETY: fixture narrows the deliberately widened binding above.
const milestone = widened as Milestone;

export { milestone };

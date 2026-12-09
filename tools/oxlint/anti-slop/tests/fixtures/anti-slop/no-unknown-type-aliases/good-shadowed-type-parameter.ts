// oxlint-disable-next-line anti-slop/no-unknown-type-aliases -- the shadowed top-level alias is what this fixture exercises
type Draft = unknown;

// Draft here is this alias's own parameter, so it is whatever the use site passes.
export type Boxed<Draft> = Draft;

export const boxed: Boxed<string> = "case";

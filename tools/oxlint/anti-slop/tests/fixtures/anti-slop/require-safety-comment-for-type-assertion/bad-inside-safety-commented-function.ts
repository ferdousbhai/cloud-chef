type Milestone = { readonly count: number };

declare const record: unknown;

// SAFETY: this justifies the function, not each assertion in its body.
export function activeCount(flag: boolean): void {
  if ((record as Milestone).count > 0) {
    flag = true;
  }
  for (let index = 0; index < (record as Milestone).count; index += 1) {
    flag = false;
  }
}

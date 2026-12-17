/** A Worker has at most six requests waiting for an answer; any more only queue. */
const AT_ONCE = 6;

/** Runs `run` over every item, six at a time. The first failure is thrown, and no further item starts. */
export async function forEachConcurrently<T>(
  items: readonly T[],
  run: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const runNext = async (): Promise<void> => {
    while (next < items.length) {
      const index = next;
      next += 1;
      try {
        await run(items[index]!, index);
      } catch (error) {
        next = items.length;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, runNext));
}

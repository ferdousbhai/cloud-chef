/** Whether a package is the one its lockfile names, by the lockfile's SHA-512 digest when it has one. */
export async function matchesIntegrity(bytes: ArrayBuffer, integrity: string | null): Promise<boolean> {
  const expected = integrity?.split(' ').find((digest) => digest.startsWith('sha512-'));
  if (!expected) {
    return true;
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-512', bytes));
  return btoa(String.fromCharCode(...digest)) === expected.slice('sha512-'.length);
}

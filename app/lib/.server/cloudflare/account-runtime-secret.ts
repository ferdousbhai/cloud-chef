import { base64ToBytes, bytesToBase64Url } from '~/lib/hex-digest';

const ACCOUNT_RUNTIME_SECRET_BYTES = 32;
const ACCOUNT_RUNTIME_SECRET_SALT = new TextEncoder().encode('cloudchef-account-runtime-control-v1');
const MAX_CACHED_SECRETS = 128;

/**
 * Pure deterministic HKDF-SHA256 cache bounded in Worker isolate memory so repeated MCP/API calls
 * to the shared platform runtime avoid re-importing the encryption key and re-running HKDF on every hop.
 */
const derivedSecretCache = new Map<string, Promise<string>>();

/**
 * The secret a connected Cloudflare account's single runtime proves itself with, derived from the
 * encryption key, account id, connection id, and connection generation. Reconnecting rotates the
 * generation and therefore rotates the secret.
 */
export async function deriveAccountRuntimeSecret(args: {
  encryptionKeyBase64: string;
  accountId: string;
  connectionId: string;
  connectionGeneration: number;
}): Promise<string> {
  if (!args.accountId || !args.connectionId || !Number.isSafeInteger(args.connectionGeneration)) {
    throw new Error('The account runtime identity is invalid.');
  }
  const cacheKey = `${args.encryptionKeyBase64}\0${args.accountId}\0${args.connectionId}\0${args.connectionGeneration}`;
  const cached = derivedSecretCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  const pending = (async () => {
    const keyBytes = base64ToBytes(args.encryptionKeyBase64);
    if (keyBytes.byteLength !== 32) {
      throw new Error('Cloudflare credential encryption key must decode to 32 bytes.');
    }
    const key = await crypto.subtle.importKey('raw', keyBytes, 'HKDF', false, ['deriveBits']);
    const info = new TextEncoder().encode(
      JSON.stringify({
        purpose: 'account-runtime-control',
        accountId: args.accountId,
        connectionId: args.connectionId,
        connectionGeneration: args.connectionGeneration,
      }),
    );
    const bits = await crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt: ACCOUNT_RUNTIME_SECRET_SALT, info },
      key,
      ACCOUNT_RUNTIME_SECRET_BYTES * 8,
    );
    return bytesToBase64Url(new Uint8Array(bits));
  })();
  if (derivedSecretCache.size >= MAX_CACHED_SECRETS) {
    const oldest = derivedSecretCache.keys().next().value;
    if (oldest !== undefined) {
      derivedSecretCache.delete(oldest);
    }
  }
  derivedSecretCache.set(cacheKey, pending);
  try {
    return await pending;
  } catch (error) {
    derivedSecretCache.delete(cacheKey);
    throw error;
  }
}

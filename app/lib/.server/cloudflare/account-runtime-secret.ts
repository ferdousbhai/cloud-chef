import { base64ToBytes, bytesToBase64Url } from '~/lib/hex-digest';

const ACCOUNT_RUNTIME_SECRET_BYTES = 32;
const ACCOUNT_RUNTIME_SECRET_SALT = new TextEncoder().encode('cloudchef-account-runtime-control-v1');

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
}

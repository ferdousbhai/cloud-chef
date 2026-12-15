/** Lowercase hex encoding of a byte buffer. */
export function bytesToHex(input: ArrayBuffer | Uint8Array<ArrayBuffer>): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** SHA-256 of a UTF-8 string or byte buffer, as lowercase hex. */
export async function sha256Hex(value: string | ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<string> {
  const input = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  return bytesToHex(await crypto.subtle.digest('SHA-256', input));
}

/**
 * Base64 of a byte buffer. Chunked because spreading a whole deployment asset into
 * `String.fromCharCode` exceeds the argument limit.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 32_768) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 32_768));
  }
  return btoa(binary);
}

/** The bytes a base64 string encodes; throws on a string that isn't base64. */
export function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

/** URL-safe, unpadded base64: what OAuth parameters and bearer tokens carry. */
export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** The bytes a URL-safe base64 string encodes; throws on invalid base64url. */
export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replaceAll('-', '+').replaceAll('_', '/');
  const padding = padded.length % 4 === 0 ? '' : '='.repeat(4 - (padded.length % 4));
  return base64ToBytes(`${padded}${padding}`);
}

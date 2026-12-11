import { createAtom, useAtom } from '~/lib/observable';
import { RequestError } from '~/lib/json-request';

export const cloudflareReauthorizationRequiredStore = createAtom(false);

export function useCloudflareReauthorizationRequired(): boolean {
  return useAtom(cloudflareReauthorizationRequiredStore);
}

/** Whether a failure is CloudChef's answer that the Cloudflare connection needs its permissions approved again. */
export function needsCloudflareReauthorization(error: Error | null | undefined): boolean {
  return error instanceof RequestError && error.code === 'cloudflare_reauthorization_required';
}

/**
 * Notes a failure that needs Cloudflare reauthorized, so the page's one prompt shows; true when it was one, and
 * the caller then says nothing of its own about it.
 */
export function noteCloudflareReauthorization(error: Error | null | undefined): boolean {
  if (!needsCloudflareReauthorization(error)) {
    return false;
  }
  cloudflareReauthorizationRequiredStore.set(true);
  return true;
}

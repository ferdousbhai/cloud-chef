import { cloudflareHostingProvider } from './cloudflare-provider';
import type { HostingProvider, HostingProviderId } from './types';

export { readPlatformHostingConfig, type HostingProvider, type HostingProviderId } from './types';
export { ensureManagedUserSpace, isPlatformHostConnection, isPlatformHostingAccount } from './platform-hosting';

/**
 * Resolves the internal HostingProvider backend for a project.
 * Additional backends (such as Google Cloud Run) register here behind the same HostingProvider contract.
 */
export function getHostingProvider(providerId: HostingProviderId = 'cloudflare'): HostingProvider {
  switch (providerId) {
    case 'cloudflare':
      return cloudflareHostingProvider;
    case 'gcp':
      throw new Error('The Google Cloud hosting backend is not enabled in this environment yet.');
  }
}

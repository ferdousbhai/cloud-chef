import { atom } from 'nanostores';

/**
 * The server-minted identifier for the request that admitted this browser. Lives in its own leaf module so
 * telemetry pages can read it without pulling the runtime-session validator onto static routes.
 */
export const telemetryCorrelationIdStore = atom<string | null>(null);

import { useQuery } from '@tanstack/react-query';
import { useCallback } from 'react';
import { z } from 'zod';
import {
  TRANSCRIPT_HISTORY_FORMAT_VERSION,
  transcriptCheckpointSchema,
  transcriptIdentitySchema,
} from 'cloudchef-agent/transcript';
import type { CloudChefMessage } from 'cloudchef-agent/ai-compat';
import { runtimeFailureSchema, UserRuntimeRequestError } from './client';
import { queryClient } from '~/lib/stores/reactQueryClient';
import { fetchUserRuntime } from './runtime-session';

const TRANSCRIPT_QUERY_KEY_PREFIX = ['cloudchef-local', 'transcripts'] as const;
const TRANSCRIPT_FETCH_TIMEOUT_MS = 30_000;

export type SerializedMessage = Omit<CloudChefMessage, 'createdAt'> & { createdAt: number | undefined };

const serializedMessageFields = z
  .object({
    id: z.string().min(1),
    role: z.enum(['system', 'user', 'assistant']),
    createdAt: z.number().optional(),
    parts: z.array(z.object({ type: z.string().min(1) }).loose()),
  })
  .loose();

const serializedMessageSchema = z.custom<SerializedMessage>(
  (value) => serializedMessageFields.safeParse(value).success,
  'Invalid serialized message.',
);

/** What the runtime answers for a chat's transcript: the chat is gone, or its identity with any saved history. */
const transcriptResponseSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('missing') }),
  z.strictObject({
    status: z.literal('ready'),
    version: z.literal(TRANSCRIPT_HISTORY_FORMAT_VERSION),
    initialId: z.string().min(1),
    description: z.string().optional(),
    transcript: transcriptIdentitySchema,
    checkpoint: transcriptCheckpointSchema.nullable(),
    messages: z.array(serializedMessageSchema),
  }),
]);

type CachedChatTranscript =
  | {
      requestKey: string;
      status: 'missing';
    }
  | {
      requestKey: string;
      status: 'ready';
      loadedWorkspaceId: string;
      description?: string;
      loadedConversationIndex: number;
      transcript: z.infer<typeof transcriptIdentitySchema>;
      checkpoint: z.infer<typeof transcriptCheckpointSchema> | null;
      messages: SerializedMessage[];
    };

export type TranscriptRequest = {
  workspaceId: string;
  conversationIndex?: number;
};

function transcriptRequestKey(request: TranscriptRequest): string {
  return JSON.stringify([request.workspaceId, request.conversationIndex ?? null]);
}

type CachedChatTranscriptQuery = {
  transcript: CachedChatTranscript | undefined;
  isLoading: boolean;
  error: Error | null | undefined;
  retry: () => void;
};

export function useCachedChatTranscript(
  sessionId: string | null | undefined,
  request: TranscriptRequest | undefined,
): CachedChatTranscriptQuery {
  const requestKey = request ? transcriptRequestKey(request) : undefined;
  const enabled = Boolean(sessionId && request && requestKey);
  const query = useQuery(
    {
      queryKey:
        sessionId && requestKey
          ? [...TRANSCRIPT_QUERY_KEY_PREFIX, sessionId, requestKey]
          : [...TRANSCRIPT_QUERY_KEY_PREFIX, 'skip'],
      queryFn: ({ signal }) => loadChatTranscript(requestKey!, request!, signal),
      enabled,
      refetchOnMount: 'always',
      refetchOnReconnect: true,
    },
    queryClient,
  );
  const { refetch } = query;
  const retry = useCallback(() => {
    if (enabled) {
      void refetch().catch(() => undefined);
    }
  }, [enabled, refetch]);
  return {
    transcript: enabled ? query.data : undefined,
    isLoading: enabled ? query.isLoading : false,
    error: enabled ? query.error : undefined,
    retry,
  };
}

async function loadChatTranscript(
  requestKey: string,
  request: TranscriptRequest,
  signal: AbortSignal,
): Promise<CachedChatTranscript> {
  signal.throwIfAborted();
  const response = await fetchUserRuntime('/v1/chats/messages', {
    method: 'POST',
    body: JSON.stringify({ workspaceId: request.workspaceId, conversationIndex: request.conversationIndex }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(TRANSCRIPT_FETCH_TIMEOUT_MS)]),
  });
  if (!response.ok) {
    throw await projectMessagesRequestError(response);
  }
  const loaded = parseTranscriptResponse(await response.json());
  signal.throwIfAborted();
  if (loaded.status === 'missing') {
    return { requestKey, status: 'missing' };
  }
  return {
    requestKey,
    status: 'ready',
    loadedWorkspaceId: loaded.initialId,
    description: loaded.description,
    loadedConversationIndex: loaded.transcript.conversationIndex,
    transcript: loaded.transcript,
    checkpoint: loaded.checkpoint,
    messages: loaded.messages,
  };
}

export async function projectMessagesRequestError(response: Response): Promise<UserRuntimeRequestError> {
  const payload = runtimeFailureSchema.safeParse(await response.json().catch(() => null));
  const failure = payload.success ? payload.data : undefined;
  const detail = failure?.error === undefined ? '' : `: ${failure.error}`;
  return new UserRuntimeRequestError(
    `Failed to fetch project messages (${response.status})${detail}`,
    response.status,
    failure?.retryable,
  );
}

export function parseTranscriptResponse(deserialized: unknown): z.infer<typeof transcriptResponseSchema> {
  return transcriptResponseSchema.parse(deserialized);
}

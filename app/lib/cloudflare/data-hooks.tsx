import { useMutation as useTanStackMutation, useQuery } from '@tanstack/react-query';
import { useCallback } from 'react';
import { z } from 'zod';
import { transcriptIdentitySchema } from 'cloudchef-agent/transcript';
import { executeDataOperation } from './client';
import {
  api,
  type DataOperationArgs,
  type DataOperationPath,
  type DataOperationResult,
  type ConversationSummary,
} from './data-api';
import { queryClient } from '~/lib/stores/reactQueryClient';

type ConversationQueryArgs = { workspaceId: string; sessionId: string };

export function useMutation<Path extends DataOperationPath>(path: Path) {
  const { mutateAsync } = useTanStackMutation<DataOperationResult<Path>, Error, DataOperationArgs<Path>>({
    mutationKey: ['cloudchef-data', path],
    mutationFn: (args) => executeDataOperation(path, args),
  });
  return mutateAsync;
}

const conversationSummarySchema = z.object({
  conversationIndex: z.number().int().nonnegative(),
  description: z.string().optional(),
  updatedAt: z.number().int(),
  transcript: transcriptIdentitySchema,
}) satisfies z.ZodType<ConversationSummary>;

export function conversationsQueryKey(args: ConversationQueryArgs | 'skip') {
  return ['cloudchef-data', api.subchats.get, args] as const;
}

export async function refreshConversations(args: ConversationQueryArgs): Promise<void> {
  const queryKey = conversationsQueryKey(args);
  if (queryClient.getQueryCache().find({ queryKey, exact: true })) {
    await queryClient.refetchQueries({ queryKey, exact: true }, { throwOnError: true });
    return;
  }
  await queryClient.invalidateQueries({ queryKey });
}

export function useAllConversationsState(args: ConversationQueryArgs | 'skip') {
  const enabled = args !== 'skip';
  const query = useQuery(
    {
      queryKey: conversationsQueryKey(args),
      queryFn: async ({ signal }) => {
        if (args === 'skip') {
          return [];
        }
        const rows = await executeDataOperation(api.subchats.get, { workspaceId: args.workspaceId }, { signal });
        return conversationSummarySchema.array().parse(rows);
      },
      enabled,
    },
    queryClient,
  );
  const { refetch } = query;
  const retry = useCallback(() => {
    if (enabled) {
      void refetch().catch(() => undefined);
    }
  }, [enabled, refetch]);
  if (!enabled) {
    return { subchats: undefined, error: undefined, retry };
  }
  return {
    subchats: query.data,
    error: query.error,
    retry,
  };
}

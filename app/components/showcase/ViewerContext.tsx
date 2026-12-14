import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as z from 'zod/mini';
import { signInWithGoogle } from '~/lib/auth-client';
import { messageOf } from '~/lib/json-request';
import { lazyToast } from '~/lib/lazy-toast';
import { toggleFollowUser, toggleProjectLike, useViewer, type Viewer } from '~/lib/showcase-api';

const PENDING_ACTION_KEY = 'gb_pending_showcase_action';
const PENDING_ACTION_TTL_MS = 10 * 60_000;

const pendingActionSchema = z.union([
  z.object({ kind: z.literal('like'), projectId: z.string(), at: z.number() }),
  z.object({ kind: z.literal('follow'), username: z.string(), at: z.number() }),
]);

type PendingShowcaseAction = z.infer<typeof pendingActionSchema>;

function savePendingAction(action: PendingShowcaseAction): void {
  try {
    window.sessionStorage.setItem(PENDING_ACTION_KEY, JSON.stringify(action));
  } catch {
    // Private browsing or disabled storage: sign-in still succeeds without auto-resuming.
  }
}

function readPendingAction(): PendingShowcaseAction | null {
  try {
    const raw = window.sessionStorage.getItem(PENDING_ACTION_KEY);
    if (!raw) {
      return null;
    }
    const parsed = pendingActionSchema.safeParse(JSON.parse(raw));
    if (!parsed.success || Date.now() - parsed.data.at > PENDING_ACTION_TTL_MS) {
      window.sessionStorage.removeItem(PENDING_ACTION_KEY);
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

function clearPendingAction(): void {
  try {
    window.sessionStorage.removeItem(PENDING_ACTION_KEY);
  } catch {
    // Ignore storage errors.
  }
}

/**
 * Signed-in viewer state shared across explore, profile, and project pages: who is signed in, which projects they
 * manage, edit, or liked, which creators they follow, and direct Google sign-in when an action requires an account.
 */
type ShowcaseViewer = {
  viewer: Viewer | null;
  refresh: () => void;
  manages: (projectId: string) => boolean;
  edits: (projectId: string) => boolean;
  hasLiked: (projectId: string) => boolean;
  likeCountFor: (projectId: string, initialCount: number) => number;
  toggleLike: (projectId: string, initialCount: number) => void;
  isFollowing: (username: string) => boolean;
  toggleFollow: (username: string, onUpdated?: (result: { following: boolean; followers: number }) => void) => void;
  /** Runs `action` for someone signed in; otherwise starts Google sign-in directly, returning to `returnTo`. */
  signedIn: (action: () => void, returnTo?: string) => void;
};

const Context = createContext<ShowcaseViewer | null>(null);

export function ShowcaseViewerProvider({
  projectIds,
  profileUsernames = [],
  children,
}: {
  projectIds: readonly string[];
  profileUsernames?: readonly string[];
  children: ReactNode;
}) {
  const { viewer, refresh } = useViewer(projectIds, profileUsernames);
  const [likeOverrides, setLikeOverrides] = useState<Record<string, { liked: boolean; count: number }>>({});
  const [followOverrides, setFollowOverrides] = useState<Record<string, boolean>>({});
  const redirecting = useRef(false);
  const resumedPending = useRef(false);

  const signedIn = useCallback(
    (action: () => void, returnTo?: string) => {
      if (viewer?.signedIn) {
        action();
        return;
      }
      if (redirecting.current) {
        return;
      }
      redirecting.current = true;
      const target = returnTo
        ? new URL(returnTo, window.location.origin).href
        : `${window.location.origin}${window.location.pathname}${window.location.search}${window.location.hash}`;
      void signInWithGoogle(target).catch((failure) => {
        redirecting.current = false;
        lazyToast.error(messageOf(failure, 'Unable to start Google sign-in.'));
      });
    },
    [viewer],
  );

  const hasLiked = useCallback(
    (projectId: string) => {
      const override = likeOverrides[projectId];
      if (override) {
        return override.liked;
      }
      return viewer?.signedIn ? (viewer.liked ?? []).includes(projectId) : false;
    },
    [likeOverrides, viewer],
  );

  const likeCountFor = useCallback(
    (projectId: string, initialCount: number) => {
      const override = likeOverrides[projectId];
      return override ? override.count : initialCount;
    },
    [likeOverrides],
  );

  const toggleLike = useCallback(
    (projectId: string, initialCount: number) => {
      if (!viewer?.signedIn) {
        savePendingAction({ kind: 'like', projectId, at: Date.now() });
      }
      signedIn(() => {
        const currentlyLiked = hasLiked(projectId);
        const currentCount = likeCountFor(projectId, initialCount);
        const nextLiked = !currentlyLiked;
        const nextCount = Math.max(0, currentCount + (nextLiked ? 1 : -1));
        setLikeOverrides((previous) => ({ ...previous, [projectId]: { liked: nextLiked, count: nextCount } }));
        void toggleProjectLike(projectId)
          .then((result) => {
            setLikeOverrides((previous) => ({
              ...previous,
              [projectId]: { liked: result.liked, count: result.likeCount },
            }));
          })
          .catch(() => {
            setLikeOverrides((previous) => ({
              ...previous,
              [projectId]: { liked: currentlyLiked, count: currentCount },
            }));
          });
      });
    },
    [hasLiked, likeCountFor, signedIn, viewer?.signedIn],
  );

  const isFollowing = useCallback(
    (username: string) => {
      if (username in followOverrides) {
        return Boolean(followOverrides[username]);
      }
      return viewer?.signedIn ? (viewer.following ?? []).includes(username) : false;
    },
    [followOverrides, viewer],
  );

  const toggleFollow = useCallback(
    (username: string, onUpdated?: (result: { following: boolean; followers: number }) => void) => {
      if (!viewer?.signedIn) {
        savePendingAction({ kind: 'follow', username, at: Date.now() });
      }
      signedIn(() => {
        const currentlyFollowing = isFollowing(username);
        setFollowOverrides((previous) => ({ ...previous, [username]: !currentlyFollowing }));
        void toggleFollowUser(username)
          .then((result) => {
            setFollowOverrides((previous) => ({ ...previous, [username]: result.following }));
            onUpdated?.(result);
          })
          .catch(() => {
            setFollowOverrides((previous) => ({ ...previous, [username]: currentlyFollowing }));
          });
      });
    },
    [isFollowing, signedIn, viewer?.signedIn],
  );

  useEffect(() => {
    if (!viewer?.signedIn || resumedPending.current) {
      return;
    }
    const pending = readPendingAction();
    if (!pending) {
      return;
    }
    if (pending.kind === 'like' && projectIds.includes(pending.projectId)) {
      resumedPending.current = true;
      clearPendingAction();
      if (!(viewer.liked ?? []).includes(pending.projectId)) {
        void toggleProjectLike(pending.projectId)
          .then((result) => {
            setLikeOverrides((previous) => ({
              ...previous,
              [pending.projectId]: { liked: result.liked, count: result.likeCount },
            }));
          })
          .catch(() => undefined);
      }
    } else if (pending.kind === 'follow' && profileUsernames.includes(pending.username)) {
      resumedPending.current = true;
      clearPendingAction();
      if (viewer.me.username !== pending.username && !(viewer.following ?? []).includes(pending.username)) {
        void toggleFollowUser(pending.username)
          .then((result) => {
            setFollowOverrides((previous) => ({ ...previous, [pending.username]: result.following }));
          })
          .catch(() => undefined);
      }
    }
  }, [profileUsernames, projectIds, viewer]);

  const value = useMemo<ShowcaseViewer>(
    () => ({
      viewer,
      refresh,
      manages: (projectId) => (viewer?.signedIn ? viewer.managed.includes(projectId) : false),
      edits: (projectId) =>
        viewer?.signedIn ? viewer.managed.includes(projectId) || viewer.editable.includes(projectId) : false,
      hasLiked,
      likeCountFor,
      toggleLike,
      isFollowing,
      toggleFollow,
      signedIn,
    }),
    [viewer, refresh, hasLiked, likeCountFor, toggleLike, isFollowing, toggleFollow, signedIn],
  );

  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useShowcaseViewer(): ShowcaseViewer {
  const value = useContext(Context);
  if (!value) {
    throw new Error('useShowcaseViewer is used outside ShowcaseViewerProvider.');
  }
  return value;
}

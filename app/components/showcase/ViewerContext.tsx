import { createContext, lazy, Suspense, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { toggleFollowUser, toggleProjectLike, useViewer, type Viewer } from '~/lib/showcase-api';

const SignInOverlay = lazy(() => import('./SignInOverlay').then((module) => ({ default: module.SignInOverlay })));

/**
 * Signed-in viewer state shared across explore, profile, and project pages: who is signed in, which projects they
 * manage, edit, or liked, which creators they follow, and a sign-in overlay when an action requires an account.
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
  /** Runs `action` for someone signed in; asks anyone else to sign in, returning to `returnTo`. */
  signedIn: (title: string, action: () => void, returnTo?: string) => void;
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
  const [signIn, setSignIn] = useState<{ title: string; returnTo: string } | null>(null);
  const [likeOverrides, setLikeOverrides] = useState<Record<string, { liked: boolean; count: number }>>({});
  const [followOverrides, setFollowOverrides] = useState<Record<string, boolean>>({});

  const signedIn = useCallback(
    (title: string, action: () => void, returnTo?: string) => {
      if (viewer?.signedIn) {
        action();
        return;
      }
      setSignIn({ title, returnTo: returnTo ?? `${window.location.pathname}${window.location.search}` });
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
      signedIn('Sign in to like projects', () => {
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
    [hasLiked, likeCountFor, signedIn],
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
      signedIn(`Sign in to follow @${username}`, () => {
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
    [isFollowing, signedIn],
  );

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

  return (
    <Context.Provider value={value}>
      {children}
      {signIn ? (
        <Suspense fallback={null}>
          <SignInOverlay title={signIn.title} returnTo={signIn.returnTo} onClose={() => setSignIn(null)} />
        </Suspense>
      ) : null}
    </Context.Provider>
  );
}

export function useShowcaseViewer(): ShowcaseViewer {
  const value = useContext(Context);
  if (!value) {
    throw new Error('useShowcaseViewer is used outside ShowcaseViewerProvider.');
  }
  return value;
}

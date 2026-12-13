import { createContext, lazy, Suspense, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { useViewer, type Viewer } from '~/lib/showcase-api';

const SignInOverlay = lazy(() => import('./SignInOverlay').then((module) => ({ default: module.SignInOverlay })));

/**
 * Signed-in viewer state shared across a profile or project page: who is signed in, which projects they manage or can
 * edit, and a sign-in overlay when an action requires an account.
 */
type ShowcaseViewer = {
  viewer: Viewer | null;
  refresh: () => void;
  manages: (projectId: string) => boolean;
  edits: (projectId: string) => boolean;
  /** Runs `action` for someone signed in; asks anyone else to sign in, returning to `returnTo`. */
  signedIn: (title: string, action: () => void, returnTo?: string) => void;
};

const Context = createContext<ShowcaseViewer | null>(null);

export function ShowcaseViewerProvider({
  projectIds,
  children,
}: {
  projectIds: readonly string[];
  children: ReactNode;
}) {
  const { viewer, refresh } = useViewer(projectIds);
  const [signIn, setSignIn] = useState<{ title: string; returnTo: string } | null>(null);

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

  const value = useMemo<ShowcaseViewer>(
    () => ({
      viewer,
      refresh,
      manages: (projectId) => (viewer?.signedIn ? viewer.managed.includes(projectId) : false),
      edits: (projectId) =>
        viewer?.signedIn ? viewer.managed.includes(projectId) || viewer.editable.includes(projectId) : false,
      signedIn,
    }),
    [viewer, refresh, signedIn],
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

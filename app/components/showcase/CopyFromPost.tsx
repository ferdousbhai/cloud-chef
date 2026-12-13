import { createClientOnlyFn } from '@tanstack/react-start';
import { lazy, Suspense, useEffect, useState } from 'react';
import { useShowcaseViewer } from './ViewerContext';

const LazyCopyProjectDialog = lazy(() =>
  import('~/components/projects/CopyProjectDialog.client').then((module) => ({ default: module.CopyProjectDialog })),
);
const getCopyProjectDialog = createClientOnlyFn(() => LazyCopyProjectDialog);

const COPY_PARAM = 'copy';

/**
 * 1-click Remix from any project page: every signed-in Google user already has their own personal space,
 * so remixing opens the dialog directly with zero extra setup.
 */
export function useCopyFromPost(project: { id: string; name: string; path: string }) {
  const { viewer, signedIn } = useShowcaseViewer();
  const [asked] = useState(
    () =>
      globalThis.location?.pathname === project.path &&
      new URLSearchParams(globalThis.location.search).get(COPY_PARAM) === '1',
  );
  const [open, setOpen] = useState(false);
  const [closed, setClosed] = useState(false);
  const close = () => {
    setOpen(false);
    setClosed(true);
  };

  useEffect(() => {
    if (asked) {
      const url = new URL(window.location.href);
      url.searchParams.delete(COPY_PARAM);
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    }
  }, [asked]);

  const start = () =>
    signedIn('Sign in to remix this project.', () => setOpen(true), `${project.path}?${COPY_PARAM}=1`);

  const showing = (open || (asked && !closed)) && viewer?.signedIn ? viewer : null;
  const CopyProjectDialog = showing ? getCopyProjectDialog() : undefined;
  const dialog =
    showing && CopyProjectDialog ? (
      <Suspense fallback={null}>
        {/* oxlint-disable-next-line react/static-components */}
        <CopyProjectDialog
          project={{ id: project.id, name: project.name }}
          onOpenProject={(fullName) => window.location.assign(fullName ? `/${fullName}?remixed=1` : '/')}
          onClose={close}
        />
      </Suspense>
    ) : null;

  return { start, dialog };
}

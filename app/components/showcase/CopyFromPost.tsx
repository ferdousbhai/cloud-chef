import { useCallback, useEffect, useRef, useState } from 'react';
import * as z from 'zod/mini';
import { messageOf, postJson } from '~/lib/json-request';
import { lazyToast } from '~/lib/lazy-toast';
import { useShowcaseViewer } from './ViewerContext';

const COPY_PARAM = 'copy';
const copyResultSchema = z.object({ fullName: z.nullable(z.string()) });

/**
 * 1-click instant Remix from any project page: signed-in users copy straight into their space with zero modal;
 * signed-out users jump straight to Google sign-in and auto-remix on return.
 */
export function useCopyFromPost(project: { id: string; name: string; path: string }) {
  const { viewer, signedIn } = useShowcaseViewer();
  const [asked] = useState(
    () =>
      globalThis.location?.pathname === project.path &&
      new URLSearchParams(globalThis.location.search).get(COPY_PARAM) === '1',
  );
  const [copying, setCopying] = useState(false);
  const autoStarted = useRef(false);

  const runCopy = useCallback(async () => {
    if (copying) {
      return;
    }
    setCopying(true);
    try {
      const copied = await postJson(
        '/api/projects/copy',
        { projectId: project.id, name: project.name },
        copyResultSchema,
        'The remix could not be created. Try again.',
      );
      window.location.assign(copied.fullName ? `/${copied.fullName}?remixed=1` : '/');
    } catch (cause) {
      const message = messageOf(cause, 'The remix could not be created. Try again.');
      const needsPlan = /plan|hosting|starter|pro|limit|invite/i.test(message);
      lazyToast.error(message, {
        action: needsPlan ? { label: 'See plans', onClick: () => window.location.assign('/pricing') } : undefined,
      });
      setCopying(false);
    }
  }, [copying, project.id, project.name]);

  useEffect(() => {
    if (!asked) {
      return;
    }
    const url = new URL(window.location.href);
    url.searchParams.delete(COPY_PARAM);
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  }, [asked]);

  useEffect(() => {
    if (asked && viewer?.signedIn && !autoStarted.current) {
      autoStarted.current = true;
      void runCopy();
    }
  }, [asked, runCopy, viewer?.signedIn]);

  const start = () => signedIn(() => void runCopy(), `${project.path}?${COPY_PARAM}=1`);

  return { start, copying };
}

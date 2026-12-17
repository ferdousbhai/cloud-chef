import { useEffect, useEffectEvent, useState } from 'react';
import { Spinner } from '@ui/Spinner';
import { buildInThisTab, type TabBuildStatus } from '~/lib/tab-build.client';

/** Does a project's builds in this tab while its page is open, and says so while one runs. */
export function TabBuilds({ projectId, onPublished }: { projectId: string; onPublished: () => void }) {
  const [status, setStatus] = useState<TabBuildStatus>(null);
  const published = useEffectEvent(onPublished);

  useEffect(() => {
    const controller = new AbortController();
    buildInThisTab(projectId, controller.signal, { onPublished: () => published(), onStatus: setStatus });
    return () => controller.abort();
  }, [projectId]);

  return status ? (
    <p role="status" className="mb-4 flex items-center gap-2 text-xs text-content-secondary">
      <Spinner />
      {status === 'building' ? 'Building in this tab…' : 'Putting it live…'}
    </p>
  ) : null;
}

import { useStore } from '@nanostores/react';
import { lazy, Suspense } from 'react';
import { toasterRequestedStore } from '~/lib/lazy-toast';

const Toaster = lazy(() => import('./Toaster').then((module) => ({ default: module.Toaster })));

/** Mounts `sonner` only once requested (or when `active` is true), keeping it off initial public page loads. */
export function LazyToaster({ active = false }: { active?: boolean }) {
  const requested = useStore(toasterRequestedStore);
  if (!active && !requested) {
    return null;
  }
  return (
    <Suspense fallback={null}>
      <Toaster />
    </Suspense>
  );
}

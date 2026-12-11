import { lazy, Suspense } from 'react';
import { useToasterRequested } from '~/lib/lazy-toast';

const Toaster = lazy(() => import('./Toaster').then((module) => ({ default: module.Toaster })));

/** Mounts `sonner` only once a toast is requested, keeping it off initial page loads. */
export function LazyToaster() {
  const requested = useToasterRequested();
  if (!requested) {
    return null;
  }
  return (
    <Suspense fallback={null}>
      <Toaster />
    </Suspense>
  );
}

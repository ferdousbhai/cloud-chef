import { useStore } from '@nanostores/react';
import { useEffect } from 'react';
// oxlint-disable-next-line no-restricted-imports
import { Toaster as SonnerToaster } from 'sonner';
import { markToasterMounted } from '~/lib/lazy-toast';
import { themeStore } from '~/lib/stores/theme';

export function Toaster() {
  const theme = useStore(themeStore);
  useEffect(() => {
    markToasterMounted();
  }, []);
  return <SonnerToaster position="bottom-right" closeButton richColors theme={theme} />;
}

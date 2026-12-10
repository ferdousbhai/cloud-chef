import type { ReactNode } from 'react';
import { Sheet } from '@ui/Sheet';

/** Why the composer is closed. The live region stays mounted, so a reason that appears is announced. */
export function DisabledChatMessageSheet({ message }: { message: ReactNode | null }) {
  return (
    <div role="status">
      {message ? (
        <Sheet className="bg-util-accent/10 -mt-2 flex w-full flex-col gap-3 rounded-lg rounded-t-none p-4 shadow-sm backdrop-blur-lg">
          {message}
        </Sheet>
      ) : null}
    </div>
  );
}

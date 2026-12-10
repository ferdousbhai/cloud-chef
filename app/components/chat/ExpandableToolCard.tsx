import { CaretDownIcon, CaretUpIcon } from '@radix-ui/react-icons';
import type { ReactNode } from 'react';

export function ExpandableToolCard({
  body,
  expanded,
  header,
  onToggle,
}: {
  body?: ReactNode;
  expanded: boolean;
  header: ReactNode;
  onToggle: () => void;
}) {
  return (
    <div className="tool-call-card flex w-full flex-col overflow-hidden rounded border border-bolt-elements-artifacts-borderColor transition-[border-color]">
      <button
        type="button"
        aria-expanded={expanded}
        className="flex min-w-0 items-stretch overflow-hidden bg-bolt-elements-artifacts-background text-content-primary outline-hidden transition-colors hover:bg-bolt-elements-artifacts-backgroundHover focus-visible:relative focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-500"
        onClick={onToggle}
      >
        <div className="min-w-0 flex-1 px-2.5 py-1 text-left">{header}</div>
        <span className="flex shrink-0 items-center justify-center px-2 text-content-tertiary">
          {expanded ? <CaretUpIcon /> : <CaretDownIcon />}
        </span>
      </button>
      {expanded && body ? (
        <div className="tool-details border-t border-bolt-elements-artifacts-borderColor">
          <div className="bg-bolt-elements-actions-background px-2.5 py-1.5 text-left">{body}</div>
        </div>
      ) : null}
    </div>
  );
}

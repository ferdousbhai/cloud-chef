import { ExclamationTriangleIcon, ReloadIcon } from '~/components/ui/inline-icons';
import { Button } from '@ui/Button';
import { LinkButton } from '~/components/ui/LinkButton';
import { BrandLink } from '~/components/BrandLink';
import { CloudflareReauthorizePrompt, needsCloudflareReauthorization } from '~/components/CloudflareReauthorizePrompt';

interface ErrorDisplayProps {
  error: Error | unknown;
  resetErrorBoundary?: () => void;
}

export function ErrorDisplay({ error, resetErrorBoundary }: ErrorDisplayProps) {
  const isError = error instanceof Error;
  const message = isError ? error.message : String(error);
  const reset = resetErrorBoundary ?? (() => window.location.reload());

  if (isError && needsCloudflareReauthorization(error)) {
    return (
      <main className="app-page-shell flex min-h-svh items-center justify-center px-4 py-6">
        <CloudflareReauthorizePrompt className="w-full max-w-md" />
      </main>
    );
  }

  return (
    <main className="app-page-shell flex min-h-svh items-center px-4 py-6" role="alert" aria-live="assertive">
      <div className="app-error-card app-card mx-auto">
        <div className="mb-4">
          <BrandLink />
        </div>

        <ExclamationTriangleIcon className="mb-4 size-7 text-(--cc-content-warning)" aria-hidden />
        <h1 className="app-page-title text-2xl!">This page could not load.</h1>
        <p className="app-page-lede wrap-break-word">{message || 'CloudChef encountered an unexpected error.'}</p>

        <div className="mt-4 flex flex-wrap gap-2">
          <Button onClick={reset} icon={<ReloadIcon aria-hidden />}>
            Try again
          </Button>
          <LinkButton to="/" variant="neutral">
            Back to CloudChef
          </LinkButton>
        </div>

        {import.meta.env.DEV && isError && error.stack && (
          <details className="mt-8 text-sm text-content-secondary">
            <summary className="cursor-pointer font-semibold">Technical details</summary>
            <pre className="app-error-code mt-3">{error.stack}</pre>
          </details>
        )}
      </div>
    </main>
  );
}

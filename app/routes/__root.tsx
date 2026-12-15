import { createRootRoute, HeadContent, Outlet, Scripts } from '@tanstack/react-router';
import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { BrandLink } from '~/components/BrandLink';
import { LinkButton } from '~/components/ui/LinkButton';
import { THEME_KEY, themeStore, useTheme } from '~/lib/theme';
import globalStyles from '~/styles/index.css?url';
import latinMonoFont from '@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2?url';

const ErrorDisplay = lazy(() =>
  import('~/components/ErrorComponent').then((module) => ({ default: module.ErrorDisplay })),
);

const inlineBootstrapCode = [
  'setCloudChefTheme();',
  'installAssetLoadRecovery();',
  'function setCloudChefTheme() {',
  '  var theme = null;',
  '  try {',
  `    theme = localStorage.getItem('${THEME_KEY}');`,
  '  } catch (storageUnavailable) {}',
  "  if (theme === 'system') {",
  "    theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';",
  "  } else if (theme !== 'light') {",
  "    theme = 'dark';",
  '  }',
  "  document.documentElement.setAttribute('class', theme);",
  '}',
  'function installAssetLoadRecovery() {',
  "  var recoveryKey = 'cloudchef:asset-load-recovery';",
  '  window.setTimeout(function clearAssetLoadRecovery() {',
  '    try { sessionStorage.removeItem(recoveryKey); } catch (storageUnavailable) {}',
  '  }, 30000);',
  "  window.addEventListener('error', function recoverAssetLoad(event) {",
  '    var target = event.target;',
  "    var source = target instanceof HTMLScriptElement ? target.src : target instanceof HTMLLinkElement ? target.href : '';",
  "    if (!source.includes('/assets/')) { return; }",
  '    var attempts;',
  "    try { attempts = Number(sessionStorage.getItem(recoveryKey) || '0'); } catch (storageUnavailable) { return; }",
  '    if (!Number.isFinite(attempts) || attempts >= 3) { return; }',
  '    attempts += 1;',
  '    try { sessionStorage.setItem(recoveryKey, String(attempts)); } catch (storageUnavailable) { return; }',
  '    window.setTimeout(function reloadForCurrentAssets() { window.location.reload(); }, attempts * 500);',
  '  }, true);',
  '}',
].join('\n');

const dynamicImportRecoveryKey = 'cloudchef:dynamic-import-recovery';

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'GhostBuild' },
      {
        name: 'description',
        content:
          'Personal software hosting: one place to store your code and deploy live apps with familiar git or MCP. Bring your own AI from $5/mo.',
      },
      { name: 'application-name', content: 'GhostBuild' },
      { name: 'color-scheme', content: 'light dark' },
      { name: 'theme-color', content: '#1a1b26' },
    ],
    links: [
      { rel: 'icon', href: '/favicon.ico', sizes: '32x32' },
      {
        rel: 'icon',
        href: '/ghostbuild-logo.svg?v=1',
        type: 'image/svg+xml',
      },
      { rel: 'icon', href: '/favicon-32x32.png', sizes: '32x32', type: 'image/png' },
      { rel: 'apple-touch-icon', href: '/apple-touch-icon.png', sizes: '180x180' },
      { rel: 'manifest', href: '/site.webmanifest' },
      {
        rel: 'preload',
        as: 'font',
        type: 'font/woff2',
        href: latinMonoFont,
        crossOrigin: 'anonymous',
      },
      { rel: 'stylesheet', href: globalStyles },
    ],
    scripts: [{ children: inlineBootstrapCode }],
  }),
  shellComponent: RootDocument,
  component: RootComponent,
  errorComponent: RootErrorComponent,
  notFoundComponent: RootNotFoundComponent,
});

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={themeStore.get()}>
      <head>
        <HeadContent />
      </head>
      <body>
        <div id="root" className="size-full">
          {children}
        </div>
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  return (
    <Layout>
      <Outlet />
    </Layout>
  );
}

function Layout({ children }: { children: ReactNode }) {
  const theme = useTheme();

  useEffect(() => {
    document.documentElement.setAttribute('class', theme);
  }, [theme]);

  useDynamicImportRecovery();

  return (
    <>
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>
      <main id="main-content" className="size-full">
        {children}
      </main>
    </>
  );
}

function RootNotFoundComponent() {
  return (
    <div className="app-page-shell flex min-h-svh items-center px-4 py-6">
      <section className="app-error-card app-card mx-auto" aria-labelledby="not-found-heading">
        <div className="mb-4 flex items-center justify-between gap-4">
          <BrandLink />
          <span className="app-status-badge">404</span>
        </div>
        <h1 id="not-found-heading" className="app-page-title text-2xl!">
          This page does not exist.
        </h1>
        <div className="mt-4">
          <LinkButton to="/">Back to GhostBuild</LinkButton>
        </div>
      </section>
    </div>
  );
}

function RootErrorComponent({ error, reset }: { error: unknown; reset: () => void }) {
  useEffect(() => {
    recoverFromDynamicImportError(error);
  }, [error]);

  if (typeof window !== 'undefined' && isDynamicImportError(error) && !hasRecoveredDynamicImportForCurrentBuild()) {
    return <div className="flex min-h-dvh items-center justify-center text-sm text-content-secondary">Refreshing…</div>;
  }

  return (
    <Suspense
      fallback={
        <div className="flex min-h-dvh items-center justify-center text-sm text-content-secondary">Loading…</div>
      }
    >
      <ErrorDisplay error={error} resetErrorBoundary={reset} />
    </Suspense>
  );
}

function useDynamicImportRecovery() {
  useEffect(() => {
    const onError = (event: ErrorEvent) => {
      if (recoverFromDynamicImportError(event.error ?? event.message)) {
        event.preventDefault();
      }
    };
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      if (recoverFromDynamicImportError(event.reason)) {
        event.preventDefault();
      }
    };

    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onUnhandledRejection);

    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
    };
  }, []);
}

function recoverFromDynamicImportError(error: unknown) {
  if (typeof window === 'undefined' || !isDynamicImportError(error) || hasRecoveredDynamicImportForCurrentBuild()) {
    return false;
  }

  try {
    window.sessionStorage?.setItem(dynamicImportRecoveryKey, getDynamicImportRecoveryToken());
  } catch {
    return false;
  }

  window.location.reload();
  return true;
}

function hasRecoveredDynamicImportForCurrentBuild() {
  try {
    return window.sessionStorage?.getItem(dynamicImportRecoveryKey) === getDynamicImportRecoveryToken();
  } catch {
    return true;
  }
}

function getDynamicImportRecoveryToken() {
  const assetScripts = Array.from(document.scripts)
    .map((script) => script.src)
    .filter((src) => src.includes('/assets/'));

  return assetScripts.join('|') || window.location.href;
}

function isDynamicImportError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);

  return (
    message.includes('Failed to fetch dynamically imported module') ||
    message.includes('Importing a module script failed')
  );
}

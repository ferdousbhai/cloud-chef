import { cloudflare } from '@cloudflare/vite-plugin';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import react from '@vitejs/plugin-react';
import { configDefaults, defineConfig } from 'vitest/config';
import { optimizeCssModules } from 'vite-plugin-optimize-css-modules';
import { fileURLToPath } from 'node:url';

const fromRoot = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig((config) => {
  const isTest = config.mode === 'test';

  return {
    build: {
      target: 'esnext',
      // Worker source maps are uploaded privately by `cf deploy`; source maps can include backend code, so secrets
      // must never be hardcoded. The client environment below turns them off so no map ships as a public asset.
      sourcemap: true,
      rolldownOptions: {
        output: {
          format: 'esm',
        },
      },
    },
    environments: {
      client: {
        build: {
          sourcemap: false,
          rolldownOptions: {
            output: {
              codeSplitting: {
                groups: [
                  {
                    name: 'markdown',
                    test: /node_modules[\\/].*(react-markdown|remark-|rehype-|unified|mdast-|hast-|micromark|parse5|unist-|property-information|vfile)[\\/]/,
                    includeDependenciesRecursively: false,
                  },
                ],
              },
            },
          },
        },
      },
    },
    optimizeDeps: {
      include: ['react-dom'],
    },
    define: {
      global: 'globalThis',
    },
    resolve: {
      tsconfigPaths: true,
      alias: isTest ? { 'cloudflare:workers': fromRoot('./app/test/cloudflare-workers-shim.ts') } : undefined,
    },
    test: {
      exclude: [...configDefaults.exclude, '.claude/worktrees/**'],
    },
    plugins: [
      !isTest && cloudflare({ viteEnvironment: { name: 'ssr' } }),
      !isTest &&
        tanstackStart({
          srcDirectory: 'app',
          router: {
            routesDirectory: 'routes',
            generatedRouteTree: 'routeTree.gen.ts',
            quoteStyle: 'single',
            semicolons: true,
          },
        }),
      react(),
      config.mode === 'production' && optimizeCssModules({ apply: 'build' }),
    ].filter(Boolean),
    envPrefix: ['VITE_'],
  };
});

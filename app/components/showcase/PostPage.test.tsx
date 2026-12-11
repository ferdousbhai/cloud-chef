import { renderToStaticMarkup } from 'react-dom/server';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import type { PostView } from '~/lib/showcase';
import { PostPage } from './PostPage';

const SAMPLE_POST: PostView = {
  id: 'post-1',
  projectId: '11111111-1111-4111-8111-111111111111',
  title: 'Glossary',
  caption: 'A searchable glossary. #learning #tools',
  siteUrl: 'https://glossary.example.workers.dev',
  siteFrameable: true,
  path: '/ferdous/glossary',
  author: { username: 'ferdous', name: 'Ferdous', image: null },
  screenshot: null,
  reel: null,
  likeCount: 3,
  commentCount: 2,
  copyCount: 1,
  remixedFrom: { title: 'Starter Glossary', path: '/sara/starter-glossary', username: 'sara' },
  shownAt: Date.now() - 60_000,
  updated: false,
};

async function renderInRouter(element: ReactNode): Promise<string> {
  const rootRoute = createRootRoute({ component: () => element });
  const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ['/'] }) });
  await router.load();
  return renderToStaticMarkup(<RouterProvider router={router} />);
}

describe('unified creator-first project page', () => {
  it('renders App, Comments, Versions, Code tabs, Remix/Open site/Share actions without duplicate Open site buttons, plain-text caption, and remix lineage', async () => {
    const markup = await renderInRouter(
      <PostPage
        post={SAMPLE_POST}
        project={{
          id: SAMPLE_POST.projectId,
          name: 'Glossary',
          slug: 'glossary',
          owner: 'ferdous',
          isPublic: true,
          siteUrl: SAMPLE_POST.siteUrl,
        }}
      />,
    );
    expect(markup).toContain('role="tablist"');
    expect(markup).toContain('App');
    expect(markup).toContain('Comments');
    expect(markup).toContain('Versions');
    expect(markup).toContain('Code');
    expect(markup).not.toContain('>Settings<');
    expect(markup.match(/Open site/g)).toHaveLength(1);
    expect(markup).toContain('Remix');
    expect(markup).toContain('Open in Antigravity');
    expect(markup).toContain('Share');
    expect(markup).toContain('Remixed from');
    expect(markup).not.toContain('/explore');
    expect(markup).toContain('A searchable glossary. #learning #tools');
  });

  it('renders the Settings tab when the viewer manages the project, including unpublished private projects', async () => {
    const markup = await renderInRouter(
      <PostPage
        post={null}
        project={{
          id: '22222222-2222-4222-8222-222222222222',
          name: 'Draft App',
          slug: 'draft-app',
          owner: 'ferdous',
          isPublic: false,
          siteUrl: null,
          canManage: true,
        }}
        isPrivate
      />,
    );
    expect(markup).toContain('Private');
    expect(markup).toContain('App');
    expect(markup).toContain('Versions');
    expect(markup).toContain('Code');
    expect(markup).toContain('Settings');
    expect(markup).toContain('Ask Gemini');
    expect(markup).toContain('Open in Antigravity');
    expect(markup).not.toContain('>Comments<');
    expect(markup).toContain('Download Antigravity');
    expect(markup).toContain('Gemini 4 Neon');
    expect(markup).toContain('Extra (XHigh)');
    expect(markup).toContain('Copy prompt');
    expect(markup).toContain('ferdous/draft-app');
  });

  it('shows Ask Gemini (without Settings or confusing Open in AI button) for a shared collaborator with edit access like Sara', async () => {
    const markup = await renderInRouter(
      <PostPage
        post={SAMPLE_POST}
        project={{
          id: SAMPLE_POST.projectId,
          name: 'Sara Site',
          slug: 'sara-site',
          owner: 'ferdous',
          isPublic: false,
          siteUrl: SAMPLE_POST.siteUrl,
          canManage: false,
          canEdit: true,
        }}
        isPrivate
      />,
    );
    expect(markup).toContain('Ask Gemini');
    expect(markup).toContain('Open in Antigravity');
    expect(markup).not.toContain('Open in AI');
    expect(markup).not.toContain('>Settings<');
  });
});

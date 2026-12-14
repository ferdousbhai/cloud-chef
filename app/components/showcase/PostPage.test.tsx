import { renderToStaticMarkup } from 'react-dom/server';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import type { PublicProjectView } from '~/lib/showcase';
import { PostPage } from './PostPage';

const SAMPLE_PROJECT: PublicProjectView = {
  id: '11111111-1111-4111-8111-111111111111',
  postId: 'post-1',
  name: 'Glossary',
  slug: 'glossary',
  description: 'A searchable glossary.',
  path: '/ferdous/glossary',
  isPublic: true,
  siteUrl: 'https://glossary.example.workers.dev',
  owner: { username: 'ferdous', name: 'Ferdous', image: null },
  commentCount: 2,
  copyCount: 1,
  remixedFrom: { title: 'Starter Glossary', path: '/sara/starter-glossary', username: 'sara' },
  updatedAt: Date.now() - 60_000,
};

async function renderInRouter(element: ReactNode): Promise<string> {
  const rootRoute = createRootRoute({ component: () => element });
  const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ['/'] }) });
  await router.load();
  return renderToStaticMarkup(<RouterProvider router={router} />);
}

describe('visual project page', () => {
  it('renders Preview, Code, Shipping, Comments tabs, browser preview bar, Remix, With AI, description, and remix lineage', async () => {
    const markup = await renderInRouter(<PostPage project={SAMPLE_PROJECT} />);
    expect(markup).toContain('role="tablist"');
    expect(markup).toContain('Preview');
    expect(markup).toContain('Code');
    expect(markup).toContain('Shipping');
    expect(markup).toContain('Comments');
    expect(markup).not.toContain('>Settings<');
    expect(markup).not.toContain('Ask Gemini');
    expect(markup).toContain('glossary.example.workers.dev');
    expect(markup).toContain('>Open<');
    expect(markup).toContain('<iframe');
    expect(markup).toContain('Desktop');
    expect(markup).toContain('Mobile');
    expect(markup).toContain('Remix');
    expect(markup).toContain('With AI');
    expect(markup).toContain('Like Glossary');
    expect(markup).toContain('Share link');
    expect(markup).toContain('Remixed from');
    expect(markup).not.toContain('/explore');
    expect(markup).toContain('A searchable glossary.');
  });

  it('renders the Settings tab when the viewer manages a private code-only project', async () => {
    const markup = await renderInRouter(
      <PostPage
        project={{
          ...SAMPLE_PROJECT,
          id: '22222222-2222-4222-8222-222222222222',
          name: 'Draft CLI',
          slug: 'draft-cli',
          description: null,
          path: '/ferdous/draft-cli',
          isPublic: false,
          siteUrl: null,
          remixedFrom: null,
        }}
        permissions={{ canManage: true, canEdit: true }}
      />,
    );
    expect(markup).toContain('Private');
    expect(markup).toContain('Code');
    expect(markup).toContain('Shipping');
    expect(markup).toContain('Comments');
    expect(markup).toContain('Settings');
    expect(markup).toContain('With AI');
    expect(markup).not.toContain('Ask Gemini');
    expect(markup).not.toContain('Open site');
    expect(markup).not.toContain('<iframe');
  });

  it('hides Settings for a shared collaborator with edit access while keeping Work with AI and Comments', async () => {
    const markup = await renderInRouter(
      <PostPage
        project={{
          ...SAMPLE_PROJECT,
          name: 'Sara Site',
          slug: 'sara-site',
          path: '/ferdous/sara-site',
          isPublic: false,
        }}
        permissions={{ canManage: false, canEdit: true }}
      />,
    );
    expect(markup).toContain('With AI');
    expect(markup).toContain('Comments');
    expect(markup).not.toContain('Ask Gemini');
    expect(markup).not.toContain('>Settings<');
  });

  it('leads with the visual Preview hero and Launch live app CTA when a live site blocks inline framing', async () => {
    const markup = await renderInRouter(
      <PostPage
        project={{
          ...SAMPLE_PROJECT,
          siteFrameable: false,
          coverUrl: '/media/covers/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222.webp',
        }}
      />,
    );
    expect(markup).toContain('>Preview<');
    expect(markup).toContain('Open site');
    expect(markup).toContain('glossary.example.workers.dev');
    expect(markup).toContain(
      '/media/covers/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222.webp',
    );
    expect(markup).not.toContain('<iframe');
  });
});

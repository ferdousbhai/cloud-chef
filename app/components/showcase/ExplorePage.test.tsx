import { renderToStaticMarkup } from 'react-dom/server';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import type { PublicProjectView } from '~/lib/showcase';
import { ExplorePage } from './ExplorePage';

const SAMPLE: PublicProjectView = {
  id: '11111111-1111-4111-8111-111111111111',
  postId: null,
  name: 'Alberta Glossary',
  slug: 'alberta-glossary',
  path: '/ferdous/alberta-glossary',
  description: 'Interactive policy glossary.',
  isPublic: true,
  siteUrl: 'https://alberta.example.workers.dev',
  siteFrameable: true,
  coverUrl: '/media/covers/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222.webp',
  pinned: false,
  likeCount: 7,
  owner: { username: 'ferdous', name: 'Ferdous', image: null },
  updatedAt: Date.now() - 60_000,
  commentCount: 1,
  copyCount: 2,
  remixedFrom: null,
};

async function renderInRouter(element: ReactNode): Promise<string> {
  const rootRoute = createRootRoute({ component: () => element });
  const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ['/explore'] }) });
  await router.load();
  return renderToStaticMarkup(<RouterProvider router={router} />);
}

describe('ExplorePage', () => {
  it('renders sort tabs, visual cover image, creator handle, like count, and Visit CTA', async () => {
    const markup = await renderInRouter(<ExplorePage projects={[SAMPLE]} next={null} />);
    expect(markup).toContain('Explore');
    expect(markup).toContain('Latest');
    expect(markup).toContain('Most loved');
    expect(markup).toContain('Alberta Glossary');
    expect(markup).toContain('@ferdous');
    expect(markup).toContain(SAMPLE.coverUrl!);
    expect(markup).toContain('>7<');
    expect(markup).toContain('Visit');
  });

  it('renders a clear empty state when no public projects exist yet', async () => {
    const markup = await renderInRouter(<ExplorePage projects={[]} next={null} />);
    expect(markup).toContain('No public projects yet');
  });
});

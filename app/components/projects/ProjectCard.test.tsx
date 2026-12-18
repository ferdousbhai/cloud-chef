import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ProjectCard, type CardDeploy } from './ProjectCard';

function card(options: { siteUrl?: string | null; description?: string | null } = {}) {
  return renderToStaticMarkup(
    <ProjectCard
      title="ff"
      description={options.description ?? null}
      updatedAt={null}
      siteUrl={options.siteUrl === undefined ? 'https://theforbiddenfeminine.com/' : options.siteUrl}
      primary={null}
      menuItems={null}
    />,
  );
}

function published(deploy: CardDeploy, siteUrl: string | null = null) {
  return renderToStaticMarkup(
    <ProjectCard title="Shop" updatedAt={null} siteUrl={siteUrl} deploy={deploy} primary={null} menuItems={null} />,
  );
}

const noop = () => undefined;

describe('a project card', () => {
  it('shows the live preview tile, live host, and Live link when shipped, and respects siteFrameable=false', () => {
    const markup = card({ description: 'An editorial archive' });
    expect(markup).toContain('theforbiddenfeminine.com');
    expect(markup).toContain('An editorial archive');
    expect(markup).toContain('Open site: ff');
    expect(markup).toContain('<iframe');

    const unframeable = renderToStaticMarkup(
      <ProjectCard
        title="ff"
        updatedAt={null}
        siteUrl="https://theforbiddenfeminine.com/"
        siteFrameable={false}
        primary={null}
        menuItems={null}
      />,
    );
    expect(unframeable).not.toContain('<iframe');
    expect(unframeable).toContain('theforbiddenfeminine.com');
  });

  it('shows a calm Files badge for code-only projects with no live site', () => {
    const markup = card({ siteUrl: null });
    expect(markup).toContain('Files');
    expect(markup).not.toContain('Open site:');
    expect(markup).not.toContain('Not published yet');
  });

  it('says who last changed it, when that is known', () => {
    const at = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
    const markup = (updatedBy: string | null) =>
      renderToStaticMarkup(
        <ProjectCard
          title="Shop"
          updatedAt={at}
          updatedBy={updatedBy}
          siteUrl={null}
          primary={null}
          menuItems={null}
        />,
      );
    expect(markup('Sara')).toMatch(/<time[^>]*>2 hours ago<\/time> by Sara/);
    expect(markup(null)).not.toContain(' by ');
  });
});

describe('a project card for a project CloudChef ships', () => {
  it.each(['building', 'deploying', 'superseded'] as const)('says it is going live while %s', (state) => {
    const markup = published({ state, reason: null });
    expect(markup).toContain('Going live…');
    expect(markup).toContain('animate-spin');
  });

  it('says what a publish is doing and for how long, and that one not started yet is starting', () => {
    expect(published({ state: 'queued', reason: null })).toContain('Starting…');
    const building = published({
      state: 'building',
      reason: null,
      step: 'installing',
      stepStartedAt: Date.now() - 83_000,
    });
    expect(building).toContain('Setting things up…');
    expect(building).toMatch(/1:2[34]/);
    expect(published({ state: 'deploying', reason: null, step: 'publishing' }, 'https://shop.example.com')).toContain(
      'Going live…',
    );
  });

  it('keeps the Live button available while a new version goes live', () => {
    const markup = published({ state: 'building', reason: null }, 'https://shop.example.com');
    expect(markup).toContain('Going live…');
    expect(markup).toContain('Open site: Shop');
  });

  it('shows the live site cleanly once shipped', () => {
    const markup = published({ state: 'succeeded', reason: null }, 'https://shop.example.com');
    expect(markup).toContain('Open site: Shop');
    expect(markup).toContain('shop.example.com');
    expect(markup).not.toMatch(/Going live…|Didn&#x27;t publish/);
  });

  it("says it didn't publish and why, with a way to try again and to see details", () => {
    const markup = published({
      state: 'failed',
      reason: 'The build stopped with an error.',
      onRetry: noop,
      onShowLog: noop,
    });
    expect(markup).toContain('Didn&#x27;t publish');
    expect(markup).toContain('The build stopped with an error.');
    expect(markup).toContain('Try again');
    expect(markup).toContain('See details');
  });

  it('offers no Try again to someone who may only view the project', () => {
    const markup = published({ state: 'failed', reason: null, onShowLog: noop });
    expect(markup).not.toContain('Try again');
    expect(markup).toContain('See details');
  });
});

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
  it('shows the live host and Live site link when shipped, and never frames the site', () => {
    const markup = card({ description: 'An editorial archive' });
    expect(markup).toContain('theforbiddenfeminine.com');
    expect(markup).toContain('An editorial archive');
    expect(markup).toContain('Live site');
    expect(markup).not.toContain('<iframe');
    expect(markup).not.toContain('<img');
  });

  it('shows a calm Code badge for code-only projects with no live site', () => {
    const markup = card({ siteUrl: null });
    expect(markup).toContain('>Code<');
    expect(markup).not.toContain('Live site');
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
    expect(markup('Sara')).toMatch(/Updated <time[^>]*>2 hours ago<\/time> by Sara/);
    expect(markup(null)).not.toContain(' by ');
  });
});

describe('a project card for a project CloudChef ships', () => {
  it.each(['building', 'deploying', 'superseded'] as const)('says it is shipping while %s', (state) => {
    const markup = published({ state, reason: null });
    expect(markup).toContain('Shipping…');
    expect(markup).toContain('animate-spin');
  });

  it('says what a ship is doing and for how long, and that one not started yet is waiting', () => {
    expect(published({ state: 'queued', reason: null })).toContain('Waiting to start…');
    const building = published({
      state: 'building',
      reason: null,
      step: 'installing',
      stepStartedAt: Date.now() - 83_000,
    });
    expect(building).toContain('Installing packages…');
    expect(building).toMatch(/1:2[34]/);
    expect(published({ state: 'deploying', reason: null, step: 'publishing' }, 'https://shop.example.com')).toContain(
      'Shipping to Cloudflare…',
    );
  });

  it('keeps the Live site button available while a new version ships', () => {
    const markup = published({ state: 'building', reason: null }, 'https://shop.example.com');
    expect(markup).toContain('Shipping…');
    expect(markup).toContain('Live site');
  });

  it('shows the live site cleanly once shipped', () => {
    const markup = published({ state: 'succeeded', reason: null }, 'https://shop.example.com');
    expect(markup).toContain('Live site');
    expect(markup).toContain('shop.example.com');
    expect(markup).not.toMatch(/Shipping…|Didn&#x27;t ship/);
  });

  it("says it didn't ship and why, with a way to try again and to view the log", () => {
    const markup = published({
      state: 'failed',
      reason: 'The build stopped with an error.',
      onRetry: noop,
      onShowLog: noop,
    });
    expect(markup).toContain('Didn&#x27;t ship');
    expect(markup).toContain('The build stopped with an error.');
    expect(markup).toContain('Try again');
    expect(markup).toContain('View log');
  });

  it('offers no Try again to someone who may only view the project', () => {
    const markup = published({ state: 'failed', reason: null, onShowLog: noop });
    expect(markup).not.toContain('Try again');
    expect(markup).toContain('View log');
  });
});

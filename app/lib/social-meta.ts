import showcaseStyles from '~/styles/showcase.css?url';

const CANONICAL_ORIGIN = 'https://ghostbuild.dev';
const SOCIAL_IMAGE_WIDTH = '1200';
const SOCIAL_IMAGE_HEIGHT = '630';
const COVER_IMAGE_WIDTH = '1280';
const COVER_IMAGE_HEIGHT = '800';

interface SocialPageHeadOptions {
  title: string;
  description: string;
  path: string;
  imagePath: string;
  imageAlt: string;
  imageWidth?: string;
  imageHeight?: string;
}

function imageMimeForPath(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith('.webp')) {
    return 'image/webp';
  }
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
    return 'image/jpeg';
  }
  return 'image/png';
}

export function createSocialPageHead({
  title,
  description,
  path,
  imagePath,
  imageAlt,
  imageWidth = SOCIAL_IMAGE_WIDTH,
  imageHeight = SOCIAL_IMAGE_HEIGHT,
}: SocialPageHeadOptions) {
  const url = new URL(path, CANONICAL_ORIGIN).toString();
  const image = new URL(imagePath, CANONICAL_ORIGIN).toString();

  return {
    meta: [
      { title },
      { name: 'description', content: description },
      { property: 'og:title', content: title },
      { property: 'og:description', content: description },
      { property: 'og:type', content: 'website' },
      { property: 'og:site_name', content: 'GhostBuild' },
      { property: 'og:url', content: url },
      { property: 'og:image', content: image },
      { property: 'og:image:type', content: imageMimeForPath(imagePath) },
      { property: 'og:image:width', content: imageWidth },
      { property: 'og:image:height', content: imageHeight },
      { property: 'og:image:alt', content: imageAlt },
      { name: 'twitter:card', content: 'summary_large_image' },
      { name: 'twitter:title', content: title },
      { name: 'twitter:description', content: description },
      { name: 'twitter:image', content: image },
      { name: 'twitter:image:alt', content: imageAlt },
    ],
    links: [{ rel: 'canonical', href: url }],
  };
}

export function createPrivatePageHead(title: string, description: string, stylesheets: string[] = []) {
  const meta = [
    { title },
    { name: 'description', content: description },
    { name: 'robots', content: 'noindex, nofollow' },
  ];
  if (stylesheets.length === 0) {
    return { meta };
  }
  return {
    meta,
    links: stylesheets.map((href) => ({ rel: 'stylesheet', href })),
  };
}

/**
 * A public page (a person's profile, explore gallery, or a public project): indexable, with a link preview.
 */
export function createPublicPageHead({
  title,
  description,
  path,
  imagePath,
  imageAlt,
}: {
  title: string;
  description: string;
  path: string;
  imagePath?: string | null;
  imageAlt?: string;
}) {
  const hasCustomCover = Boolean(imagePath);
  const head = createSocialPageHead({
    title,
    description,
    path,
    imagePath: imagePath || '/social-preview-home-v6.png',
    imageAlt: imageAlt || 'GhostBuild — live showcase and managed hosting for apps built with AI agents',
    imageWidth: hasCustomCover ? COVER_IMAGE_WIDTH : SOCIAL_IMAGE_WIDTH,
    imageHeight: hasCustomCover ? COVER_IMAGE_HEIGHT : SOCIAL_IMAGE_HEIGHT,
  });
  return {
    ...head,
    links: [...head.links, { rel: 'stylesheet', href: showcaseStyles }],
  };
}

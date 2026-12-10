import showcaseStyles from '~/styles/showcase.css?url';

const CLOUDCHEF_ORIGIN = 'https://cloudchef.build';
const SOCIAL_IMAGE_WIDTH = '1200';
const SOCIAL_IMAGE_HEIGHT = '630';

interface SocialPageHeadOptions {
  title: string;
  description: string;
  path: string;
  imagePath: string;
  imageAlt: string;
}

export function createSocialPageHead({ title, description, path, imagePath, imageAlt }: SocialPageHeadOptions) {
  const url = new URL(path, CLOUDCHEF_ORIGIN).toString();
  const image = new URL(imagePath, CLOUDCHEF_ORIGIN).toString();

  return {
    meta: [
      { title },
      { name: 'description', content: description },
      { property: 'og:title', content: title },
      { property: 'og:description', content: description },
      { property: 'og:type', content: 'website' },
      { property: 'og:site_name', content: 'CloudChef' },
      { property: 'og:url', content: url },
      { property: 'og:image', content: image },
      { property: 'og:image:type', content: 'image/png' },
      { property: 'og:image:width', content: SOCIAL_IMAGE_WIDTH },
      { property: 'og:image:height', content: SOCIAL_IMAGE_HEIGHT },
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
 * A public showcase page (a person's page, a post, Explore): indexable, with a link preview. A post's preview is its
 * screenshot; without one, CloudChef's own picture.
 */
export function createPublicPageHead({
  title,
  description,
  path,
  image,
}: {
  title: string;
  description: string;
  path: string;
  image?: { path: string; width: number; height: number; alt: string; type: string } | null;
}) {
  const head = createSocialPageHead({
    title,
    description,
    path,
    imagePath: image?.path ?? '/social-preview-home-v5.png',
    imageAlt: image?.alt ?? 'CloudChef — make your own software and share it',
  });
  const links = [...head.links, { rel: 'stylesheet', href: showcaseStyles }];
  if (!image) {
    return { ...head, links };
  }
  const sized = new Map([
    ['og:image:type', image.type],
    ['og:image:width', String(image.width)],
    ['og:image:height', String(image.height)],
  ]);
  return {
    ...head,
    links,
    meta: head.meta.map((tag) => {
      const property = 'property' in tag ? tag.property : undefined;
      const replaced = property ? sized.get(property) : undefined;
      return property && replaced !== undefined ? { property, content: replaced } : tag;
    }),
  };
}

# Proposal: move in from Shopify, WordPress or any hosted site

Status: the page that sells it (/move, /shopify, /wordpress) and its request form are built (4f6aeff4, 2026-11-11);
the import step and the cutover checklist are not. The rest is the proposal as written on 2026-11-11; its "what
CloudChef needs" section was written from the READMEs and handoffs of the sites below, not from a reading of the
agent's code, so check each item against the code before estimating it.

## Positioning

**Leave the rented platform. Keep what works. Own the rest.**

A person with a Shopify theme, a WordPress site or a page-builder site gives CloudChef the address. CloudChef reads
what is public there, rebuilds it as their own web app, and publishes it to their own Cloudflare account. The code is
theirs, the data is theirs, and there are no themes, plugins or app subscriptions between them and a change they want.

For a shop, **Shopify stays as the backend** (owner's decision, 2026-11-11): products, inventory, checkout, payments,
tax and shipping remain Shopify's, read through the Storefront API. What moves is everything a customer sees. The pitch
for a shop is therefore speed, design freedom and no app or theme bloat. It is not "stop paying Shopify", and the page
must not say or imply that.

## What Shopify itself offers, and the gap

The owner's rule (2026-11-11): fill a gap, do not compete with Shopify. From one web search on 2026-11-11, mostly
agency and vendor write-ups rather than Shopify's own pages, so confirm on shopify.dev before the page quotes any of it:

- **Hydrogen and Oxygen.** Shopify's own framework for a custom storefront over the Storefront API, and Shopify's own
  hosting for it. Building a custom storefront on the Storefront API is therefore something Shopify supports and
  encourages. It is a developer product: a merchant hires a developer or an agency to use it.
- **Agent skills for Hydrogen** were reported in a mid-2026 developer preview: coding agents scaffold a storefront. Still
  a developer's workflow, and reported as not production-ready.
- Nothing found that lets a merchant with no developer turn their existing theme into a custom storefront. Sidekick and
  Shopify Magic were not found doing this.

So the gap is the merchant who wants a custom storefront and has no developer. CloudChef builds it with them from the
shop they already have, on Shopify's own supported API, and Shopify keeps the checkout and the subscription. Two honest
differences from Hydrogen on Oxygen to state plainly: the storefront runs in the merchant's own Cloudflare account, not
on Shopify's hosting, and some Shopify features were reported as Oxygen-only (the storefront's own MCP server, for one).
Whether to generate Hydrogen itself, so a merchant can move to Oxygen later, is an open question below.

## Proof we already have

All three are one client's (Sara's), built by the owner and published through CloudChef or Workers Builds. The owner
confirmed on 2026-11-11 that they may be named and shown as case studies.

| Site                   | Was                    | Now                                                                                                     | State                                                        |
| ---------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| saraadolfsen.com       | WordPress on Hostinger | TanStack Start on Workers, content in D1, images in R2, bilingual admin, mail routed through Cloudflare | Cut over 2026-10-04; old WordPress addresses redirect        |
| The Forbidden Feminine | Sanity for content     | Custom web app: own content store and editor, subscribers, magic-link sign-in, Stripe                   | Live                                                         |
| Bohemian Goddess       | Shopify theme          | Own storefront on Workers over the Storefront API, no third-party JavaScript                            | On its workers.dev link; the domain moves when Sara approves |

Bohemian Goddess is the case study the shop pitch needs, and it is the one that is not finished. A first measurement
is below. Still to gather: the monthly app fees the new storefront makes unnecessary, and a sentence from Sara we may
quote.

## Bohemian Goddess, measured

Home page, 2026-11-11, from one computer in Asia on an ordinary connection: a fresh headless Chromium at phone width,
three loads each, and five plain requests for the time to first byte. One place and one day, so treat the timings as a
first reading. The current site's bytes are undercounted, since about 40 of its requests come from hosts that hide
their size from the page.

|                              | Shopify theme (bohemiangoddess.com) | New storefront (workers.dev) |
| ---------------------------- | ----------------------------------- | ---------------------------- |
| Requests                     | 195 to 213                          | 20                           |
| Transferred                  | about 2.0 MB, undercounted          | 393 kB                       |
| Scripts                      | 107 to 127, about 1.1 MB            | 5, 177 kB                    |
| Third-party scripts          | 56 or 57                            | 0                            |
| Other hosts contacted        | 16                                  | 1 (cdn.shopify.com, images)  |
| Time to first byte           | 0.68 to 1.16 s                      | 1.27 to 2.34 s               |
| Page load event, three loads | 4.1 to 5.8 s                        | 2.8 to 4.7 s                 |

The page is a tenth of the requests and a fifth of the bytes, and loads no third-party script where the theme loads
analytics, ads, reviews and chat from 16 hosts. That is the claim the page can make.

Speed was the weak point in that first reading: the new storefront took 1.27 to 2.34 s to send its first byte, because
every page waited on fresh round trips to Shopify and to the reviews service. It was fixed the same day in the
storefront's own project (its commits `bf050e3` and `433726c`): public catalog reads are kept in an edge cache and
refreshed behind the response, and the home page streams its lower sections instead of waiting for them.

Measured again afterwards, with connection setup taken out (it is about 0.29 s to either site from here): the new
storefront answers 0.11 to 0.25 s after the connection is up, where it took over a second before. The Shopify theme
answers in about 0.05 s, since its pages are served from a cache at the edge. So the new storefront is now close to the
theme on first byte and far lighter after it, but it is not faster to first byte, and the page must not say it is.
Largest contentful paint was not captured.

Found on the way and fixed the same day: a product or collection address that matches nothing now answers 404 (commit
`ee13a5b`), and the new-arrivals read brings 19 kB from Shopify where it brought 193 kB (`697cd8f`), which took the
home page's HTML from 273 kB to 89 kB.

Still open: the storefront token cannot read the banner metaobjects Sara would edit, so the home page always shows the
default banners until she allows it in Shopify's admin; and collection pages still read every product in full
(`/collections/all-clothing` is 614 kB of HTML).

## What CloudChef needs

### 1. An import step: "paste your site's address"

One entry point on the home page and in a new project. CloudChef fetches what the old site publishes and hands it to
the agent as files in the workspace, so the first build starts from the person's real content.

| Source        | What is public                                                                                             | Notes                                                                                                                                                                                                                                                                                    |
| ------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shopify       | `/products.json`, `/collections.json`, pages, the sitemap                                                  | Checked on bohemiangoddess.com on 2026-11-11: `/products.json` answers with titles, descriptions, images, options, variants and prices. A store can turn this off. Used for the first build and the demo only; the published storefront reads the Storefront API with the owner's token. |
| WordPress     | `/wp-json/wp/v2/posts`, `pages`, `media`, `categories`; the sitemap; an export file the owner can download | The REST API is on by default but some hosts and plugins close it. Fall back to the sitemap and the pages themselves.                                                                                                                                                                    |
| Anything else | The sitemap and the pages                                                                                  | Read each page's text and images; take screenshots for the look. CloudChef already takes screenshots for the showcase.                                                                                                                                                                   |

Rules for the step:

- Fetch only what the address serves to anyone. No passwords, no admin sign-in to the old platform.
- The person states the site is theirs before the import runs. Copying someone else's shop must not be a feature.
- Cap pages, images and bytes per import, and fetch slowly.
- Keep every old address the import saw, for redirects (below).

### 2. No starters

The owner decided on 2026-11-11 against starters: kept copies of Sara's sites would have to be maintained beside the
sites themselves, which is what the handoff's "Not planned now: templates" already avoids. The agent builds each
imported site from scratch. What the two kinds of site need is written down here for it instead:

- **A content site** needs an editor its owner signs in to. Sara's two use documents in D1 with revision history,
  images in R2, and a schema-driven editor at `/admin`.
- **A shop** needs product and collection pages, a cart, the hand-off to Shopify's checkout, a strict content security
  policy, and the Storefront API token as a runtime secret. CloudChef walks the person through creating that token in
  Shopify's admin, since the import cannot do that for them.

### 3. A cutover checklist the agent follows

What the saraadolfsen.com move needed, as steps the agent proposes and the person approves one at a time:

1. Redirects from every old address to its new one.
2. The domain: nameservers to Cloudflare, or a custom domain on the Worker.
3. Mail: keep the existing mail records working before the nameservers move; Email Routing if they want it.
4. Image transformations on.
5. The old site stays up until the person says the new one is right. Bohemian Goddess is run this way now.

### 4. A page that sells it

`/move`, with `/shopify` and `/wordpress` as versions of it that open on their own case study. Each has the address
box at the top, the measured before and after, and what stays and what moves in one table.

## What stands in the way

- **A Cloudflare account.** A shop owner or a blogger mostly has none, and CloudChef hosts nobody in an account of
  its own (`docs/DECISIONS.md`). So this is sold as a service: the owner does the move with CloudChef, in an account
  the client owns.
- **One client.** All three proofs are Sara's. A second client, found through the page and done as a service, matters
  more than any of the build items above.
- **The showcase image check** (issue #154) is already required before sign-up is promoted. This promotes sign-up.

## Order

1. Finish and measure Bohemian Goddess.
2. `/move` with the three case studies and a "we'll do it with you" request form. No import step yet.
3. The Shopify import. It is the best demo: a person sees their own products in a new storefront in a minute.
4. The WordPress import.
5. Self-serve, for people who connect a Cloudflare account of their own.

## Open questions for the owner

- Should the agent build shops with Hydrogen, so nothing CloudChef builds is off Shopify's own path?
- Price of the done-with-you service, and whether it is fixed per site.
- The project's stated goal in the handoff is people building one project together. Does this replace that as the
  next thing built, or run beside it?

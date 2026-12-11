import { ChatBubbleIcon, HeartFilledIcon } from '~/components/ui/inline-icons';
import type { PostView } from '~/lib/showcase';
import { countLabel } from '~/lib/showcase';
import { Avatar } from './Avatar';
import { PostMedia } from './PostMedia';
import { PostLink } from './ShowcaseLinks';

/**
 * Posts as a grid of pictures, newest first: a person's page and Explore. Each tile is the site's picture with its
 * name along the bottom; hovering shows its likes and comments. `showAuthor` names who made each (Explore).
 */
export function PostGrid({ posts, showAuthor = false }: { posts: PostView[]; showAuthor?: boolean }) {
  return (
    <ul className="showcase-grid grid grid-cols-2 gap-1.5 sm:gap-3 md:grid-cols-3">
      {posts.map((post, index) => (
        <li key={post.id} className="min-w-0">
          <PostLink
            path={post.path}
            className="showcase-tile group relative block aspect-[16/10] overflow-hidden ring-1 ring-inset ring-black/10 transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-md no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--cc-accent) dark:ring-white/10"
            label={`${post.title}${showAuthor ? `, by ${post.author.name}` : ''}: ${countLabel(post.likeCount, 'like')}, ${countLabel(post.commentCount, 'comment')}`}
          >
            <PostMedia
              post={post}
              variant="tile"
              priority={index < 6}
              className="transition-transform duration-300 group-hover:scale-[1.02]"
            />
            <span className="showcase-tile__veil pointer-events-none absolute inset-0" aria-hidden />
            {post.remixedFrom ? (
              <span
                className="pointer-events-none absolute left-2 top-2 rounded-full bg-black/55 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur-xs"
                aria-hidden
              >
                Remix
              </span>
            ) : null}
            <span className="pointer-events-none absolute inset-x-0 bottom-0 flex min-w-0 items-end justify-between gap-2 p-2 sm:items-center sm:p-3">
              <span className="flex min-w-0 items-center gap-2">
                {showAuthor ? (
                  <Avatar
                    name={post.author.name}
                    image={post.author.image}
                    size={22}
                    className="hidden sm:inline-flex"
                  />
                ) : null}
                <span className="min-w-0">
                  <span className="block truncate text-xs font-semibold text-white sm:text-sm">{post.title}</span>
                  {showAuthor ? (
                    <span className="block truncate text-[11px] text-white/80">@{post.author.username}</span>
                  ) : null}
                </span>
              </span>
              {post.likeCount > 0 || post.commentCount > 0 ? (
                <span
                  className="inline-flex shrink-0 items-center gap-2 text-[11px] font-semibold text-white/90 sm:hidden"
                  aria-hidden
                >
                  {post.likeCount > 0 ? (
                    <span className="inline-flex items-center gap-0.5">
                      <HeartFilledIcon className="size-3" />
                      {post.likeCount}
                    </span>
                  ) : null}
                  {post.commentCount > 0 ? (
                    <span className="inline-flex items-center gap-0.5">
                      <ChatBubbleIcon className="size-3" />
                      {post.commentCount}
                    </span>
                  ) : null}
                </span>
              ) : null}
            </span>
            <span
              className="showcase-tile__counts pointer-events-none absolute inset-0 hidden items-center justify-center gap-5 text-sm font-semibold text-white sm:flex"
              aria-hidden
            >
              <span className="inline-flex items-center gap-1.5">
                <HeartFilledIcon className="size-4" />
                {post.likeCount}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <ChatBubbleIcon className="size-4" />
                {post.commentCount}
              </span>
            </span>
          </PostLink>
        </li>
      ))}
    </ul>
  );
}

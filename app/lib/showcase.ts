/**
 * Public profile and project page types shared across the server and browser: profiles at `/<username>`, projects
 * at `/<owner>/<slug>`, comment threads, notifications, and abuse reports.
 */

/** A person as their public profile shows them. */
export type PublicPerson = {
  username: string;
  name: string;
  image: string | null;
  bio: string | null;
  projects: number;
  followers?: number;
  following?: number;
};

/** Who owns a project, wrote a comment, or triggered a notification. */
type ShowcaseAuthor = { username: string | null; name: string; image: string | null };

/** A project as `/<username>` and `/<owner>/<slug>` present it (shipped live or stored as code). */
export type PublicProjectView = {
  id: string;
  /** Internal thread anchor id (`posts.id`), when threads or a publish have created one. */
  postId: string | null;
  name: string;
  slug: string;
  /** Its page, `/<owner>/<slug>` (its git address without `.git`). */
  path: string;
  description: string | null;
  isPublic: boolean;
  /** The live site's address when shipped, or null for code-only / unshipped projects. */
  siteUrl: string | null;
  siteFrameable?: boolean | null;
  /** Visual cover screenshot or custom image served from CloudChef media storage. */
  coverUrl?: string | null;
  /** Whether the project is pinned to the top of its creator's profile. */
  pinned?: boolean;
  /** Total public hearts on this project. */
  likeCount?: number;
  owner: { username: string; name: string; image: string | null };
  /** Most recent activity (publish or creation time), in Unix ms. */
  updatedAt: number;
  commentCount: number;
  copyCount: number;
  /** The public project this one was remixed from, when its source is public. */
  remixedFrom: { title: string; path: string; username: string } | null;
};

/** Sort mode for the `/explore` live app gallery. */
export type ExploreSort = 'latest' | 'popular' | 'following';

/** Where the next page of a person's or gallery's public projects starts. */
export type ShowcaseCursor = { updatedAt: number; id: string; score?: number };

/** Where the next page of a project's comment threads starts. */
export type ThreadCursor = { pinnedAt: number | null; state: ThreadState; activeAt: number; number: number };

function isThreadState(value: string | null): value is ThreadState {
  return value === 'open' || value === 'on_its_way' || value === 'closed';
}

/** Reads a `ThreadCursor` from URL query parameters, or returns null when absent or invalid. */
export function parseThreadCursorParams(params: URLSearchParams): ThreadCursor | null {
  const stateParam = params.get('cursorState');
  const activeAt = Number(params.get('cursorActiveAt'));
  const number = Number(params.get('cursorNumber'));
  const pinnedRaw = params.get('cursorPinnedAt');
  if (!isThreadState(stateParam) || !Number.isSafeInteger(activeAt) || !Number.isSafeInteger(number) || number < 1) {
    return null;
  }
  const pinnedAt = pinnedRaw === null || pinnedRaw === '' ? null : Number(pinnedRaw);
  if (pinnedAt !== null && !Number.isSafeInteger(pinnedAt)) {
    return null;
  }
  return { pinnedAt, state: stateParam, activeAt, number };
}

/** Appends a `ThreadCursor` to URL query parameters for the next page request. */
export function appendThreadCursorParams(params: URLSearchParams, cursor: ThreadCursor): void {
  params.set('cursorState', cursor.state);
  params.set('cursorActiveAt', String(cursor.activeAt));
  params.set('cursorNumber', String(cursor.number));
  if (cursor.pinnedAt !== null) {
    params.set('cursorPinnedAt', String(cursor.pinnedAt));
  }
}

export type PostComment = {
  id: string;
  body: string;
  createdAt: number;
  author: ShowcaseAuthor;
  /** Posted by CloudChef, answering `author`'s `@cloudchef`. */
  byAgent: boolean;
};

/** A thread's state: open; on its way; closed. */
export type ThreadState = 'open' | 'on_its_way' | 'closed';
export type CloseReason = 'changed' | 'not_planned' | 'duplicate';

/** A numbered comment thread on a project: its opening comment, latest replies, and state. */
export type PostThread = {
  id: string;
  number: number;
  kind: 'comment' | 'suggestion';
  state: ThreadState;
  closeReason: CloseReason | null;
  /** For a duplicate: the number of the thread it is the same as. */
  sameAs: number | null;
  /** When it was closed, or marked on its way. */
  stateAt: number | null;
  locked: boolean;
  pinned: boolean;
  activeAt: number;
  /** Written about an earlier shipped version of the project. */
  onEarlierVersion: boolean;
  first: PostComment;
  /** The latest replies, oldest first; `replyCount` says how many there are in all. */
  replies: PostComment[];
  replyCount: number;
  /** Optional remix origin referenced when someone suggested an improvement. */
  suggestion: { name: string; path: string | null; siteUrl: string | null; ownChange?: boolean } | null;
  /** What the viewer may do: null when nobody is signed in. */
  viewer: { following: boolean; canClose: boolean; canEdit: boolean } | null;
};

export type NotificationView = {
  id: string;
  kind:
    | 'project_copied'
    | 'post_commented'
    | 'post_removed'
    | 'comment_removed'
    | 'project_shared'
    | 'comment_replied'
    | 'comment_mentioned'
    | 'thread_closed'
    | 'change_suggested';
  actor: ShowcaseAuthor | null;
  projectName: string | null;
  postPath: string | null;
  /** The thread's number on the project, for a thread notification. */
  threadNumber: number | null;
  /** A comment's first words, or the reason something was taken down. */
  detail: string | null;
  createdAt: number;
  unread: boolean;
};

export const REPORT_REASONS = [
  'scam_or_phishing',
  'sexual',
  'violent_or_hateful',
  'copied_without_permission',
  'spam',
  'other',
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

/** How each reason reads in the report dialog. */
export const REPORT_REASON_LABELS = {
  scam_or_phishing: 'It’s a scam or asks for passwords or money',
  sexual: 'Sexual content',
  violent_or_hateful: 'Violent or hateful',
  copied_without_permission: 'It copies someone’s work without permission',
  spam: 'Spam',
  other: 'Something else',
} satisfies Record<ReportReason, string>;

export const DESCRIPTION_MAX = 300;
export const BIO_MAX = 300;
export const COMMENT_MAX = 1000;

/** "3 projects", "1 project". */
export function countLabel(count: number, one: string, many = `${one}s`): string {
  return `${new Intl.NumberFormat('en').format(count)} ${count === 1 ? one : many}`;
}

/** "just now", "5m", "3h", "2d", or a date. */
export function timeAgo(at: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) {
    return 'just now';
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return `${hours}h`;
  }
  const days = Math.round(hours / 24);
  if (days < 7) {
    return `${days}d`;
  }
  return new Date(at).toLocaleDateString('en', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

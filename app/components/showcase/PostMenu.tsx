import { lazy, Suspense, useState } from 'react';
import {
  CodeIcon,
  CopyIcon,
  DotsHorizontalIcon,
  ExclamationTriangleIcon,
  EyeNoneIcon,
  Link2Icon,
  MinusCircledIcon,
  Pencil1Icon,
  TrashIcon,
} from '@radix-ui/react-icons';
import { Menu, MenuItem, MenuSeparator } from '@ui/Menu';
import { lazyToast } from '~/lib/lazy-toast';
import { messageOf } from '~/lib/json-request';
import { removeReel, setPostShown } from '~/lib/showcase-api';
import type { PostView } from '~/lib/showcase';
import { useShowcaseViewer } from './ViewerContext';

const CaptionDialog = lazy(() => import('./PostDialogs').then((module) => ({ default: module.CaptionDialog })));
const DeletePostDialog = lazy(() => import('./PostDialogs').then((module) => ({ default: module.DeletePostDialog })));
const ReportDialog = lazy(() => import('./PostDialogs').then((module) => ({ default: module.ReportDialog })));

type Dialog = 'caption' | 'delete' | 'report' | null;

/**
 * A post's own menu. Its author (and a team project's admins) can edit the caption, remove its clip, hide it from
 * their page, or delete it; anyone can copy its link or report it.
 */
export function PostMenu({
  post,
  onCaption,
  onGone,
  onReelRemoved,
  onOpenInAi,
  onRemix,
  isPrivate = false,
}: {
  post: PostView;
  /** A private project's post: it is on nobody's page, so there's nothing to hide it from. */
  isPrivate?: boolean;
  onCaption: (caption: string | null) => void;
  /** Hidden or deleted: gone from this page. */
  onGone: () => void;
  /** Its clip was taken off; the post stays. */
  onReelRemoved?: () => void;
  /** Opens local AI / Git clone instructions. */
  onOpenInAi?: () => void;
  /** Starts remixing this app when Remix is tucked into the menu. */
  onRemix?: () => void;
}) {
  const { manages } = useShowcaseViewer();
  const [dialog, setDialog] = useState<Dialog>(null);
  const mine = manages(post.id);

  const copyLink = () => {
    void navigator.clipboard
      .writeText(new URL(post.path, window.location.origin).toString())
      .then(() => lazyToast.success('Link copied.'))
      .catch(() => lazyToast.error('The link couldn’t be copied.'));
  };
  const hide = () => {
    setPostShown(post.id, false)
      .then(() => {
        lazyToast.success(`${post.title} is hidden from your page. Show it again from your page.`);
        onGone();
      })
      .catch((error) => lazyToast.error(messageOf(error, 'The post couldn’t be hidden. Try again.')));
  };

  const takeOffClip = () => {
    removeReel(post.id)
      .then(() => {
        lazyToast.success('The clip is off your post. Its picture stays.');
        onReelRemoved?.();
      })
      .catch((error) => lazyToast.error(messageOf(error, 'The clip couldn’t be removed. Try again.')));
  };

  return (
    <>
      <Menu
        buttonProps={{
          variant: 'subtle',
          title: `More for ${post.title}`,
          inline: true,
          className: 'showcase-icon-button !min-h-10 !p-0',
          icon: <DotsHorizontalIcon className="size-5" />,
        }}
      >
        {mine ? (
          <>
            <MenuItem action={() => setDialog('caption')}>
              <Pencil1Icon />
              Edit caption
            </MenuItem>
            {post.reel ? (
              <MenuItem action={takeOffClip}>
                <MinusCircledIcon />
                Remove clip
              </MenuItem>
            ) : null}
            {isPrivate ? null : (
              <MenuItem action={hide}>
                <EyeNoneIcon />
                Hide from my page
              </MenuItem>
            )}
            <MenuSeparator />
          </>
        ) : null}
        {onOpenInAi ? (
          <MenuItem action={onOpenInAi}>
            <CodeIcon />
            Open in local AI / Git
          </MenuItem>
        ) : null}
        {onRemix ? (
          <MenuItem action={onRemix}>
            <CopyIcon />
            Remix this app
          </MenuItem>
        ) : null}
        <MenuItem action={copyLink}>
          <Link2Icon />
          Copy link
        </MenuItem>
        {mine ? (
          <MenuItem danger action={() => setDialog('delete')}>
            <TrashIcon />
            Delete post
          </MenuItem>
        ) : (
          <MenuItem danger action={() => setDialog('report')}>
            <ExclamationTriangleIcon />
            Report
          </MenuItem>
        )}
      </Menu>
      {dialog === 'caption' ? (
        <Suspense fallback={null}>
          <CaptionDialog
            postId={post.id}
            caption={post.caption}
            onSaved={(caption) => {
              setDialog(null);
              onCaption(caption);
            }}
            onClose={() => setDialog(null)}
          />
        </Suspense>
      ) : null}
      {dialog === 'delete' ? (
        <Suspense fallback={null}>
          <DeletePostDialog
            postId={post.id}
            title={post.title}
            onDeleted={() => {
              setDialog(null);
              lazyToast.success('The post is deleted.');
              onGone();
            }}
            onClose={() => setDialog(null)}
          />
        </Suspense>
      ) : null}
      {dialog === 'report' ? (
        <Suspense fallback={null}>
          <ReportDialog postId={post.id} onClose={() => setDialog(null)} />
        </Suspense>
      ) : null}
    </>
  );
}

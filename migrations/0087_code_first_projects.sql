-- Pivot to code-first projects: add optional short project description and drop retired social showcase tables
-- (likes, follows, and screenshot media storage). Existing `posts` rows are kept as thread anchors for `post_comments`.

ALTER TABLE org_projects ADD COLUMN description TEXT CHECK (length(description) <= 300);

DROP TRIGGER IF EXISTS post_media_deleted;
DROP TABLE IF EXISTS post_media_deletions;
DROP TABLE IF EXISTS post_media;
DROP TABLE IF EXISTS post_likes;
DROP TABLE IF EXISTS follows;

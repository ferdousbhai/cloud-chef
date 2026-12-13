-- Visual-first showcase layer: real project cover screenshots/images, pinning, likes, and creator follows.
ALTER TABLE org_projects ADD COLUMN cover_key TEXT;
ALTER TABLE org_projects ADD COLUMN cover_updated_at INTEGER;
ALTER TABLE org_projects ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1));
ALTER TABLE org_projects ADD COLUMN like_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE project_likes (
  project_id TEXT NOT NULL REFERENCES org_projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, user_id)
);

CREATE INDEX idx_project_likes_user
ON project_likes(user_id, created_at DESC);

CREATE TABLE user_follows (
  follower_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  following_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (follower_id, following_id),
  CHECK (follower_id <> following_id)
);

CREATE INDEX idx_user_follows_following
ON user_follows(following_id, created_at DESC);

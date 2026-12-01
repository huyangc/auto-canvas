ALTER TABLE cloud_projects
  ADD COLUMN component_count integer NOT NULL DEFAULT 0,
  ADD COLUMN component_count_version integer NOT NULL DEFAULT 0,
  ADD COLUMN netlistable boolean NOT NULL DEFAULT false,
  ADD COLUMN netlistable_version integer NOT NULL DEFAULT 0,
  ADD COLUMN tags text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN preview_revision text NOT NULL DEFAULT '';
CREATE INDEX cloud_projects_parts ON cloud_projects (user_id, component_count, updated_at DESC, id DESC);
CREATE INDEX cloud_projects_name ON cloud_projects (user_id, lower(name), id);
CREATE INDEX cloud_projects_tags ON cloud_projects USING gin (tags);

ALTER TABLE group_projects
  ADD COLUMN component_count integer NOT NULL DEFAULT 0,
  ADD COLUMN component_count_version integer NOT NULL DEFAULT 0,
  ADD COLUMN netlistable boolean NOT NULL DEFAULT false,
  ADD COLUMN netlistable_version integer NOT NULL DEFAULT 0,
  ADD COLUMN tags text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN preview_revision text NOT NULL DEFAULT '';
CREATE INDEX group_projects_parts ON group_projects (group_id, status, component_count, updated_at DESC, id DESC);
CREATE INDEX group_projects_name ON group_projects (group_id, status, lower(name), id);
CREATE INDEX group_projects_tags ON group_projects USING gin (tags);

ALTER TABLE notebook_projects
  ADD COLUMN component_count integer NOT NULL DEFAULT 0,
  ADD COLUMN component_count_version integer NOT NULL DEFAULT 0,
  ADD COLUMN netlistable boolean NOT NULL DEFAULT false,
  ADD COLUMN netlistable_version integer NOT NULL DEFAULT 0,
  ADD COLUMN tags text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN preview_revision text NOT NULL DEFAULT '';
CREATE INDEX notebook_projects_parts ON notebook_projects (notebook_id, status, component_count, updated_at DESC, id DESC);
CREATE INDEX notebook_projects_name ON notebook_projects (notebook_id, status, lower(name), id);
CREATE INDEX notebook_projects_tags ON notebook_projects USING gin (tags);

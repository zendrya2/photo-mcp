// SQLite is the entire persistence layer: the photo index (hashes +
// metadata, so re-scans are incremental rather than re-hashing everything
// every time) and the rule store (natural-language organizing policies,
// which need to survive across sessions since the calling LLM's own
// conversation memory resets but these rules shouldn't).
//
// better-sqlite3 (synchronous) rather than an async driver: every call
// here is a quick local read/write with no network involved, so sync
// calls keep the tool handlers simple without actually blocking anything
// that matters.

import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Photo, Rule, Source, SourceKind, StagedAction, StagedActionKind } from './types.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('local_folder', 'android_device')),
  label TEXT,
  local_path TEXT,
  device_id TEXT,
  remote_path TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  local_cache_path TEXT NOT NULL,
  display_path TEXT NOT NULL,
  filename TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  mtime TEXT,
  width INTEGER,
  height INTEGER,
  sha256 TEXT NOT NULL,
  phash TEXT NOT NULL,
  is_screenshot INTEGER NOT NULL DEFAULT 0,
  last_scanned_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(source_id, display_path)
);
CREATE INDEX IF NOT EXISTS idx_photos_sha256 ON photos(sha256);
CREATE INDEX IF NOT EXISTS idx_photos_source ON photos(source_id);

CREATE TABLE IF NOT EXISTS rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  scope TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS staged_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('delete', 'move', 'tag')),
  target_path TEXT,
  tag TEXT,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','rejected')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  applied_at TEXT
);
`;

export class PhotoDb {
  readonly conn: Database.Database;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.conn = new Database(path);
    this.conn.pragma('journal_mode = WAL');
    this.conn.exec(SCHEMA);
  }

  close() {
    this.conn.close();
  }

  // --- sources ---

  addSource(input: {
    kind: SourceKind;
    label?: string;
    local_path?: string;
    device_id?: string;
    remote_path?: string;
  }): Source {
    const stmt = this.conn.prepare(
      `INSERT INTO sources (kind, label, local_path, device_id, remote_path) VALUES (@kind, @label, @local_path, @device_id, @remote_path)`
    );
    const info = stmt.run({
      kind: input.kind,
      label: input.label ?? null,
      local_path: input.local_path ?? null,
      device_id: input.device_id ?? null,
      remote_path: input.remote_path ?? null,
    });
    return this.getSource(Number(info.lastInsertRowid))!;
  }

  getSource(id: number): Source | undefined {
    return this.conn.prepare(`SELECT * FROM sources WHERE id = ?`).get(id) as Source | undefined;
  }

  listSources(): Source[] {
    return this.conn.prepare(`SELECT * FROM sources ORDER BY id`).all() as Source[];
  }

  // --- photos ---

  upsertPhoto(photo: Omit<Photo, 'id' | 'last_scanned_at'>): Photo {
    const stmt = this.conn.prepare(`
      INSERT INTO photos (source_id, local_cache_path, display_path, filename, size_bytes, mtime, width, height, sha256, phash, is_screenshot)
      VALUES (@source_id, @local_cache_path, @display_path, @filename, @size_bytes, @mtime, @width, @height, @sha256, @phash, @is_screenshot)
      ON CONFLICT(source_id, display_path) DO UPDATE SET
        local_cache_path = excluded.local_cache_path,
        size_bytes = excluded.size_bytes,
        mtime = excluded.mtime,
        width = excluded.width,
        height = excluded.height,
        sha256 = excluded.sha256,
        phash = excluded.phash,
        is_screenshot = excluded.is_screenshot,
        last_scanned_at = datetime('now')
    `);
    stmt.run(photo);
    return this.conn
      .prepare(`SELECT * FROM photos WHERE source_id = ? AND display_path = ?`)
      .get(photo.source_id, photo.display_path) as Photo;
  }

  // Used by scan_source to decide whether a file needs re-hashing: if the
  // size and mtime we already recorded match what's on disk/device now,
  // skip pulling and hashing it again.
  getPhotoBySourceAndPath(sourceId: number, displayPath: string): Photo | undefined {
    return this.conn
      .prepare(`SELECT * FROM photos WHERE source_id = ? AND display_path = ?`)
      .get(sourceId, displayPath) as Photo | undefined;
  }

  getPhoto(id: number): Photo | undefined {
    return this.conn.prepare(`SELECT * FROM photos WHERE id = ?`).get(id) as Photo | undefined;
  }

  listPhotos(sourceId?: number): Photo[] {
    if (sourceId !== undefined) {
      return this.conn.prepare(`SELECT * FROM photos WHERE source_id = ?`).all(sourceId) as Photo[];
    }
    return this.conn.prepare(`SELECT * FROM photos`).all() as Photo[];
  }

  // Exact duplicates: same sha256, meaning byte-identical content regardless
  // of filename/location.
  findExactDuplicateGroups(sourceId?: number): Photo[][] {
    const rows = this.listPhotos(sourceId);
    const bySha = new Map<string, Photo[]>();
    for (const p of rows) {
      const group = bySha.get(p.sha256) ?? [];
      group.push(p);
      bySha.set(p.sha256, group);
    }
    return [...bySha.values()].filter((g) => g.length > 1);
  }

  // --- rules ---

  addRule(text: string, scope?: string): Rule {
    const info = this.conn
      .prepare(`INSERT INTO rules (text, scope) VALUES (?, ?)`)
      .run(text, scope ?? null);
    return this.conn.prepare(`SELECT * FROM rules WHERE id = ?`).get(info.lastInsertRowid) as Rule;
  }

  listRules(activeOnly = true): Rule[] {
    if (activeOnly) {
      return this.conn.prepare(`SELECT * FROM rules WHERE active = 1 ORDER BY id`).all() as Rule[];
    }
    return this.conn.prepare(`SELECT * FROM rules ORDER BY id`).all() as Rule[];
  }

  deactivateRule(id: number): void {
    this.conn.prepare(`UPDATE rules SET active = 0 WHERE id = ?`).run(id);
  }

  // --- staged actions ---

  stageAction(input: {
    photo_id: number;
    action: StagedActionKind;
    target_path?: string;
    tag?: string;
    reason?: string;
  }): StagedAction {
    const info = this.conn
      .prepare(
        `INSERT INTO staged_actions (photo_id, action, target_path, tag, reason) VALUES (@photo_id, @action, @target_path, @tag, @reason)`
      )
      .run({
        photo_id: input.photo_id,
        action: input.action,
        target_path: input.target_path ?? null,
        tag: input.tag ?? null,
        reason: input.reason ?? null,
      });
    return this.conn.prepare(`SELECT * FROM staged_actions WHERE id = ?`).get(info.lastInsertRowid) as StagedAction;
  }

  listStagedActions(status?: StagedAction['status']): StagedAction[] {
    if (status) {
      return this.conn.prepare(`SELECT * FROM staged_actions WHERE status = ? ORDER BY id`).all(status) as StagedAction[];
    }
    return this.conn.prepare(`SELECT * FROM staged_actions ORDER BY id`).all() as StagedAction[];
  }

  getStagedAction(id: number): StagedAction | undefined {
    return this.conn.prepare(`SELECT * FROM staged_actions WHERE id = ?`).get(id) as StagedAction | undefined;
  }

  markStagedAction(id: number, status: 'applied' | 'rejected'): void {
    this.conn
      .prepare(`UPDATE staged_actions SET status = ?, applied_at = datetime('now') WHERE id = ?`)
      .run(status, id);
  }
}

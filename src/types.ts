// Shared types used across the DB layer and tool modules. Kept in one
// place since both sides need to agree on exactly what a "source",
// "photo", "rule", and "staged action" look like.

export type SourceKind = 'local_folder' | 'android_device';

export interface Source {
  id: number;
  kind: SourceKind;
  label: string | null;
  local_path: string | null;
  device_id: string | null;
  remote_path: string | null;
  created_at: string;
}

export interface Photo {
  id: number;
  source_id: number;
  // Where the actual bytes live for local inspection (hashing, thumbnails).
  // For local_folder sources this is the same as display_path. For
  // android_device sources this is a pulled cache copy under data/device-cache/,
  // since perceptual hashing needs decoded pixels, which means the bytes
  // have to be on this machine at least temporarily.
  local_cache_path: string;
  // The path the user actually thinks of as this photo's location: the
  // original local path, or the device's remote path.
  display_path: string;
  filename: string;
  size_bytes: number;
  mtime: string | null;
  width: number | null;
  height: number | null;
  sha256: string;
  phash: string;
  is_screenshot: 0 | 1;
  last_scanned_at: string;
}

export interface Rule {
  id: number;
  text: string;
  scope: string | null;
  active: 0 | 1;
  created_at: string;
}

export type StagedActionKind = 'delete' | 'move' | 'tag';
export type StagedActionStatus = 'pending' | 'applied' | 'rejected';

export interface StagedAction {
  id: number;
  photo_id: number;
  action: StagedActionKind;
  target_path: string | null;
  tag: string | null;
  reason: string | null;
  status: StagedActionStatus;
  created_at: string;
  applied_at: string | null;
}

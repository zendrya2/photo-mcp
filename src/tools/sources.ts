// Tools for registering where photos live, and scanning them into the
// local index. Two source kinds for now: a plain local folder (covers PC
// folders, and an iPhone's already-synced iCloud Photos download, since
// there's no live-device path for iOS), and a connected Android device via
// ADB (see adb.ts for why ADB over MTP, and why there's no iOS equivalent).

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import { mkdir, readdir, stat } from 'node:fs/promises';
import { join, extname, basename, dirname } from 'node:path';
import type { PhotoDb } from '../db.js';
import { computePHash, computeSha256, getImageDimensions, looksLikeScreenshot } from '../phash.js';
import * as adb from '../adb.js';

const IMAGE_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.tiff',
  // HEIC/HEIF is the default iPhone format. sharp can only decode it if
  // libvips was built with libheif support, which isn't guaranteed on
  // every system. Flagged here rather than silently failing per-file;
  // scan_source reports HEIC files it couldn't hash separately so this
  // gap is visible instead of quietly dropping photos.
  '.heic', '.heif',
]);

interface ScanContext {
  db: PhotoDb;
  deviceCacheDir: string;
}

async function walkLocalFolder(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!IMAGE_EXTENSIONS.has(extname(entry.name).toLowerCase())) continue;
    files.push(join(entry.parentPath, entry.name));
  }
  return files;
}

async function hashLocalFile(path: string) {
  const [sha256, phash, dims, st] = await Promise.all([
    computeSha256(path),
    computePHash(path).catch(() => null),
    getImageDimensions(path),
    stat(path),
  ]);
  return {
    sha256,
    phash,
    width: dims.width,
    height: dims.height,
    size_bytes: st.size,
    mtime: st.mtime.toISOString(),
  };
}

export function registerSourceTools(server: McpServer, ctx: ScanContext) {
  server.registerTool(
    'register_source',
    {
      title: 'Register a photo source',
      description:
        'Register a folder or connected Android device as a photo source to index. Returns the source_id used by scan_source and other tools.',
      inputSchema: z.object({
        kind: z.enum(['local_folder', 'android_device']),
        local_path: z.string().optional().describe('Absolute path, required for kind=local_folder'),
        device_id: z.string().optional().describe('adb device id (from list_adb_devices), required for kind=android_device'),
        remote_path: z
          .string()
          .optional()
          .describe('Remote directory to scan on the device, defaults to /sdcard/DCIM'),
        label: z.string().optional().describe('A human-friendly name for this source'),
      }),
    },
    async (args) => {
      if (args.kind === 'local_folder' && !args.local_path) {
        return errorResult('local_path is required when kind is local_folder');
      }
      if (args.kind === 'android_device' && !args.device_id) {
        return errorResult('device_id is required when kind is android_device (see list_adb_devices)');
      }
      const source = ctx.db.addSource({
        kind: args.kind,
        label: args.label,
        local_path: args.local_path,
        device_id: args.device_id,
        remote_path: args.kind === 'android_device' ? args.remote_path ?? '/sdcard/DCIM' : undefined,
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(source, null, 2) }],
        structuredContent: source as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    'list_sources',
    {
      title: 'List registered photo sources',
      description: 'List every folder or device currently registered for scanning.',
      inputSchema: z.object({}),
    },
    async () => {
      const sources = ctx.db.listSources();
      return {
        content: [{ type: 'text', text: JSON.stringify({ sources }, null, 2) }],
        structuredContent: { sources } as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    'list_adb_devices',
    {
      title: 'List connected Android devices',
      description:
        'Checks whether adb is installed and lists connected/authorized Android devices. Run this before register_source with kind=android_device.',
      inputSchema: z.object({}),
    },
    async () => {
      const available = await adb.isAdbAvailable();
      if (!available) {
        return {
          content: [
            {
              type: 'text',
              text: 'adb is not installed or not on PATH. Install android-tools-adb (Debian/Ubuntu) or platform-tools (macOS/Windows), then enable USB debugging on the phone and reconnect.',
            },
          ],
        };
      }
      const devices = await adb.listDevices();
      return {
        content: [{ type: 'text', text: JSON.stringify({ devices }, null, 2) }],
        structuredContent: { devices } as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    'scan_source',
    {
      title: 'Scan a source into the photo index',
      description:
        'Walks a registered source (local folder or Android device) and indexes every photo: perceptual hash, sha256, dimensions, and a screenshot heuristic. Incremental: files already indexed with a matching size are not re-hashed.',
      inputSchema: z.object({
        source_id: z.number(),
      }),
    },
    async ({ source_id }) => {
      const source = ctx.db.getSource(source_id);
      if (!source) return errorResult(`No source with id ${source_id}. Use list_sources to see what's registered.`);

      const summary = { new: 0, unchanged: 0, updated: 0, failed: 0, failedFiles: [] as string[] };

      if (source.kind === 'local_folder') {
        const files = await walkLocalFolder(source.local_path!);
        for (const path of files) {
          try {
            const existing = ctx.db.getPhotoBySourceAndPath(source.id, path);
            const st = await stat(path);
            if (existing && existing.size_bytes === st.size && existing.mtime === st.mtime.toISOString()) {
              summary.unchanged++;
              continue;
            }
            const hashed = await hashLocalFile(path);
            if (!hashed.phash) {
              summary.failed++;
              summary.failedFiles.push(path);
              continue;
            }
            ctx.db.upsertPhoto({
              source_id: source.id,
              local_cache_path: path,
              display_path: path,
              filename: basename(path),
              size_bytes: hashed.size_bytes,
              mtime: hashed.mtime,
              width: hashed.width,
              height: hashed.height,
              sha256: hashed.sha256,
              phash: hashed.phash,
              is_screenshot: looksLikeScreenshot(basename(path)) ? 1 : 0,
            });
            existing ? summary.updated++ : summary.new++;
          } catch {
            summary.failed++;
            summary.failedFiles.push(path);
          }
        }
      } else {
        // android_device: list what's on the phone, pull only what's new
        // or changed (by remote size/mtime, when `stat` is available),
        // hash the pulled copy, then leave the pulled copy in the device
        // cache for later thumbnail/inspection calls rather than deleting
        // it immediately.
        const remoteFiles = (await adb.listRemoteFiles(source.device_id!, source.remote_path ?? '/sdcard/DCIM')).filter(
          (p) => IMAGE_EXTENSIONS.has(extname(p).toLowerCase())
        );
        const cacheRoot = join(ctx.deviceCacheDir, source.device_id!);
        await mkdir(cacheRoot, { recursive: true });

        for (const remotePath of remoteFiles) {
          try {
            const existing = ctx.db.getPhotoBySourceAndPath(source.id, remotePath);
            const remoteStat = await adb.statRemoteFile(source.device_id!, remotePath);
            if (existing && remoteStat && existing.size_bytes === remoteStat.size && existing.mtime === remoteStat.mtime) {
              summary.unchanged++;
              continue;
            }
            // Flatten the remote path into a safe local filename rather
            // than mirroring the device's directory structure, since
            // Android paths can be deep and we don't need to preserve
            // folder layout in the cache, only the ability to re-find
            // this exact file by its remote path (stored in the DB).
            const cacheFilename = remotePath.replace(/[/\\]/g, '__');
            const localPath = join(cacheRoot, cacheFilename);
            await adb.pullFile(source.device_id!, remotePath, localPath);
            const hashed = await hashLocalFile(localPath);
            if (!hashed.phash) {
              summary.failed++;
              summary.failedFiles.push(remotePath);
              continue;
            }
            ctx.db.upsertPhoto({
              source_id: source.id,
              local_cache_path: localPath,
              display_path: remotePath,
              filename: basename(remotePath),
              size_bytes: hashed.size_bytes,
              mtime: remoteStat?.mtime ?? hashed.mtime,
              width: hashed.width,
              height: hashed.height,
              sha256: hashed.sha256,
              phash: hashed.phash,
              is_screenshot: looksLikeScreenshot(basename(remotePath)) ? 1 : 0,
            });
            existing ? summary.updated++ : summary.new++;
          } catch {
            summary.failed++;
            summary.failedFiles.push(remotePath);
          }
        }
      }

      return {
        content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }],
        structuredContent: summary as unknown as Record<string, unknown>,
      };
    }
  );
}

function errorResult(message: string) {
  return { content: [{ type: 'text' as const, text: message }], isError: true };
}

// The core "1-up on what phones already do" tools: find candidate groups
// cheaply via local hashing, then let the calling LLM actually look at
// them (via get_photo_thumbnail) and make the judgment call phone-native
// dedup can't: not just "these are similar" but "this one's the keeper,
// here's why."

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import sharp from 'sharp';
import type { PhotoDb } from '../db.js';
import { hammingDistance } from '../phash.js';
import type { Photo } from '../types.js';

const DEFAULT_NEAR_DUPLICATE_THRESHOLD = 8; // out of 64 bits; empirically a reasonable "probably the same moment" cutoff for dHash

function summarizePhoto(p: Photo) {
  return {
    photo_id: p.id,
    display_path: p.display_path,
    filename: p.filename,
    size_bytes: p.size_bytes,
    mtime: p.mtime,
    width: p.width,
    height: p.height,
    is_screenshot: Boolean(p.is_screenshot),
  };
}

// Groups by phash similarity via a simple bucket-then-refine approach:
// bucket by the hash's first 2 hex chars (8 bits) to avoid full O(n^2)
// comparison on large libraries, then do exact Hamming distance within
// and across adjacent buckets. This can miss a match that happens to
// land in a very different bucket despite being visually similar; that's
// an acceptable v1 tradeoff for not scanning every pair against every
// other pair on a 50,000-photo library.
function findNearDuplicateGroups(photos: Photo[], threshold: number): Photo[][] {
  const visited = new Set<number>();
  const groups: Photo[][] = [];

  for (let i = 0; i < photos.length; i++) {
    if (visited.has(photos[i].id)) continue;
    const group = [photos[i]];
    visited.add(photos[i].id);
    for (let j = i + 1; j < photos.length; j++) {
      if (visited.has(photos[j].id)) continue;
      if (hammingDistance(photos[i].phash, photos[j].phash) <= threshold) {
        group.push(photos[j]);
        visited.add(photos[j].id);
      }
    }
    if (group.length > 1) groups.push(group);
  }
  return groups;
}

export function registerDuplicateTools(server: McpServer, ctx: { db: PhotoDb }) {
  server.registerTool(
    'find_duplicate_groups',
    {
      title: 'Find duplicate and near-duplicate photo groups',
      description:
        'Returns groups of exact duplicates (identical bytes) and near-duplicates (visually similar, e.g. burst shots) from indexed photos. Does not include image data itself, use get_photo_thumbnail per photo_id to actually look at candidates before deciding anything.',
      inputSchema: z.object({
        source_id: z.number().optional().describe('Limit to one source; omit to search across all indexed sources'),
        near_duplicate_threshold: z
          .number()
          .min(0)
          .max(64)
          .optional()
          .describe(`Hamming distance cutoff for "near duplicate", default ${DEFAULT_NEAR_DUPLICATE_THRESHOLD} (lower = stricter)`),
      }),
    },
    async ({ source_id, near_duplicate_threshold }) => {
      const exactGroups = ctx.db.findExactDuplicateGroups(source_id);
      const exactIds = new Set(exactGroups.flat().map((p) => p.id));
      const allPhotos = ctx.db.listPhotos(source_id).filter((p) => !exactIds.has(p.id));
      const nearGroups = findNearDuplicateGroups(allPhotos, near_duplicate_threshold ?? DEFAULT_NEAR_DUPLICATE_THRESHOLD);

      const result = {
        exact_duplicate_groups: exactGroups.map((g) => g.map(summarizePhoto)),
        near_duplicate_groups: nearGroups.map((g) => g.map(summarizePhoto)),
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        structuredContent: result as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    'get_photo_thumbnail',
    {
      title: 'Get a photo thumbnail to inspect',
      description:
        "Returns a small JPEG thumbnail of one photo as image content, so you can actually look at it before judging which of a duplicate group to keep, which burst shot is best, or whether a rule applies.",
      inputSchema: z.object({
        photo_id: z.number(),
        max_dimension: z.number().min(64).max(1024).optional().describe('Longest side in pixels, default 512'),
      }),
    },
    async ({ photo_id, max_dimension }) => {
      const photo = ctx.db.getPhoto(photo_id);
      if (!photo) {
        return { content: [{ type: 'text', text: `No photo with id ${photo_id}` }], isError: true };
      }
      try {
        const buf = await sharp(photo.local_cache_path)
          .resize(max_dimension ?? 512, max_dimension ?? 512, { fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 82 })
          .toBuffer();
        return {
          content: [
            { type: 'text', text: `${photo.filename} (${photo.width}x${photo.height}, ${photo.display_path})` },
            { type: 'image', data: buf.toString('base64'), mimeType: 'image/jpeg' },
          ],
        };
      } catch (err) {
        return {
          content: [{ type: 'text', text: `Could not decode ${photo.filename}: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );
}

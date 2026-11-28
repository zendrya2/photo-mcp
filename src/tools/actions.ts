// The safety layer: nothing here ever touches a file until stage_action
// has been called and then explicitly applied. This is the deliberate
// alternative to how native phone/cloud dedup tools quietly auto-archive
// or auto-delete things: every action is visible, explained (via `reason`),
// and reversible right up until apply_staged_action runs.
//
// A second, quieter safety rule lives in here too: for a photo that came
// from an Android device, "delete" never touches the phone itself, only
// this tool's local cached copy. Rearranging or deleting things live on
// someone's phone is a meaningfully bigger blast radius than organizing a
// local copy, and defaulting to the safer behavior matters more than
// matching the literal verb. See apply_staged_action below.

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import { mkdir, rename, copyFile, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { PhotoDb } from '../db.js';

export function registerActionTools(server: McpServer, ctx: { db: PhotoDb }) {
  server.registerTool(
    'stage_action',
    {
      title: 'Stage a proposed action on a photo',
      description:
        'Proposes (does not perform) deleting, moving, or tagging a photo, with a human-readable reason. Nothing happens to the actual file until apply_staged_action confirms it.',
      inputSchema: z.object({
        photo_id: z.number(),
        action: z.enum(['delete', 'move', 'tag']),
        target_path: z.string().optional().describe('Required for action=move: where to put the organized copy'),
        tag: z.string().optional().describe('Required for action=tag'),
        reason: z.string().optional().describe('Why this action is being proposed, shown to the user for confirmation'),
      }),
    },
    async (args) => {
      if (args.action === 'move' && !args.target_path) {
        return errorResult('target_path is required for action=move');
      }
      if (args.action === 'tag' && !args.tag) {
        return errorResult('tag is required for action=tag');
      }
      const photo = ctx.db.getPhoto(args.photo_id);
      if (!photo) return errorResult(`No photo with id ${args.photo_id}`);

      const staged = ctx.db.stageAction(args);
      return {
        content: [{ type: 'text', text: JSON.stringify(staged, null, 2) }],
        structuredContent: staged as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    'list_staged_actions',
    {
      title: 'List staged actions',
      description: 'Lists proposed actions awaiting confirmation (or already applied/rejected, if asked).',
      inputSchema: z.object({
        status: z.enum(['pending', 'applied', 'rejected']).optional(),
      }),
    },
    async ({ status }) => {
      const actions = ctx.db.listStagedActions(status);
      return {
        content: [{ type: 'text', text: JSON.stringify({ actions }, null, 2) }],
        structuredContent: { actions } as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    'reject_staged_action',
    {
      title: 'Reject a staged action',
      description: 'Marks a staged action as rejected. Nothing was ever done to the file, this just closes it out.',
      inputSchema: z.object({ staged_action_id: z.number() }),
    },
    async ({ staged_action_id }) => {
      ctx.db.markStagedAction(staged_action_id, 'rejected');
      return { content: [{ type: 'text', text: `Staged action ${staged_action_id} rejected.` }] };
    }
  );

  server.registerTool(
    'apply_staged_action',
    {
      title: 'Apply a staged action',
      description:
        'Actually performs a previously staged action. For photos from an Android device, "delete" only removes this tool\'s local cached copy, never the file on the phone.',
      inputSchema: z.object({ staged_action_id: z.number() }),
    },
    async ({ staged_action_id }) => {
      const staged = ctx.db.getStagedAction(staged_action_id);
      if (!staged) return errorResult(`No staged action with id ${staged_action_id}`);
      if (staged.status !== 'pending') return errorResult(`Staged action ${staged_action_id} is already ${staged.status}`);

      const photo = ctx.db.getPhoto(staged.photo_id);
      if (!photo) return errorResult(`Staged action references photo ${staged.photo_id}, which no longer exists in the index`);
      const source = ctx.db.getSource(photo.source_id);
      const isDeviceSource = source?.kind === 'android_device';

      let message: string;
      try {
        if (staged.action === 'move') {
          await mkdir(dirname(staged.target_path!), { recursive: true });
          if (isDeviceSource) {
            // Bring a copy into the organized local library; the file on
            // the phone is left exactly where it was.
            await copyFile(photo.local_cache_path, staged.target_path!);
            message = `Copied ${photo.filename} to ${staged.target_path}. Original on device (${photo.display_path}) left untouched.`;
          } else {
            try {
              await rename(photo.local_cache_path, staged.target_path!);
            } catch (err) {
              // EXDEV: rename across filesystems/devices isn't allowed,
              // fall back to copy + remove the original.
              if ((err as NodeJS.ErrnoException).code === 'EXDEV') {
                await copyFile(photo.local_cache_path, staged.target_path!);
                await unlink(photo.local_cache_path);
              } else {
                throw err;
              }
            }
            message = `Moved ${photo.filename} to ${staged.target_path}.`;
          }
        } else if (staged.action === 'delete') {
          if (isDeviceSource) {
            await unlink(photo.local_cache_path);
            message = `Removed the cached copy of ${photo.filename}. The original on the device (${photo.display_path}) was left untouched by design; delete it on the phone directly if you want it gone there too.`;
          } else {
            await unlink(photo.local_cache_path);
            message = `Deleted ${photo.filename} (${photo.display_path}).`;
          }
        } else {
          // tag: no separate tag store yet in v1, recorded only in the
          // staged_actions row itself for now.
          message = `Tagged ${photo.filename} as "${staged.tag}" (recorded; no EXIF/sidecar write yet in v1).`;
        }
      } catch (err) {
        return errorResult(`Failed to apply staged action ${staged_action_id}: ${(err as Error).message}`);
      }

      ctx.db.markStagedAction(staged_action_id, 'applied');
      return { content: [{ type: 'text', text: message }] };
    }
  );
}

function errorResult(message: string) {
  return { content: [{ type: 'text' as const, text: message }], isError: true };
}

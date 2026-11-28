// The natural-language policy store. Deliberately dumb storage only: this
// server does not try to interpret or apply a rule's meaning itself (that
// would mean embedding an LLM call inside the MCP server, which breaks the
// "bring your own model" promise). A rule is just text the calling LLM
// reads back via list_rules and decides how to apply, e.g. by walking
// photos with find_duplicate_groups / list results and staging actions
// that match the stated policy.

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import type { PhotoDb } from '../db.js';

export function registerRuleTools(server: McpServer, ctx: { db: PhotoDb }) {
  server.registerTool(
    'add_rule',
    {
      title: 'Add an organizing rule',
      description:
        'Store a natural-language organizing policy, e.g. "screenshots of recipes go in a Recipes folder" or "never touch photos with grandma in them even if blurry." Persisted locally, so it applies on future scans without being restated.',
      inputSchema: z.object({
        text: z.string(),
        scope: z.string().optional().describe('Optional: restrict to a subset, e.g. "screenshots only"'),
      }),
    },
    async ({ text, scope }) => {
      const rule = ctx.db.addRule(text, scope);
      return {
        content: [{ type: 'text', text: JSON.stringify(rule, null, 2) }],
        structuredContent: rule as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    'list_rules',
    {
      title: 'List organizing rules',
      description: 'List active (or all) stored organizing rules.',
      inputSchema: z.object({
        include_inactive: z.boolean().optional(),
      }),
    },
    async ({ include_inactive }) => {
      const rules = ctx.db.listRules(!include_inactive);
      return {
        content: [{ type: 'text', text: JSON.stringify({ rules }, null, 2) }],
        structuredContent: { rules } as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    'delete_rule',
    {
      title: 'Deactivate an organizing rule',
      description: 'Deactivates a rule by id (soft delete, keeps history rather than removing the row).',
      inputSchema: z.object({ rule_id: z.number() }),
    },
    async ({ rule_id }) => {
      ctx.db.deactivateRule(rule_id);
      return { content: [{ type: 'text', text: `Rule ${rule_id} deactivated.` }] };
    }
  );
}

#!/usr/bin/env node
// Entrypoint: wires up the local SQLite index and registers every tool
// module onto one McpServer, served over stdio (the standard transport for
// a locally-run MCP server launched by a client like Claude Desktop/Claude
// Code, as opposed to a hosted HTTP server).

import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PhotoDb } from './db.js';
import { registerSourceTools } from './tools/sources.js';
import { registerDuplicateTools } from './tools/duplicates.js';
import { registerRuleTools } from './tools/rules.js';
import { registerActionTools } from './tools/actions.js';

const projectRoot = join(fileURLToPath(import.meta.url), '..', '..');
const dataDir = join(projectRoot, 'data');
const dbPath = join(dataDir, 'photo-mcp.db');
const deviceCacheDir = join(dataDir, 'device-cache');

const db = new PhotoDb(dbPath);

const server = new McpServer({ name: 'photo-mcp', version: '0.1.0' });

registerSourceTools(server, { db, deviceCacheDir });
registerDuplicateTools(server, { db });
registerRuleTools(server, { db });
registerActionTools(server, { db });

const transport = new StdioServerTransport();
await server.connect(transport);

// Keep the DB connection open for the process lifetime; close it cleanly
// on the signals a client disconnecting / a host shutting down would send.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    db.close();
    process.exit(0);
  });
}

// Shared setup used by both entrypoints (stdio for a desktop MCP client,
// HTTP for a phone-based one; see index.ts and http.ts). Keeping tool
// registration in exactly one place means the two transports can never
// drift apart from each other.
//
// Split into two steps rather than one `createServer()`, because the two
// transports need different lifetimes for different parts of this: the
// SQLite connection (createDb) is expensive and should be opened once and
// shared for the whole process's lifetime, but an `McpServer` instance can
// only ever be connected to one transport at a time ("Use a separate
// Server instance per connection," per the SDK itself) — stdio only ever
// has one connection for the process's life, so one McpServer is fine
// there, but the HTTP entrypoint needs a fresh McpServer per incoming
// request while still sharing the one underlying `db`.

import { McpServer } from '@modelcontextprotocol/server';
import { join } from 'node:path';
import { PhotoDb } from './db.js';
import { registerSourceTools } from './tools/sources.js';
import { registerDuplicateTools } from './tools/duplicates.js';
import { registerRuleTools } from './tools/rules.js';
import { registerActionTools } from './tools/actions.js';

export function createDb(projectRoot: string): { db: PhotoDb; deviceCacheDir: string } {
  const dataDir = join(projectRoot, 'data');
  const dbPath = join(dataDir, 'photo-mcp.db');
  const deviceCacheDir = join(dataDir, 'device-cache');
  return { db: new PhotoDb(dbPath), deviceCacheDir };
}

export function createMcpServer(db: PhotoDb, deviceCacheDir: string): McpServer {
  const server = new McpServer({ name: 'photo-mcp', version: '0.1.0' });
  registerSourceTools(server, { db, deviceCacheDir });
  registerDuplicateTools(server, { db });
  registerRuleTools(server, { db });
  registerActionTools(server, { db });
  return server;
}

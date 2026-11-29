#!/usr/bin/env node
// Entrypoint: stdio by default (the standard transport for a locally-run
// MCP server launched by a desktop client like Claude Desktop/Claude
// Code), or HTTP if PHOTO_MCP_HTTP is set (for a phone-based MCP client
// like Atomic Chat, which can't spawn a local subprocess the way a
// desktop client can; see http.ts and the README's Android guide).

import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb, createMcpServer } from './server.js';
import { startHttpServer } from './http.js';

const projectRoot = join(fileURLToPath(import.meta.url), '..', '..');

if (process.env.PHOTO_MCP_HTTP) {
  await startHttpServer(projectRoot);
} else {
  const { db, deviceCacheDir } = createDb(projectRoot);
  const server = createMcpServer(db, deviceCacheDir);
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
}

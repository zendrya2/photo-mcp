// HTTP transport, for a phone-based MCP client (Atomic Chat, see the
// README's Android guide) that can't spawn a local subprocess the way a
// desktop client spawning this same server over stdio can. Same tools,
// same database, same everything, just reachable over the LAN instead of
// stdin/stdout.
//
// Stateless Streamable HTTP (no session IDs, plain JSON responses rather
// than SSE): this is a single-user personal tool, not a multi-tenant
// service, so the extra complexity of session management buys nothing.
// Token auth is the real protection, not DNS-rebinding header checks,
// since "any device on your home Wi-Fi" is a much larger trust boundary
// than "this one browser tab," and a stolen/guessed token is the actual
// risk worth closing off.

import { createServer as createHttpServer } from 'node:http';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { networkInterfaces } from 'node:os';
import { createDb, createMcpServer } from './server.js';

const DEFAULT_PORT = 7319;

function loadOrCreateToken(dataDir: string): string {
  const path = join(dataDir, 'http-token.txt');
  try {
    const existing = readFileSync(path, 'utf8').trim();
    if (existing) return existing;
  } catch {
    // doesn't exist yet, fall through to generating one
  }
  mkdirSync(dataDir, { recursive: true });
  const token = randomBytes(24).toString('base64url');
  writeFileSync(path, token + '\n', { mode: 0o600 });
  return token;
}

function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  // timingSafeEqual throws on length mismatch rather than returning false,
  // and a length difference is itself not sensitive here (tokens are a
  // fixed, known length), so compare lengths first.
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function listLanAddresses(): string[] {
  const addresses: string[] = [];
  for (const iface of Object.values(networkInterfaces())) {
    for (const addr of iface ?? []) {
      if (addr.family === 'IPv4' && !addr.internal) addresses.push(addr.address);
    }
  }
  return addresses;
}

export async function startHttpServer(projectRoot: string): Promise<void> {
  const dataDir = join(projectRoot, 'data');
  const token = loadOrCreateToken(dataDir);
  const port = Number(process.env.PHOTO_MCP_HTTP_PORT ?? DEFAULT_PORT);

  // The SQLite connection is expensive and shared for the process's whole
  // lifetime. The McpServer wrapper and the transport are the opposite:
  // both are built to handle exactly one connection and then be
  // discarded, confirmed directly against this SDK version, not just
  // inferred from docs: reusing either reliably crashes ("this instance
  // is already connected to a transport" for a reused McpServer; an
  // outright uncaught error for a reused transport), reproduced
  // independent of any MCP client library down to raw node:http requests.
  // Each `/mcp` request below gets its own fresh McpServer (registering
  // the same tools fresh is cheap, just schema/closure setup) and its own
  // fresh transport, both bound to the one shared `db`.
  const { db, deviceCacheDir } = createDb(projectRoot);

  const httpServer = createHttpServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, name: 'photo-mcp' }));
      return;
    }

    if (req.url !== '/mcp') {
      res.writeHead(404);
      res.end('not found');
      return;
    }

    const auth = req.headers.authorization ?? '';
    const presented = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
    if (!constantTimeEqual(presented, token)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'missing or invalid bearer token' }));
      return;
    }

    const server = createMcpServer(db, deviceCacheDir);
    const transport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // stateless
      enableJsonResponse: true, // plain JSON instead of SSE, simpler for a mobile client
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (err) {
      console.error('Error handling /mcp request:', err);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: (err as Error).message }));
      }
    } finally {
      await transport.close();
    }
  });

  httpServer.listen(port, '0.0.0.0', () => {
    const addresses = listLanAddresses();
    console.log(`photo-mcp HTTP listening on port ${port}`);
    console.log(`Token: ${token}`);
    console.log('Reachable at (from another device on the same network):');
    for (const addr of addresses) {
      console.log(`  http://${addr}:${port}/mcp`);
    }
    if (addresses.length === 0) {
      console.log('  (no LAN address detected; check this machine is on Wi-Fi/Ethernet)');
    }
  });

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      httpServer.close();
      db.close();
      process.exit(0);
    });
  }
}

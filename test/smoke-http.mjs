#!/usr/bin/env node
// Real end-to-end test of the HTTP transport: starts the server as an
// actual child process listening on a real port, connects a real MCP
// client over real HTTP (not a mocked fetch), with and without the
// correct bearer token. This is what an Android phone running Atomic
// Chat would actually be doing, minus the Wi-Fi.

import { Client } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { readFileSync, rmSync, existsSync } from 'node:fs';
import assert from 'node:assert/strict';

const projectRoot = join(fileURLToPath(import.meta.url), '..', '..');
const PORT = 7320; // distinct from the default, so this can run alongside a real instance

rmSync(join(projectRoot, 'data'), { recursive: true, force: true });

console.log('Starting server in HTTP mode...');
const proc = spawn('node', [join(projectRoot, 'dist', 'index.js')], {
  cwd: projectRoot,
  env: { ...process.env, PHOTO_MCP_HTTP: '1', PHOTO_MCP_HTTP_PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let startupOutput = '';
proc.stdout.on('data', (chunk) => { startupOutput += chunk.toString(); });
proc.stderr.on('data', (chunk) => { startupOutput += chunk.toString(); });

async function waitForHealth(timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://localhost:${PORT}/health`);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`server did not become healthy within ${timeoutMs}ms. Output so far:\n${startupOutput}`);
}

let passed = 0;
let failed = 0;
async function check(label, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${label}`);
  } catch (err) {
    failed++;
    console.error(`FAIL  ${label}`);
    console.error(err);
  }
}

try {
  await waitForHealth();

  await check('GET /health needs no auth', async () => {
    const res = await fetch(`http://localhost:${PORT}/health`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.name, 'photo-mcp');
  });

  await check('POST /mcp without a token is rejected (401)', async () => {
    const res = await fetch(`http://localhost:${PORT}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(res.status, 401);
  });

  const token = readFileSync(join(projectRoot, 'data', 'http-token.txt'), 'utf8').trim();
  assert.ok(token.length > 20, 'expected a real generated token on disk');

  await check('real MCP client, over real HTTP, with the token, lists tools', async () => {
    const transport = new StreamableHTTPClientTransport(new URL(`http://localhost:${PORT}/mcp`), {
      authProvider: { token: async () => token },
    });
    const client = new Client({ name: 'smoke-http-test', version: '0.0.0' });
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.ok(tools.find((t) => t.name === 'register_source'));
    await client.close();
  });

  await check('a wrong token is rejected even via the real client', async () => {
    const transport = new StreamableHTTPClientTransport(new URL(`http://localhost:${PORT}/mcp`), {
      authProvider: { token: async () => 'definitely-the-wrong-token' },
    });
    const client = new Client({ name: 'smoke-http-test-bad-token', version: '0.0.0' });
    await assert.rejects(() => client.connect(transport));
  });

  await check('token file is not world-readable', async () => {
    const { statSync } = await import('node:fs');
    const mode = statSync(join(projectRoot, 'data', 'http-token.txt')).mode & 0o777;
    assert.equal(mode, 0o600, `expected 0600, got 0${mode.toString(8)}`);
  });
} finally {
  proc.kill();
  if (failed > 0) {
    console.error('\n--- server stdout/stderr during this run ---');
    console.error(startupOutput);
  }
}

console.log(`\n${passed}/${passed + failed} HTTP checks reported ok.`);
if (failed > 0) {
  console.error('\nHTTP SMOKE TEST FAILED');
  process.exitCode = 1;
} else {
  console.log('\nAll HTTP smoke checks passed.');
}

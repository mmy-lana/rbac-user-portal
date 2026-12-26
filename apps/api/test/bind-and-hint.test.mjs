import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Regression tests for two boot-level guarantees:
 *
 * 1. The API binds to loopback (127.0.0.1) by default and honours an explicit
 *    HOST override (0.0.0.0 for container port publishing) — HOST is validated
 *    and rejected when malformed.
 * 2. The client's `vault.session.hint` cookie (and any refresh cookie name) is
 *    never accepted as authorization: only a valid Bearer access token opens a
 *    protected route. Unauthenticated requests never touch the database, so the
 *    test runs the built API against a deliberately unreachable DATABASE_URL.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.resolve(here, '..');
const entry = path.join(apiRoot, 'dist', 'main.js');
const UNREACHABLE_DB = 'postgresql://unused:unused@127.0.0.1:1/unused';

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function baseEnv() {
  const env = { ...process.env };
  delete env.HOST;
  return {
    ...env,
    NODE_ENV: 'development',
    DATABASE_URL: UNREACHABLE_DB,
    DATABASE_POOL_URL: UNREACHABLE_DB,
    WEB_APP_ORIGIN: 'http://localhost:5173',
    JWT_ACCESS_SECRET: 'test_access_secret_minimum_32_bytes_0123456789',
    JWT_REFRESH_SECRET: 'test_refresh_secret_minimum_32_bytes_0123456789',
  };
}

function startApi(extraEnv) {
  const child = spawn(process.execPath, [entry], {
    cwd: apiRoot,
    env: { ...baseEnv(), ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const capture = (chunk) => { output += String(chunk); };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);
  return { child, getOutput: () => output };
}

async function waitFor(fn, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value !== undefined && value !== false) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw lastError ?? new Error('condition not met before timeout');
}

async function stop(child) {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  await waitFor(() => child.exitCode !== null, 5000).catch(() => child.kill('SIGKILL'));
}

test('default bind is loopback and the session-hint cookie never grants authorization', async () => {
  const port = await freePort();
  const { child, getOutput } = startApi({ PORT: String(port) });
  try {
    const me = await waitFor(async () => {
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/auth/me`);
      return res.status === 401 ? res : false;
    });
    assert.equal(me.status, 401);
    const body = await me.json();
    assert.equal(body.error.code, 'UNAUTHORIZED');

    // The hint cookie — alone, with a bogus refresh cookie, and with other
    // cookies — is still an unauthenticated request.
    for (const cookie of [
      'vault.session.hint=1',
      'vault.session.hint=1; vault_refresh_token=not-a-real-token',
      '__Host-vault_refresh_token=not-a-real-token',
    ]) {
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/auth/me`, { headers: { cookie } });
      assert.equal(res.status, 401, `cookie "${cookie}" must not authorize`);
    }
    // A malformed token is rejected the same way.
    const bearer = await fetch(`http://127.0.0.1:${port}/api/v1/auth/me`, {
      headers: { authorization: 'Bearer not-a-real-token' },
    });
    assert.equal(bearer.status, 401);

    // The startup banner reports the loopback bind address.
    await waitFor(() => getOutput().includes(`127.0.0.1:${port}`) || undefined);
  } finally {
    await stop(child);
  }
});

test('HOST override keeps container publishing working', async () => {
  const port = await freePort();
  const { child, getOutput } = startApi({ PORT: String(port), HOST: '0.0.0.0' });
  try {
    await waitFor(() => getOutput().includes(`0.0.0.0:${port}`) || undefined);
    // A 0.0.0.0 listener is also reachable through loopback (Docker port mapping).
    const res = await waitFor(async () => {
      const r = await fetch(`http://127.0.0.1:${port}/api/v1/auth/me`);
      return r.status === 401 ? r : false;
    });
    assert.equal(res.status, 401);
  } finally {
    await stop(child);
  }
});

test('a malformed HOST fails fast with an actionable error', async () => {
  const { child, getOutput } = startApi({ PORT: String(await freePort()), HOST: 'not a host' });
  const exitCode = await waitFor(() => (child.exitCode !== null ? child.exitCode : false), 15000);
  assert.notEqual(exitCode, 0);
  assert.match(getOutput(), /Invalid HOST value/);
});

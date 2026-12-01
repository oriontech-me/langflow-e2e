// Unit tests for scripts/lib/destination-fetch.mjs, and for the consumers that must
// reach the destination through it.
// Run with: npm run test:scripts
//
// What these protect: once the destination is reachable only through a proxy, every
// call the VM makes to it (the App's mint, the credential preflight, the umbrella, the
// routines' issues, the orphan report) goes through that proxy, and nothing else does:
// Slack and github.com stay direct. The servers are local: a CONNECT proxy, plain and
// over TLS (the real one is HTTPS), and an HTTPS destination with a throwaway cert.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, spawn } from "node:child_process";
import { createServer as createNetServer, connect as netConnect } from "node:net";
import { createServer as createTlsServer } from "node:tls";
import { createServer as createHttpsServer } from "node:https";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, rmSync, chmodSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./tmp-dir.mjs";
import { destinationFetch, openTunnel } from "./destination-fetch.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..");

let dir;
let pair; // { key, cert, certPath }

before(() => {
  dir = makeTempDir("destination-fetch");
  const key = join(dir, "key.pem");
  const cert = join(dir, "cert.pem");
  const r = spawnSync(
    "openssl",
    ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2",
     "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"],
    { encoding: "utf8" },
  );
  // No skip: a missing openssl must fail this lane, not pass it silently.
  assert.equal(r.status, 0, `openssl could not make the test certificate: ${r.stderr || r.error}`);
  pair = { key: readFileSync(key), cert: readFileSync(cert), certPath: cert };
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Every socket a server accepted, so `close()` does not wait on a kept-alive one. */
function closable(server) {
  const sockets = new Set();
  server.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); });
  server.on("secureConnection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); });
  return () => new Promise((resolve) => { for (const s of sockets) s.destroy(); server.close(() => resolve()); });
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

/** An HTTPS destination that answers the few GitHub calls the consumers make. */
async function startDestination() {
  const seen = [];
  const server = createHttpsServer({ key: pair.key, cert: pair.cert }, (req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      const json = (status, value, extra = {}) => {
        res.writeHead(status, { "content-type": "application/json", ...extra });
        res.end(JSON.stringify(value));
      };
      if (req.url.startsWith("/status/")) {
        res.writeHead(Number(req.url.split("/")[2]));
        res.end();
      } else if (req.method === "GET" && /\/issues(\?|$)/.test(req.url)) {
        json(200, []);
      } else if (req.method === "GET") {
        json(200, { full_name: "org/repo" });
      } else {
        // An issue comes back with the labels it was created with, as GitHub's does: the
        // routine checks them.
        let labels = [];
        try {
          labels = (JSON.parse(body).labels ?? []).map((name) => ({ name }));
        } catch {
          labels = [];
        }
        json(201, { number: 7, html_url: "https://destination.test/org/repo/issues/7", labels, token: "minted-token", expires_at: "2030-01-01T00:00:00Z", echo: body }, { "x-test": "yes" });
      }
    });
  });
  const close = closable(server);
  const port = await listen(server);
  return { port, seen, close };
}

/**
 * A CONNECT proxy. `tls` serves it over TLS, as the real one is. `refuse` answers the
 * CONNECT with a 403; `stall` accepts the request and never answers.
 */
async function startProxy({ tls = false, refuse = false, stall = false } = {}) {
  const connects = [];
  const onSocket = (client) => {
    let buf = "";
    client.on("error", () => {});
    const onData = (chunk) => {
      buf += chunk.toString("latin1");
      if (!buf.includes("\r\n\r\n")) return;
      client.off("data", onData);
      const authority = buf.slice(0, buf.indexOf("\r\n")).split(" ")[1];
      connects.push(authority);
      if (stall) return;
      if (refuse) {
        client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
        return;
      }
      const port = Number(authority.split(":").pop());
      const upstream = netConnect(port, "127.0.0.1", () => {
        client.write("HTTP/1.1 200 Connection established\r\n\r\n");
        upstream.pipe(client);
        client.pipe(upstream);
      });
      upstream.on("error", () => client.destroy());
    };
    client.on("data", onData);
  };
  const server = tls
    ? createTlsServer({ key: pair.key, cert: pair.cert }, onSocket)
    : createNetServer(onSocket);
  const close = closable(server);
  const port = await listen(server);
  return { url: `${tls ? "https" : "http"}://localhost:${port}`, connects, close };
}

const trust = () => ({ proxy: { ca: pair.cert }, target: { ca: pair.cert } });

test("no proxy configured: the base fetch is returned untouched", () => {
  const base = async () => new Response("direct");
  assert.equal(destinationFetch({ proxy: "", host: "destination.test", baseFetch: base }), base);
  assert.equal(destinationFetch({ proxy: undefined, host: "destination.test", baseFetch: base }), base);
});

test("a proxy that is neither http nor https is refused when it is configured, not on first use", () => {
  assert.throws(() => destinationFetch({ proxy: "socks5://proxy.test:1080", host: "destination.test" }), /DESTINATION_PROXY.*http/);
  assert.throws(() => destinationFetch({ proxy: "not a url", host: "destination.test" }), /DESTINATION_PROXY/);
});

test("a request for the destination goes through an http proxy's CONNECT tunnel", async () => {
  const dest = await startDestination();
  const proxy = await startProxy();
  try {
    const f = destinationFetch({ proxy: proxy.url, host: `localhost:${dest.port}`, tlsOptions: trust() });
    const res = await f(`https://localhost:${dest.port}/api/v3/repos/org/repo/issues`, {
      method: "POST",
      headers: { Authorization: "Bearer t", "Content-Type": "application/json" },
      body: JSON.stringify({ title: "x" }),
    });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get("x-test"), "yes");
    const body = await res.json();
    assert.equal(body.echo, JSON.stringify({ title: "x" }));
    assert.deepEqual(proxy.connects, [`localhost:${dest.port}`]);
    assert.equal(dest.seen[0].headers.authorization, "Bearer t");
    assert.equal(dest.seen[0].url, "/api/v3/repos/org/repo/issues");
  } finally {
    await proxy.close();
    await dest.close();
  }
});

test("the tunnel also works through a proxy served over TLS, the real one's shape", async () => {
  const dest = await startDestination();
  const proxy = await startProxy({ tls: true });
  try {
    const f = destinationFetch({ proxy: proxy.url, host: "localhost", tlsOptions: trust() });
    const res = await f(`https://localhost:${dest.port}/api/v3/repos/org/repo`, { headers: { Accept: "application/json" } });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { full_name: "org/repo" });
    assert.deepEqual(proxy.connects, [`localhost:${dest.port}`]);
  } finally {
    await proxy.close();
    await dest.close();
  }
});

test("a status with no body answers with no body", async () => {
  const dest = await startDestination();
  const proxy = await startProxy();
  try {
    const f = destinationFetch({ proxy: proxy.url, host: "localhost", tlsOptions: trust() });
    const res = await f(`https://localhost:${dest.port}/status/204`, { method: "DELETE" });
    assert.equal(res.status, 204);
    assert.equal(await res.text(), "");
  } finally {
    await proxy.close();
    await dest.close();
  }
});

test("every other host is left to the base fetch: Slack and github.com stay direct", async () => {
  const proxy = await startProxy();
  const calls = [];
  const base = async (url) => { calls.push(String(url)); return new Response("direct"); };
  try {
    const f = destinationFetch({ proxy: proxy.url, host: "destination.test", baseFetch: base });
    await f("https://hooks.slack.test/services/x", { method: "POST", body: "{}" });
    await f("https://api.github.com/repos/org/repo");
    assert.deepEqual(calls, ["https://hooks.slack.test/services/x", "https://api.github.com/repos/org/repo"]);
    assert.deepEqual(proxy.connects, []);
  } finally {
    await proxy.close();
  }
});

test("a refused tunnel rejects as fetch does, and the cause names the proxy's answer", async () => {
  const proxy = await startProxy({ refuse: true });
  try {
    const f = destinationFetch({ proxy: proxy.url, host: "localhost", tlsOptions: trust() });
    await assert.rejects(f("https://localhost:1/x"), (err) => {
      assert.equal(err.name, "TypeError");
      assert.equal(err.message, "fetch failed");
      assert.match(err.cause.message, /proxy.*403 Forbidden/);
      return true;
    });
  } finally {
    await proxy.close();
  }
});

test("an unreachable proxy rejects as fetch does, with the socket's code in the cause", async () => {
  const probe = createNetServer();
  const port = await listen(probe);
  await new Promise((r) => probe.close(r));
  const f = destinationFetch({ proxy: `http://127.0.0.1:${port}`, host: "localhost", tlsOptions: trust() });
  await assert.rejects(f("https://localhost:1/x"), (err) => {
    assert.equal(err.message, "fetch failed");
    assert.equal(err.cause.code, "ECONNREFUSED");
    return true;
  });
});

test("the caller's signal ends a tunnel the proxy never answers", async () => {
  const proxy = await startProxy({ stall: true });
  try {
    const f = destinationFetch({ proxy: proxy.url, host: "localhost", tlsOptions: trust() });
    const started = Date.now();
    await assert.rejects(f("https://localhost:1/x", { signal: AbortSignal.timeout(300) }), (err) => {
      assert.equal(err.name, "TimeoutError");
      return true;
    });
    assert.ok(Date.now() - started < 5000, "the signal, not a socket timeout, ended it");
  } finally {
    await proxy.close();
  }
});

test("openTunnel resolves once the proxy accepts, and rejects with the proxy's answer otherwise", async () => {
  const ok = await startProxy();
  const no = await startProxy({ refuse: true });
  const target = createNetServer((s) => s.end());
  const close = closable(target);
  const port = await listen(target);
  try {
    const socket = await openTunnel({ proxy: ok.url, host: "127.0.0.1", port, tlsOptions: trust() });
    socket.destroy();
    assert.deepEqual(ok.connects, [`127.0.0.1:${port}`]);
    await assert.rejects(openTunnel({ proxy: no.url, host: "127.0.0.1", port, tlsOptions: trust() }), /403 Forbidden/);
  } finally {
    await ok.close();
    await no.close();
    await close();
  }
});

// ---------------------------------------------------------------------------------
// The consumers. Each runs as the VM runs it: a separate node process that reads the
// proxy from DESTINATION_PROXY and trusts the CA through NODE_EXTRA_CA_CERTS, read only
// at startup, which is why these cannot run in this process.

/** Runs `node args` with `env` added; resolves { status, stdout, stderr }. */
function runNode(args, env, { cwd = SCRIPTS } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => { stdout += c; });
    child.stderr.on("data", (c) => { stderr += c; });
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

/** A destination and a proxy, plus the env every consumer needs to reach the first through the second. */
async function lane() {
  const dest = await startDestination();
  const proxy = await startProxy();
  const env = {
    ISSUE_HOST: `localhost:${dest.port}`,
    ISSUE_REPO: "org/repo",
    DESTINATION_PROXY: proxy.url,
    NODE_EXTRA_CA_CERTS: pair.certPath,
    GITHUB_TOKEN: "static-token",
  };
  const close = async () => { await proxy.close(); await dest.close(); };
  return { dest, proxy, env, close };
}

test("consumer: the credential preflight asks the destination through the proxy", async () => {
  const l = await lane();
  try {
    const r = await runNode([join(SCRIPTS, "check-issue-credential.mjs")], l.env);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /\[credential\] ok/);
    assert.deepEqual(l.proxy.connects, [l.env.ISSUE_HOST]);
  } finally {
    await l.close();
  }
});

test("consumer: the GitHub App's mint goes through the proxy", async () => {
  const l = await lane();
  const keyFile = join(dir, "app-key.pem");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  writeFileSync(keyFile, privateKey.export({ type: "pkcs1", format: "pem" }));
  try {
    const r = await runNode([join(SCRIPTS, "mint-app-token.mjs")], {
      ...l.env,
      GITHUB_APP_ID: "1",
      GITHUB_APP_INSTALLATION_ID: "2",
      GITHUB_APP_PRIVATE_KEY_FILE: keyFile,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "minted-token");
    assert.deepEqual(l.proxy.connects, [l.env.ISSUE_HOST]);
    assert.equal(l.dest.seen[0].url, "/api/v3/app/installations/2/access_tokens");
  } finally {
    await l.close();
  }
});

test("consumer: the umbrella is opened through the proxy", async () => {
  const l = await lane();
  const mod = new URL("../create-failure-issue.mjs", import.meta.url).href;
  const code = `
    import { createIssue } from ${JSON.stringify(mod)};
    const r = await createIssue({ title: "t", body: "b", repo: process.env.ISSUE_REPO, host: process.env.ISSUE_HOST,
      token: process.env.GITHUB_TOKEN, proxy: process.env.DESTINATION_PROXY });
    console.log(JSON.stringify(r));`;
  try {
    const r = await runNode(["--input-type=module", "-e", code], l.env);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout.trim());
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.how, "api");
    assert.deepEqual(l.proxy.connects, [l.env.ISSUE_HOST]);
  } finally {
    await l.close();
  }
});

test("consumer: the umbrella's `gh` fallback is handed the proxy as HTTPS_PROXY", async () => {
  const bin = join(dir, "gh-bin");
  mkdirSync(bin, { recursive: true });
  const seenProxy = join(dir, "gh-https-proxy.txt");
  writeFileSync(join(bin, "gh"), `#!/bin/sh\nprintf '%s' "$HTTPS_PROXY" > ${JSON.stringify(seenProxy)}\necho https://destination.test/org/repo/issues/8\n`);
  chmodSync(join(bin, "gh"), 0o755);
  const mod = new URL("../create-failure-issue.mjs", import.meta.url).href;
  const code = `
    import { createIssue } from ${JSON.stringify(mod)};
    const r = await createIssue({ title: "t", body: "b", repo: "org/repo", host: "destination.test", token: "",
      proxy: "https://proxy.test:3129" });
    console.log(JSON.stringify(r));`;
  const r = await runNode(["--input-type=module", "-e", code], { PATH: `${bin}:${process.env.PATH}`, HTTPS_PROXY: "" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout.trim()).how, "gh");
  assert.equal(readFileSync(seenProxy, "utf8"), "https://proxy.test:3129");
});

test("consumer: a routine's red day reaches its issue through the proxy", async () => {
  const l = await lane();
  const result = join(dir, "routine-result.env");
  writeFileSync(result, "ROUTINE=probe\nSTATUS=red\nREASON=because\nSTARTED=20261201T090000Z\n");
  try {
    const r = await runNode([join(SCRIPTS, "routine-report.mjs"), "verdict", result], {
      ...l.env,
      ROUTINE_ISSUE: "1",
      ROUTINE_SLACK: "never",
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(l.proxy.connects.length >= 2, `list then create, both tunnelled: ${JSON.stringify(l.proxy.connects)}`);
    assert.ok(l.proxy.connects.every((c) => c === l.env.ISSUE_HOST));
    assert.deepEqual(l.dest.seen.map((s) => s.method), ["GET", "POST"]);
  } finally {
    await l.close();
  }
});

test("consumer: the orphan report reads the destination's issues through the proxy", async () => {
  const l = await lane();
  const out = join(dir, "orphan-issues.json");
  try {
    const r = await runNode([join(SCRIPTS, "orphan-report.mjs"), "issues", out], {
      ...l.env,
      ORPHAN_ISSUES_HOST: l.env.ISSUE_HOST,
      ORPHAN_ISSUES_REPO: "org/repo",
      ORPHAN_ISSUES_TOKEN: "static-token",
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(JSON.parse(readFileSync(out, "utf8")), []);
    assert.deepEqual(l.proxy.connects, [l.env.ISSUE_HOST]);
  } finally {
    await l.close();
  }
});

// The destination, through a proxy when the lane names one.
//
//   import { destinationFetch } from "./lib/destination-fetch.mjs";
//   const fetchFn = destinationFetch({ proxy: env.DESTINATION_PROXY, host: env.ISSUE_HOST });
//
// ## Why this exists
//
// From 2026-12-01 the QA VM reaches the destination (the host the daily pulls from and
// opens its umbrella on, `ISSUE_HOST` in /root/.e2e-lane) only through an HTTPS proxy:
// a direct connection is refused, and the network's operators answered that this is
// the design now, not an outage (#2422). git follows a proxy from its own configuration
// (`http.<url>.proxy`, set on the VM by ops/runbooks/destination-unreachable.md). Node's
// `fetch` follows none: it ignores HTTPS_PROXY, and `NODE_USE_ENV_PROXY` exists only from
// Node 22.21, above this repository's floor (`engines`: >= 20.19). So every node
// process that talks to the destination asks for its fetch here.
//
// ## What it does
//
// With no proxy it returns the base fetch untouched: the Actions lane and a VM without
// the lane key behave exactly as before. With one, it returns a fetch-compatible
// function that sends a request through an HTTP CONNECT tunnel ONLY when its host is the
// destination's. Every other host (the Slack webhook, github.com for the source side of
// the orphan report) goes to the base fetch, direct: the proxy is the destination's
// route, not the machine's.
//
// The tunnel is built from Node's own modules, no dependency: a TCP or TLS connection to
// the proxy (the real one is `https://`), `CONNECT host:port`, then TLS to the
// destination inside it, then one HTTP/1.1 request with `Connection: close`. The answer
// is buffered whole and handed back as a standard `Response`. Failures reject as fetch
// rejects (`TypeError: fetch failed`, the reason in `cause`), and the caller's `signal`
// rejects with its own reason, so the consumers' existing error handling reads them the
// same way. Redirects are not followed: the API answers in place.
//
// ## Trust
//
// Both TLS hops use Node's default trust, which NODE_EXTRA_CA_CERTS extends. The VM's
// proxy presents a certificate from a private CA. Official Node builds ship their own CA
// list and refuse it (SELF_SIGNED_CERT_IN_CHAIN, measured with --use-bundled-ca); some
// distributions' builds read the system store and accept it. So the lane file names
// NODE_EXTRA_CA_CERTS, pointing at the system bundle, either way (the runbook says how).
// `tlsOptions` exists for the tests, which serve both hops with a throwaway certificate.
//
// ## As a command (the reachability alarm's probe)
//
//   DESTINATION_PROXY=https://<proxy>:<port> node scripts/lib/destination-fetch.mjs tunnel <host> <port>
//
// Exit 0: the proxy opened a tunnel to host:port. 1: it did not, the reason alone on one
// line of stdout (the alarm quotes it). 2: no proxy configured, or a usage error. Bounded by DESTINATION_PROXY_TIMEOUT_MS
// (default 10000). It asks the same question the alarm's direct probe asks of a port,
// through the same code and the same trust the daily's node processes will use.
import { connect as netConnect, isIP } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { request as httpsRequest } from "node:https";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** `{ secure, hostname, port }` of a proxy URL, or a throw that names the lane key. */
export function parseProxy(proxy) {
  let u;
  try {
    u = new URL(proxy);
  } catch {
    throw new Error(`DESTINATION_PROXY='${proxy}' is not a URL: expected https://<host>:<port> or http://<host>:<port>`);
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    throw new Error(`DESTINATION_PROXY='${proxy}' is a ${u.protocol.slice(0, -1)} proxy: only an http or https proxy is supported`);
  }
  return {
    secure: u.protocol === "https:",
    hostname: u.hostname.replace(/^\[|\]$/g, ""),
    port: Number(u.port) || (u.protocol === "https:" ? 443 : 80),
  };
}

/** TLS options that verify `host`: SNI only for a name, never for an IP address. */
const serverName = (host) => (isIP(host) ? {} : { servername: host });

/**
 * A socket to host:port through the proxy, once the proxy has answered CONNECT with
 * 200. Rejects with the proxy's status line, the socket's error, or the signal's reason.
 */
export function openTunnel({ proxy, host, port, signal, tlsOptions = {} }) {
  const p = typeof proxy === "string" ? parseProxy(proxy) : proxy;
  const authority = `${isIP(host) === 6 ? `[${host}]` : host}:${port}`;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const socket = p.secure
      ? tlsConnect({ host: p.hostname, port: p.port, ...serverName(p.hostname), ALPNProtocols: ["http/1.1"], ...tlsOptions.proxy })
      : netConnect({ host: p.hostname, port: p.port });
    const ready = p.secure ? "secureConnect" : "connect";
    let buf = Buffer.alloc(0);
    let done = false;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      signal?.removeEventListener("abort", onAbort);
      socket.off(ready, onReady);
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
      if (err) {
        socket.destroy();
        reject(err);
      } else {
        resolve(value);
      }
    };
    const onAbort = () => finish(signal.reason);
    const onError = (err) => finish(err);
    const onClose = () => finish(new Error(`the proxy closed the connection before answering CONNECT ${authority}`));
    const onReady = () => socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`);
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const end = buf.indexOf("\r\n\r\n");
      if (end < 0) {
        if (buf.length > 16384) finish(new Error(`the proxy's answer to CONNECT ${authority} never ended its headers`));
        return;
      }
      const statusLine = buf.subarray(0, end).toString("latin1").split("\r\n")[0];
      if (!/^HTTP\/\d(\.\d)? 200\b/.test(statusLine)) {
        finish(new Error(`the proxy refused the tunnel to ${authority}: ${statusLine || "(no status line)"}`));
        return;
      }
      // Nothing should follow a 200 before the client speaks; keep it if it does.
      socket.pause();
      const rest = buf.subarray(end + 4);
      if (rest.length) socket.unshift(rest);
      finish(null, socket);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    socket.on(ready, onReady);
    socket.on("data", onData);
    socket.on("error", onError);
    socket.on("close", onClose);
  });
}

const NULL_BODY = new Set([101, 103, 204, 205, 304]);

function bodyOf(body) {
  if (body === undefined || body === null) return null;
  if (typeof body === "string" || body instanceof Uint8Array) return body;
  throw new TypeError("destinationFetch sends a string or bytes as the body, nothing else");
}

async function tunnelledRequest(p, url, init, tlsOptions) {
  const signal = init.signal ?? undefined;
  if (signal?.aborted) throw signal.reason;
  const port = Number(url.port) || 443;
  let tunnel;
  try {
    tunnel = await openTunnel({ proxy: p, host: url.hostname, port, signal, tlsOptions });
  } catch (err) {
    if (signal?.aborted && err === signal.reason) throw err;
    throw new TypeError("fetch failed", { cause: err });
  }
  const method = String(init.method || "GET").toUpperCase();
  const body = bodyOf(init.body);
  const headers = {};
  for (const [k, v] of new Headers(init.headers ?? {})) headers[k] = v;
  // fetch sends one; GitHub's API refuses a request without it.
  headers["user-agent"] ??= "node";
  headers.connection = "close";
  if (body !== null) headers["content-length"] = String(Buffer.byteLength(body));

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, res) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      if (err) {
        req.destroy();
        tunnel.destroy();
        reject(err);
      } else {
        resolve(res);
      }
    };
    const onAbort = () => finish(signal.reason);
    const req = httpsRequest(
      {
        host: url.hostname,
        port,
        path: `${url.pathname}${url.search}`,
        method,
        headers,
        // No agent, so the request rides the tunnel instead of a socket of its own.
        createConnection: () =>
          tlsConnect({ socket: tunnel, host: url.hostname, ...serverName(url.hostname), ALPNProtocols: ["http/1.1"], ...tlsOptions.target }),
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("error", (err) => finish(new TypeError("fetch failed", { cause: err })));
        res.on("end", () => {
          const h = new Headers();
          for (let i = 0; i < res.rawHeaders.length; i += 2) h.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
          const empty = NULL_BODY.has(res.statusCode) || method === "HEAD";
          finish(null, new Response(empty ? null : Buffer.concat(chunks), { status: res.statusCode, statusText: res.statusMessage, headers: h }));
        });
      },
    );
    req.on("error", (err) => finish(signal?.aborted ? signal.reason : new TypeError("fetch failed", { cause: err })));
    signal?.addEventListener("abort", onAbort, { once: true });
    if (body !== null) req.write(body);
    req.end();
  });
}

/**
 * The fetch to use for `host`. No proxy: `baseFetch` itself. A proxy: a fetch that
 * tunnels requests for `host` (matched with or without its port) and hands every other
 * request to `baseFetch`. A malformed proxy throws here, where the lane is read, rather
 * than on the first request.
 */
export function destinationFetch({ proxy, host, baseFetch = fetch, tlsOptions = {} } = {}) {
  const raw = String(proxy ?? "").trim();
  if (!raw) return baseFetch;
  const p = parseProxy(raw);
  const wanted = String(host ?? "").trim().toLowerCase();
  return async function fetchThroughProxy(input, init = {}) {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const ours = wanted !== "" && url.protocol === "https:" && (url.host.toLowerCase() === wanted || url.hostname.toLowerCase() === wanted);
    if (!ours) return baseFetch(input, init);
    return tunnelledRequest(p, url, init, tlsOptions);
  };
}

async function main(argv, env = process.env) {
  const [cmd, host, port] = argv;
  if (cmd !== "tunnel" || !host || !/^\d+$/.test(port ?? "")) {
    console.log("usage: destination-fetch.mjs tunnel <host> <port>");
    return 2;
  }
  const proxy = String(env.DESTINATION_PROXY ?? "").trim();
  if (!proxy) {
    console.log("DESTINATION_PROXY is not set: nothing to tunnel through");
    return 2;
  }
  const timeoutMs = Number(env.DESTINATION_PROXY_TIMEOUT_MS) > 0 ? Number(env.DESTINATION_PROXY_TIMEOUT_MS) : 10_000;
  try {
    const socket = await openTunnel({ proxy, host, port: Number(port), signal: AbortSignal.timeout(timeoutMs) });
    socket.destroy();
    console.log(`the proxy opened a tunnel to ${host}:${port}`);
    return 0;
  } catch (err) {
    const why = err?.name === "TimeoutError" ? `no answer within ${timeoutMs} ms` : err?.code ? `${err.code}${err.message ? `: ${err.message}` : ""}` : err?.message || String(err);
    console.log(why);
    return 1;
  }
}

const invokedDirectly = (() => {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();

if (invokedDirectly) process.exitCode = await main(process.argv.slice(2));

// Guards over the systemd units in `ops/systemd`, which schedule and contain the VM
// lane's daily.
//
// These files are not executed by CI, so nothing here can prove the machine behaves --
// only that what a reviewer reads still says what it meant. Each guard exists because
// its property is one an ordinary edit removes SILENTLY: the lane keeps running and the
// loss shows up as a wrong verdict, a schedule an hour off, or an alarm that stopped
// covering the case it was written for.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const OPS = join(dirname(fileURLToPath(import.meta.url)), "..", "ops", "systemd");
const read = (...p) => readFileSync(join(OPS, ...p), "utf8");

/** Every directive line for one key, comments excluded. */
const directives = (text, key) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => !l.startsWith("#") && l.startsWith(`${key}=`))
    .map((l) => l.slice(key.length + 1).trim());

test("the daily does not pull the ssh tunnel, and that absence is the point", () => {
  // 2026-09-22: the tunnel was disabled and came back anyway at 04:00:13, the second
  // the daily fired, because this unit named it in Wants=. `systemctl disable` cannot
  // reach that, and a drop-in cannot subtract it -- dependency lists accumulate, with
  // no empty-assignment reset documented for Wants= (systemd 259, and the machine
  // refused it). A drop-in CAN add one, though, so the unit and every drop-in beside
  // it are read together: that union is what systemd loads.
  const dropInDir = join(OPS, "e2e-daily.service.d");
  const texts = [
    read("e2e-daily.service"),
    ...readdirSync(dropInDir)
      .filter((f) => f.endsWith(".conf"))
      .map((f) => read("e2e-daily.service.d", f)),
  ];
  for (const text of texts) {
    assert.doesNotMatch(text, /langflow-tunnel/, "the daily names the tunnel again");
  }
  assert.deepEqual(texts.flatMap((t) => directives(t, "Wants")), ["network-online.target"]);
  assert.deepEqual(texts.flatMap((t) => directives(t, "After")), ["network-online.target"]);
});

test("every weekday calendar says UTC out loud, because this machine's clock does not", () => {
  // The clock is EDT and Debian's cron has no CRON_TZ -- the reason none of this is a
  // crontab line. A calendar without the suffix moves an hour at the DST change, and
  // the lane it is compared against is expressed in UTC.
  for (const unit of ["e2e-daily.timer", "e2e-daily-watchdog.timer", "e2e-mirror-freshness-announce.timer"]) {
    const [calendar, ...rest] = directives(read(unit), "OnCalendar");
    assert.equal(rest.length, 0, `${unit} has more than one OnCalendar`);
    assert.match(calendar, /\bUTC$/, `${unit}: OnCalendar carries no UTC suffix`);
    assert.match(calendar, /^Mon\.\.Fri /, `${unit}: the weekend rule left the calendar`);
  }
});

test("Persistent= is opposite between the run and its alarm, deliberately", () => {
  // The tempting edit is to make them agree, and it breaks one of the two: a daily that
  // catches up produces a verdict for a day it did not observe; an alarm that catches
  // up still tells the truth, because "the run did not happen" does not expire.
  assert.deepEqual(directives(read("e2e-daily.timer"), "Persistent"), ["false"]);
  assert.deepEqual(directives(read("e2e-daily-watchdog.timer"), "Persistent"), ["true"]);
});

test("the mirror announce runs before the daily, and only it may post", () => {
  // The channel hears about the mirror once a day, when a stale suite would reach a
  // verdict. After the daily the warning is about a run that already happened; the
  // hourly unit posting again is the four-messages-a-night noise this split removed.
  const time = (unit) => directives(read(unit), "OnCalendar")[0].match(/(\d\d):(\d\d) UTC$/).slice(1).map(Number);
  const [dh, dm] = time("e2e-daily.timer");
  const [ah, am] = time("e2e-mirror-freshness-announce.timer");
  assert.ok(ah * 60 + am < dh * 60 + dm, "the announce check runs after the daily it warns about");
  assert.deepEqual(directives(read("e2e-mirror-freshness-announce.timer"), "Persistent"), ["false"]);
  assert.ok(directives(read("e2e-mirror-freshness-announce.service"), "Environment").includes("ANNOUNCE=1"));
  assert.ok(
    !directives(read("e2e-mirror-freshness.service"), "Environment").some((v) => v.startsWith("ANNOUNCE=")),
    "the hourly unit sets ANNOUNCE, so it posts",
  );
});

test("every service declares HOME, because systemd sets none (#1715)", () => {
  // cron does, systemd does not, and run-e2e.sh builds the uv PATH out of $HOME under
  // `set -u` -- so the run dies before doing anything. Found by running a unit, not by
  // reading one.
  for (const unit of ["e2e-daily.service", "e2e-daily-watchdog.service", "e2e-mirror-freshness.service", "e2e-mirror-freshness-announce.service", "e2e-shadow.service", "e2e-on-demand.service", "e2e-on-demand-worker.service", "e2e-mirror-sync.service"]) {
    assert.ok(
      directives(read(unit), "Environment").some((v) => v === "HOME=/root"),
      `${unit} does not declare HOME`,
    );
  }
});

test("the target drop-in RESETS ExecStart before setting its own", () => {
  // Without the empty line first, `Type=oneshot` accepts both and runs TWO wrappers:
  // the source-clone one and the distribution one, in sequence, against one target.
  const conf = read("e2e-daily.service.d", "10-target-dist.conf");
  const execs = directives(conf, "ExecStart");
  assert.equal(execs[0], "", "the reset line is missing, so both wrappers would run");
  assert.equal(execs.length, 2, "expected exactly the reset plus one command");
  assert.match(execs[1], /^\/root\/e2e-qa\/ops\/vm\/run-daily\.sh$/);
});

test("every ExecStart into the clone names a script this repository ships", () => {
  // Since #1994 the units run wrappers from /root/e2e-qa, the clone of this repository.
  // A rename here that forgets the unit leaves a daily that fails at 08:00 UTC with
  // "No such file" -- and the watchdog, pointing at the same clone, fails with it.
  const units = [
    ...readdirSync(OPS).filter((f) => f.endsWith(".service")).map((f) => read(f)),
    ...readdirSync(join(OPS, "e2e-daily.service.d")).map((f) => read("e2e-daily.service.d", f)),
  ];
  const targets = units
    .flatMap((t) => directives(t, "ExecStart"))
    .filter((cmd) => cmd.startsWith("/root/e2e-qa/"))
    .map((cmd) => cmd.split(/\s+/)[0].slice("/root/e2e-qa/".length));
  assert.ok(targets.length >= 3, `expected the daily, the watchdog and the mirror alarm, got ${targets}`);
  for (const rel of targets) {
    const mode = statSync(join(OPS, "..", "..", rel)).mode;
    assert.ok(mode & 0o100, `${rel} is not executable`);
  }
});

test("the timers are enablable and the services are not, by design", () => {
  // Each service is pulled by its timer's Unit=, so only timers carry [Install]. A
  // service with one invites `systemctl enable e2e-daily.service`, which would arm the
  // run with no schedule behind it; a timer without one makes `enable` a no-op that
  // warns and is easy to miss.
  for (const unit of ["e2e-daily.timer", "e2e-daily-watchdog.timer", "e2e-mirror-freshness.timer", "e2e-mirror-freshness-announce.timer", "e2e-mirror-sync.timer"]) {
    assert.deepEqual(directives(read(unit), "WantedBy"), ["timers.target"], `${unit}`);
  }
  for (const unit of ["e2e-daily.service", "e2e-daily-watchdog.service", "e2e-mirror-freshness.service", "e2e-mirror-freshness-announce.service", "e2e-shadow.service", "e2e-on-demand.service", "e2e-mirror-sync.service"]) {
    assert.doesNotMatch(read(unit), /^\[Install\]/m, `${unit} carries an [Install] section`);
  }
});

test("nothing in ops/ names an internal host, alias or address", () => {
  // This repository is public and mirrors to the destination. The topology lives in the
  // destination's wiki, and the reason this is a test rather than a habit is that the
  // next file added here will be added by someone who does not know the habit.
  //
  // The forbidden names are held as SHA-256 digests, never as text. The first version
  // spelled them in a regex, in this file, outside the directory it scanned -- so the
  // guard was the one thing in the repository publishing the names it existed to keep
  // out. A digest of a short hostname can be confirmed by someone who already has a
  // guess, so this is not secrecy; it is not handing the list to everyone who reads.
  //
  // A token matches when it, or any dotted suffix of it, hashes to an entry — so a
  // fully qualified name under a forbidden domain is caught as well as the domain. Any
  // IPv4 literal other than loopback / the unspecified address is refused outright,
  // which keeps the address plan out of this file too.
  const FORBIDDEN_DIGESTS = new Set([
    "e8e6ab2da0e78a412678553f229a7207a5a40d7c7f8797e7b543ec98b6111778",
    "9799bc303dd43750f5a3d186250e2abce3c47ef16610c4996e60af2a6da38563",
    "5508d89d5d283228a43200c206e0bf74f308baf9f3a8415035ac9b509ed3532d",
    "efb77b10984cc890009b2b8f09459c1384c43855b6f15208f2338efe4ee0cd57",
  ]);
  const sha = (t) => createHash("sha256").update(t).digest("hex");
  const IPV4 = /\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g;
  const ALLOWED_IPV4 = new Set(["127.0.0.1", "0.0.0.0"]);

  const offending = (text) => {
    const hits = [];
    for (const raw of text.toLowerCase().split(/[^a-z0-9.-]+/)) {
      const token = raw.replace(/^[.-]+|[.-]+$/g, "");
      if (!token) continue;
      const labels = token.split(".");
      for (let i = 0; i < labels.length; i++) {
        if (FORBIDDEN_DIGESTS.has(sha(labels.slice(i).join(".")))) hits.push("a forbidden name");
      }
    }
    for (const m of text.matchAll(IPV4)) {
      if (!ALLOWED_IPV4.has(m[0])) hits.push(`IPv4 ${m[0]}`);
    }
    return hits;
  };

  // The scanner must actually fire: without these, a tokenizer that never produces a
  // match would pass over every file forever.
  // Assembled at run time, because this file is itself scanned below.
  assert.ok(offending(`host ${[10, 1, 2, 3].join(".")}`).length > 0, "an IPv4 literal is not detected");
  assert.equal(offending("bind 127.0.0.1 and 0.0.0.0").length, 0, "loopback is refused");

  const walk = (dir) =>
    readdirSync(dir).flatMap((name) => {
      const p = join(dir, name);
      return statSync(p).isDirectory() ? walk(p) : [p];
    });
  // This file is scanned too: it is where the names leaked the first time.
  // All of ops/, not only the units: the wrappers in ops/vm/ are where topology lived
  // before #1994, and the likeliest place for it to come back.
  const files = [...walk(join(OPS, "..")), fileURLToPath(import.meta.url)];
  const offenders = files
    .map((p) => ({ p, hits: offending(readFileSync(p, "utf8")) }))
    .filter((r) => r.hits.length > 0)
    .map((r) => `${r.p}: ${[...new Set(r.hits)].join(", ")}`);
  assert.deepEqual(offenders, [], "an internal identifier reached a public repository");
});

test("the shadow has no timer and starts only after the daily's unit has finished (#2093)", () => {
  // It is asked for by the daily, with --no-block, from inside the daily's own unit.
  // Without After= the queued job would start while the daily is still finishing; with
  // a timer it would run on days the official lane did not, against no request.
  const unit = read("e2e-shadow.service");
  assert.deepEqual(directives(unit, "After"), ["network-online.target e2e-daily.service"]);
  assert.deepEqual(directives(unit, "ExecStart"), ["/root/e2e-qa/ops/vm/run-shadow.sh"]);
  assert.ok(!readdirSync(OPS).includes("e2e-shadow.timer"), "the shadow must not have a schedule of its own");
});

test("the on-demand run has no timer, no Conflicts= with the daily, and room to clean up", () => {
  // Conflicts= is symmetric: starting the on-demand run by hand during the daily would
  // stop the DAILY. The priority is one-way -- the wrapper refuses the window and
  // run-daily.sh stops this unit -- so the mechanism is one-way too.
  const unit = read("e2e-on-demand.service");
  assert.deepEqual(directives(unit, "Type"), ["oneshot"]);
  assert.deepEqual(directives(unit, "ExecStart"), ["/root/e2e-qa/ops/vm/run-on-demand.sh"]);
  assert.deepEqual(directives(unit, "Conflicts"), [], "Conflicts= would let this unit stop the daily");
  assert.ok(!readdirSync(OPS).includes("e2e-on-demand.timer"), "the on-demand run must not have a schedule");
  // The wrapper cleans up on SIGTERM; systemd's default 90 s would cut it short.
  const stop = directives(unit, "TimeoutStopSec");
  assert.equal(stop.length, 1, "TimeoutStopSec is not set");
  assert.match(stop[0], /^\d+min$/);
  assert.ok(Number(stop[0].slice(0, -3)) >= 3, "too little time for the cleanup");
});

test("the on-demand worker comes back by itself, except from a wrong configuration", async () => {
  // The one long-running unit: without [Install] a reboot leaves the queue with nobody
  // polling it, and without Restart= a crash does. The exit that means "the secret or
  // the URL is wrong" must not restart every 30 seconds -- and must be the exit the
  // script uses for it, or the unit restarts on it anyway.
  const { EXIT_CONFIG } = await import("../ops/vm/on-demand-worker.mjs");
  const unit = read("e2e-on-demand-worker.service");
  assert.deepEqual(directives(unit, "Type"), ["simple"]);
  assert.deepEqual(directives(unit, "ExecStart"), ["/root/e2e-qa/ops/vm/on-demand-worker.mjs"]);
  assert.deepEqual(directives(unit, "Restart"), ["always"]);
  assert.deepEqual(directives(unit, "RestartPreventExitStatus"), [String(EXIT_CONFIG)]);
  assert.deepEqual(directives(unit, "WantedBy"), ["multi-user.target"]);
  assert.deepEqual(directives(unit, "Conflicts"), [], "Conflicts= would let this unit stop the daily");
  // The secret lives outside the clone, which is public and mirrors to the destination.
  const [envFile, ...more] = directives(unit, "EnvironmentFile");
  assert.equal(more.length, 0);
  assert.match(envFile, /^\/root\/\.[^/]+$/);
  assert.ok(!readdirSync(OPS).includes("e2e-on-demand-worker.timer"));
});

// ---------------------------------------------------------------------------
// The scheduled routines (ops/vm/lib/routine.sh). Found by name, so a routine added
// later is held to the same shape without anyone extending a list.
// ---------------------------------------------------------------------------

const ROUTINE_UNIT = /^e2e-routine-(?!watchdog@)([a-z][a-z0-9-]*)\.service$/;
const routines = () => readdirSync(OPS).map((f) => ROUTINE_UNIT.exec(f)?.[1]).filter(Boolean);

test("a routine's service is a oneshot with HOME, no [Install], and skipped/blocked are not unit failures", () => {
  for (const name of routines()) {
    const unit = read(`e2e-routine-${name}.service`);
    assert.deepEqual(directives(unit, "Type"), ["oneshot"], name);
    assert.ok(directives(unit, "Environment").includes("HOME=/root"), `${name}: HOME is not declared`);
    assert.doesNotMatch(unit, /^\[Install\]/m, `${name}: the service carries an [Install] section`);
    // 2 = skipped, 4 = blocked (routine.sh): said by the watchdog, and not a broken unit.
    assert.deepEqual(directives(unit, "SuccessExitStatus"), ["2 4"], name);
    assert.ok(directives(unit, "TimeoutStartSec").length === 1, `${name}: no TimeoutStartSec`);
  }
});

test("each routine has its timer and its watchdog's timer, in UTC, with Persistent= opposite", () => {
  for (const name of routines()) {
    const timer = read(`e2e-routine-${name}.timer`);
    const watch = read(`e2e-routine-${name}-watchdog.timer`);
    for (const [label, t] of [["timer", timer], ["watchdog timer", watch]]) {
      const cal = directives(t, "OnCalendar");
      assert.ok(cal.length >= 1 && cal.every((c) => /\bUTC$/.test(c)), `${name} ${label}: OnCalendar without UTC`);
      assert.match(t, /^\[Install\]\nWantedBy=timers\.target$/m, `${name} ${label}: not enablable`);
    }
    // A routine that catches up gives a verdict for a day it did not observe; an alarm
    // that catches up still tells the truth.
    assert.deepEqual(directives(timer, "Persistent"), ["false"], name);
    assert.deepEqual(directives(watch, "Persistent"), ["true"], name);
    assert.deepEqual(directives(timer, "Unit"), [`e2e-routine-${name}.service`], name);
    assert.deepEqual(directives(watch, "Unit"), [`e2e-routine-watchdog@${name}.service`], name);
  }
});

test("the OpenShift safety stop ends before the daily's window, and is not a routine (#2642)", () => {
  // run-daily.sh stops every e2e-routine-* unit before the daily; the safety stop must
  // not be one of them, or the daily would stop the thing protecting it.
  assert.ok(!ROUTINE_UNIT.test("e2e-openshift-safety-stop.service"));
  const svc = read("e2e-openshift-safety-stop.service");
  const timer = read("e2e-openshift-safety-stop.timer");
  assert.deepEqual(directives(svc, "ExecStart"), ["/root/e2e-qa/ops/vm/run-openshift.sh safety-stop"]);
  assert.ok(directives(svc, "Environment").includes("HOME=/root"));
  assert.doesNotMatch(svc, /^\[Install\]/m);
  assert.match(timer, /^\[Install\]\nWantedBy=timers\.target$/m);
  // A stop is always safe to run late: caught up after a reboot.
  assert.deepEqual(directives(timer, "Persistent"), ["true"]);
  // Its worst case (TimeoutStartSec) still ends before 07:30 UTC.
  const [cal] = directives(timer, "OnCalendar");
  const m = /^Mon\.\.Fri (\d\d):(\d\d) UTC$/.exec(cal);
  assert.ok(m, `unexpected calendar ${cal}`);
  const t = /^(\d+)min$/.exec(directives(svc, "TimeoutStartSec")[0]);
  assert.ok(t, "TimeoutStartSec is not in minutes");
  assert.ok(Number(m[1]) * 60 + Number(m[2]) + Number(t[1]) <= 7 * 60 + 30, "the safety stop can run into the daily's window");
  // And it has room for what it waits for: the routine's own stop, then its own
  // cluster-down (the wrapper's OPENSHIFT_DOWN_TIMEOUT_S default) and the group's grace.
  const stop = /^(\d+)min$/.exec(directives(read("e2e-routine-openshift.service"), "TimeoutStopSec")[0]);
  const down = Number(/OPENSHIFT_DOWN_TIMEOUT_S:-(\d+)/.exec(readFileSync(join(OPS, "..", "vm", "run-openshift.sh"), "utf8"))[1]) / 60;
  assert.ok(stop && Number(stop[1]) + down + 1 <= Number(t[1]), "the safety stop cannot outlast the routine's stop plus its own cluster-down");
  // The routine's stop holds its four shard stops (120 s each, stop-langflow-provisioned.sh)
  // and its cluster-down.
  assert.ok(Number(stop[1]) >= 4 * 2 + down + 1, "the routine's TimeoutStopSec cannot hold its cleanup");
});

test("the OpenShift lane ends inside its UTC day, before its watchdog looks (#2642)", () => {
  const [run] = directives(read("e2e-routine-openshift.timer"), "OnCalendar");
  const [watch] = directives(read("e2e-routine-openshift-watchdog.timer"), "OnCalendar");
  const hm = (c) => {
    const m = /(\d\d):(\d\d) UTC$/.exec(c);
    return Number(m[1]) * 60 + Number(m[2]);
  };
  const svc = read("e2e-routine-openshift.service");
  const t = /^(\d+)h(?:(\d+)min)?$/.exec(directives(svc, "TimeoutStartSec")[0]);
  assert.ok(t, "TimeoutStartSec is not in h/min");
  const stop = /^(\d+)min$/.exec(directives(svc, "TimeoutStopSec")[0]);
  assert.ok(stop, "TimeoutStopSec is not in minutes");
  // A run cut off at its timeout writes its result only after its cleanup, which brings
  // the cluster down: the stop counts too.
  const end = hm(run) + Number(t[1]) * 60 + Number(t[2] ?? 0) + Number(stop[1]);
  assert.ok(end < hm(watch), "the watchdog can look at a run still inside its timeout");
  assert.ok(hm(watch) < 24 * 60, "the watchdog would look on another UTC day than the run");
  // Outside the morning window.
  assert.ok(hm(run) >= 13 * 60, "the lane starts inside the morning window");
});

test("the routine watchdog template runs the generic watchdog for its instance", () => {
  const unit = read("e2e-routine-watchdog@.service");
  assert.deepEqual(directives(unit, "ExecStart"), ["/root/e2e-qa/ops/vm/e2e-routine-watchdog.sh %i"]);
  assert.ok(directives(unit, "Environment").includes("HOME=/root"));
  assert.doesNotMatch(unit, /^\[Install\]/m);
});

test("the mirror sync starts as a dry run, every 15 minutes, and survives a reboot (#2041)", () => {
  // Step 1 of the rollout: the VM verifies beside the laptop and pushes nothing. Lifting
  // it is a deliberate edit to this file, not a default that drifts.
  assert.ok(directives(read("e2e-mirror-sync.service"), "Environment").includes("DRY_RUN=1"));
  assert.deepEqual(directives(read("e2e-mirror-sync.timer"), "OnCalendar"), ["*:0/15"]);
  assert.deepEqual(directives(read("e2e-mirror-sync.timer"), "Persistent"), ["true"]);
});

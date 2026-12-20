import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { AppUpdateInfo } from "../src/lib/ipc.ts";
import { createUpdateChecker } from "../src/lib/updateChecks.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const version = "0.1.18";
const info: AppUpdateInfo = {
  current_version: version,
  latest_version: "0.1.19",
  update_available: true,
  release_url: "https://github.com/cianpixel/GitPilot/releases/latest",
  release_notes: null,
};

function setup(initial: string | null = null) {
  let saved = initial;
  let timestamp = 2 * DAY_MS;
  let calls = 0;
  const options = {
    storageKey: "update-test",
    storage: () => ({
      getItem: () => saved,
      setItem: (_key: string, value: string) => { saved = value; },
    }),
    check: async () => { calls++; return info; },
    now: () => timestamp,
  };
  return {
    options,
    checker: createUpdateChecker(options),
    advance: (ms: number) => { timestamp += ms; },
    calls: () => calls,
    saved: () => saved,
  };
}

test("startup checks persist across restarts and become due after 24 hours", async () => {
  const s = setup();
  assert.deepEqual(await s.checker.checkAutomatically(version), info);
  assert.equal(s.calls(), 1);
  const restarted = createUpdateChecker(s.options);
  assert.equal(await restarted.checkAutomatically(version), null);
  s.advance(DAY_MS - 1);
  assert.equal(await restarted.checkAutomatically(version), null);
  s.advance(1);
  assert.deepEqual(await restarted.checkAutomatically(version), info);
  assert.equal(s.calls(), 2);
});

test("manual checks bypass the daily limit and postpone the next startup check", async () => {
  const s = setup();
  await s.checker.checkAutomatically(version);
  s.advance(1000);
  assert.deepEqual(await s.checker.checkManually(version), info);
  s.advance(DAY_MS - 1);
  assert.equal(await s.checker.checkAutomatically(version), null);
  assert.equal(s.calls(), 2);
});

test("concurrent manual and startup requests share one network request", async () => {
  const s = setup();
  let resolve!: (value: AppUpdateInfo) => void;
  const pending = new Promise<AppUpdateInfo>((done) => { resolve = done; });
  let calls = 0;
  const checker = createUpdateChecker({ ...s.options, check: () => { calls++; return pending; } });
  const startup = checker.checkAutomatically(version);
  const manual = checker.checkManually(version);
  assert.equal(await checker.checkAutomatically(version), null);
  await Promise.resolve();
  assert.equal(calls, 1);
  resolve(info);
  assert.deepEqual(await startup, info);
  assert.deepEqual(await manual, info);
});

test("failed requests are throttled on startup but can be retried manually", async () => {
  const s = setup();
  let calls = 0;
  const checker = createUpdateChecker({ ...s.options, check: async () => { calls++; throw Error("Offline"); } });
  await assert.rejects(checker.checkAutomatically(version), /Offline/);
  assert.equal(await checker.checkAutomatically(version), null);
  await assert.rejects(checker.checkManually(version), /Offline/);
  assert.equal(calls, 2);
});

test("upgrading the installed version permits a fresh startup check", async () => {
  const s = setup(JSON.stringify({ version: "0.1.17", checkedAt: 2 * DAY_MS }));
  assert.deepEqual(await s.checker.checkAutomatically(version), info);
  assert.equal(s.calls(), 1);
});

test("corrupt or future-dated storage cannot disable update checks", async () => {
  for (const record of ["{", "null", "{}", '"invalid"', JSON.stringify({ version, checkedAt: "bad" }), JSON.stringify({ version, checkedAt: 3 * DAY_MS })]) {
    const s = setup(record);
    assert.deepEqual(await s.checker.checkAutomatically(version), info);
    assert.equal(s.calls(), 1);
  }
});

test("blocked local storage still limits requests within the current session", async () => {
  const s = setup();
  const checker = createUpdateChecker({ ...s.options, storage: () => { throw Error("Storage blocked"); } });
  await checker.checkAutomatically(version);
  assert.equal(await checker.checkAutomatically(version), null);
  assert.equal(s.calls(), 1);
});

test("the persisted version comes from the runtime response", async () => {
  const s = setup();
  await s.checker.checkManually("0.1.6");
  assert.equal(JSON.parse(s.saved()!).version, version);
  assert.equal(await s.checker.checkAutomatically(version), null);
});

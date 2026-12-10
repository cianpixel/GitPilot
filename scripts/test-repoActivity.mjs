// Run with: node scripts/test-repoActivity.mjs
import assert from "node:assert/strict";
import { mock } from "node:test";
import { build } from "esbuild";

const bundled = await build({
  entryPoints: ["src/lib/repoActivity.ts"],
  bundle: true,
  write: false,
  format: "esm",
});
const {
  withRepoOperation,
  isRepoOperationActive,
  createRepoRefreshQueue,
  withPushOperation,
  getSingleActivePush,
  hasActivePush,
  subscribePushOperations,
} = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`
);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
try {
  let pushUpdates = 0;
  const unsubscribePush = subscribePushOperations(() => pushUpdates++);
  const pushA = deferred();
  const pushB = deferred();
  const pushC = deferred();
  const resultA = withPushOperation(
    "C:/repos/a",
    "push-a",
    () => pushA.promise,
  );
  const resultB = withPushOperation(
    "C:/repos/b",
    "push-b",
    () => pushB.promise,
  );
  assert.equal(getSingleActivePush("c:\\repos\\A"), "push-a");
  assert.equal(getSingleActivePush("C:/repos/b"), "push-b");
  assert.equal(getSingleActivePush("C:/repos/other"), null);
  assert.equal(isRepoOperationActive("C:/repos/a"), true);
  const resultC = withPushOperation(
    "C:/repos/a",
    "push-c",
    () => pushC.promise,
  );
  assert.equal(
    getSingleActivePush("C:/repos/a"),
    null,
    "never guess which concurrent push to cancel",
  );
  await assert.rejects(
    withPushOperation("C:/repos/a", "push-a", async () => {
      /* Duplicate requests must not run. */
    }),
    /already running/,
  );
  pushC.resolve();
  await resultC;
  assert.equal(getSingleActivePush("C:/repos/a"), "push-a");
  const rejectionB = assert.rejects(
    resultB,
    (error) => error.kind === "Cancelled",
  );
  pushB.reject({ kind: "Cancelled" });
  await rejectionB;
  assert.equal(hasActivePush("C:/repos/b"), false);
  assert.equal(hasActivePush("C:/repos/a"), true);
  pushA.resolve();
  await resultA;
  assert.equal(hasActivePush("C:/repos/a"), false);
  assert.equal(isRepoOperationActive("C:/repos/a"), false);
  assert.equal(pushUpdates, 6);
  unsubscribePush();

  let refreshes = 0;
  let actionEcho = false;
  const queue = createRepoRefreshQueue({
    repoPath: "C:/repos/orca",
    isActionEcho: () => actionEcho,
    refresh: () => refreshes++,
  });

  // Events already queued before a fetch must also wait for it to finish.
  queue.request();
  const fetch = deferred();
  const fetchResult = withRepoOperation(
    "c:\\repos\\ORCA\\",
    () => fetch.promise,
  );
  assert.equal(isRepoOperationActive("C:/repos/orca"), true);
  for (let batch = 0; batch < 50; batch++) {
    for (let event = 0; event < 200; event++) queue.request();
    mock.timers.tick(250);
  }
  assert.equal(refreshes, 0, "10,000 ref events must not refresh during fetch");
  fetch.resolve("done");
  assert.equal(await fetchResult, "done");
  mock.timers.tick(200);
  assert.equal(refreshes, 1, "all ref events coalesce to one refresh");

  // An explicit completion refresh supersedes a pending watcher refresh.
  const pull = deferred();
  const pullResult = withRepoOperation("C:/repos/orca", () => pull.promise);
  queue.request();
  mock.timers.tick(200);
  pull.resolve();
  await pullResult;
  actionEcho = true;
  mock.timers.tick(200);
  assert.equal(refreshes, 1);
  queue.request();
  actionEcho = false;
  mock.timers.tick(200);
  assert.equal(refreshes, 1, "late echoes are ignored when received, too");

  // A failed pull may have changed refs: release activity and refresh once.
  const failed = deferred();
  const failedResult = withRepoOperation("C:/repos/orca", () => failed.promise);
  const rejection = assert.rejects(failedResult, /merge conflict/);
  queue.request();
  failed.reject(new Error("merge conflict"));
  await rejection;
  assert.equal(isRepoOperationActive("C:/repos/orca"), false);
  mock.timers.tick(200);
  assert.equal(refreshes, 2);

  // Nested/concurrent operations must not release the repository prematurely.
  const first = deferred();
  const second = deferred();
  const a = withRepoOperation("C:/repos/orca", () => first.promise);
  const b = withRepoOperation("C:/repos/orca", () => second.promise);
  first.resolve();
  await a;
  assert.equal(isRepoOperationActive("C:/repos/orca"), true);
  let otherRefreshes = 0;
  const otherQueue = createRepoRefreshQueue({
    repoPath: "C:/repos/other",
    isActionEcho: () => false,
    refresh: () => otherRefreshes++,
  });
  otherQueue.request();
  queue.request();
  mock.timers.tick(200);
  assert.equal(otherRefreshes, 1, "another repo must remain responsive");
  assert.equal(refreshes, 2);
  second.resolve();
  await b;
  mock.timers.tick(200);
  assert.equal(refreshes, 3);

  await assert.rejects(
    withRepoOperation("C:/repos/orca", () => {
      throw new Error("IPC failure");
    }),
    /IPC failure/,
  );
  assert.equal(isRepoOperationActive("C:/repos/orca"), false);

  queue.request();
  queue.dispose();
  queue.request();
  mock.timers.tick(1000);
  assert.equal(refreshes, 3, "repo switches/unmounts cancel pending refreshes");
  otherQueue.dispose();
  console.log("repoActivity: all checks passed (10,000 watcher events)");
} finally {
  mock.timers.reset();
}

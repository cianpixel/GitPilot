// Run with: node scripts/test-remoteProgress.mjs
import assert from "node:assert/strict";
import { build } from "esbuild";

const calls = [];
let nextId = 0;
let subscribe;
let cancelRemote = async () => false;
globalThis.__remoteProgressTest = {
  toast: Object.fromEntries(
    ["loading", "success", "error", "info"].map((kind) => [
      kind,
      (...args) => {
        calls.push({ kind, args });
        return args[1]?.id ?? ++nextId;
      },
    ]),
  ),
  subscribe: (...args) => subscribe(...args),
  cancel: (...args) => cancelRemote(...args),
};
const bundled = await build({
  stdin: {
    contents:
      'export { notify } from "./src/lib/toast"; export { notifyRemoteOperation } from "./src/lib/remoteProgress";',
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: "esm",
  plugins: [
    {
      name: "mock-external-services",
      setup(builder) {
        const modules = {
          sonner: "export const toast = globalThis.__remoteProgressTest.toast;",
          "@/lib/humanize": "export const humanize = (text) => text;",
          "./ipc":
            "export const onRemoteProgress = globalThis.__remoteProgressTest.subscribe; export const remote = {cancel: globalThis.__remoteProgressTest.cancel};",
          "./i18n": "export default {t: (key) => key};",
        };
        builder.onResolve(
          { filter: /^(sonner|@\/lib\/humanize|\.\/ipc|\.\/i18n)$/ },
          ({ path }) => ({ path, namespace: "mock" }),
        );
        builder.onLoad({ filter: /.*/, namespace: "mock" }, ({ path }) => ({
          contents: modules[path],
        }));
      },
    },
  ],
});
const { notify, notifyRemoteOperation } = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`
);
const messages = {
  loading: "Fetching…",
  success: "Fetched",
  error: "Fetch failed",
};
const turns = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

try {
  let listenerReady = false;
  let cleanupCount = 0;
  let handler;
  let requestId;
  let finish;
  subscribe = async (onEvent) => {
    await Promise.resolve();
    handler = onEvent;
    listenerReady = true;
    return () => cleanupCount++;
  };
  const result = notifyRemoteOperation(
    "fetch",
    "C:/repos/orca",
    (id) => {
      assert.equal(
        listenerReady,
        true,
        "subscribe before starting even a fast Git operation",
      );
      requestId = id;
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
    messages,
  );
  await turns();
  const event = {
    repo_path: "c:\\repos\\ORCA",
    operation: "fetch",
    operation_id: requestId,
    stage: "receiving_objects",
    current: 65,
    total: 100,
    percentage: 65,
    bytes: 0,
  };
  handler({ ...event, operation_id: "another-request" });
  handler({ ...event, operation: "pull" });
  handler({ ...event, repo_path: "C:/repos/other" });
  assert.equal(calls.length, 1, "ignore unrelated progress");
  handler(event);
  assert.match(
    calls.at(-1).args[1].description,
    /receiving_objects 65% \(65\/100\)/,
  );
  handler({
    ...event,
    stage: "connecting",
    current: 0,
    total: 0,
    percentage: null,
  });
  assert.equal(calls.at(-1).args[1].description, "remoteProgress.connecting");
  finish("ok");
  assert.equal(await result, "ok");
  assert.equal(cleanupCount, 1);
  const countAfterSuccess = calls.length;
  handler(event);
  assert.equal(
    calls.length,
    countAfterSuccess,
    "late events cannot overwrite success",
  );

  // Existing callers may pass an already-running promise. Clean up late listeners.
  // Cancel an active request, retrying the brief IPC registration race once.
  let rejectRun;
  let cancelledId;
  let cancelCalls = 0;
  subscribe = async (onEvent) => {
    handler = onEvent;
    return () => cleanupCount++;
  };
  cancelRemote = async (path, id) => {
    assert.equal(path, "C:/repos/orca");
    assert.equal(id, cancelledId);
    cancelCalls++;
    if (cancelCalls === 1) return false;
    rejectRun({ kind: "Cancelled" });
    return true;
  };
  const cancelled = notifyRemoteOperation(
    "pull",
    "C:/repos/orca",
    (id) => {
      cancelledId = id;
      return new Promise((_, reject) => {
        rejectRun = reject;
      });
    },
    messages,
  );
  const cancellationResult = assert.rejects(
    cancelled,
    (error) => error.kind === "Cancelled",
  );
  await turns();
  const cancelAction = calls.at(-1).args[1].action;
  let prevented = 0;
  cancelAction.onClick({ preventDefault: () => prevented++ });
  cancelAction.onClick({ preventDefault: () => prevented++ });
  assert.equal(prevented, 2, "keep the progress toast visible while stopping");
  assert.equal(cancelAction.label, "remoteProgress.cancelling");
  handler({ ...event, operation: "pull", operation_id: cancelledId });
  assert.equal(calls.at(-1).args[1].description, "remoteProgress.cancelling");
  await cancellationResult;
  assert.equal(
    cancelCalls,
    2,
    "repeat clicks must not send duplicate requests",
  );
  assert.equal(calls.at(-1).kind, "info", "cancel is not reported as failure");
  assert.equal(calls.at(-1).args[0], "remoteProgress.pullCancelled");
  assert.equal(calls.at(-1).args[1].action, undefined);

  // A click before listener setup finishes prevents Git from starting at all.
  let invoked = false;
  const early = notifyRemoteOperation(
    "fetch",
    "C:/repos/orca",
    async () => {
      invoked = true;
    },
    messages,
  );
  calls.at(-1).args[1].action.onClick({
    preventDefault() {
      /* Test event has no browser default. */
    },
  });
  await assert.rejects(early, (error) => error.kind === "Cancelled");
  assert.equal(invoked, false);
  assert.equal(calls.at(-1).args[0], "remoteProgress.fetchCancelled");

  let pushId;
  let rejectPush;
  cancelRemote = async (_, id) => {
    assert.equal(id, pushId);
    rejectPush({ kind: "Cancelled" });
    return true;
  };
  const pushed = notifyRemoteOperation(
    "push",
    "C:/repos/orca",
    (id) => {
      pushId = id;
      return new Promise((_, reject) => {
        rejectPush = reject;
      });
    },
    messages,
  );
  const pushCancelled = assert.rejects(
    pushed,
    (error) => error.kind === "Cancelled",
  );
  await turns();
  handler({
    ...event,
    operation: "push",
    operation_id: pushId,
    stage: "writing_objects",
    percentage: 75,
    current: 75,
  });
  assert.match(calls.at(-1).args[1].description, /writing_objects 75%/);
  calls.at(-1).args[1].action.onClick({
    preventDefault() {
      /* Test event has no browser default. */
    },
  });
  await pushCancelled;
  assert.equal(calls.at(-1).args[0], "remoteProgress.pushCancelled");

  // Existing callers may pass an already-running promise. Clean up late listeners.
  let resolveSetup;
  let lateCleanup = 0;
  await notify.promise(
    Promise.resolve("quick"),
    messages,
    () =>
      new Promise((resolve) => {
        resolveSetup = resolve;
      }),
  );
  resolveSetup(() => lateCleanup++);
  await turns();
  assert.equal(lateCleanup, 1);

  // Listener errors never prevent Git from running.
  subscribe = async () => {
    throw new Error("listener unavailable");
  };
  assert.equal(
    await notifyRemoteOperation(
      "pull",
      "C:/repos/orca",
      async () => "pulled",
      messages,
    ),
    "pulled",
  );

  let failureCleanup = 0;
  subscribe = async () => () => failureCleanup++;
  await assert.rejects(
    notifyRemoteOperation(
      "pull",
      "C:/repos/orca",
      async () => {
        throw new Error("merge conflict");
      },
      messages,
    ),
    /merge conflict/,
  );
  assert.equal(failureCleanup, 1);
  assert.equal(calls.at(-1).kind, "error");
  assert.match(calls.at(-1).args[0], /merge conflict/);
  console.log(
    "remoteProgress: subscription ordering, request isolation, percentages, cleanup and failures passed",
  );
} finally {
  delete globalThis.__remoteProgressTest;
}

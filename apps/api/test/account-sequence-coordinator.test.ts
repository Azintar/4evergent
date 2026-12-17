import { test } from "node:test";
import assert from "node:assert/strict";
import { AccountSequenceCoordinator } from "../src/account-sequence-coordinator.js";

test("COORDINATOR: same account serialized, different accounts concurrent", async () => {
  const coordinator = new AccountSequenceCoordinator();
  const events: string[] = [];

  // A is gated on a barrier only this test releases, so A cannot finish
  // until the test has observed who else was able to start. Overlap is
  // then an event-order fact, not a sleep-duration window.
  let releaseA!: () => void;
  const aGate = new Promise<void>((resolve) => {
    releaseA = resolve;
  });

  // Same account: should be serialized
  const taskA = async () => {
    events.push("A-start");
    await aGate;
    events.push("A-end");
  };
  const taskB = async () => {
    events.push("B-start");
    events.push("B-end");
  };

  // Different account: should overlap with the gated A
  const taskC = async () => {
    events.push("C-start");
    events.push("C-end");
  };

  const promiseA = coordinator.runExclusive("G_ACCOUNT_SAME", taskA);
  const promiseB = coordinator.runExclusive("G_ACCOUNT_SAME", taskB);
  const promiseC = coordinator.runExclusive("G_ACCOUNT_DIFFERENT", taskC);

  // Yield one event-loop turn so every task the coordinator is willing to
  // run has started, then snapshot the in-flight state while A is still
  // gated. Releasing the gate before asserting keeps a broken coordinator
  // failing on the assertions below instead of hanging on the barrier.
  await new Promise((r) => setImmediate(r));
  const whileAGated = [...events];
  releaseA();
  await Promise.all([promiseA, promiseB, promiseC]);

  // C started while A was still running (different account: concurrent),
  // and B had not started yet (same account as A: serialized).
  assert.ok(
    whileAGated.includes("C-start"),
    `C must start while A is gated, got: ${whileAGated.join(",")}`
  );
  assert.ok(
    !whileAGated.includes("A-end"),
    `A must still be gated at snapshot, got: ${whileAGated.join(",")}`
  );
  assert.ok(
    !whileAGated.includes("B-start"),
    `B must not start while A is gated, got: ${whileAGated.join(",")}`
  );

  // Final event order agrees: C before A-end, A-end before B-start.
  const aEndIdx = events.indexOf("A-end");
  const bStartIdx = events.indexOf("B-start");
  const cStartIdx = events.indexOf("C-start");
  assert.ok(cStartIdx < aEndIdx, `C must start before A ends, got: ${events.join(",")}`);
  assert.ok(aEndIdx < bStartIdx, `A must end before B starts, got: ${events.join(",")}`);
});

test("COORDINATOR: max concurrent for same account is 1", async () => {
  const coordinator = new AccountSequenceCoordinator();
  let activeCount = 0;
  let maxConcurrent = 0;

  const makeTask = () => async () => {
    activeCount++;
    maxConcurrent = Math.max(maxConcurrent, activeCount);
    await new Promise((r) => setTimeout(r, 10));
    activeCount--;
  };

  // 5 concurrent tasks for the same account
  const tasks = Array.from({ length: 5 }, () =>
    coordinator.runExclusive("G_SAME", makeTask())
  );

  await Promise.all(tasks);
  assert.equal(maxConcurrent, 1, `Expected max concurrent = 1, got ${maxConcurrent}`);
});

test("COORDINATOR: failure releases lock", async () => {
  const coordinator = new AccountSequenceCoordinator();

  // First task throws
  await assert.rejects(
    () => coordinator.runExclusive("G_FAIL", async () => {
      throw new Error("simulated failure");
    }),
    /simulated failure/
  );

  // Second task for same account should still succeed
  const result = await coordinator.runExclusive("G_FAIL", async () => {
    return "success";
  });
  assert.equal(result, "success");
});

test("COORDINATOR: different accounts run concurrently", async () => {
  const coordinator = new AccountSequenceCoordinator();
  let inFlight = 0;
  let maxInFlight = 0;

  // Each task stays in flight until all three have arrived, so reaching
  // maxInFlight === 3 proves the three accounts overlapped — no start-time
  // window is involved.
  let releaseGate!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });

  const makeTask = () => async () => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    if (inFlight === 3) {
      releaseGate();
    }
    await gate;
    inFlight--;
  };

  const promises = [
    coordinator.runExclusive("G_ACC_1", makeTask()),
    coordinator.runExclusive("G_ACC_2", makeTask()),
    coordinator.runExclusive("G_ACC_3", makeTask()),
  ];

  // Yield one event-loop turn so every task the coordinator is willing to
  // run has entered, then release the gate unconditionally: if the
  // coordinator serialized different accounts, only the first task is in
  // flight and this lets the queue drain so the assertion below fails
  // instead of the test hanging on the barrier.
  await new Promise((r) => setImmediate(r));
  releaseGate();
  await Promise.all(promises);

  assert.equal(
    maxInFlight,
    3,
    `Expected all 3 accounts in flight at once, got max ${maxInFlight}`
  );
});

test("COORDINATOR: FIFO order for same account", async () => {
  const coordinator = new AccountSequenceCoordinator();
  const order: number[] = [];

  const makeTask = (n: number) => async () => {
    order.push(n);
    await new Promise((r) => setTimeout(r, 1));
  };

  // Launch 5 tasks for same account
  await Promise.all([
    coordinator.runExclusive("G_FIFO", makeTask(1)),
    coordinator.runExclusive("G_FIFO", makeTask(2)),
    coordinator.runExclusive("G_FIFO", makeTask(3)),
    coordinator.runExclusive("G_FIFO", makeTask(4)),
    coordinator.runExclusive("G_FIFO", makeTask(5)),
  ]);

  // FIFO order should be preserved
  assert.deepEqual(order, [1, 2, 3, 4, 5]);
});

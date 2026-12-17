import { test } from "node:test";
import assert from "node:assert/strict";
import { StellarAdapter } from "@4evergent/agent-core";
import { StellarSimulator, StellarSubmitter } from "@4evergent/stellar";
import type { Signer } from "@4evergent/stellar";
import type { PolicyRules } from "@4evergent/shared";
import { Keypair } from "@stellar/stellar-sdk";
import { AccountSequenceCoordinator } from "../src/account-sequence-coordinator.js";
import { startServer, apiFetch } from "./helpers.js";

/**
 * Phase 26A integration tests — verify the direct intent execution path
 * uses the AccountSequenceCoordinator (#420).
 *
 * The previous concurrent test only asserted the server did not crash:
 * both intents failed at account load (no Horizon), so deleting the
 * coordinator from the submit path still passed. These tests instead
 * drive two same-account intents through a controllable offline chain
 * (stubbed account load / simulation / submission, the same seams
 * idempotency-371.test.ts stubs) and assert the serialization the
 * coordinator exists to provide: non-overlapping executions, distinct
 * ordered sequence numbers, and the final activity-store state.
 *
 * Ordering is proven by recorded events and a barrier, never by
 * wall-clock timing or fixed sleeps.
 */

const DEST = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

/** Amounts 1 and 2 stay below the approval threshold: ALLOW path. */
const ALLOW_RULES: Partial<PolicyRules> = {
  maxTxAmount: { XLM: "1000" },
  dailySpendingLimit: { XLM: "1000" },
  requireHumanApprovalForAmountAbove: "10000",
  approvalThreshold: "10000",
};

// The signer MUST be a real Stellar keypair: the pipeline builds a real
// transaction from it, and the helpers' MockSigner only assigns
// `transaction.signatures`, which a real built transaction rejects as
// "Transaction is immutable" (see idempotency-371.test.ts).
class RealTestSigner implements Signer {
  private kp = Keypair.random();
  getAccountId(): string {
    return this.kp.publicKey();
  }
  getNetworkPassphrase(): string {
    return "Test SDF Network ; September 2015";
  }
  async sign(transaction: any): Promise<any> {
    transaction.sign(this.kp);
    return transaction;
  }
}

function payment(amount: string) {
  return {
    type: "payment",
    asset: "XLM",
    destination: DEST,
    amount,
    reason: `direct-path-${amount}`,
  };
}

async function postIntent(baseUrl: string, amount: string) {
  const res = await apiFetch(`${baseUrl}/agents/test-agent/intents`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payment(amount)),
  });
  return { status: res.status, body: (await res.json()) as any };
}

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/**
 * A controllable offline stand-in for the Horizon-touching seams of the
 * direct path, modelling one Stellar source account:
 *
 * - `StellarAdapter.getAccount` returns the account's current sequence.
 * - `StellarSimulator.simulate` always succeeds.
 * - `StellarSubmitter.submit` records `submit:start`/`submit:end`
 *   events (labelled by payment amount and transaction sequence),
 *   optionally holds the first submission at a barrier until the test
 *   releases it, and on completion consumes the sequence — the next
 *   account load observes it, exactly as after a real submission.
 *
 * `secondQueued` resolves when a second execution reaches the
 * coordinator. It is a synchronization signal only (so the test knows
 * the second intent is genuinely in flight, queued behind the held
 * first, before releasing the barrier); no assertion depends on it.
 * If the coordinator were bypassed on the submit path, the second
 * execution would instead enter the submitter while the first is held
 * (`secondSubmitEntered`), and the event-order and sequence assertions
 * below would fail.
 */
function installControllableChain(opts: {
  holdFirstSubmit?: boolean;
  failFirstAccountLoad?: boolean;
} = {}) {
  const origGetAccount = StellarAdapter.prototype.getAccount;
  const origSimulate = StellarSimulator.prototype.simulate;
  const origSubmit = StellarSubmitter.prototype.submit;
  const origRunExclusive = AccountSequenceCoordinator.prototype.runExclusive;

  const events: string[] = [];
  const submittedSequences: number[] = [];
  let accountSequence = 100;
  let accountLoads = 0;
  let submitCalls = 0;
  let coordinatorCalls = 0;

  const firstSubmitEntered = deferred();
  const secondSubmitEntered = deferred();
  const secondQueued = deferred();
  const releaseFirstSubmit = deferred();

  StellarAdapter.prototype.getAccount = (async (address: string) => {
    accountLoads++;
    if (opts.failFirstAccountLoad && accountLoads === 1) {
      throw new Error("account load failed (stubbed)");
    }
    return { address, sequence: String(accountSequence), balances: [], subentryCount: 0 };
  }) as any;

  StellarSimulator.prototype.simulate = (async () => ({
    success: true,
    fee: "100",
    operations: 1,
    warnings: [],
  })) as any;

  StellarSubmitter.prototype.submit = (async (transaction: any) => {
    submitCalls++;
    const amount = Number(transaction.operations[0].amount);
    const sequence = Number(transaction.sequence);
    submittedSequences.push(sequence);
    events.push(`submit:start amount=${amount} seq=${sequence}`);
    if (submitCalls === 1) {
      firstSubmitEntered.resolve();
      if (opts.holdFirstSubmit) await releaseFirstSubmit.promise;
    } else if (submitCalls === 2) {
      secondSubmitEntered.resolve();
    }
    // Submission consumes the sequence: the next account load must
    // observe it, so a serialized second execution builds seq + 1.
    accountSequence = sequence;
    events.push(`submit:end amount=${amount} seq=${sequence}`);
    return { hash: `tx-hash-seq-${sequence}`, ledger: 1 };
  }) as any;

  AccountSequenceCoordinator.prototype.runExclusive = function (
    accountId: string,
    task: () => Promise<unknown>
  ) {
    coordinatorCalls++;
    if (coordinatorCalls === 2) secondQueued.resolve();
    return origRunExclusive.call(this, accountId, task as any);
  } as any;

  return {
    events,
    submittedSequences,
    firstSubmitEntered: firstSubmitEntered.promise,
    secondSubmitEntered: secondSubmitEntered.promise,
    secondQueued: secondQueued.promise,
    releaseFirstSubmit: () => releaseFirstSubmit.resolve(),
    restore: () => {
      releaseFirstSubmit.resolve();
      StellarAdapter.prototype.getAccount = origGetAccount;
      StellarSimulator.prototype.simulate = origSimulate;
      StellarSubmitter.prototype.submit = origSubmit;
      AccountSequenceCoordinator.prototype.runExclusive = origRunExclusive;
    },
  };
}

test(
  "DIRECT PATH: concurrent same-account intents are serialized with distinct ordered sequences",
  { timeout: 10_000 },
  async () => {
    const { baseUrl, close, activityStore } = await startServer({
      policyRules: ALLOW_RULES,
      signer: new RealTestSigner(),
    });
    const chain = installControllableChain({ holdFirstSubmit: true });
    try {
      // First intent runs until it is held inside the submitter, inside
      // the coordinator's critical section.
      const firstPromise = postIntent(baseUrl, "1");
      await chain.firstSubmitEntered;

      // Second intent for the same account is now genuinely in flight
      // while the first is held. Release the barrier only once the
      // second execution is queued behind the first — or, if the
      // coordinator were bypassed, once it wrongly enters the
      // submitter concurrently (which the assertions then catch).
      const secondPromise = postIntent(baseUrl, "2");
      await Promise.race([chain.secondQueued, chain.secondSubmitEntered]);
      chain.releaseFirstSubmit();

      const [first, second] = await Promise.all([firstPromise, secondPromise]);
      assert.equal(first.status, 200);
      assert.equal(second.status, 200);
      assert.equal(first.body.status, "submitted");
      assert.equal(second.body.status, "submitted");

      // (1) Non-overlap, by event order: the second execution starts
      // only after the first finishes.
      assert.deepEqual(chain.events, [
        "submit:start amount=1 seq=101",
        "submit:end amount=1 seq=101",
        "submit:start amount=2 seq=102",
        "submit:end amount=2 seq=102",
      ]);

      // (2) Distinct, ordered sequence numbers.
      assert.deepEqual(chain.submittedSequences, [101, 102]);

      // (3) Final store state: exactly two activity records, each
      // submitted with the hash of its own sequence — no duplicate
      // sequence use.
      const records = await activityStore.listByAgent("test-agent", 50);
      assert.equal(records.length, 2);
      const byAmount = new Map(
        records.map((r) => [(r.intent as any).amount as string, r])
      );
      assert.equal(byAmount.get("1")?.status, "submitted");
      assert.equal(byAmount.get("1")?.txHash, "tx-hash-seq-101");
      assert.equal(byAmount.get("2")?.status, "submitted");
      assert.equal(byAmount.get("2")?.txHash, "tx-hash-seq-102");
      assert.equal(new Set(records.map((r) => r.txHash)).size, 2);
      assert.equal(first.body.activityId, byAmount.get("1")?.id);
      assert.equal(second.body.activityId, byAmount.get("2")?.id);
    } finally {
      chain.restore();
      await close();
    }
  }
);

test(
  "DIRECT PATH: failure releases coordinator lock",
  { timeout: 10_000 },
  async () => {
    const { baseUrl, close, activityStore } = await startServer({
      policyRules: ALLOW_RULES,
      signer: new RealTestSigner(),
    });
    // First execution fails at account load, inside the coordinator.
    const chain = installControllableChain({ failFirstAccountLoad: true });
    try {
      const first = await postIntent(baseUrl, "1");
      assert.equal(first.status, 502); // Source account load fails

      // Second request completes: the lock was released after failure.
      const second = await postIntent(baseUrl, "2");
      assert.equal(second.status, 200);
      assert.equal(second.body.status, "submitted");
      assert.deepEqual(chain.submittedSequences, [101]);

      const records = await activityStore.listByAgent("test-agent", 50);
      assert.equal(records.length, 2);
      assert.deepEqual(
        records.map((r) => r.status).sort(),
        ["failed", "submitted"]
      );
    } finally {
      chain.restore();
      await close();
    }
  }
);

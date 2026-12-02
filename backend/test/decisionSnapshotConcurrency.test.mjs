import { testMongoUri, TestMongoClient } from "./support/environment.mjs";
import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import test from "./support/scoped-test.mjs";
import { createReferenceCoordinator } from "../dist/app.js";
import { captureDecisionEvidence } from "../dist/ai/decision/snapshot.js";

const now = new Date("2026-03-16T07:00:00Z");
const pickupTime = new Date("2026-03-09T18:00:00Z");

test("production coordinator skips pre-aborted and queued-aborted captures and admits subsequent work", async () => {
  const never = () => assert.fail("A cancelled capture must not read MongoDB");
  const db = { collection: never };
  await assert.rejects(captureDecisionEvidence(db, never, "platform_time_allocation", now, AbortSignal.abort()),
    { code: "timeout_or_cancelled" });

  const coordinate = createReferenceCoordinator();
  const occupied = Promise.withResolvers();
  const release = Promise.withResolvers();
  const blocker = coordinate(async () => {
    occupied.resolve();
    await release.promise;
  });
  await occupied.promise;
  const cancel = new AbortController();
  const cancelled = assert.rejects(captureDecisionEvidence(db, coordinate, "platform_time_allocation", now, cancel.signal),
    { code: "timeout_or_cancelled" });
  const follower = coordinate(async () => "admitted");
  cancel.abort();
  release.resolve();
  await blocker;
  await cancelled;
  assert.equal(await follower, "admitted");
});

test("decision snapshot delivery and merchant bounds reject oversized reads before loading later evidence", async () => {
  for (const collectionWithOverflow of ["deliveries", "merchants"]) {
    const sessions = [];
    const deliveries = [{ merchantId: new ObjectId(), pickedUpAt: pickupTime }];
    const reads = [];
    const db = {
      collection(name) {
        reads.push(name);
        return {
          find() {
            return {
              sort() { return this; },
              limit(limit) { assert.equal(limit, 10_001); return this; },
              async toArray() {
                if (name === collectionWithOverflow) return Array(10_001).fill(null);
                return name === "deliverySessions" ? sessions : deliveries;
              }
            };
          }
        };
      }
    };
    await assert.rejects(captureDecisionEvidence(db, createReferenceCoordinator(), "localized_delivery_strategy", now),
      { code: "decision_evidence_limit", status: 503 });
    assert.deepEqual(reads, collectionWithOverflow === "deliveries"
      ? ["deliverySessions", "deliveries"] : ["deliverySessions", "deliveries", "merchants"]);
  }
});

test.integration("production coordinator holds queued writes until snapshot reads settle and recovers after cancellation or failure", async (t) => {
  const client = new TestMongoClient(testMongoUri);
  const db = client.db("decision_concurrency_test_" + new ObjectId().toHexString());
  const sessionId = new ObjectId();
  const pickupId = new ObjectId();
  try {
    await db.collection("deliverySessions").insertOne({
      _id: sessionId, startedAt: pickupTime, endedAt: new Date("2026-03-09T19:30:00Z")
    });
    await db.collection("deliveries").insertOne({
      _id: pickupId, sessionId, merchantId: new ObjectId(), pickedUpAt: pickupTime, platform: "uber_eats", payout: 10
    });

    async function verify(mode) {
      const coordinate = createReferenceCoordinator();
      const controller = new AbortController();
      const entered = Promise.withResolvers();
      const release = Promise.withResolvers();
      const events = [];
      const failure = new Error("Synthetic delivery read failure");
      await db.collection("deliveries").updateOne({ _id: pickupId }, { $set: { payout: 10 } });
      const controlledDb = {
        collection(name) {
          const collection = db.collection(name);
          if (name !== "deliveries") return collection;
          return {
            find(filter, options) {
              assert.equal(options.signal, controller.signal);
              const cursor = collection.find(filter, options);
              const read = cursor.toArray.bind(cursor);
              cursor.toArray = async () => {
                events.push("read entered");
                entered.resolve();
                try {
                  await release.promise;
                  if (mode === "failure") throw failure;
                  return await read();
                } finally {
                  events.push("read settled");
                }
              };
              return cursor;
            }
          };
        }
      };
      const capture = captureDecisionEvidence(controlledDb, coordinate, "platform_time_allocation", now, controller.signal);
      const outcome = capture.then((snapshot) => ({ snapshot }), (error) => ({ error }));
      await entered.promise;
      const writer = coordinate(async () => {
        events.push("writer entered");
        await db.collection("deliveries").updateOne({ _id: pickupId }, { $set: { payout: 99 } });
        events.push("writer settled");
      });
      const follower = coordinate(async () => (await db.collection("deliveries").findOne({ _id: pickupId })).payout);
      try {
        if (mode === "cancellation") controller.abort();
        // Let promise callbacks drain while the controlled read is still pending.
        await new Promise(setImmediate);
        assert.deepEqual(events, ["read entered"]);
        assert.equal((await db.collection("deliveries").findOne({ _id: pickupId })).payout, 10);
      } finally {
        release.resolve();
        await Promise.allSettled([outcome, writer, follower]);
      }
      const { snapshot, error } = await outcome;
      assert.deepEqual(events, ["read entered", "read settled", "writer entered", "writer settled"]);
      assert.equal(await follower, 99);
      if (mode === "cancellation") assert.equal(error?.code, "timeout_or_cancelled");
      else if (mode === "failure") assert.equal(error, failure);
      else {
        assert.equal(error, undefined);
        const [lunch] = snapshot.provider.baseline.windows;
        assert.equal(lunch.platforms[0].knownPayout.value, 10);
        assert.throws(() => { lunch.platforms[0].knownPayout.value = 0; }, TypeError);
        const refreshed = await captureDecisionEvidence(db, coordinate, "platform_time_allocation", now);
        assert.equal(refreshed.provider.baseline.windows[0].platforms[0].knownPayout.value, 99);
      }
    }

    await t.test("writer waits for a successful read and the original capture stays immutable", () => verify("success"));
    await t.test("in-flight cancellation holds the slot and the queued writer and reader recover", () => verify("cancellation"));
    await t.test("read failure releases the slot and the queued writer and reader recover", () => verify("failure"));
  } finally {
    await db.dropDatabase();
    await client.close();
  }
});

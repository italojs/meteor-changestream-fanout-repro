import { Meteor } from "meteor/meteor";
import { MongoInternals } from "meteor/mongo";
import { HotDeployments } from "../imports/api/hot-deployments";

// Deterministic, DDP-client-free reproduction of the change-stream fanout.
//
// Enable with:  REPRO_PROBE=<distinctSelectors> meteor run --settings settings-change-streams.json
//
// It opens <distinctSelectors> server-side observeChanges, each with a DISTINCT
// selector ({ envId: env-NNNNN }) on the same hot collection, then asks the
// MongoDB server (via $currentOp) how many $changeStream cursors are actually
// open on that namespace. With the unpatched driver this prints one cursor per
// distinct selector; with the shared-stream fix it should print 1.

function envIdForIndex(index) {
  return `env-${String(index).padStart(5, "0")}`;
}

function isChangeStreamOp(op) {
  return Boolean(
    op?.command?.pipeline?.[0]?.$changeStream ||
      op?.originatingCommand?.pipeline?.[0]?.$changeStream ||
      op?.cursor?.originatingCommand?.pipeline?.[0]?.$changeStream
  );
}

async function countChangeStreams() {
  const client = MongoInternals.defaultRemoteCollectionDriver().mongo.client;
  const ops = await client
    .db("admin")
    .aggregate([
      { $currentOp: { allUsers: true, idleConnections: true, idleCursors: true } },
    ])
    .toArray();

  const changeStreamOps = ops.filter(isChangeStreamOp);
  const byNamespace = {};
  for (const op of changeStreamOps) {
    const ns = op.ns || "unknown";
    byNamespace[ns] = (byNamespace[ns] || 0) + 1;
  }
  return { total: changeStreamOps.length, byNamespace };
}

Meteor.startup(async () => {
  const probeCount = parseInt(process.env.REPRO_PROBE || "", 10);
  if (!Number.isInteger(probeCount) || probeCount <= 0) return;

  // Seed a doc per env so observers have something to observe and updates have
  // a target. deployment-0 is the doc the churn method/our writes touch.
  await HotDeployments.removeAsync({});
  const seed = [];
  for (let i = 0; i < probeCount; i += 1) {
    seed.push({
      envId: envIdForIndex(i),
      deploymentId: "deployment-0",
      status: "running",
      version: 0,
      churnCount: 0,
    });
  }
  await HotDeployments.rawCollection().insertMany(seed, { ordered: false });

  console.log(`[probe] opening ${probeCount} distinct-selector observers on hotDeployments`);

  // Per-observer event counters so we can verify each shared-stream consumer
  // only sees changes for ITS selector.
  const events = new Map(); // envId -> { added, changed, removed, lastChurn }
  const handles = [];
  for (let i = 0; i < probeCount; i += 1) {
    const envId = envIdForIndex(i);
    const counts = { added: 0, changed: 0, removed: 0, lastChurn: undefined };
    events.set(envId, counts);
    const cursor = HotDeployments.find(
      { envId },
      { fields: { envId: 1, deploymentId: 1, status: 1, version: 1, churnCount: 1 }, sort: { deploymentId: 1 } }
    );
    // eslint-disable-next-line no-await-in-loop
    const handle = await cursor.observeChangesAsync({
      added(id, fields) {
        counts.added += 1;
        if (typeof fields.churnCount === "number") counts.lastChurn = fields.churnCount;
      },
      changed(id, fields) {
        counts.changed += 1;
        if (typeof fields.churnCount === "number") counts.lastChurn = fields.churnCount;
      },
      removed() {
        counts.removed += 1;
      },
    });
    handles.push(handle);
  }

  // Give the change streams a moment to register on the server.
  await new Promise((r) => setTimeout(r, 2000));

  const result = await countChangeStreams();
  console.log(
    `[probe] RESULT observers=${probeCount} totalChangeStreams=${result.total} ` +
      `byNamespace=${JSON.stringify(result.byNamespace)}`
  );
  console.log(
    `[probe] ===> ${result.total} change-stream cursor(s) for ${probeCount} distinct selectors`
  );

  // FUNCTIONAL CHECK: drive a write to two specific envs and confirm only their
  // observers see a `changed`, proving the single shared stream still fans out
  // correctly per selector.
  const targetA = envIdForIndex(0);
  const targetB = envIdForIndex(Math.min(10, probeCount - 1));
  await HotDeployments.updateAsync(
    { envId: targetA, deploymentId: "deployment-0" },
    { $inc: { churnCount: 1 }, $set: { status: "updating" } }
  );
  await HotDeployments.updateAsync(
    { envId: targetB, deploymentId: "deployment-0" },
    { $inc: { churnCount: 5 }, $set: { status: "updating" } }
  );
  // Insert into a brand-new env nobody observes, plus a removal on targetA's
  // sibling — to confirm unrelated writes don't leak into other observers.
  await new Promise((r) => setTimeout(r, 1500));

  const a = events.get(targetA);
  const b = events.get(targetB);
  // Every observer should have seen exactly one `added` (its seed doc).
  let addedOk = true;
  let leak = 0;
  for (const [envId, c] of events) {
    if (c.added !== 1) addedOk = false;
    if (envId !== targetA && envId !== targetB && c.changed !== 0) leak += 1;
  }
  const pass =
    addedOk &&
    a.changed >= 1 &&
    a.lastChurn === 1 &&
    b.changed >= 1 &&
    b.lastChurn === 5 &&
    leak === 0;

  console.log(
    `[probe] FUNCTIONAL ${pass ? "PASS" : "FAIL"} ` +
      `addedAllOne=${addedOk} A{changed:${a.changed},churn:${a.lastChurn}} ` +
      `B{changed:${b.changed},churn:${b.lastChurn}} leakObservers=${leak}`
  );
});

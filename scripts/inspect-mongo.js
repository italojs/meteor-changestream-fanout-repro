#!/usr/bin/env node

const { MongoClient } = require("mongodb");
const minimist = require("minimist");

const args = minimist(process.argv.slice(2), {
  default: {
    mongoUrl: process.env.MONGO_URL || "mongodb://127.0.0.1:27017/meteor",
  },
});

function isChangeStreamOp(op) {
  return Boolean(
    op?.command?.pipeline?.[0]?.$changeStream ||
      op?.originatingCommand?.pipeline?.[0]?.$changeStream ||
      op?.cursor?.originatingCommand?.pipeline?.[0]?.$changeStream
  );
}

async function main() {
  const client = new MongoClient(args.mongoUrl);
  await client.connect();

  const db = client.db();
  const adminDb = client.db("admin");
  const ops = await adminDb
    .aggregate([{ $currentOp: { allUsers: true, idleConnections: true, idleCursors: true } }])
    .toArray();

  const changeStreamOps = ops.filter(isChangeStreamOp);
  const byNamespace = {};

  for (const op of changeStreamOps) {
    const namespace = op.ns || "unknown";
    byNamespace[namespace] = (byNamespace[namespace] || 0) + 1;
  }

  const createdDates = changeStreamOps
    .map((op) => op.cursor?.createdDate)
    .filter(Boolean)
    .sort();
  const accessDates = changeStreamOps
    .map((op) => op.cursor?.lastAccessDate)
    .filter(Boolean)
    .sort();

  const serverInfo = await adminDb.command({ buildInfo: 1 });
  const profiling = await db.command({ profile: -1 }).catch((error) => ({
    error: error.message,
  }));

  console.log(
    JSON.stringify(
      {
        at: new Date().toISOString(),
        db: db.databaseName,
        mongoVersion: serverInfo.version,
        profiling,
        totalCurrentOps: ops.length,
        totalChangeStreams: changeStreamOps.length,
        earliestCreated: createdDates[0],
        latestCreated: createdDates[createdDates.length - 1],
        latestAccess: accessDates[accessDates.length - 1],
        byNamespace,
      },
      null,
      2
    )
  );

  await client.close();
}

main().catch((error) => {
  console.error("[inspect-mongo] failed", error);
  process.exit(1);
});

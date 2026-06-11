# Meteor Change Streams Fanout Reproduction

This repo is a small Meteor `3.5-rc.1` reproduction for investigating MongoDB
Change Streams fanout with many distinct DDP publication selectors on the same
hot collection.

It is based on the production/beta pattern observed by Quave:

- many app/environment detail pages open distinct subscriptions;
- those subscriptions observe the same hot deployment/status collection;
- under Change Streams, MongoDB shows many `$changeStream` cursors for that
  collection;
- app-level latency appears as publication readiness / Mongo pool pressure, not
  necessarily as slow individual Mongo profiler entries.

## Requirements

- Meteor `3.5-rc.1`
- Node from Meteor
- MongoDB on `localhost:27017` for local sanity checks

Local MongoDB Change Streams require a replica set. A plain standalone local
Mongo is still useful to verify that the app, publications, methods, and DDP
load runner work.

## App Shape

The app has one hot collection:

- `hotDeployments`

The main publication is:

- `hotDeployments.byEnv(envId)`

Each distinct `envId` creates a distinct observed query. With Change Streams
enabled, Meteor `3.5-rc.1` creates one `collection.watch(...)` per distinct
observe multiplexer. This reproduction intentionally opens many distinct
selectors on the same collection.

## Local Sanity Run

Start MongoDB if needed:

```bash
mongod --dbpath /tmp/meteor-repro-mongo --logpath /tmp/meteor-repro-mongo.log --fork
```

Start the app:

```bash
meteor npm start
```

In another terminal, generate DDP load:

```bash
meteor npm run load -- --subscriptions=500 --envs=1200 --writes=1000 --keepAliveMs=120000
```

Inspect Mongo:

```bash
meteor npm run inspect:mongo
```

If local Mongo is not running as a replica set, Change Streams may not activate.
In that case, this still validates the DDP workflow and publication shape.

## Local Replica Set Option

To test Change Streams locally without disturbing an existing MongoDB on
`27017`, run Mongo as a single-node replica set on `27018`:

```bash
mkdir -p /tmp/meteor-repro-mongo-rs-27018
mongod --replSet rs-repro --bind_ip 127.0.0.1 --port 27018 \
  --dbpath /tmp/meteor-repro-mongo-rs-27018 \
  --logpath /tmp/meteor-repro-mongo-rs-27018.log \
  --fork
mongosh 'mongodb://127.0.0.1:27018/admin' \
  --eval 'rs.initiate({_id:"rs-repro",members:[{_id:0,host:"127.0.0.1:27018"}]})'
```

Then run:

```bash
MONGO_URL='mongodb://127.0.0.1:27018/meteor?replicaSet=rs-repro' meteor npm start
```

In another terminal:

```bash
meteor npm run load -- --subscriptions=200 --envs=500 --writes=200 --keepAliveMs=60000
MONGO_URL='mongodb://127.0.0.1:27018/meteor?replicaSet=rs-repro' meteor npm run inspect:mongo
```

Expected signal:

```json
{
  "totalChangeStreams": 200,
  "byNamespace": {
    "meteor.hotDeployments": 200
  }
}
```

## Oplog Comparison

Start with oplog/polling pinned:

```bash
MONGO_OPLOG_URL='mongodb://127.0.0.1:27018/local?replicaSet=rs-repro' \
MONGO_URL='mongodb://127.0.0.1:27018/meteor?replicaSet=rs-repro' \
meteor npm run start:oplog
```

Then run the same load:

```bash
meteor npm run load -- --subscriptions=500 --envs=1200 --writes=1000 --keepAliveMs=120000
MONGO_URL='mongodb://127.0.0.1:27018/meteor?replicaSet=rs-repro' meteor npm run inspect:mongo
```

## Standalone MongoDB Observation

When `settings-change-streams.json` is used against a standalone MongoDB, Meteor
`3.5-rc.1` attempts to create Change Streams and MongoDB returns:

```text
The $changeStream stage is only supported on replica sets
```

In local testing this also produced repeated Change Stream restart logs and
`can't make ObserveMultiplex ready twice!` queue errors. Use a replica set for
the actual Change Streams reproduction, or `settings-oplog.json` when testing
against standalone MongoDB.

## Quave ONE / Remote Mongo Run

For a managed MongoDB replica set, provide `MONGO_URL` and do not provide
`MONGO_OPLOG_URL` when testing Change Streams:

```bash
MONGO_URL='<remote app database url>' meteor npm start
meteor npm run load -- --subscriptions=1000 --envs=2000 --writes=2000 --keepAliveMs=300000
MONGO_URL='<same remote app database url>' meteor npm run inspect:mongo
```

For rollback/comparison, restore `MONGO_OPLOG_URL` and use `settings-oplog.json`.

Do not commit real remote connection strings.

import { Meteor } from "meteor/meteor";
import { check, Match } from "meteor/check";
import { HotDeployments } from "../imports/api/hot-deployments";
import "./probe";
import "./driver-probe";
import "./restart-probe";

const DEFAULT_ENV_COUNT = 1200;
const DEFAULT_DOCS_PER_ENV = 3;

function envIdForIndex(index) {
  return `env-${String(index).padStart(5, "0")}`;
}

async function seedHotDeploymentsAsync({ envCount, docsPerEnv }) {
  await HotDeployments.removeAsync({});

  const now = new Date();
  const docs = [];

  for (let envIndex = 0; envIndex < envCount; envIndex += 1) {
    const envId = envIdForIndex(envIndex);

    for (let docIndex = 0; docIndex < docsPerEnv; docIndex += 1) {
      docs.push({
        envId,
        deploymentId: `deployment-${docIndex}`,
        status: docIndex === 0 ? "running" : "history",
        version: docIndex,
        updatedAt: now,
        churnCount: 0,
        payload: {
          region: `region-${envIndex % 4}`,
          shard: envIndex % 32,
          text: `small payload for ${envId}/${docIndex}`,
        },
      });
    }
  }

  if (docs.length > 0) {
    await HotDeployments.rawCollection().insertMany(docs, { ordered: false });
  }

  return {
    envCount,
    docsPerEnv,
    inserted: docs.length,
  };
}

Meteor.publish("hotDeployments.byEnv", function publishHotDeploymentsByEnv(envId) {
  check(envId, String);

  return HotDeployments.find(
    { envId },
    {
      fields: {
        envId: 1,
        deploymentId: 1,
        status: 1,
        version: 1,
        updatedAt: 1,
        churnCount: 1,
      },
      sort: { deploymentId: 1 },
    }
  );
});

Meteor.publish("hotDeployments.byEnvAndStatus", function publishHotDeploymentsByEnvAndStatus(
  envId,
  status
) {
  check(envId, String);
  check(status, String);

  return HotDeployments.find(
    { envId, status },
    {
      fields: {
        envId: 1,
        deploymentId: 1,
        status: 1,
        version: 1,
        updatedAt: 1,
        churnCount: 1,
      },
      sort: { deploymentId: 1 },
    }
  );
});

Meteor.methods({
  async "repro.seed"({ envCount = DEFAULT_ENV_COUNT, docsPerEnv = DEFAULT_DOCS_PER_ENV } = {}) {
    check(envCount, Match.Integer);
    check(docsPerEnv, Match.Integer);

    if (envCount < 1 || envCount > 10000) {
      throw new Meteor.Error("invalid-env-count", "envCount must be between 1 and 10000");
    }

    if (docsPerEnv < 1 || docsPerEnv > 20) {
      throw new Meteor.Error("invalid-docs-per-env", "docsPerEnv must be between 1 and 20");
    }

    return seedHotDeploymentsAsync({ envCount, docsPerEnv });
  },

  async "repro.churn"({ writes = 100, envCount = DEFAULT_ENV_COUNT } = {}) {
    check(writes, Match.Integer);
    check(envCount, Match.Integer);

    if (writes < 1 || writes > 10000) {
      throw new Meteor.Error("invalid-writes", "writes must be between 1 and 10000");
    }

    const startedAt = Date.now();

    for (let index = 0; index < writes; index += 1) {
      const envId = envIdForIndex(index % envCount);

      await HotDeployments.updateAsync(
        { envId, deploymentId: "deployment-0" },
        {
          $inc: { churnCount: 1 },
          $set: {
            status: index % 2 === 0 ? "running" : "updating",
            updatedAt: new Date(),
          },
        }
      );
    }

    return {
      writes,
      elapsedMs: Date.now() - startedAt,
    };
  },

  async "repro.count"() {
    return HotDeployments.find().countAsync();
  },
});

Meteor.startup(async () => {
  const reactivity = Meteor.settings?.packages?.mongo?.reactivity ?? "default";
  const changeStreamSettings = Meteor.settings?.packages?.mongo?.changeStream ?? {};

  console.log("[repro] Meteor release:", Meteor.release);
  console.log("[repro] Mongo reactivity:", JSON.stringify(reactivity));
  console.log("[repro] Change Stream settings:", JSON.stringify(changeStreamSettings));
  console.log("[repro] hotDeployments count:", await HotDeployments.find().countAsync());
});

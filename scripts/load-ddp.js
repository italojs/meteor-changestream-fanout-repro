#!/usr/bin/env node

const DDP = require("ddp.js").default;
const WebSocket = require("isomorphic-ws");
const minimist = require("minimist");

const args = minimist(process.argv.slice(2), {
  default: {
    url: "ws://127.0.0.1:3000/websocket",
    subscriptions: 500,
    clients: 1,
    envs: 1200,
    writes: 1000,
    keepAliveMs: 120000,
    publication: "hotDeployments.byEnv",
  },
});

function envIdForIndex(index) {
  return `env-${String(index).padStart(5, "0")}`;
}

function createClient({ url }) {
  return new Promise((resolve, reject) => {
    const ddp = new DDP({ endpoint: url, SocketConstructor: WebSocket });
    const timeout = setTimeout(() => reject(new Error(`Timed out connecting to ${url}`)), 15000);

    ddp.on("connected", () => {
      clearTimeout(timeout);
      resolve(ddp);
    });

    ddp.on("error", reject);
    ddp.connect();
  });
}

function callAsync(ddp, method, params = []) {
  return new Promise((resolve, reject) => {
    const id = ddp.method(method, params);
    const timeout = setTimeout(() => {
      ddp.removeListener("result", onResult);
      reject(new Error(`Timed out waiting for method ${method}`));
    }, 60000);

    function onResult(message) {
      if (message.id !== id) {
        return;
      }

      clearTimeout(timeout);
      ddp.removeListener("result", onResult);

      if (message.error) {
        reject(message.error);
        return;
      }

      resolve(message.result);
    }

    ddp.on("result", onResult);
  });
}

function subscribeAsync(ddp, name, params = []) {
  return new Promise((resolve, reject) => {
    const id = ddp.sub(name, params);
    const timeout = setTimeout(() => {
      ddp.removeListener("ready", onReady);
      ddp.removeListener("nosub", onNoSub);
      reject(new Error(`Timed out waiting for subscription ${name}`));
    }, 30000);

    function cleanup() {
      clearTimeout(timeout);
      ddp.removeListener("ready", onReady);
      ddp.removeListener("nosub", onNoSub);
    }

    function onReady(message) {
      if (!message.subs.includes(id)) {
        return;
      }

      cleanup();
      resolve(id);
    }

    function onNoSub(message) {
      if (message.id !== id) {
        return;
      }

      cleanup();
      reject(message.error || new Error(`Subscription stopped before ready: ${name}`));
    }

    ddp.on("ready", onReady);
    ddp.on("nosub", onNoSub);
  });
}

async function main() {
  const startedAt = Date.now();
  const clients = [];
  const subscriptionIds = [];

  console.log("[load] connecting", { url: args.url, clients: args.clients });

  for (let clientIndex = 0; clientIndex < args.clients; clientIndex += 1) {
    clients.push(await createClient({ url: args.url }));
  }

  console.log("[load] seeding", { envs: args.envs });
  const seedResult = await callAsync(clients[0], "repro.seed", [
    { envCount: args.envs, docsPerEnv: 3 },
  ]);
  console.log("[load] seed result", seedResult);

  console.log("[load] opening subscriptions", {
    subscriptions: args.subscriptions,
    publication: args.publication,
  });

  const subscriptionsStartedAt = Date.now();

  for (let index = 0; index < args.subscriptions; index += 1) {
    const client = clients[index % clients.length];
    const envId = envIdForIndex(index % args.envs);
    const params =
      args.publication === "hotDeployments.byEnvAndStatus" ? [envId, "running"] : [envId];

    subscriptionIds.push(await subscribeAsync(client, args.publication, params));

    if ((index + 1) % 100 === 0) {
      console.log("[load] subscriptions ready", {
        count: index + 1,
        elapsedMs: Date.now() - subscriptionsStartedAt,
      });
    }
  }

  console.log("[load] all subscriptions ready", {
    count: subscriptionIds.length,
    elapsedMs: Date.now() - subscriptionsStartedAt,
  });

  console.log("[load] running writes", { writes: args.writes, envs: args.envs });
  const churnResult = await callAsync(clients[0], "repro.churn", [
    { writes: args.writes, envCount: args.envs },
  ]);
  console.log("[load] churn result", churnResult);

  console.log("[load] holding subscriptions open", {
    keepAliveMs: args.keepAliveMs,
    elapsedMs: Date.now() - startedAt,
  });

  await new Promise((resolve) => setTimeout(resolve, args.keepAliveMs));

  for (const client of clients) {
    client.disconnect();
  }

  console.log("[load] done", {
    subscriptionIds: subscriptionIds.length,
    elapsedMs: Date.now() - startedAt,
  });
}

main().catch((error) => {
  console.error("[load] failed", error);
  process.exit(1);
});

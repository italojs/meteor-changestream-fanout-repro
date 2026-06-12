import { Meteor } from "meteor/meteor";
import { HotDeployments } from "../imports/api/hot-deployments";

// Deterministic reproduction of the change-stream restart loop (PR #14456
// review by @dupontbertrand).
//
// Enable with:  RESTART_PROBE=1 meteor run --settings settings-change-streams.json
//
// It opens one observer (which acquires the shared per-collection change
// stream), then triggers a SINGLE restart — exactly what a transient
// error/close does in production. It counts how many restarts actually fire
// over a 5 s window.
//
//   - buggy driver: the deliberate _closeStream() inside _restart() fires the
//     old stream's 'close' listener, which schedules another restart, which
//     closes the freshly-reopened healthy cursor, and so on at ~10 Hz. The
//     probe reports dozens of restarts.
//   - fixed driver: a restart that supersedes its own stream is ignored, so
//     exactly ONE restart fires and the stream stays healthy.

const WINDOW_MS = 5000;

Meteor.startup(async () => {
  if (!process.env.RESTART_PROBE) return;

  await HotDeployments.removeAsync({});
  await HotDeployments.rawCollection().insertOne({
    envId: "restart-probe-env",
    deploymentId: "deployment-0",
    status: "running",
    churnCount: 0,
  });

  const handle = await HotDeployments.find({ envId: "restart-probe-env" }).observeChangesAsync({
    added() {},
    changed() {},
    removed() {},
  });

  const driver = handle._multiplexer._observeDriver;
  const shared = driver._sharedStream;

  if (!driver._usesChangeStreams || !shared) {
    console.log("[restart-probe] not using change streams — nothing to test");
    handle.stop();
    return;
  }

  let restarts = 0;
  const origRestart = shared._restart.bind(shared);
  shared._restart = function () {
    restarts += 1;
    return origRestart();
  };

  console.log("[restart-probe] triggering ONE restart, watching for a loop...");
  shared._scheduleRestart(10);

  await new Promise((r) => setTimeout(r, WINDOW_MS));

  const pass = restarts === 1 && !shared._stopped && !!shared._changeStream;
  console.log(
    `[restart-probe] ===> ${restarts} restart(s) in ${WINDOW_MS / 1000}s ` +
      `(streamAlive=${!!shared._changeStream} stopped=${shared._stopped})`
  );
  console.log(`[restart-probe] ${pass ? "PASS — single restart, no loop" : "FAIL — restart loop detected"}`);

  // Confirm the reopened cursor still delivers events to its driver.
  let sawChange = false;
  const verify = await HotDeployments.find({ envId: "restart-probe-env" }).observeChangesAsync({
    added() {},
    changed() {
      sawChange = true;
    },
  });
  await HotDeployments.updateAsync(
    { envId: "restart-probe-env", deploymentId: "deployment-0" },
    { $inc: { churnCount: 1 } }
  );
  await new Promise((r) => setTimeout(r, 1500));
  console.log(`[restart-probe] post-restart delivery: ${sawChange ? "OK" : "NO EVENT"}`);

  verify.stop();
  handle.stop();
});

import { Meteor } from "meteor/meteor";
import { HotDeployments } from "../imports/api/hot-deployments";

// Probe for issue #14454: does MONGO_OPLOG_URL suppress Change Streams?
//
// Enable with DRIVER_PROBE=1. Opens one observeChanges with the *default*
// reactivity order (run with NO --settings, or settings without a reactivity
// key) while MONGO_OPLOG_URL is whatever the environment provides, and reports
// which observe driver was actually selected.

Meteor.startup(async () => {
  if (!process.env.DRIVER_PROBE) return;

  const handle = await HotDeployments.find({ envId: "probe-env" }).observeChangesAsync({
    added() {},
  });

  const driver = handle._multiplexer._observeDriver;
  const kind = driver._usesChangeStreams
    ? "changeStreams"
    : driver._usesOplog
    ? "oplog"
    : "polling/other";

  console.log("[driver-probe] ===> selected driver:", kind);
  console.log("[driver-probe] details:", JSON.stringify({
    MONGO_OPLOG_URL_present: Boolean(process.env.MONGO_OPLOG_URL),
    METEOR_REACTIVITY_ORDER: process.env.METEOR_REACTIVITY_ORDER || "(unset)",
    settings_reactivity: Meteor.settings?.packages?.mongo?.reactivity ?? "(unset → default)",
    usesChangeStreams: !!driver._usesChangeStreams,
    usesOplog: !!driver._usesOplog,
  }));

  handle.stop();
});

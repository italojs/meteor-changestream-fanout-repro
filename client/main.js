import { Meteor } from "meteor/meteor";
import { HotDeployments } from "../imports/api/hot-deployments";
import "./main.html";

function envIdForIndex(index) {
  return `env-${String(index).padStart(5, "0")}`;
}

function setText(id, value) {
  const element = document.getElementById(id);
  if (element) {
    element.textContent = value;
  }
}

Meteor.startup(() => {
  const handles = [];

  setText("release", Meteor.release);

  document.getElementById("seed").addEventListener("click", async () => {
    const result = await Meteor.callAsync("repro.seed", { envCount: 200, docsPerEnv: 3 });
    setText("last-result", JSON.stringify(result));
  });

  document.getElementById("open-subs").addEventListener("click", () => {
    for (let index = handles.length; index < 200; index += 1) {
      handles.push(Meteor.subscribe("hotDeployments.byEnv", envIdForIndex(index)));
    }

    setText("subscription-count", String(handles.length));
  });

  document.getElementById("stop-subs").addEventListener("click", () => {
    while (handles.length > 0) {
      handles.pop().stop();
    }

    setText("subscription-count", "0");
  });

  document.getElementById("churn").addEventListener("click", async () => {
    const result = await Meteor.callAsync("repro.churn", { writes: 100, envCount: 200 });
    setText("last-result", JSON.stringify(result));
  });

  setInterval(() => {
    setText("visible-docs", String(HotDeployments.find().count()));
  }, 500);
});

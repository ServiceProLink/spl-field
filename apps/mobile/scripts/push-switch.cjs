#!/usr/bin/env node
/**
 * Phone push switch (HCP gap 7). OFF by default.
 *   node scripts/push-switch.cjs status
 *   node scripts/push-switch.cjs on    # installs expo-notifications + expo-device, adds the plugin, swaps in the real pushNative.ts
 *   node scripts/push-switch.cjs off   # undoes all of that
 * Why a switch instead of just installing: Expo auto-applies the expo-notifications config plugin as soon as the package is
 * installed, which adds the aps-environment entitlement. The next EAS iOS build then turns on the Push capability and asks
 * to create an APNs key in Apple's portal. That needs Michael's OK, so nothing is installed until someone runs "on".
 * After "on": rebuild (EAS), then set PUSH_MODE=expo on the API (never on demo). See /workspace/spl-mobile-roles/run/push-enable.md.
 */
const { execSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const appJsonPath = path.join(root, "app.json");
const pkg = () => JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const isOn = () => Boolean(pkg().dependencies?.["expo-notifications"]);

function setPlugin(on) {
  const app = JSON.parse(fs.readFileSync(appJsonPath, "utf8"));
  const plugins = (app.expo.plugins ?? []).filter((plugin) => (Array.isArray(plugin) ? plugin[0] : plugin) !== "expo-notifications");
  if (on) plugins.push(["expo-notifications", { icon: "./assets/android-icon-monochrome.png", color: "#ff7a1a", mode: "production" }]);
  app.expo.plugins = plugins;
  fs.writeFileSync(appJsonPath, `${JSON.stringify(app, null, 2)}\n`);
}

const mode = process.argv[2] ?? "status";
if (mode === "status") {
  console.log(`push: ${isOn() ? "ON (expo-notifications installed)" : "OFF (stub, in-app Alerts only)"}`);
} else if (mode === "on") {
  if (process.env.SPL_PUSH_APPROVED !== "1") {
    console.error("Refusing: set SPL_PUSH_APPROVED=1 once Michael has OK'd the Apple Push capability + APNs key.");
    process.exit(2);
  }
  execSync("npx expo install expo-notifications expo-device", { cwd: root, stdio: "inherit" });
  setPlugin(true);
  fs.copyFileSync(path.join(root, "push-staged/pushNative.expo.ts.txt"), path.join(root, "src/pushNative.ts"));
  console.log("push: ON. Next EAS build will add the Push capability (APNs key step).");
} else if (mode === "off") {
  if (isOn()) execSync("npm uninstall expo-notifications expo-device", { cwd: root, stdio: "inherit" });
  setPlugin(false);
  fs.copyFileSync(path.join(root, "push-staged/pushNative.stub.ts.txt"), path.join(root, "src/pushNative.ts"));
  console.log("push: OFF.");
} else {
  console.error("usage: push-switch.cjs status|on|off");
  process.exit(1);
}

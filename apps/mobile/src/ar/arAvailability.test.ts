import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { fallbackHintFor, isTransientArSupport, waitForDefinitiveSupport } from "./arAvailability";
import type { ArSupport } from "./types";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

function support(partial: Partial<ArSupport>): ArSupport {
  return { supported: false, lidar: false, platform: "android", ...partial };
}

describe("AR availability", () => {
  test("UNKNOWN_CHECKING and UNKNOWN_TIMED_OUT are transient, not a final unsupported answer", () => {
    assert.equal(isTransientArSupport(support({ reason: "unknown_checking" })), true);
    assert.equal(isTransientArSupport(support({ reason: "unknown_timed_out" })), true);
    assert.equal(isTransientArSupport(support({ reason: "unsupported_device_not_capable" })), false);
    assert.equal(isTransientArSupport(support({ supported: true, reason: undefined })), false);
  });

  test("waits until ARCore returns a definitive answer", async () => {
    const answers: ArSupport[] = [
      support({ reason: "unknown_checking" }),
      support({ reason: "unknown_checking" }),
      support({ supported: true, reason: undefined, arcoreInstalled: true }),
    ];
    let calls = 0;
    const result = await waitForDefinitiveSupport(async () => answers[calls++] ?? answers[answers.length - 1], {
      attempts: 6,
      delayMs: 1,
      sleep: async () => undefined,
    });
    assert.equal(calls, 3);
    assert.equal(result.supported, true);
  });

  test("stops retrying a phone that truly cannot do AR", async () => {
    let calls = 0;
    const result = await waitForDefinitiveSupport(async () => {
      calls += 1;
      return support({ reason: "unsupported_device_not_capable" });
    }, { attempts: 6, delayMs: 1, sleep: async () => undefined });
    assert.equal(calls, 1);
    assert.equal(result.supported, false);
    assert.equal(fallbackHintFor(result.reason), "AR measuring isn't available on this phone. Type length and width, or use Measure from satellite.");
  });

  test("uses a clear unconfirmed reason when ARCore never answers", () => {
    assert.match(fallbackHintFor("unknown_timed_out"), /Couldn't confirm AR measuring/);
    assert.match(fallbackHintFor("unsupported_device_not_capable"), /isn't available on this phone/);
  });
});

describe("SPL Field 1.4.1 AR native wiring", () => {
  test("links spl-ar-measure and bumps the store version", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { expo?: { autolinking?: { exclude?: string[] } } };
    const app = JSON.parse(readFileSync(join(root, "app.json"), "utf8")) as { expo: { version: string; ios: { buildNumber: string }; android: { versionCode: number }; runtimeVersion: { policy: string } } };
    assert.equal(pkg.expo?.autolinking?.exclude?.includes("spl-ar-measure") ?? false, false);
    assert.equal(app.expo.version, "1.4.1");
    assert.equal(app.expo.ios.buildNumber, "23");
    assert.equal(app.expo.android.versionCode, 13);
    assert.equal(app.expo.runtimeVersion.policy, "appVersion");
  });

  test("Android waits for ARCore, prompts to install, and handles Fold display changes", () => {
    const moduleKt = readFileSync(join(root, "modules/spl-ar-measure/android/src/main/java/io/serviceprolink/armeasure/SplArMeasureModule.kt"), "utf8");
    const activityKt = readFileSync(join(root, "modules/spl-ar-measure/android/src/main/java/io/serviceprolink/armeasure/ArMeasureActivity.kt"), "utf8");
    const manifest = readFileSync(join(root, "modules/spl-ar-measure/android/src/main/AndroidManifest.xml"), "utf8");
    assert.match(moduleKt, /checkAvailabilityAsync/);
    assert.match(moduleKt, /availability\.isUnknown/);
    assert.match(activityKt, /requestInstall/);
    assert.match(activityKt, /setDisplayGeometry/);
    assert.match(activityKt, /setCameraTextureName/);
    assert.match(activityKt, /setEGLContextClientVersion\(2\)/);
    const background = readFileSync(join(root, "modules/spl-ar-measure/android/src/main/java/io/serviceprolink/armeasure/BackgroundRenderer.kt"), "utf8");
    assert.match(background, /GL_TEXTURE_EXTERNAL_OES/);
    assert.match(background, /samplerExternalOES/);
    assert.match(background, /transformCoordinates2d/);
    assert.match(background, /TEXTURE_NORMALIZED/);
    assert.match(activityKt, /onConfigurationChanged/);
    assert.match(activityKt, /display\?\.rotation/);
    assert.match(manifest, /android:name="com.google.ar.core" android:value="optional"/);
    assert.match(manifest, /<package android:name="com.google.ar.core" \/>/);
    assert.match(manifest, /screenLayout\|smallestScreenSize/);
    assert.doesNotMatch(manifest, /android:screenOrientation="portrait"/);
  });

  test("iOS still reports ARKit and LiDAR from ARWorldTrackingConfiguration", () => {
    const swift = readFileSync(join(root, "modules/spl-ar-measure/ios/SplArMeasureModule.swift"), "utf8");
    assert.match(swift, /ARWorldTrackingConfiguration\.isSupported/);
    assert.match(swift, /supportsSceneReconstruction\(\.mesh\)/);
    assert.match(swift, /"platform": "ios"/);
  });
});

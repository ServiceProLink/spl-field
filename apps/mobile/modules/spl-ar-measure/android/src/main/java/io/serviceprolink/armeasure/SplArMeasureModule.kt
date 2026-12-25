package io.serviceprolink.armeasure

import android.app.Activity
import android.content.Intent
import com.google.ar.core.ArCoreApk
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** ARCore floor measuring. Depth API when the phone supports it; otherwise horizontal planes. */
class SplArMeasureModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SplArMeasure")

    AsyncFunction("getSupport") {
      val context = appContext.reactContext ?: return@AsyncFunction mapOf("supported" to false, "lidar" to false, "platform" to "android", "reason" to "no_context")
      val availability = ArCoreApk.getInstance().checkAvailability(context)
      mapOf(
        "supported" to availability.isSupported,
        "lidar" to false,
        "arcoreInstalled" to (availability == ArCoreApk.Availability.SUPPORTED_INSTALLED),
        "platform" to "android",
        "reason" to if (availability.isSupported) null else availability.name.lowercase(),
      )
    }

    AsyncFunction("measureFloor") { options: Map<String, Any?>, promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.resolve(null)
        return@AsyncFunction
      }
      ArMeasureActivity.pending = promise
      val intent = Intent(activity, ArMeasureActivity::class.java)
      intent.putExtra("label", options["label"] as? String ?: "Measure floor")
      intent.putExtra("preferLidar", options["preferLidar"] as? Boolean ?: true)
      intent.putExtra("mode", options["mode"] as? String ?: "tap")
      activity.startActivity(intent)
    }
  }
}

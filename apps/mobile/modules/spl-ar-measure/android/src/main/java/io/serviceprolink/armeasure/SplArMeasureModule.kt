package io.serviceprolink.armeasure

import android.content.Intent
import android.os.Handler
import android.os.Looper
import com.google.ar.core.ArCoreApk
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** ARCore floor measuring. Depth API when the phone supports it; otherwise horizontal planes. */
class SplArMeasureModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SplArMeasure")

    AsyncFunction("getSupport") { promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.resolve(supportMap(supported = false, installed = false, reason = "no_context"))
        return@AsyncFunction
      }
      waitForAvailability(context, attempt = 0, promise)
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

  /**
   * checkAvailability() often returns UNKNOWN_CHECKING on the first call while ARCore asks Play
   * whether this phone is supported. Wait for a definitive answer instead of treating that as unsupported.
   */
  private fun waitForAvailability(context: android.content.Context, attempt: Int, promise: Promise) {
    ArCoreApk.getInstance().checkAvailabilityAsync(context) { availability ->
      val retry = availability.isUnknown && attempt < MAX_UNKNOWN_RETRIES
      if (retry) {
        Handler(Looper.getMainLooper()).postDelayed({
          waitForAvailability(context, attempt + 1, promise)
        }, RETRY_MS)
        return@checkAvailabilityAsync
      }
      promise.resolve(
        supportMap(
          supported = availability.isSupported,
          installed = availability == ArCoreApk.Availability.SUPPORTED_INSTALLED,
          reason = if (availability.isSupported) null else availability.name.lowercase(),
        ),
      )
    }
  }

  private fun supportMap(supported: Boolean, installed: Boolean, reason: String?): Map<String, Any?> = mapOf(
    "supported" to supported,
    "lidar" to false,
    "arcoreInstalled" to installed,
    "platform" to "android",
    "reason" to reason,
  )

  companion object {
    private const val MAX_UNKNOWN_RETRIES = 8
    private const val RETRY_MS = 250L
  }
}

package io.serviceprolink.armeasure

import com.google.ar.core.ArCoreApk
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// SCAFFOLD (Nov 28, 2026). getSupport is real; measureFloor is not built yet.
// Plan: an Activity with an ARCore Session (plane finding HORIZONTAL, Depth API when supported),
// hit-test taps onto the floor plane, draw edges + running sq ft, close on the first corner, return
// { points: [{x,y}] meters on the plane, areaSqM, method: "arcore_plane" | "arcore_depth", estErrorPct, device }.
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

    AsyncFunction("measureFloor") { _: Map<String, Any?> ->
      throw CodedException("NOT_IMPLEMENTED", "AR measuring view is not built yet.", null)
    }
  }
}

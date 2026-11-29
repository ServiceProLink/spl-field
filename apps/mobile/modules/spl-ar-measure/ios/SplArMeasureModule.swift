import ExpoModulesCore
import ARKit

// SCAFFOLD (Nov 28, 2026). getSupport is real; measureFloor is not built yet.
// Plan: present a full-screen ARSCNView/RealityKit ARView with ARWorldTrackingConfiguration
// (planeDetection = .horizontal; sceneReconstruction = .mesh and frameSemantics .sceneDepth on LiDAR devices),
// raycast each tap onto the floor plane, show live edges + running sq ft, "Close shape" when the user taps
// the first corner, then resolve { points: [{x,y}] in meters on the plane, areaSqM, method, estErrorPct, device }.
public class SplArMeasureModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SplArMeasure")

    AsyncFunction("getSupport") { () -> [String: Any] in
      let supported = ARWorldTrackingConfiguration.isSupported
      let lidar = ARWorldTrackingConfiguration.supportsSceneReconstruction(.mesh)
      return ["supported": supported, "lidar": lidar, "platform": "ios", "reason": supported ? NSNull() : "arkit_unsupported"]
    }

    AsyncFunction("measureFloor") { (_ options: [String: Any]) -> [String: Any]? in
      throw Exception(name: "NotImplemented", description: "AR measuring view is not built yet.")
    }
  }
}

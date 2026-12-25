import ExpoModulesCore
import ARKit
import SceneKit
import UIKit

/// AR floor measuring for SPL Field. LiDAR devices use scene depth / mesh; others use ARKit planes.
/// Estimators tap corners on the floor, close the shape, and the module returns meters on the plane.
public class SplArMeasureModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SplArMeasure")

    AsyncFunction("getSupport") { () -> [String: Any] in
      let supported = ARWorldTrackingConfiguration.isSupported
      let lidar = ARWorldTrackingConfiguration.supportsSceneReconstruction(.mesh)
      return ["supported": supported, "lidar": lidar, "platform": "ios", "reason": supported ? NSNull() : "arkit_unsupported"]
    }

    AsyncFunction("measureFloor") { (options: [String: Any], promise: Promise) in
      DispatchQueue.main.async {
        guard ARWorldTrackingConfiguration.isSupported else {
          promise.resolve(nil)
          return
        }
        guard let presenter = self.appContext?.utilities?.currentViewController() else {
          promise.reject("NO_UI", "The AR view could not open.")
          return
        }
        let controller = ArMeasureViewController(options: options) { result in
          promise.resolve(result)
        }
        controller.modalPresentationStyle = .fullScreen
        presenter.present(controller, animated: true)
      }
    }
  }
}

private final class ArMeasureViewController: UIViewController, ARSCNViewDelegate {
  private let sceneView = ARSCNView(frame: .zero)
  private var points: [SIMD3<Float>] = []
  private var nodes: [SCNNode] = []
  private let hint = UILabel()
  private let readout = UILabel()
  private let onDone: ([String: Any]?) -> Void
  private let preferLidar: Bool
  private let titleText: String
  private let walkMode: Bool

  init(options: [String: Any], onDone: @escaping ([String: Any]?) -> Void) {
    self.onDone = onDone
    self.preferLidar = (options["preferLidar"] as? Bool) ?? true
    self.titleText = (options["label"] as? String) ?? "Measure floor"
    self.walkMode = (options["mode"] as? String) == "walk"
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) { nil }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .black
    sceneView.delegate = self
    sceneView.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(sceneView)
    hint.text = walkMode
      ? "\(titleText): walk to each corner, aim the phone at the floor, then tap Drop corner. Close when you return to the start."
      : "\(titleText): tap each floor corner. Tap the first corner to close."
    hint.textColor = .white
    hint.numberOfLines = 0
    hint.font = .systemFont(ofSize: 14, weight: .semibold)
    readout.textColor = .white
    readout.font = .systemFont(ofSize: 16, weight: .bold)
    let cancel = UIButton(type: .system)
    cancel.setTitle("Cancel", for: .normal)
    cancel.addTarget(self, action: #selector(cancelTap), for: .touchUpInside)
    let undo = UIButton(type: .system)
    undo.setTitle("Undo", for: .normal)
    undo.addTarget(self, action: #selector(undoTap), for: .touchUpInside)
    let drop = UIButton(type: .system)
    drop.setTitle("Drop corner", for: .normal)
    drop.addTarget(self, action: #selector(dropTap), for: .touchUpInside)
    let close = UIButton(type: .system)
    close.setTitle("Close shape", for: .normal)
    close.addTarget(self, action: #selector(closeTap), for: .touchUpInside)
    let bar = UIStackView(arrangedSubviews: walkMode ? [cancel, undo, drop, close] : [cancel, undo, close])
    bar.axis = .horizontal
    bar.distribution = .equalSpacing
    let stack = UIStackView(arrangedSubviews: [hint, readout, bar])
    stack.axis = .vertical
    stack.spacing = 8
    stack.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(stack)
    NSLayoutConstraint.activate([
      sceneView.topAnchor.constraint(equalTo: view.topAnchor),
      sceneView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
      sceneView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      sceneView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      stack.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
      stack.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
      stack.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -16),
    ])
    sceneView.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tap(_:))))
  }

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    let config = ARWorldTrackingConfiguration()
    config.planeDetection = [.horizontal]
    let lidar = preferLidar && ARWorldTrackingConfiguration.supportsSceneReconstruction(.mesh)
    if lidar {
      config.sceneReconstruction = .mesh
      if ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth) {
        config.frameSemantics.insert(.sceneDepth)
      }
    }
    sceneView.session.run(config, options: [.resetTracking, .removeExistingAnchors])
  }

  override func viewWillDisappear(_ animated: Bool) {
    super.viewWillDisappear(animated)
    sceneView.session.pause()
  }

  @objc private func dropTap() {
    let center = CGPoint(x: sceneView.bounds.midX, y: sceneView.bounds.midY)
    placeCorner(at: center)
  }

  @objc private func tap(_ gesture: UITapGestureRecognizer) {
    placeCorner(at: gesture.location(in: sceneView))
  }

  private func placeCorner(at loc: CGPoint) {
    guard let query = sceneView.raycastQuery(from: loc, allowing: .estimatedPlane, alignment: .horizontal),
          let hit = sceneView.session.raycast(query).first else { return }
    let t = hit.worldTransform.columns.3
    let point = SIMD3<Float>(t.x, t.y, t.z)
    if points.count >= 3, let first = points.first, simd_distance(first, point) < 0.12 {
      finish()
      return
    }
    points.append(point)
    let sphere = SCNSphere(radius: 0.015)
    sphere.firstMaterial?.diffuse.contents = UIColor.systemYellow
    let node = SCNNode(geometry: sphere)
    node.simdPosition = point
    sceneView.scene.rootNode.addChildNode(node)
    nodes.append(node)
    refreshReadout()
  }

  @objc private func undoTap() {
    guard !points.isEmpty else { return }
    points.removeLast()
    nodes.popLast()?.removeFromParentNode()
    refreshReadout()
  }

  @objc private func closeTap() { finish() }

  @objc private func cancelTap() {
    dismiss(animated: true) { self.onDone(nil) }
  }

  private func refreshReadout() {
    let sqft = areaSqM() * 10.7639
    readout.text = points.count < 3 ? "\(points.count) corners" : String(format: "%.0f sq ft", sqft)
  }

  private func areaSqM() -> Double {
    guard points.count >= 3 else { return 0 }
    var sum: Float = 0
    for i in 0..<points.count {
      let a = points[i]
      let b = points[(i + 1) % points.count]
      sum += a.x * b.z - b.x * a.z
    }
    return Double(abs(sum) / 2)
  }

  private func finish() {
    guard points.count >= 3 else { return }
    let origin = points[0]
    let mapped = points.map { p -> [String: Double] in
      ["x": Double(p.x - origin.x), "y": Double(p.z - origin.z)]
    }
    let lidar = ARWorldTrackingConfiguration.supportsSceneReconstruction(.mesh)
    let device = UIDevice.current.model + (lidar ? " (LiDAR)" : "")
    let result: [String: Any] = [
      "points": mapped,
      "areaSqM": areaSqM(),
      "method": lidar ? "lidar" : "arkit_plane",
      "estErrorPct": lidar ? 3 : 6,
      "device": device,
    ]
    dismiss(animated: true) { self.onDone(result) }
  }
}

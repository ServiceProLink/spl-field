package io.serviceprolink.armeasure

import android.app.Activity
import android.opengl.GLSurfaceView
import android.os.Bundle
import android.view.MotionEvent
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import com.google.ar.core.Config
import com.google.ar.core.Frame
import com.google.ar.core.HitResult
import com.google.ar.core.Plane
import com.google.ar.core.Session
import com.google.ar.core.TrackingState
import expo.modules.kotlin.Promise
import javax.microedition.khronos.egl.EGLConfig
import javax.microedition.khronos.opengles.GL10
import kotlin.math.abs

/** Full-screen ARCore measure: tap floor corners, close the shape, return meters on the plane. */
class ArMeasureActivity : Activity(), GLSurfaceView.Renderer {
  companion object {
    var pending: Promise? = null
  }

  private lateinit var surface: GLSurfaceView
  private var session: Session? = null
  private val points = mutableListOf<FloatArray>()
  private var tapX = -1f
  private var tapY = -1f
  private lateinit var readout: TextView
  private var depth = false

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    readout = TextView(this).apply {
      text = if (intent.getStringExtra("mode") == "walk") "${intent.getStringExtra("label")}: walk to each corner, aim at the floor, tap Drop corner" else "${intent.getStringExtra("label")}: tap each floor corner"
      textSize = 16f
      setPadding(24, 24, 24, 24)
    }
    surface = GLSurfaceView(this).apply {
      setRenderer(this@ArMeasureActivity)
      setOnTouchListener { _, event ->
        if (event.action == MotionEvent.ACTION_UP) {
          tapX = event.x
          tapY = event.y
        }
        true
      }
    }
    val bar = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
    bar.addView(Button(this).apply { text = "Cancel"; setOnClickListener { finishWith(null) } })
    bar.addView(Button(this).apply { text = "Undo"; setOnClickListener { if (points.isNotEmpty()) points.removeAt(points.lastIndex); refresh() } })
    if (intent.getStringExtra("mode") == "walk") {
      bar.addView(Button(this).apply {
        text = "Drop corner"
        setOnClickListener {
          tapX = surface.width / 2f
          tapY = surface.height / 2f
        }
      })
    }
    bar.addView(Button(this).apply { text = "Close shape"; setOnClickListener { closeShape() } })
    root.addView(readout)
    root.addView(surface, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
    root.addView(bar)
    setContentView(root)
  }

  override fun onResume() {
    super.onResume()
    try {
      val next = Session(this)
      val config = Config(next)
      config.planeFindingMode = Config.PlaneFindingMode.HORIZONTAL
      depth = intent.getBooleanExtra("preferLidar", true) && next.isDepthModeSupported(Config.DepthMode.AUTOMATIC)
      if (depth) config.depthMode = Config.DepthMode.AUTOMATIC
      next.configure(config)
      session = next
      next.resume()
      surface.onResume()
    } catch (_: Exception) {
      finishWith(null)
    }
  }

  override fun onPause() {
    surface.onPause()
    session?.pause()
    super.onPause()
  }

  override fun onDrawFrame(gl: GL10?) {
    val current = session ?: return
    val frame = try { current.update() } catch (_: Exception) { return }
    if (tapX >= 0) {
      handleTap(frame, tapX, tapY)
      tapX = -1f
    }
  }

  override fun onSurfaceChanged(gl: GL10?, width: Int, height: Int) {
    session?.setDisplayGeometry(windowManager.defaultDisplay.rotation, width, height)
  }

  override fun onSurfaceCreated(gl: GL10?, config: EGLConfig?) {}

  private fun handleTap(frame: Frame, x: Float, y: Float) {
    if (frame.camera.trackingState != TrackingState.TRACKING) return
    val hit: HitResult = frame.hitTest(x, y).firstOrNull { hit ->
      val trackable = hit.trackable
      trackable is Plane && trackable.isPoseInPolygon(hit.hitPose) && trackable.type == Plane.Type.HORIZONTAL_UPWARD_FACING
    } ?: return
    val t = hit.hitPose.translation
    val point = floatArrayOf(t[0], t[1], t[2])
    if (points.size >= 3) {
      val first = points[0]
      val dx = first[0] - point[0]
      val dz = first[2] - point[2]
      if (dx * dx + dz * dz < 0.0144f) {
        closeShape()
        return
      }
    }
    points.add(point)
    runOnUiThread { refresh() }
  }

  private fun refresh() {
    readout.text = if (points.size < 3) "${points.size} corners" else String.format("%.0f sq ft", areaSqM() * 10.7639)
  }

  private fun areaSqM(): Double {
    if (points.size < 3) return 0.0
    var sum = 0.0
    for (i in points.indices) {
      val a = points[i]
      val b = points[(i + 1) % points.size]
      sum += a[0] * b[2] - b[0] * a[2]
    }
    return abs(sum / 2.0)
  }

  private fun closeShape() {
    if (points.size < 3) return
    val origin = points[0]
    val mapped = points.map { p -> mapOf("x" to (p[0] - origin[0]).toDouble(), "y" to (p[2] - origin[2]).toDouble()) }
    finishWith(
      mapOf(
        "points" to mapped,
        "areaSqM" to areaSqM(),
        "method" to if (depth) "arcore_depth" else "arcore_plane",
        "estErrorPct" to if (depth) 4 else 7,
        "device" to (android.os.Build.MODEL ?: "Android"),
      ),
    )
  }

  private fun finishWith(result: Map<String, Any>?) {
    pending?.resolve(result)
    pending = null
    finish()
  }

  override fun onBackPressed() {
    finishWith(null)
  }
}

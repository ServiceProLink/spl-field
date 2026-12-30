package io.serviceprolink.armeasure

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.opengl.GLES20
import android.opengl.GLSurfaceView
import android.os.Build
import android.os.Bundle
import android.view.MotionEvent
import android.view.Surface
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import com.google.ar.core.ArCoreApk
import com.google.ar.core.Config
import com.google.ar.core.Frame
import com.google.ar.core.HitResult
import com.google.ar.core.Plane
import com.google.ar.core.Session
import com.google.ar.core.TrackingState
import com.google.ar.core.exceptions.UnavailableApkTooOldException
import com.google.ar.core.exceptions.UnavailableArcoreNotInstalledException
import com.google.ar.core.exceptions.UnavailableDeviceNotCompatibleException
import com.google.ar.core.exceptions.UnavailableSdkTooOldException
import com.google.ar.core.exceptions.UnavailableUserDeclinedInstallationException
import expo.modules.kotlin.Promise
import javax.microedition.khronos.egl.EGLConfig
import javax.microedition.khronos.opengles.GL10
import kotlin.math.abs

/** Full-screen ARCore measure: tap floor corners, close the shape, return meters on the plane. */
class ArMeasureActivity : Activity(), GLSurfaceView.Renderer {
  companion object {
    var pending: Promise? = null
    private const val CAMERA_REQUEST = 71
  }

  private lateinit var surface: GLSurfaceView
  private var session: Session? = null
  private val points = mutableListOf<FloatArray>()
  private var tapX = -1f
  private var tapY = -1f
  private lateinit var readout: TextView
  private var depth = false
  private var userRequestedInstall = true
  private var viewportWidth = 0
  private var viewportHeight = 0
  private var surfaceResumed = false
  private val background = BackgroundRenderer()
  @Volatile private var textureBound = false
  @Volatile private var sessionResumed = false
  private var lastRotation = -1

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    readout = TextView(this).apply {
      text = if (intent.getStringExtra("mode") == "walk") "${intent.getStringExtra("label")}: walk to each corner, aim at the floor, tap Drop corner" else "${intent.getStringExtra("label")}: tap each floor corner"
      textSize = 16f
      setPadding(24, 24, 24, 24)
    }
    surface = GLSurfaceView(this).apply {
      setEGLContextClientVersion(2)
      setPreserveEGLContextOnPause(true)
      setRenderer(this@ArMeasureActivity)
      renderMode = GLSurfaceView.RENDERMODE_CONTINUOUSLY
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
    ensureSession()
  }

  override fun onPause() {
    // Pause the GL thread before the session so the next resume can bind the camera texture first.
    if (surfaceResumed) {
      surface.onPause()
      surfaceResumed = false
    }
    session?.pause()
    sessionResumed = false
    textureBound = false
    super.onPause()
  }

  override fun onDestroy() {
    session?.close()
    session = null
    if (pending != null && isFinishing) {
      pending?.resolve(null)
      pending = null
    }
    super.onDestroy()
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    updateDisplayGeometry()
  }

  override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    if (requestCode != CAMERA_REQUEST) return
    if (grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
      ensureSession()
    } else {
      Toast.makeText(this, "Camera permission is needed to measure with AR.", Toast.LENGTH_LONG).show()
      finishWith(null)
    }
  }

  override fun onDrawFrame(gl: GL10?) {
    GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT or GLES20.GL_DEPTH_BUFFER_BIT)
    val current = session ?: return
    // Bind the camera texture on the GL thread before the first update after a resume.
    if (!textureBound && background.textureId >= 0) {
      current.setCameraTextureName(background.textureId)
      textureBound = true
    }
    if (!sessionResumed) return
    syncDisplayGeometry()
    val frame = try { current.update() } catch (_: Exception) { return }
    background.draw(frame)
    if (tapX >= 0) {
      handleTap(frame, tapX, tapY)
      tapX = -1f
    }
  }

  override fun onSurfaceChanged(gl: GL10?, width: Int, height: Int) {
    GLES20.glViewport(0, 0, width, height)
    viewportWidth = width
    viewportHeight = height
    updateDisplayGeometry()
  }

  override fun onSurfaceCreated(gl: GL10?, config: EGLConfig?) {
    GLES20.glClearColor(0f, 0f, 0f, 1f)
    background.createOnGlThread()
    textureBound = false
    // Texture exists now. Resume only after the camera texture name is set.
    runOnUiThread { resumeSessionIfReady() }
  }

  private fun ensureSession() {
    if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
      requestPermissions(arrayOf(Manifest.permission.CAMERA), CAMERA_REQUEST)
      return
    }
    try {
      if (session == null) {
        when (ArCoreApk.getInstance().requestInstall(this, userRequestedInstall)) {
          ArCoreApk.InstallStatus.INSTALLED -> createSession()
          ArCoreApk.InstallStatus.INSTALL_REQUESTED -> {
            // ARCore pauses this activity and prompts to install or update Google Play Services for AR.
            userRequestedInstall = false
            return
          }
        }
      }
      if (!surfaceResumed) {
        surface.onResume()
        surfaceResumed = true
      }
      resumeSessionIfReady()
      updateDisplayGeometry()
    } catch (_: UnavailableUserDeclinedInstallationException) {
      Toast.makeText(this, "Google Play Services for AR is needed to measure with AR.", Toast.LENGTH_LONG).show()
      finishWith(null)
    } catch (_: UnavailableDeviceNotCompatibleException) {
      Toast.makeText(this, "This phone can't run AR measuring.", Toast.LENGTH_LONG).show()
      finishWith(null)
    } catch (_: UnavailableArcoreNotInstalledException) {
      Toast.makeText(this, "Install Google Play Services for AR to measure with AR.", Toast.LENGTH_LONG).show()
      finishWith(null)
    } catch (_: UnavailableApkTooOldException) {
      Toast.makeText(this, "Update Google Play Services for AR to measure with AR.", Toast.LENGTH_LONG).show()
      finishWith(null)
    } catch (_: UnavailableSdkTooOldException) {
      Toast.makeText(this, "Update SPL Field to measure with AR.", Toast.LENGTH_LONG).show()
      finishWith(null)
    } catch (_: Exception) {
      finishWith(null)
    }
  }

  private fun createSession() {
    val next = Session(this)
    val config = Config(next)
    config.planeFindingMode = Config.PlaneFindingMode.HORIZONTAL
    depth = intent.getBooleanExtra("preferLidar", true) && next.isDepthModeSupported(Config.DepthMode.AUTOMATIC)
    if (depth) config.depthMode = Config.DepthMode.AUTOMATIC
    next.configure(config)
    session = next
  }

  /** Resume only after the GL camera texture exists, and set that texture name first. */
  private fun resumeSessionIfReady() {
    val current = session ?: return
    if (background.textureId < 0 || sessionResumed) return
    surface.queueEvent {
      if (background.textureId >= 0) {
        current.setCameraTextureName(background.textureId)
        textureBound = true
      }
      runOnUiThread {
        if (session !== current || sessionResumed || !surfaceResumed) return@runOnUiThread
        try {
          current.resume()
          sessionResumed = true
          updateDisplayGeometry()
        } catch (_: Exception) {
          finishWith(null)
        }
      }
    }
  }

  /** Cover screen, inner screen, fold, and rotation all change the viewport ARCore must match. */
  private fun updateDisplayGeometry() {
    syncDisplayGeometry()
  }

  private fun syncDisplayGeometry() {
    val current = session ?: return
    val width = if (viewportWidth > 0) viewportWidth else surface.width
    val height = if (viewportHeight > 0) viewportHeight else surface.height
    if (width <= 0 || height <= 0) return
    val rotation = displayRotation()
    // Always send geometry. A Fold cover/inner swap can keep the same pixel size and still change the camera crop.
    current.setDisplayGeometry(rotation, width, height)
    lastRotation = rotation
  }

  private fun displayRotation(): Int {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      display?.rotation ?: Surface.ROTATION_0
    } else {
      @Suppress("DEPRECATION")
      windowManager.defaultDisplay.rotation
    }
  }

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

  @Deprecated("Deprecated in Java")
  override fun onBackPressed() {
    finishWith(null)
  }
}

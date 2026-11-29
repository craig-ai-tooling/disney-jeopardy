package io.craigcloud.disneyjeopardy.tv

import android.content.Context
import android.graphics.SurfaceTexture
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.GLES11Ext
import android.opengl.GLES20
import android.os.Handler
import android.os.HandlerThread
import android.view.Surface
import android.view.TextureView
import androidx.annotation.OptIn
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import java.nio.ByteBuffer
import java.nio.ByteOrder

class ChetClip(val say: Say, val moment: Moment, val src: String, val seq: Int)

/**
 * Chet moments: a full-body clip of Chet bounces in from the side over whatever is on screen, delivers his line (the
 * clip's own soundtrack) and leaves. Clips are stacked-alpha H.264 (see server/moments.mjs); [AlphaVideoView] keys them.
 */
@Composable
fun ChetOverlay(ctl: Controller) {
    var shown by remember { mutableStateOf<ChetClip?>(null) }
    val slide = remember { Animatable(1f) }
    val live = ctl.chet
    LaunchedEffect(live) {
        if (live != null) { if (shown !== live) { slide.snapTo(1f); shown = live } }
        else if (shown != null) { try { slide.animateTo(1f, tween(450)) } finally { shown = null } }
    }
    val c = shown ?: return
    var started by remember(c) { mutableStateOf(false) }
    LaunchedEffect(c, started) { if (started && ctl.chet === c) slide.animateTo(0f, spring(dampingRatio = .55f, stiffness = Spring.StiffnessLow)) }
    val right = c.moment.side != "left"
    val ratio = if (c.moment.w > 0 && c.moment.h > 0) c.moment.w.toFloat() / c.moment.h else .64f
    Box(Modifier.fillMaxSize()) {
        Box(Modifier.align(if (right) Alignment.BottomEnd else Alignment.BottomStart).padding(horizontal = 2.vw)
            .fillMaxHeight(.82f).aspectRatio(ratio)
            .graphicsLayer {
                val dir = if (right) 1f else -1f
                transformOrigin = TransformOrigin(.5f, 1f)
                translationX = slide.value * size.width * 1.3f * dir
                rotationZ = slide.value * 8f * dir
            }) {
            key(c.seq) { ChetVideo(ctl, c) { started = true } }
        }
    }
}

@OptIn(UnstableApi::class)
@Composable
private fun ChetVideo(ctl: Controller, c: ChetClip, onStart: () -> Unit) {
    val ctx = LocalContext.current
    val player = remember { MediaCache.player(ctx) }
    DisposableEffect(Unit) {
        var started = false
        var gone = false
        val l = object : Player.Listener {
            override fun onIsPlayingChanged(isPlaying: Boolean) { if (isPlaying && !started) { started = true; onStart() } }
            override fun onPlaybackStateChanged(state: Int) { if (state == Player.STATE_ENDED) ctl.chetEnded(c, true) }
            override fun onPlayerError(error: PlaybackException) { ctl.chetEnded(c, false) }
        }
        player.addListener(l)
        MediaCache.item(c.src) { if (!gone) { player.setMediaItem(it); player.prepare(); player.play() } }
        onDispose { gone = true; player.removeListener(l); player.release() }
    }
    AndroidView({ AlphaVideoView(it, player) }, Modifier.fillMaxSize())
}

/** Plays a stacked-alpha clip (colour on the top half, alpha matte on the bottom half) onto a transparent TextureView. */
@OptIn(UnstableApi::class)
class AlphaVideoView(ctx: Context, private val player: ExoPlayer) : TextureView(ctx), TextureView.SurfaceTextureListener {
    private var gl: AlphaGl? = null

    init { isOpaque = false; surfaceTextureListener = this }

    override fun onSurfaceTextureAvailable(st: SurfaceTexture, w: Int, h: Int) {
        gl = AlphaGl(st, w, h) { s -> post { if (gl != null) player.setVideoSurface(s) } }
    }
    override fun onSurfaceTextureSizeChanged(st: SurfaceTexture, w: Int, h: Int) { gl?.resize(w, h) }
    override fun onSurfaceTextureDestroyed(st: SurfaceTexture): Boolean { player.clearVideoSurface(); gl?.release(); gl = null; return false }
    override fun onSurfaceTextureUpdated(st: SurfaceTexture) {}
}

/** One EGL context on its own thread: video frames arrive on an OES texture and are drawn premultiplied onto [out]. */
private class AlphaGl(private val out: SurfaceTexture, @Volatile private var w: Int, @Volatile private var h: Int, onSurface: (Surface) -> Unit) {
    private val thread = HandlerThread("chet-gl").apply { start() }
    private val handler = Handler(thread.looper)
    private var display = EGL14.EGL_NO_DISPLAY
    private var context = EGL14.EGL_NO_CONTEXT
    private var surface = EGL14.EGL_NO_SURFACE
    private var video: SurfaceTexture? = null
    private var videoSurface: Surface? = null
    private var program = 0
    private val matrix = FloatArray(16)
    private val quad = ByteBuffer.allocateDirect(32).order(ByteOrder.nativeOrder()).asFloatBuffer()
        .apply { put(floatArrayOf(-1f, -1f, 1f, -1f, -1f, 1f, 1f, 1f)); position(0) }

    init { handler.post { setup(onSurface) } }

    private fun setup(onSurface: (Surface) -> Unit) {
        display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
        val v = IntArray(2)
        EGL14.eglInitialize(display, v, 0, v, 1)
        val attrs = intArrayOf(EGL14.EGL_RED_SIZE, 8, EGL14.EGL_GREEN_SIZE, 8, EGL14.EGL_BLUE_SIZE, 8, EGL14.EGL_ALPHA_SIZE, 8,
            EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT, EGL14.EGL_SURFACE_TYPE, EGL14.EGL_WINDOW_BIT, EGL14.EGL_NONE)
        val configs = arrayOfNulls<EGLConfig>(1)
        EGL14.eglChooseConfig(display, attrs, 0, configs, 0, 1, IntArray(1), 0)
        val cfg = configs[0] ?: return
        context = EGL14.eglCreateContext(display, cfg, EGL14.EGL_NO_CONTEXT, intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE), 0)
        surface = EGL14.eglCreateWindowSurface(display, cfg, out, intArrayOf(EGL14.EGL_NONE), 0)
        EGL14.eglMakeCurrent(display, surface, surface, context)
        program = link(VERTEX, FRAGMENT)
        val tex = IntArray(1)
        GLES20.glGenTextures(1, tex, 0)
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, tex[0])
        for ((k, value) in listOf(GLES20.GL_TEXTURE_MIN_FILTER to GLES20.GL_LINEAR, GLES20.GL_TEXTURE_MAG_FILTER to GLES20.GL_LINEAR,
            GLES20.GL_TEXTURE_WRAP_S to GLES20.GL_CLAMP_TO_EDGE, GLES20.GL_TEXTURE_WRAP_T to GLES20.GL_CLAMP_TO_EDGE))
            GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, k, value)
        val st = SurfaceTexture(tex[0])
        video = st
        st.setOnFrameAvailableListener({ draw() }, handler)
        GLES20.glClearColor(0f, 0f, 0f, 0f)
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)
        EGL14.eglSwapBuffers(display, surface)
        onSurface(Surface(st).also { videoSurface = it })
    }

    private fun draw() {
        val st = video ?: return
        st.updateTexImage()
        st.getTransformMatrix(matrix)
        GLES20.glViewport(0, 0, w, h)
        GLES20.glClearColor(0f, 0f, 0f, 0f)
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)
        GLES20.glUseProgram(program)
        GLES20.glUniformMatrix4fv(GLES20.glGetUniformLocation(program, "m"), 1, false, matrix, 0)
        val loc = GLES20.glGetAttribLocation(program, "p")
        GLES20.glEnableVertexAttribArray(loc)
        GLES20.glVertexAttribPointer(loc, 2, GLES20.GL_FLOAT, false, 0, quad)
        GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
        EGL14.eglSwapBuffers(display, surface)
    }

    fun resize(w: Int, h: Int) { this.w = w; this.h = h }

    fun release() {
        handler.post {
            video?.setOnFrameAvailableListener(null)
            videoSurface?.release(); video?.release(); video = null
            if (display != EGL14.EGL_NO_DISPLAY) {
                EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT)
                EGL14.eglDestroySurface(display, surface)
                EGL14.eglDestroyContext(display, context)
                EGL14.eglReleaseThread()
            }
            out.release()
            thread.quitSafely()
        }
    }

    private fun link(vs: String, fs: String): Int {
        fun sh(type: Int, src: String) = GLES20.glCreateShader(type).also { GLES20.glShaderSource(it, src); GLES20.glCompileShader(it) }
        return GLES20.glCreateProgram().also {
            GLES20.glAttachShader(it, sh(GLES20.GL_VERTEX_SHADER, vs))
            GLES20.glAttachShader(it, sh(GLES20.GL_FRAGMENT_SHADER, fs))
            GLES20.glLinkProgram(it)
        }
    }

    companion object {
        // uv has a bottom-left origin like the SurfaceTexture matrix, so the colour (top) half is y 0.5..1.
        const val VERTEX = "attribute vec2 p; varying vec2 uv; void main() { uv = (p + 1.0) * 0.5; gl_Position = vec4(p, 0.0, 1.0); }"
        const val FRAGMENT = "#extension GL_OES_EGL_image_external : require\n" +
            "precision mediump float; uniform samplerExternalOES t; uniform mat4 m; varying vec2 uv;\n" +
            "void main() { float a = texture2D(t, (m * vec4(uv.x, uv.y * 0.5, 0.0, 1.0)).xy).r;\n" +
            "  gl_FragColor = vec4(texture2D(t, (m * vec4(uv.x, 0.5 + uv.y * 0.5, 0.0, 1.0)).xy).rgb * a, a); }"
    }
}

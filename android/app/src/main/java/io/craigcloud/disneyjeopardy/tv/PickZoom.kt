package io.craigcloud.disneyjeopardy.tv

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.util.lerp
import androidx.compose.ui.graphics.lerp as mix

/**
 * The Jeopardy pick: the chosen monitor lights up, a banner names who picked what ("MAXIE picks HERO TRAINING DAY for
 * $600"), then the monitor grows from its board position to fill the screen and fades into the clue (or the Daily
 * Double reveal). Mirrors `pickZoom()` in public/tv.js; timings match Controller.PICK_HOLD_MS.
 */
@Composable
fun PickZoom(ctl: Controller) {
    val fx = ctl.pickFx ?: return
    val t = remember(fx.seq) { Animatable(0f) }
    LaunchedEffect(fx.seq) { t.animateTo(1700f, tween(1700, easing = LinearEasing)) }
    val ms = t.value
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val d = LocalDensity.current
        val full = with(d) { Rect(0f, 0f, maxWidth.toPx(), maxHeight.toPx()) }
        val from = ctl.cells[fx.clueId] ?: Rect(full.center.x - full.width / 14, full.center.y - full.height / 14, full.center.x + full.width / 14, full.center.y + full.height / 14)
        val g = ((ms - 650f) / 550f).coerceIn(0f, 1f).let { it * it * (3 - 2 * it) }
        val r = Rect(lerp(from.left, full.left, g), lerp(from.top, full.top, g), lerp(from.right, full.right, g), lerp(from.bottom, full.bottom, g))
        val fade = 1f - ((ms - 1250f) / 400f).coerceIn(0f, 1f)
        // Lit: the monitor flares bright blue, settles into a glow, then dims back as it grows.
        val lit = (ms / 120f).coerceIn(0f, 1f) * (1f - g)
        val flare = if (ms < 400f) .35f * (1f - ms / 400f) else 0f
        Box(Modifier.offset { IntOffset(r.left.toInt(), r.top.toInt()) }.size(with(d) { r.width.toDp() }, with(d) { r.height.toDp() })
            .graphicsLayer { alpha = fade }.clip(RoundedCornerShape(.4f.vw * (1 - g)))
            .background(Brush.radialGradient(listOf(mix(Color(0xFF4C7BFF), Color(0xFFB4CBFF), lit), mix(Color(0xFF071A7C), Color(0xFF2F5CFF), lit))))
            .border(.3f.vw, mix(Gold, Color.White, lit * .6f), RoundedCornerShape(.4f.vw * (1 - g))).glass(), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                if (g > .3f) Txt(fx.category.uppercase(), 1.45f + 2.4f * g, Modifier.graphicsLayer { alpha = ((g - .3f) / .5f).coerceIn(0f, 1f) },
                    family = Luckiest, weight = FontWeight.Normal, maxLines = 2)
                GoldText("$${fx.value}", 4.2f + 4f * g, maxLines = 1)
            }
            Box(Modifier.fillMaxSize().background(Color.White.copy(alpha = flare)))
        }
        val bannerA = (ms / 150f).coerceIn(0f, 1f) * (1f - ((ms - 1000f) / 250f).coerceIn(0f, 1f))
        if (bannerA > 0f) Box(Modifier.align(Alignment.BottomCenter).padding(bottom = 6.vw).graphicsLayer { alpha = bannerA }
            .clip(RoundedCornerShape(1.vw)).background(Color(0xE6061260)).border(.25f.vw, Gold, RoundedCornerShape(1.vw))
            .padding(horizontal = 2.vw, vertical = .8f.vw)) {
            val who = fx.picker?.name?.uppercase()
            Txt(buildString { if (who != null) append("$who picks "); append(fx.category.uppercase()); append(" for $${fx.value}") }, 2.4f,
                family = Luckiest, weight = FontWeight.Normal, maxLines = 2)
        }
    }
}

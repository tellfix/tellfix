package app.tellfix.sample.compose

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.RectF
import android.view.View
import android.view.ViewGroup
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.ReusableContent
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import androidx.test.espresso.Espresso.onView
import androidx.test.espresso.action.ViewActions.*
import androidx.test.espresso.matcher.ViewMatchers.*
import app.tellfix.*
import app.tellfix.compose.tellfixMasked
import app.tellfix.sample.awaitText
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test

class ComposeTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    @Test fun wrapperScreenshotIsMaskedAndMarked() {
        val account = compose.onNodeWithText("Private account").fetchSemanticsNode().boundsInWindow.center
        var report: Report? = null
        compose.runOnIdle {
            Tellfix.setScreenshotProvider {
                Bitmap.createBitmap(200, 400, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.CYAN) }
            }
            Tellfix.beforeSend { draft ->
                report = draft
                null
            }
            Tellfix.open(Kind.BUG)
        }
        awaitText("Continue")
        onView(withContentDescription("Screenshot, 0 marks. Draw to add a mark, or continue without marking."))
            .perform(swipeLeft())
        onView(withText("Continue")).perform(click())
        onView(withText("Send report")).perform(click())
        awaitText("Report cancelled.")
        val draft = checkNotNull(report)
        val png = checkNotNull(draft.screenshot)
        val image = BitmapFactory.decodeByteArray(png, 0, png.size)
        val scale = draft.metadata.devicePixelRatio / compose.activity.resources.displayMetrics.density
        assertEquals(Color.BLACK, image.getPixel((account.x * scale).toInt(), (account.y * scale).toInt()))
        assertEquals(Color.CYAN, image.getPixel(10, 10))
        assertTrue(checkNotNull(draft.region).width > 1)
        onView(withText("Done")).perform(click())
        compose.runOnIdle { Tellfix.setScreenshotProvider(null) }
    }

    @Test fun removedComposableClearsMask() {
        var showMasked by mutableStateOf(true)
        compose.runOnUiThread {
            compose.activity.setContent {
                MaterialTheme {
                    Column(Modifier.safeDrawingPadding().padding(24.dp)) {
                        if (showMasked) {
                            Text("Temporary secret", Modifier.tellfixMasked())
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
        val secret = compose.onNodeWithText("Temporary secret").fetchSemanticsNode().boundsInWindow.center
        assertTrue(secret.x > 0f && secret.y > 0f)
        showMasked = false
        compose.waitForIdle()
        compose.onNodeWithText("Temporary secret").assertDoesNotExist()
        var report: Report? = null
        try {
            compose.runOnIdle {
                Tellfix.setScreenshotProvider {
                    Bitmap.createBitmap(200, 400, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.CYAN) }
                }
                Tellfix.beforeSend { draft ->
                    report = draft
                    null
                }
                Tellfix.open(Kind.BUG)
            }
            awaitText("Continue")
            onView(withText("Continue")).perform(click())
            onView(withText("Send report")).perform(click())
            awaitText("Report cancelled.")
            val draft = checkNotNull(report)
            val png = checkNotNull(draft.screenshot)
            val image = BitmapFactory.decodeByteArray(png, 0, png.size)
            val scale = draft.metadata.devicePixelRatio / compose.activity.resources.displayMetrics.density
            assertEquals(Color.CYAN, image.getPixel((secret.x * scale).toInt(), (secret.y * scale).toInt()))
            onView(withText("Done")).perform(click())
        } finally {
            compose.runOnIdle { Tellfix.setScreenshotProvider(null) }
        }
    }

    /** What a screenshot taken now would black out. */
    private fun masks(): List<RectF> {
        fun View.all(): List<RectF> =
            (getTag(app.tellfix.R.id.tellfix_masks) as? Map<*, *>)?.values.orEmpty().map { RectF(it as RectF) } +
                if (this is ViewGroup) (0 until childCount).flatMap { getChildAt(it).all() } else emptyList()
        return compose.runOnIdle { compose.activity.window.decorView.all() }.filter { !it.isEmpty }
    }

    /**
     * Every secret on screen is masked where it is now, and no mask outlives its composable. A list also
     * keeps rows composed off screen: one it prefetched has no mask until it is placed, and one that just
     * left may keep its last.
     */
    private fun assertMasksCoverSecrets() {
        compose.waitForIdle()
        val composed = compose.onAllNodesWithTag("secret").fetchSemanticsNodes()
        val secrets = composed.filter { it.layoutInfo.isPlaced }.map { it.boundsInWindow }
            .map { RectF(it.left, it.top, it.right, it.bottom) }.filter { !it.isEmpty }
        val masks = masks()
        assertTrue(secrets.isNotEmpty())
        assertTrue("$secrets are not all in $masks", masks.containsAll(secrets))
        assertTrue("$masks for ${composed.size} secrets", masks.size <= composed.size)
    }

    @Test fun masksFollowMovedResizedAndScrolledComposables() {
        var gap by mutableStateOf(0.dp)
        var height by mutableStateOf(60.dp)
        val list = LazyListState()
        compose.runOnUiThread {
            compose.activity.setContent {
                Column(Modifier.safeDrawingPadding()) {
                    Spacer(Modifier.height(gap))
                    LazyColumn(Modifier.height(200.dp), list) {
                        items(50, key = { it }) {
                            Box(Modifier.size(100.dp, height).testTag("secret").tellfixMasked())
                        }
                    }
                }
            }
        }
        assertMasksCoverSecrets()
        compose.runOnIdle { gap = 40.dp }
        assertMasksCoverSecrets()
        compose.runOnIdle { height = 80.dp }
        assertMasksCoverSecrets()
        // Small steps, so a row the list prefetched into a recycled node comes on screen.
        repeat(6) {
            compose.runOnIdle { list.dispatchRawDelta(37f) }
            assertMasksCoverSecrets()
        }
        // Far enough that rows leave the screen and their nodes come back for other rows.
        for (row in listOf(20, 23, 40, 0)) {
            compose.runOnIdle { list.requestScrollToItem(row) }
            assertMasksCoverSecrets()
        }
    }

    @Test fun masksSurviveReuseInPlaceAndAChangedHostView() {
        var key by mutableStateOf(0)
        var host by mutableStateOf<View?>(null)
        compose.runOnUiThread {
            compose.activity.setContent {
                val view = LocalView.current
                CompositionLocalProvider(LocalView provides (host ?: view)) {
                    Box(Modifier.safeDrawingPadding()) {
                        ReusableContent(key) { Box(Modifier.size(100.dp).testTag("secret").tellfixMasked()) }
                    }
                }
            }
        }
        assertMasksCoverSecrets()
        // Same size and place, so no layout pass puts the mask back.
        compose.runOnIdle { key = 1 }
        assertMasksCoverSecrets()
        compose.runOnIdle { host = compose.activity.findViewById(android.R.id.content) }
        assertMasksCoverSecrets()
        compose.runOnIdle { host = null }
        assertMasksCoverSecrets()
    }

    @Test fun ideaAndOptionalMic() {
        var report: Report? = null
        compose.runOnIdle {
            Tellfix.beforeSend { draft ->
                report = draft
                null
            }
        }
        compose.onNodeWithText("Send feedback").performClick()
        awaitText("Suggest a feature")
        onView(withText("Suggest a feature")).perform(click())
        awaitText("Record voice note (up to 2 min)")
        onView(withText("Blocking me")).perform(click())
        onView(withHint("What would you like to see?")).perform(replaceText("Faster checkout"), closeSoftKeyboard())
        onView(withText("Send idea")).perform(click())
        awaitText("Report cancelled.")
        assertEquals(Importance.CRITICAL, report?.importance)
        assertEquals("Faster checkout", report?.text)
        assertNull(report?.screenshot)
        onView(withText("Done")).perform(click())
    }
}

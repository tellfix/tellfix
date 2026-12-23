package app.tellfix.sample.compose

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createAndroidComposeRule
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

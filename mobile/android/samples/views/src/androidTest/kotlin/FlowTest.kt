package app.tellfix.sample.views

import android.app.Dialog
import android.graphics.BitmapFactory
import android.graphics.Color
import android.view.View
import android.view.WindowManager
import android.widget.TextView
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso.onView
import androidx.test.espresso.action.ViewActions.*
import androidx.test.espresso.assertion.ViewAssertions.doesNotExist
import androidx.test.espresso.matcher.ViewMatchers.*
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.tellfix.*
import app.tellfix.sample.awaitText
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class FlowTest {
    @Test fun floatingButtonScreenshotAndMasks() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            var report: Report? = null
            scenario.onActivity {
                Tellfix.beforeSend { draft ->
                    report = draft
                    null
                }
            }
            onView(withContentDescription("Report feedback")).perform(click())
            awaitText("Screenshot")
            onView(withText("Screenshot")).perform(click())
            onView(withText("Continue")).perform(click())
            onView(withText("Record voice note (up to 2 min)")).check(doesNotExist())
            onView(withText("Send report")).perform(click())
            awaitText("Report cancelled.")
            val draft = checkNotNull(report)
            val png = checkNotNull(draft.screenshot)
            val bitmap = BitmapFactory.decodeByteArray(png, 0, png.size)
            scenario.onActivity { activity ->
                fun center(view: View): Int {
                    val point = IntArray(2).also(view::getLocationInWindow)
                    val scale = bitmap.width.toFloat() / activity.window.decorView.width
                    return bitmap.getPixel(((point[0] + view.width / 2) * scale).toInt(),
                        ((point[1] + view.height / 2) * scale).toInt())
                }
                assertEquals(Color.BLACK, center(activity.account))
                assertEquals(Color.MAGENTA, center(activity.surface))
            }
            assertEquals("u_demo", draft.metadata.identity?.id)
            assertEquals("Pro", draft.fields.single().value)
            assertTrue(draft.metadata.consoleErrors.single().contains("Payment failed"))
            onView(withText("Done")).perform(click())
        }
    }

    @Test fun protectedDialogDisablesSuppliedCapture() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            lateinit var overlay: Dialog
            scenario.onActivity { activity ->
                overlay = Dialog(activity).apply {
                    setContentView(TextView(context).apply { text = "Private dialog" })
                    window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
                    show()
                }
            }
            awaitText("Private dialog")
            scenario.onActivity {
                Tellfix.open(Kind.BUG, android.graphics.Bitmap.createBitmap(20, 20, android.graphics.Bitmap.Config.ARGB_8888))
            }
            awaitText("This screen can’t be captured. Open a screen that allows screenshots to report a bug.")
            onView(withText("Close")).perform(click())
            scenario.onActivity { overlay.dismiss() }
        }
    }

    @Test fun protectedScreen() {
        ActivityScenario.launch(MainActivity::class.java).use {
            onView(withText("Try a protected screen")).perform(click())
            awaitText("This screen can’t be captured. Open a screen that allows screenshots to report a bug.")
            onView(withText("Screenshot")).check(doesNotExist())
            onView(withText("Close")).perform(click())
        }
    }
}

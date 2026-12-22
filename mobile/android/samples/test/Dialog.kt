package app.tellfix.sample

import android.os.SystemClock
import androidx.test.espresso.Espresso.onView
import androidx.test.espresso.NoMatchingViewException
import androidx.test.espresso.assertion.ViewAssertions.matches
import androidx.test.espresso.matcher.RootMatchers.isDialog
import androidx.test.espresso.matcher.ViewMatchers.*

/** PixelCopy and compression complete outside Espresso's main looper. */
fun awaitText(label: String) {
    val until = SystemClock.uptimeMillis() + 8000
    while (true) {
        try {
            onView(withText(label)).inRoot(isDialog()).check(matches(isDisplayed()))
            return
        } catch (missing: NoMatchingViewException) {
            if (SystemClock.uptimeMillis() >= until) throw missing
            SystemClock.sleep(80)
        }
    }
}

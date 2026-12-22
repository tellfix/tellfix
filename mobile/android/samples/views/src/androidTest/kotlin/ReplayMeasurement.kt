package app.tellfix.sample.views

import android.os.Debug
import android.os.Process
import android.os.SystemClock
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso.onView
import androidx.test.espresso.action.ViewActions.click
import androidx.test.espresso.matcher.ViewMatchers.withContentDescription
import androidx.test.espresso.matcher.ViewMatchers.withText
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import app.tellfix.sample.awaitText
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ReplayMeasurement {
    // Keep a one-minute profiling run out of the ordinary UI suite.
    @Test fun compare() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("measureReplay") == "true")
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            fun measure(label: String) {
                val t0 = SystemClock.elapsedRealtime()
                val cpu = Process.getElapsedCpuTime()
                val base = Debug.getPss()
                var peak = base
                repeat(60) { n ->
                    scenario.onActivity { it.account.translationX = (n % 6 * 12).toFloat() }
                    SystemClock.sleep(500)
                    peak = maxOf(peak, Debug.getPss())
                }
                android.util.Log.i("ReplayTrial",
                    "$label time=${SystemClock.elapsedRealtime() - t0} cpu=${Process.getElapsedCpuTime() - cpu} base=$base peak=$peak")
            }
            SystemClock.sleep(1500)
            measure("off")
            onView(withContentDescription("Report feedback")).perform(click())
            awaitText("Start masked replay")
            onView(withText("Start masked replay")).perform(click())
            measure("on")
            val t0 = SystemClock.elapsedRealtime()
            onView(withContentDescription("Stop replay")).perform(click())
            awaitText("Masked replay attached. Close to discard.")
            android.util.Log.i("ReplayTrial", "stopToComposer=${SystemClock.elapsedRealtime() - t0}")
            onView(withText("Close")).perform(click())
        }
    }
}

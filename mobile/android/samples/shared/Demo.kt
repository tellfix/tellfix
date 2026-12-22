package app.tellfix.sample

import android.app.Application
import app.tellfix.*

class Demo : Application() {
    override fun onCreate() {
        super.onCreate()
        // Change BUTTON to SHAKE or MANUAL to try the other triggers.
        Tellfix.start(this, "pk_demo", TellfixOptions(trigger = Trigger.BUTTON, trail = true,
            replay = Replay.Rolling(), endpoint = "http://127.0.0.1:1/ingest"))
        Tellfix.setScreen("Checkout")
        Tellfix.identify(Identity(id = "u_demo"))
        Tellfix.setFields(listOf(ReportField("Plan", "Pro", highlight = true)))
        Tellfix.log("Payment failed")
        // Exercise the full composer without sending or storing demo reports.
        Tellfix.beforeSend { null }
    }
}

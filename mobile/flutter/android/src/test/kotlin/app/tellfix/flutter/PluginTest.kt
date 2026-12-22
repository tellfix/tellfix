package app.tellfix.flutter

import app.tellfix.*
import org.junit.Assert.*
import org.junit.Test

class PluginTest {
    @Test fun forwardsOptionsAndSdk() {
        val endpoint = "http://127.0.0.1:18787/ingest"
        assertEquals(
            TellfixOptions(Trigger.BUTTON, true, false, endpoint, Sdk("tellfix-flutter", "0.1.0")),
            options(endpoint, TellfixTrigger.BUTTON, true, false),
        )
        assertEquals(TellfixOptions().endpoint, options(null, TellfixTrigger.SHAKE, false, true).endpoint)
    }

    @Test fun preservesOptionalFieldValues() {
        assertEquals(ReportField("Plan", "Pro"), Field("Plan", "Pro").native())
        assertEquals(ReportField("Link", "demo", FieldType.URL, true),
            Field("Link", "demo", TellfixFieldType.URL, true).native())
    }
}

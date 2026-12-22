package app.tellfix.expo

import app.tellfix.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class EditsTest {
    @Test fun appliesOnlyEditablePropertiesAndLeavesTheDraftAlone() {
        val info = Metadata("demo://checkout", "Checkout", Viewport(100f, 200f), 2f,
            "React Native/0.81.5", "en", "UTC", App("app.demo", null, "1", "1"),
            Device("test", "test", "16", "portrait", "wifi"), Sdk("tellfix-react-native"),
            identity = Identity(id = "42"), consoleErrors = listOf("private"))
        val draft = Report(Kind.BUG, "private", info, screenshot = byteArrayOf(1), audio = byteArrayOf(2),
            events = byteArrayOf(3), crash = byteArrayOf(4), video = byteArrayOf(5))
        val result = draft.edited(JSONObject("""
            {"text":"clean","title":"Cart","url":"","identity":null,"consoleErrors":[],
             "fields":[{"label":"Plan","value":"Pro","highlight":true}],"keepAudio":false,"keepEvents":false,"keepCrash":false,"keepVideo":false}
        """))
        assertEquals("clean", result.text)
        assertEquals("Cart", result.metadata.title)
        assertNull(result.events)
        assertNull(result.crash)
        assertNull(result.video)
        assertNull(result.audio)
        assertSame(draft.screenshot, result.screenshot)
        assertNull(result.metadata.identity)
        assertTrue(result.metadata.consoleErrors.isEmpty())
        assertEquals("", result.metadata.url)
        assertEquals(true, result.fields.single().highlight)
        assertEquals("tellfix-react-native", result.metadata.sdk.name)
        assertNotNull(draft.audio)
        assertEquals("42", draft.metadata.identity?.id)
    }
}

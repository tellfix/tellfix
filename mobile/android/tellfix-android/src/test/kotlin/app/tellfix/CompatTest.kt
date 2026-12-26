package app.tellfix

import android.Manifest.permission.RECORD_AUDIO
import android.app.Activity
import android.app.Application
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Looper
import android.view.WindowManager
import android.widget.FrameLayout
import com.sun.net.httpserver.HttpServer
import java.io.File
import java.net.InetSocketAddress
import java.time.Duration
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
class CompatTest {
    @get:Rule val temp = TemporaryFolder()
    private val app: Application get() = RuntimeEnvironment.getApplication()

    class Host : Activity() {
        override fun onCreate(state: Bundle?) {
            setTheme(android.R.style.Theme_Material_Light_NoActionBar)
            super.onCreate(state)
            setContentView(FrameLayout(this))
        }
    }

    @After fun stop() {
        Tellfix.client?.stop()
    }

    @Test
    @Config(sdk = [27, 29, 34])
    fun packageInfoCompatMetadataAndMicrophoneAcrossApis() {
        val packageInfo = app.packageManager.packageInfoCompat(app.packageName, 0)
        packageInfo.versionName = "2.5.0"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            packageInfo.longVersionCode = 42L
        } else {
            @Suppress("DEPRECATION")
            packageInfo.versionCode = 42
        }
        packageInfo.requestedPermissions = arrayOf(RECORD_AUDIO)
        shadowOf(app.packageManager).installPackage(packageInfo)

        val activity = Robolectric.buildActivity(Host::class.java).setup().get()
        val info = activity.metadata("Home", "sample://home", Sdk())
        assertEquals(app.packageName, info.app.id)
        assertEquals("2.5.0", info.app.version)
        assertEquals("42", info.app.build)
        assertTrue(info.userAgent.contains("API ${Build.VERSION.SDK_INT}"))
        assertTrue(activity.declaresMicrophone())

        val permissionsInfo = app.packageManager.packageInfoCompat(app.packageName, PackageManager.GET_PERMISSIONS)
        assertTrue(permissionsInfo.requestedPermissions?.contains(RECORD_AUDIO) == true)

        packageInfo.requestedPermissions = emptyArray()
        shadowOf(app.packageManager).installPackage(packageInfo)
        assertFalse(activity.declaresMicrophone())
    }

    @Test
    @Config(sdk = [29, 34])
    fun flowSoftInputModeGuardedByApiLevel() {
        Tellfix.start(app, "pk", TellfixOptions(trigger = Trigger.MANUAL))
        val activity = Robolectric.buildActivity(Host::class.java).setup().get()
        val client = checkNotNull(Tellfix.client)
        val draft = Draft(activity.metadata(null, null, Sdk()), emptyList(), null, Kind.FEATURE)
        val flow = Flow(activity, client, draft)
        try {
            flow.open()
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(50))
            val adjust = checkNotNull(flow.window).attributes.softInputMode and WindowManager.LayoutParams.SOFT_INPUT_MASK_ADJUST
            @Suppress("DEPRECATION")
            val adjustResize = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
                assertEquals(adjustResize, adjust)
            } else {
                assertNotEquals(adjustResize, adjust)
            }
        } finally {
            flow.dismiss()
        }
    }

    @Test
    @Config(sdk = [34])
    fun sendUploadsViaUriToUrl() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        var receivedIdempotencyKey: String? = null
        server.createContext("/ingest") { exchange ->
            receivedIdempotencyKey = exchange.requestHeaders.getFirst("Idempotency-Key")
            exchange.requestBody.readBytes()
            val body = """{"id":"rep_123"}""".toByteArray()
            exchange.sendResponseHeaders(201, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        server.start()
        try {
            val file = File(temp.root, "upload-id.upload").apply { writeText("payload") }
            val reportId = send("http://127.0.0.1:${server.address.port}/ingest", file)
            assertEquals("rep_123", reportId)
            assertEquals("upload-id", receivedIdempotencyKey)
        } finally {
            server.stop(0)
        }
    }

    @Test
    @Config(sdk = [27, 34])
    fun journalSavesPackageVersionAcrossApis() {
        val packageInfo = app.packageManager.packageInfoCompat(app.packageName, 0)
        packageInfo.versionName = "3.1.4"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            packageInfo.longVersionCode = 99L
        } else {
            @Suppress("DEPRECATION")
            packageInfo.versionCode = 99
        }
        shadowOf(app.packageManager).installPackage(packageInfo)

        val trail = Trail()
        val journal = Journal(app, "pk_journal", "https://example.test/ingest")
        try {
            journal.flush(trail)
            val deadline = System.currentTimeMillis() + 5000
            var saved: File? = null
            while (saved == null && System.currentTimeMillis() < deadline) {
                saved = app.noBackupFilesDir.listFiles { f -> f.name.startsWith("tellfix-") && f.name.endsWith(".json") }?.firstOrNull()
                if (saved == null) Thread.sleep(20)
            }
            val text = checkNotNull(saved).readText()
            assertNotNull(text)
            assertTrue(text.contains(""""version":"3.1.4""""))
            assertTrue(text.contains(""""build":"99""""))
        } finally {
            journal.clear()
        }
    }
}

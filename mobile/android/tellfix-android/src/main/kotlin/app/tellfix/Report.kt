package app.tellfix

import android.app.Activity
import android.content.res.Configuration
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.util.TimeZone

enum class Kind { BUG, FEATURE }
enum class Importance { NICE, IMPORTANT, CRITICAL }
enum class LogLevel { DEBUG, INFO, WARNING, ERROR }
enum class Trigger { SHAKE, BUTTON, MANUAL }
enum class FieldType { TEXT, EMAIL, PHONE, URL, ID }

data class Sdk(val name: String = "tellfix-android", val version: String = "0.1.0")
data class TellfixOptions(
    val trigger: Trigger = Trigger.SHAKE,
    val optIn: Boolean = false,
    val voiceNotes: Boolean = true,
    val endpoint: String = "https://app.tellfix.app/ingest",
    val sdk: Sdk = Sdk(),
    val trail: Boolean = false,
    val crashContext: Boolean = false,
    val crashPrompt: Boolean = false,
    val replay: Replay = Replay.Off,

)

data class Identity(
    val id: String? = null, val email: String? = null,
    val name: String? = null, val phone: String? = null,
)

data class ReportField(
    val label: String, val value: String,
    val type: FieldType? = null, val highlight: Boolean? = null,
)

data class Region(val x: Float, val y: Float, val width: Float, val height: Float, val selector: String? = null)
data class Viewport(val width: Float, val height: Float)
data class App(val id: String, val name: String?, val version: String, val build: String)
data class Device(
    val model: String, val manufacturer: String, val osVersion: String,
    val orientation: String?, val network: String, val osName: String = "Android",
)

data class Metadata(
    val url: String, val title: String, val viewport: Viewport, val devicePixelRatio: Float,
    val userAgent: String, val language: String, val timezone: String,
    val app: App, val device: Device, val sdk: Sdk,
    val identity: Identity? = null, val consoleErrors: List<String> = emptyList(),
    val selector: String? = null, val platform: String = "android",
)

data class Report(
    val kind: Kind, val text: String, val metadata: Metadata,
    val fields: List<ReportField> = emptyList(), val importance: Importance? = null,
    val region: Region? = null, val screenshot: ByteArray? = null, val audio: ByteArray? = null,
    val events: ByteArray? = null, val crash: ByteArray? = null, val video: ByteArray? = null,
)

internal fun String.clip(limit: Int): String =
    if (length <= limit) this else take(if (this[limit - 1].isHighSurrogate()) limit - 1 else limit)

// Use explicit wire names so R8 can rename every class and property.
internal fun Report.encode(projectKey: String): String {
    require(if (kind == Kind.BUG) screenshot != null || crash != null || video != null else text.isNotBlank() || audio != null) {
        "Include a screenshot, replay or crash for a bug, or text or a voice note for a feature."
    }
    require((screenshot?.size ?: 0) <= PNG_LIMIT && (audio?.size ?: 0) <= AUDIO_LIMIT) {
        "The attachment is too large."
    }
    require((video?.size ?: 0) <= 50 * 1024 * 1024 && (events?.size ?: 0) <= 1024 * 1024 &&
        (crash?.size ?: 0) <= 1024 * 1024) { "The attachment is too large." }
    val info = with(metadata) {
        JSONObject().put("platform", platform).put("url", url).put("title", title)
            .put("viewport", JSONObject().put("width", viewport.width).put("height", viewport.height))
            .put("devicePixelRatio", devicePixelRatio).put("userAgent", userAgent)
            .put("language", language).put("timezone", timezone).put("selector", selector)
            .put("app", JSONObject().put("id", app.id).put("name", app.name)
                .put("version", app.version).put("build", app.build))
            .put("device", JSONObject().put("model", device.model).put("manufacturer", device.manufacturer)
                .put("osName", device.osName).put("osVersion", device.osVersion)
                .put("orientation", device.orientation).put("network", device.network))
            .put("sdk", JSONObject().put("name", sdk.name).put("version", sdk.version))
            .put("identity", identity?.let {
                JSONObject().put("id", it.id).put("email", it.email).put("name", it.name).put("phone", it.phone)
            })
            .put("consoleErrors", JSONArray(consoleErrors.takeLast(20).map { it.clip(4000) }))
            .put("fields", JSONArray(fields.filter { it.label.isNotBlank() }.take(30).map {
                JSONObject().put("label", it.label.trim().clip(60)).put("value", it.value.trim().clip(500))
                    .put("type", it.type?.name?.lowercase()).put("highlight", it.highlight)
            }))
    }
    return JSONObject().put("projectKey", projectKey).put("kind", kind.name.lowercase())
        .put("text", text.clip(10000)).put("metadata", info)
        .put("importance", importance?.takeIf { kind == Kind.FEATURE }?.name?.lowercase())
        .put("region", region?.let {
            JSONObject().put("x", it.x).put("y", it.y).put("width", it.width)
                .put("height", it.height).put("selector", it.selector)
        }).toString()
}

internal fun Activity.metadata(title: String?, url: String?, sdk: Sdk): Metadata {
    val info = packageManager.packageInfoCompat(packageName, 0)
    val build = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        info.longVersionCode
    } else {
        @Suppress("DEPRECATION")
        info.versionCode.toLong()
    }
    val app = App(packageName, applicationInfo.loadLabel(packageManager).toString().clip(100),
        info.versionName?.takeIf { it.isNotBlank() }?.clip(50) ?: "0", build.toString())
    val orientation = when (resources.configuration.orientation) {
        Configuration.ORIENTATION_LANDSCAPE -> "landscape"
        Configuration.ORIENTATION_PORTRAIT -> "portrait"
        else -> null
    }
    val device = Device(Build.MODEL.clip(100), Build.MANUFACTURER.clip(100),
        Build.VERSION.RELEASE, orientation, network())
    val root = window.decorView
    val density = resources.displayMetrics.density
    val agent = "Tellfix-Android/${sdk.version} (${device.model}; Android ${device.osVersion}; API ${Build.VERSION.SDK_INT}) $packageName/${app.version} ($build)"
    return Metadata(url.orEmpty(), title ?: this.title.toString(), Viewport(root.width / density, root.height / density),
        density, agent, resources.configuration.locales[0].toLanguageTag(), TimeZone.getDefault().id, app, device, sdk)
}

internal fun android.content.Context.network(): String = try {
    val manager = getSystemService(ConnectivityManager::class.java)
    val caps = manager?.getNetworkCapabilities(manager.activeNetwork)
    when {
        caps == null -> "offline"
        caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
        caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
        caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
        else -> "unknown"
    }
} catch (_: SecurityException) {
    "unknown"
}

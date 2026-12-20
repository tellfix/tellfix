package app.tellfix

import com.google.gson.Gson
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import java.io.IOException
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration

internal const val SERVER = "https://app.tellfix.app"
internal const val MCP_JSON = """{
  "mcpServers": {
    "tellfix": { "url": "$SERVER/mcp" }
  }
}"""
internal const val MCP_GUIDE = "https://tellfix.app/agents/mcp"

internal fun JsonObject.str(key: String) = get(key)?.takeIf { it.isJsonPrimitive }?.asString.orEmpty()
internal fun JsonObject.obj(key: String) = get(key)?.takeIf { it.isJsonObject }?.asJsonObject ?: JsonObject()
internal fun JsonObject.items(key: String) = get(key)?.takeIf { it.isJsonArray }?.asJsonArray ?: com.google.gson.JsonArray()

internal fun checkedId(value: String): String {
    require(Regex("[A-Za-z0-9_][A-Za-z0-9_-]{0,99}").matches(value)) { "Invalid Tellfix ID" }
    return value
}

internal class ApiFailure(message: String, val status: Int = 0) : IOException(message)
internal class Reply(val status: Int, val bytes: ByteArray) {
    fun json(): JsonElement = JsonParser.parseString(bytes.decodeToString())
    fun success(): JsonElement {
        if (status == 401) throw ApiFailure("Sign in again. The previous sign-in has expired.", status)
        if (status == 402) throw ApiFailure("Choose a plan in the dashboard to use Tellfix.", status)
        if (status !in 200..299) throw ApiFailure("Tellfix returned HTTP $status.", status)
        return json()
    }
}

// No redirects, cookies or ambient authentication. Enforce the limit while reading,
// even for a chunked response without a Content-Length.
internal class Transport(private val send: (HttpRequest) -> Reply = ::sendHttp) {
    fun request(url: URI, token: String? = null, body: Map<String, String>? = null, method: String = "POST"): Reply {
        val request = HttpRequest.newBuilder(url).timeout(Duration.ofSeconds(30))
            .header("User-Agent", "Tellfix-JetBrains")
            .header("Accept", "application/json")
        if (token != null) request.header("Authorization", "Bearer $token")
        if (body != null) request.header("Content-Type", "application/json")
            .method(method, HttpRequest.BodyPublishers.ofString(Gson().toJson(body)))
        return send(request.build())
    }
}

private const val MAX_BYTES = 25 * 1024 * 1024
private val client by lazy { HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build() }

private fun sendHttp(request: HttpRequest): Reply {
    val response = client.send(request, HttpResponse.BodyHandlers.ofInputStream())
    return response.body().use {
        val bytes = it.readNBytes(MAX_BYTES + 1)
        if (bytes.size > MAX_BYTES) throw ApiFailure("Response too large. Open the report in the dashboard.")
        Reply(response.statusCode(), bytes)
    }
}

internal class Api(private val token: String, private val http: Transport) {
    private fun get(path: String) = http.request(URI("$SERVER/api/$path"), token).success()

    fun checkLogin() = get("me").asJsonObject

    fun projects() = get("projects").asJsonArray.map {
        Workspace(checkedId(it.asJsonObject.str("id")), it.asJsonObject.str("name"))
    }

    fun inbox(project: Workspace) = get("projects/${checkedId(project.id)}/issues?view=summary&status=new,open,in_progress").asJsonArray
        .map { it.asJsonObject }
        .filter { it.str("status") in setOf("new", "open", "in_progress") }
        .map { Report(it, project.id) }

    fun detail(row: Report): Report {
        val report = Report(get("issues/${row.id}").asJsonObject, row.projectId)
        require(report.id == row.id)
        return report
    }

    fun change(row: Report, choice: Change) {
        http.request(URI("$SERVER/api/issues/${row.id}"), token, choice.patch, "PATCH").success()
    }

    fun file(link: String): ByteArray? {
        if (link.isBlank()) return null
        return try {
            val url = URI(SERVER).resolve(link)
            if (url.scheme != "https" || url.host == null || url.userInfo != null) return null
            // Local storage requires our token. Object store URLs are already signed.
            val auth = url.host == URI(SERVER).host && url.port in listOf(-1, 443) &&
                url.normalize().rawPath.startsWith("/api/files/")
            http.request(url, if (auth) token else null).takeIf { it.status == 200 }?.bytes
        } catch (_: IOException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        }
    }
}

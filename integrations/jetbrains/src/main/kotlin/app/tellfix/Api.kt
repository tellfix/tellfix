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
import java.nio.ByteBuffer
import java.time.Duration
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.Flow
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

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
internal class Transport(private val send: (HttpRequest) -> Reply = { sendHttp(it) }) {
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

private class LimitedBody : HttpResponse.BodySubscriber<ByteArray> {
    private val result = CompletableFuture<ByteArray>()
    private val bytes = java.io.ByteArrayOutputStream()
    private lateinit var subscription: Flow.Subscription

    override fun getBody() = result
    override fun onSubscribe(subscription: Flow.Subscription) {
        this.subscription = subscription
        subscription.request(Long.MAX_VALUE)
    }
    override fun onNext(items: List<ByteBuffer>) {
        if (result.isDone) return
        if (bytes.size() + items.sumOf { it.remaining().toLong() } > MAX_BYTES) {
            subscription.cancel()
            result.completeExceptionally(ApiFailure("Response too large. Open the report in the dashboard."))
            return
        }
        for (item in items) bytes.write(ByteArray(item.remaining()).also { item.get(it) })
    }
    override fun onError(error: Throwable) {
        result.completeExceptionally(error)
    }
    override fun onComplete() {
        result.complete(bytes.toByteArray())
    }
}

// The request's own timeout ends with the headers. This one covers the body
// too, so a download that stalls can't leave the window loading for good.
internal fun sendHttp(request: HttpRequest, limit: Duration = Duration.ofSeconds(60)): Reply {
    val sent = client.sendAsync(request) { LimitedBody() }
    try {
        val response = sent.get(limit.toMillis(), TimeUnit.MILLISECONDS)
        return Reply(response.statusCode(), response.body())
    } catch (_: TimeoutException) {
        throw ApiFailure("Tellfix took too long to answer. Try again.")
    } catch (e: ExecutionException) {
        val causes = generateSequence<Throwable>(e.cause) { it.cause }
        throw causes.filterIsInstance<ApiFailure>().firstOrNull() ?: IOException(e.cause)
    } finally {
        // After a timeout, or when the window cancelled its worker.
        sent.cancel(true)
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

package app.tellfix

import com.google.gson.JsonParser
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException
import java.net.http.HttpRequest
import java.nio.ByteBuffer
import java.util.concurrent.Flow

private fun HttpRequest.payload(): String {
    val bytes = java.io.ByteArrayOutputStream()
    bodyPublisher().ifPresent { body ->
        body.subscribe(object : Flow.Subscriber<ByteBuffer> {
            override fun onSubscribe(subscription: Flow.Subscription) = subscription.request(Long.MAX_VALUE)
            override fun onNext(item: ByteBuffer) = bytes.write(ByteArray(item.remaining()).also { item.get(it) })
            override fun onError(throwable: Throwable) = throw throwable
            override fun onComplete() = Unit
        })
    }
    return bytes.toString(Charsets.UTF_8)
}

private const val DEVICE = """{"user_code":"BCDF-GHJK","device_code":"private",
    "verification_uri_complete":"https://app.tellfix.app/cli?code=BCDF-GHJK","interval":2,"expires_in":60}"""
private const val REPORT = """{"id":"issue_1","projectId":"proj","status":"new","text":"first"}"""

class ApiTest {
    private val calls = mutableListOf<HttpRequest>()
    private val waits = mutableListOf<Long>()
    private val responses = ArrayDeque<Reply>()
    private val http = Transport {
        calls.add(it)
        responses.removeFirst()
    }
    private val login = Login(http, { waits.sum() }, { waits.add(it) })
    private val api = Api("secret", http)

    private fun answer(body: String, status: Int = 200) {
        responses.add(Reply(status, body.toByteArray()))
    }

    @Test fun projectsInboxDetailAndTriage() {
        answer("""[{"id":"proj","name":"Tellfix"}]""")
        answer(listOf("new", "open", "in_progress", "resolved", "closed")
            .joinToString(",", "[", "]") { REPORT.replace("new", it) })
        answer(REPORT)
        answer(REPORT)
        val project = api.projects().single()
        val inbox = api.inbox(project)
        assertEquals(listOf("new", "open", "in_progress"), inbox.map { it.status })
        val detail = api.detail(inbox.first())
        api.change(detail, Change.DUPLICATE)
        assertEquals(listOf("/api/projects", "/api/projects/proj/issues", "/api/issues/issue_1", "/api/issues/issue_1"),
            calls.map { it.uri().path })
        assertTrue(calls.all { it.headers().firstValue("Authorization").get() == "Bearer secret" })
        assertEquals("PATCH", calls.last().method())
        assertEquals(JsonParser.parseString("""{"status":"closed","closeReason":"duplicate"}"""),
            JsonParser.parseString(calls.last().payload()))
        assertEquals(mapOf("status" to "in_progress"), Change.WORKING.patch)
        assertEquals(listOf("wont_fix", "duplicate", "not_reproducible", "spam"),
            Change.entries.mapNotNull { it.patch["closeReason"] })
    }

    @Test fun filesOnlySendBearerToTellfixFileRoute() {
        answer("image")
        answer("signed")
        answer("redirect", 302)
        assertEquals("image", api.file("/api/files/key")!!.decodeToString())
        assertEquals("signed", api.file("https://elsewhere.test/api/files/img?signature=test")!!.decodeToString())
        assertNull(api.file("https://app.tellfix.app:8888/api/files/key"))
        assertNull(api.file("file:///etc/passwd"))
        assertNull(api.file("https://app.tellfix.app@attacker.test/test"))
        assertEquals(listOf(true, false, false), calls.map { it.headers().firstValue("Authorization").isPresent })
    }

    @Test fun rejectedTokensAndBillingFailuresAreDistinct() {
        for (status in listOf(401, 402, 500)) {
            answer("not json", status)
            assertEquals(status, assertThrows(ApiFailure::class.java) { api.projects() }.status)
        }
    }

    @Test fun pendingSlowsDownRecoversAndChecksIdentityBeforeReturningToken() {
        answer(DEVICE)
        answer("""{"error":"authorization_pending"}""", 400)
        answer("""{"error":"slow_down"}""", 400)
        answer("unavailable", 503)
        answer("""{"access_token":"fresh"}""")
        answer("""{"email":"me@example.test"}""")
        answer("{}")
        val token = login.signIn { code, page ->
            assertEquals("BCDF-GHJK", code)
            assertEquals("$SERVER/cli?code=$code", page.toString())
        }
        assertEquals("fresh", token)
        assertEquals(listOf(2000L, 2000L, 7000L, 7000L), waits)
        assertEquals("/api/oauth/device", calls.first().uri().path)
        assertTrue(calls[1].payload().contains("urn:ietf:params:oauth:grant-type:device_code"))
        assertTrue(calls[1].payload().contains("private"))
        assertEquals("/api/me", calls.last().uri().path)
        assertEquals("Bearer fresh", calls.last().headers().firstValue("Authorization").get())
        assertTrue(login.revoke(token))
        assertEquals("/api/oauth/revoke", calls.last().uri().path)
        assertEquals("""{"token":"fresh"}""", calls.last().payload())
    }

    @Test fun deniedExpiredRateLimitedAndInvalidTokensStopLogin() {
        for (reason in listOf("access_denied", "expired_token", "invalid_grant")) {
            answer(DEVICE)
            answer("""{"error":"$reason"}""", 400)
            assertThrows(ApiFailure::class.java) { login.signIn { _, _ -> } }
        }
        answer("{}", 429)
        assertThrows(ApiFailure::class.java) { login.signIn { _, _ -> } }
        answer(DEVICE)
        answer("""{"access_token":"invalid"}""")
        answer("{}", 401)
        answer("{}")
        assertThrows(ApiFailure::class.java) { login.signIn { _, _ -> } }
        // Approved but never saved, so it must not stay active on the server.
        assertEquals("/api/oauth/revoke", calls.last().uri().path)
        assertEquals("""{"token":"invalid"}""", calls.last().payload())
    }

    @Test fun cancellationTimeoutAndUntrustedVerificationLinksDoNotPoll() {
        answer(DEVICE)
        val cancelled = Login(http, sleep = { throw InterruptedException() })
        assertThrows(InterruptedException::class.java) { cancelled.signIn { _, _ -> } }
        answer(DEVICE.replace("60", "1"))
        assertThrows(ApiFailure::class.java) { login.signIn { _, _ -> } }
        answer(DEVICE.replace(SERVER, "file:///tmp"))
        assertThrows(IllegalArgumentException::class.java) { login.signIn { _, _ -> fail() } }
        assertEquals(3, calls.size)
    }

    @Test fun downloadThatStallsAfterItsHeadersTimesOut() {
        val release = java.util.concurrent.CountDownLatch(1)
        val server = com.sun.net.httpserver.HttpServer.create(java.net.InetSocketAddress("127.0.0.1", 0), 0)
        server.executor = java.util.concurrent.Executors.newCachedThreadPool()
        server.createContext("/stall") {
            it.sendResponseHeaders(200, 100)
            it.responseBody.write(1)
            it.responseBody.flush()
            release.await()
            it.close()
        }
        server.createContext("/whole") {
            it.sendResponseHeaders(201, 5)
            it.responseBody.use { body -> body.write("whole".toByteArray()) }
        }
        server.start()
        try {
            fun get(path: String) = sendHttp(HttpRequest.newBuilder(
                java.net.URI("http://127.0.0.1:${server.address.port}$path")).build(), java.time.Duration.ofSeconds(2))
            val whole = get("/whole")
            assertEquals(201, whole.status)
            assertEquals("whole", whole.bytes.decodeToString())
            assertThrows(ApiFailure::class.java) { get("/stall") }
        } finally {
            release.countDown()
            server.stop(0)
        }
    }

    @Test fun repeatedNetworkFailuresStopAfterThreePolls() {
        val offline = Login(Transport {
            if (it.uri().path.endsWith("device")) Reply(200, DEVICE.toByteArray()) else throw IOException()
        }, { waits.sum() }, { waits.add(it) })
        assertThrows(IOException::class.java) { offline.signIn { _, _ -> } }
        assertEquals(3, waits.size)
    }
}

package app.tellfix

import java.io.IOException
import java.net.URI

internal class Login(
    private val http: Transport,
    private val now: () -> Long = System::currentTimeMillis,
    private val sleep: (Long) -> Unit = Thread::sleep,
) {
    private fun post(path: String, body: Map<String, String>) =
        http.request(URI("$SERVER/api/oauth/$path"), body = body)

    fun revoke(token: String): Boolean = try {
        post("revoke", mapOf("token" to token)).status in 200..299
    } catch (_: IOException) {
        false
    }

    // RFC 8628, matching packages/cli/src/device-flow.ts. Interrupting the
    // worker cancels either sleep or the current HTTP request.
    fun signIn(show: (String, URI) -> Unit): String {
        val start = post("device", mapOf("client_name" to "Tellfix for JetBrains"))
        if (start.status == 429) throw ApiFailure("Too many sign-ins. Try again in a minute.")
        val login = start.success().asJsonObject
        val code = login.str("user_code")
        val secret = login.str("device_code")
        val page = login.str("verification_uri_complete").ifBlank { login.str("verification_uri") }
        require(secret.isNotBlank() && Regex("[A-Z0-9-]{1,32}").matches(code))
        require(page == "$SERVER/cli?code=$code" || page == "$SERVER/cli")
        val deadline = now() + (login.str("expires_in").toLongOrNull() ?: 600).coerceIn(0, 3600) * 1000
        var interval = (login.str("interval").toLongOrNull() ?: 5).coerceIn(1, 3600) * 1000
        show(code, URI(page))
        val grant = mapOf("device_code" to secret, "grant_type" to "urn:ietf:params:oauth:grant-type:device_code")
        var failures = 0
        while (now() < deadline) {
            sleep(minOf(interval, deadline - now()).coerceAtLeast(0))
            if (now() >= deadline) break
            val reply = try {
                post("token", grant).also {
                    if (it.status >= 500) throw ApiFailure("Tellfix is unavailable. Try again.")
                }
            } catch (e: IOException) {
                if (++failures >= 3) throw e
                continue
            }
            failures = 0
            val result = reply.json().asJsonObject
            if (reply.status == 200) {
                val token = result.str("access_token")
                require(token.isNotBlank())
                try {
                    Api(token, http).checkLogin()
                } catch (e: Exception) {
                    // Never leave behind a token that nothing holds. Cancelling
                    // interrupts this thread, which would stop this request too.
                    Thread.interrupted()
                    revoke(token)
                    throw e
                }
                return token
            }
            when (result.str("error")) {
                "authorization_pending" -> continue
                "slow_down" -> interval += 5000
                "access_denied" -> throw ApiFailure("Sign-in denied in the browser.")
                "expired_token" -> break
                else -> throw ApiFailure("Tellfix refused the sign-in. Please try again.")
            }
        }
        throw ApiFailure("The code expired. Sign in again.")
    }
}

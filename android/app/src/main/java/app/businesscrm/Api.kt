package app.businesscrm

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

class ApiException(message: String) : IOException(message)

// Accepts "crm.example.com", "https://crm.example.com/" or a LAN "http://192.168.1.5:18792".
fun normalise(url: String): String {
    val u = url.trim().trimEnd('/')
    return if (u.contains("://")) u else "https://$u"
}

// Talks to the CRM server's JSON API. Every call blocks, so run it off the UI thread.
class Api(context: Context) {
    private val prefs = context.getSharedPreferences("crm", Context.MODE_PRIVATE)

    var baseUrl: String
        get() = prefs.getString("url", "") ?: ""
        set(v) { prefs.edit().putString("url", v.trim().trimEnd('/')).apply() }

    var token: String?
        get() = prefs.getString("token", null)
        set(v) { prefs.edit().putString("token", v).apply() }

    val signedIn: Boolean get() = !token.isNullOrEmpty()

    // Owner, office or field. The server enforces it; the app uses it to hide screens a field login cannot open.
    var role: String
        get() = prefs.getString("role", "") ?: ""
        set(v) { prefs.edit().putString("role", v).apply() }
    val isField: Boolean get() = role == "field"

    // Returns a JSONObject or JSONArray, depending on the endpoint.
    fun call(method: String, path: String, body: Any? = null): Any {
        val conn = URL(baseUrl + path).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = method
            conn.connectTimeout = 10_000
            conn.readTimeout = 15_000
            token?.let { conn.setRequestProperty("Authorization", "Bearer $it") }
            if (body != null) {
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json")
                conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader()?.use { it.readText() }.orEmpty().trim()
            if (code == 401) token = null
            if (code !in 200..299) {
                val msg = if (text.startsWith("{")) JSONObject(text).optString("error") else ""
                // The path goes in the message so a failing request can be traced.
                throw ApiException((msg.ifEmpty { "Request failed ($code)" }) + " [$method ${path.substringBefore('?')}]")
            }
            return when {
                text.startsWith("[") -> JSONArray(text)
                text.startsWith("{") -> JSONObject(text)
                else -> JSONObject()
            }
        } finally {
            conn.disconnect()
        }
    }

    fun list(coll: String, q: String = ""): JSONArray =
        call("GET", "/api/$coll?q=${URLEncoder.encode(q, "UTF-8")}") as JSONArray

    // A GET must not carry a body: HttpURLConnection turns a GET with a body into a POST.
    fun obj(method: String, path: String, body: JSONObject? = null): JSONObject =
        call(method, path, if (method == "GET") null else body ?: JSONObject()) as JSONObject

    fun signIn(url: String, username: String, password: String) {
        baseUrl = normalise(url)
        val body = JSONObject().put("username", username).put("password", password)
        token = obj("POST", "/api/login", body).getString("token")
        role = obj("GET", "/api/me").getString("role")
        if (role == "customer") {
            token = null; role = ""
            throw ApiException("Customer logins use the web app in a browser, not this app.")
        }
    }

    fun signOut() {
        if (signedIn) runCatching { obj("POST", "/api/logout") }
        token = null
        role = ""
    }
}

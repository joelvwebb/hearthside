package app.businesscrm

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.FileProvider
import androidx.exifinterface.media.ExifInterface
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.time.LocalDate
import java.util.Locale
import java.util.concurrent.Executors
import kotlin.math.max

// Companion app, styled like the web app: indigo bar, warm dark surfaces, status pills.
// Sign in, dashboard, contacts, jobs, pipeline, invoices, quotes, expenses and scans.
// Setup, quote lines and reports stay in the web app.
class MainActivity : Activity() {
    private lateinit var api: Api
    private lateinit var appBar: LinearLayout
    private lateinit var titleView: TextView
    private lateinit var bottomNav: LinearLayout
    private lateinit var screen: FrameLayout
    private val ui = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        api = Api(this)
        window.statusBarColor = ACCENT
        window.navigationBarColor = SURFACE
        appBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(ACCENT)
            setPadding(dp(16), dp(14), dp(16), dp(14))
            addView(ImageView(this@MainActivity).apply { setImageResource(R.drawable.ic_logo) },
                LinearLayout.LayoutParams(dp(28), dp(28)))
            titleView = TextView(this@MainActivity).apply {
                textSize = 20f
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(Color.WHITE)
            }
            addView(titleView, LinearLayout.LayoutParams(WRAP, WRAP).apply { marginStart = dp(12) })
        }
        bottomNav = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setBackgroundColor(SURFACE)
            setPadding(dp(6), dp(6), dp(6), dp(8))
        }
        screen = FrameLayout(this)
        setContentView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(PAGE)
            addView(appBar, LinearLayout.LayoutParams(MATCH, WRAP))
            addView(screen, LinearLayout.LayoutParams(MATCH, 0, 1f))
            addView(bottomNav, LinearLayout.LayoutParams(MATCH, WRAP))
        })
        showSplash()
        ui.postDelayed({ if (api.signedIn) showSection("home") else showLogin() }, SPLASH_MS)
    }

    // The app bar and tab bar show only once you are signed in.
    private fun chrome(on: Boolean) {
        val v = if (on) View.VISIBLE else View.GONE
        appBar.visibility = v
        bottomNav.visibility = v
    }

    private fun pageTitle(s: String) {
        titleView.text = s
    }

    // Loading screen: the logo on the page colour while the app checks whether you are signed in.
    private fun showSplash() {
        chrome(false)
        setScreen(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(PAGE)
            addView(ImageView(this@MainActivity).apply { setImageResource(R.drawable.ic_logo) },
                LinearLayout.LayoutParams(dp(96), dp(96)))
            addView(text("Hearthside", 22f, INK, true).apply { gravity = Gravity.CENTER; setPadding(0, dp(16), 0, 0) })
            addView(text("Loading…", 13f, MUTED).apply { gravity = Gravity.CENTER })
        })
    }

    // ---------- helpers ----------

    private fun dp(n: Int) = (n * resources.displayMetrics.density).toInt()

    private fun text(s: String, size: Float = 15f, color: Int = INK, bold: Boolean = false) = TextView(this).apply {
        text = s
        textSize = size
        setTextColor(color)
        if (bold) setTypeface(typeface, Typeface.BOLD)
    }

    private fun rounded(fill: Int, stroke: Int?, radiusDp: Int) = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = dp(radiusDp).toFloat()
        if (stroke != null) setStroke(dp(1), stroke)
    }

    // The same colour at a low alpha, for pill and tab backgrounds.
    private fun tint(color: Int, alpha: Int) = (color and 0x00FFFFFF) or (alpha shl 24)

    // A surface card with the web app's radius and border.
    private fun card(vararg children: View) = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        background = rounded(SURFACE, BORDER, 16)
        setPadding(dp(16), dp(14), dp(16), dp(14))
        children.forEach { addView(it) }
        layoutParams = LinearLayout.LayoutParams(MATCH, WRAP).apply { setMargins(dp(12), dp(6), dp(12), dp(6)) }
    }

    // A list row: name and detail on the left, a status pill on the right. Tapping opens it.
    private fun rowCard(title: String, detail: String, status: String?, onTap: (() -> Unit)?) = card(
        LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            addView(LinearLayout(this@MainActivity).apply {
                orientation = LinearLayout.VERTICAL
                addView(text(title, 16f, INK, true))
                addView(text(detail, 13f, MUTED))
            }, LinearLayout.LayoutParams(0, WRAP, 1f))
            if (status != null) addView(pill(status.replace('_', ' '), statusColor(status)))
        }
    ).apply { onTap?.let { tap -> setOnClickListener { tap() } } }

    private fun pill(label: String, color: Int) = TextView(this).apply {
        text = label
        textSize = 12f
        setTextColor(color)
        background = rounded(tint(color, 0x2E), null, 999)
        setPadding(dp(10), dp(4), dp(10), dp(4))
    }

    // Status colours follow the web app: green for done, red for trouble, indigo for live work.
    private fun statusColor(s: String) = when (s) {
        "paid", "accepted", "done", "complete" -> GOOD
        "overdue", "declined", "cancelled" -> BAD
        "in_progress", "sent", "active", "open", "partial" -> ACCENT_LIGHT
        else -> MUTED
    }

    // A stat tile: muted label, large figure, one line of context.
    private fun statCard(label: String, value: String, note: String, tone: Int = INK) = card(
        text(label, 13f, MUTED), text(value, 22f, tone, true), text(note, 12f, MUTED))

    private fun statRow(a: View, b: View) = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        addView(a, LinearLayout.LayoutParams(0, WRAP, 1f).apply { setMargins(dp(12), dp(6), dp(6), dp(6)) })
        addView(b, LinearLayout.LayoutParams(0, WRAP, 1f).apply { setMargins(dp(6), dp(6), dp(12), dp(6)) })
    }

    private fun field(hintText: String, value: String = "", type: Int = InputType.TYPE_CLASS_TEXT) = EditText(this).apply {
        hint = hintText
        setText(value)
        inputType = type
        setTextColor(INK)
        setHintTextColor(MUTED)
        background = rounded(SURFACE2, BORDER, 12)
        setPadding(dp(14), dp(12), dp(14), dp(12))
        layoutParams = LinearLayout.LayoutParams(MATCH, WRAP).apply { setMargins(0, dp(4), 0, dp(4)) }
    }

    private fun primary(label: String, onClick: () -> Unit) = Button(this).apply {
        text = label
        isAllCaps = false
        textSize = 16f
        setTextColor(Color.WHITE)
        background = rounded(ACCENT, null, 12)
        setPadding(dp(14), dp(13), dp(14), dp(13))
        layoutParams = LinearLayout.LayoutParams(MATCH, WRAP).apply { setMargins(dp(12), dp(8), dp(12), dp(6)) }
        setOnClickListener { onClick() }
    }

    private fun secondary(label: String, onClick: () -> Unit) = Button(this).apply {
        text = label
        isAllCaps = false
        textSize = 15f
        setTextColor(INK)
        background = rounded(PAGE, BORDER, 12)
        setPadding(dp(14), dp(12), dp(14), dp(12))
        layoutParams = LinearLayout.LayoutParams(MATCH, WRAP).apply { setMargins(dp(12), dp(6), dp(12), dp(6)) }
        setOnClickListener { onClick() }
    }

    // A small label above a field on the sign-in screen.
    private fun label(s: String) = text(s, 13f, MUTED).apply { setPadding(0, dp(12), 0, 0) }

    // The page body: a scrolling column of cards.
    private fun page(vararg children: View): ScrollView = ScrollView(this).apply {
        setBackgroundColor(PAGE)
        addView(LinearLayout(this@MainActivity).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, dp(8), 0, dp(24))
            children.forEach { addView(it) }
        })
    }

    private fun form(vararg views: View) = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(20), dp(8), dp(20), 0)
        views.forEach { addView(it) }
    }

    private fun toast(msg: String) = Toast.makeText(this, msg, Toast.LENGTH_LONG).show()

    // Runs the blocking call on a worker thread, then hands the result to the UI thread.
    private fun <T> bg(work: () -> T, done: (T) -> Unit) {
        worker.execute {
            try {
                val result = work()
                ui.post { done(result) }
            } catch (e: Exception) {
                ui.post {
                    // A rejected sign-in ends the session and goes back to the sign-in screen.
                    if (e is ApiException && e.message == "Sign in first") {
                        api.token = null
                        showLogin()
                    } else {
                        toast(e.message ?: e.toString())
                    }
                }
            }
        }
    }

    private fun setScreen(v: View) {
        screen.removeAllViews()
        screen.addView(v)
    }

    private fun JSONArray.objs(): List<JSONObject> = (0 until length()).map { getJSONObject(it) }

    private fun contactNames(arr: JSONArray): Map<Int, String> =
        arr.objs().associate { it.getInt("id") to it.getString("name") }

    // A page of rows, with a message when there are none.
    private fun listPage(header: View?, rows: List<View>, empty: String): ScrollView {
        val kids = mutableListOf<View>()
        if (header != null) kids += header
        if (rows.isEmpty()) kids += card(text(empty, 14f, MUTED))
        kids += rows
        return page(*kids.toTypedArray())
    }

    // ---------- sign in ----------

    private fun showLogin() {
        chrome(false)
        val url = field("Server address", api.baseUrl, InputType.TYPE_TEXT_VARIATION_URI)
        val user = field("Username")
        val pass = field("Password", "", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD)
        val error = text("", 13f, BAD)
        val signIn = primary("Sign in") {
            error.text = ""
            bg({ api.signIn(url.text.toString(), user.text.toString(), pass.text.toString()) }) { showSection("home") }
        }
        val login = card(
            ImageView(this).apply {
                setImageResource(R.drawable.ic_logo)
                layoutParams = LinearLayout.LayoutParams(dp(64), dp(64))
            },
            text("Hearthside", 24f, INK, true).apply { setPadding(0, dp(12), 0, 0) },
            text("Sign in with the account you created in the web app.", 14f, MUTED),
            label("Server address"), url,
            label("Username"), user,
            label("Password"), pass,
            error,
            signIn,
        )
        setScreen(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(PAGE)
            setPadding(dp(12), dp(20), dp(12), dp(20))
            addView(login, LinearLayout.LayoutParams(MATCH, WRAP))
        })
    }

    // ---------- navigation ----------

    private fun showSection(name: String) {
        if (!api.signedIn) return showLogin()
        chrome(true)
        // Field logins get Expenses in the last slot; everyone else gets Money (invoices, quotes, expenses).
        val moneyKey = if (api.isField) "expenses" else "money"
        val tabs = listOf("home" to "Home", "contacts" to "Contacts", "jobs" to "Jobs", "pipeline" to "Pipeline",
            moneyKey to (if (api.isField) "Expenses" else "Money"))
        bottomNav.removeAllViews()
        tabs.forEach { (key, label) ->
            val active = key == name
            bottomNav.addView(tab(label, active) { showSection(key) }, LinearLayout.LayoutParams(0, WRAP, 1f))
        }
        when (name) {
            "home" -> showHome()
            "contacts" -> showContacts()
            "jobs" -> showJobs()
            "pipeline" -> showPipeline()
            "money" -> showMoney("invoices")
            "expenses" -> showMoney("expenses")
        }
    }

    private fun tab(label: String, active: Boolean, onTap: () -> Unit) = TextView(this).apply {
        text = label
        textSize = 12f
        gravity = Gravity.CENTER
        setPadding(dp(4), dp(9), dp(4), dp(9))
        setTextColor(if (active) ACCENT_LIGHT else MUTED)
        if (active) setTypeface(typeface, Typeface.BOLD)
        background = if (active) rounded(tint(ACCENT, 0x33), null, 12) else null
        setOnClickListener { onTap() }
    }

    // ---------- home ----------

    private fun showHome() {
        pageTitle("Overview")
        bg({ Triple(api.obj("GET", "/api/dashboard"), api.list("attachments"), contactNames(api.list("contacts"))) }) { (d, scans, names) ->
            val overdue = d.getLong("overdueCents")
            val profit = d.getLong("monthProfitCents")
            val scanLines = scans.objs().take(5).map { sc ->
                text("${sc.getString("name")} · ${names[sc.optInt("contactId")] ?: "No contact"}", 14f, INK)
            }
            val scanCard = card(*(listOf(text("Recent scans", 16f, INK, true)) +
                (if (scanLines.isEmpty()) listOf(text("No scans yet.", 14f, MUTED)) else scanLines)).toTypedArray())
            setScreen(page(
                statRow(
                    statCard("Income this month", Money.format(d.getLong("monthIncomeCents")), "Costs ${Money.format(d.getLong("monthExpenseCents"))}"),
                    statCard("Owed to you", Money.format(d.getLong("receivableCents")),
                        if (overdue > 0) "${d.getInt("overdueCount")} overdue, ${Money.format(overdue)}" else "Nothing overdue",
                        if (overdue > 0) BAD else INK)),
                statRow(
                    statCard("Profit this month", Money.format(profit), "${d.getInt("openJobs")} open jobs", if (profit < 0) BAD else GOOD),
                    statCard("Quotes waiting", d.getInt("openQuotes").toString(), "Awaiting a reply")),
                primary("Scan document") { startScan() },
                scanCard,
                secondary("Sign out") { bg({ api.signOut() }) { showLogin() } },
            ))
        }
    }

    // ---------- contacts ----------

    private fun showContacts() {
        pageTitle("Contacts")
        val results = FrameLayout(this)
        fun load(q: String) = bg({ api.list("contacts", q) }) { arr ->
            val rows = arr.objs().map { c ->
                val detail = listOf(c.optString("company"), c.optString("phone"), c.optString("email"))
                    .filter { it.isNotBlank() }.joinToString(" · ").ifBlank { c.optString("kind") }
                rowCard(c.getString("name"), detail, null) { contactDetail(c) }
            }
            results.removeAllViews()
            results.addView(listPage(null, rows, "No contacts match."))
        }
        val search = field("Search contacts").apply {
            isSingleLine = true
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
                override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
                override fun afterTextChanged(s: Editable?) { load(s.toString().trim()) }
            })
        }
        val top = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), dp(8), dp(12), 0)
            addView(search)
            addView(primary("New contact") { contactDialog() })
        }
        setScreen(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(PAGE)
            addView(top)
            addView(results, LinearLayout.LayoutParams(MATCH, 0, 1f))
        })
        load("")
    }

    // Edit a contact. The server replaces the whole record, so the full record goes back with the changes.
    private fun contactDetail(c: JSONObject) {
        val inputs = listOf("name" to "Name", "company" to "Company", "kind" to "Type: customer, lead or vendor", "phone" to "Phone",
            "email" to "Email", "address" to "Address", "notes" to "Notes").map { (k, label) ->
            k to EditText(this).apply {
                hint = label
                setText(c.optString(k))
                if (k == "phone") inputType = InputType.TYPE_CLASS_PHONE
                if (k == "email") inputType = InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS
            }
        }
        val scroll = ScrollView(this).apply { addView(form(*inputs.map { it.second }.toTypedArray())) }
        AlertDialog.Builder(this).setTitle("Edit contact").setView(scroll)
            .setPositiveButton("Save") { _, _ ->
                val body = JSONObject(c.toString())
                for ((k, et) in inputs) body.put(k, et.text.toString().trim())
                bg({ api.obj("PUT", "/api/contacts/${c.getInt("id")}", body) }) { showSection("contacts") }
            }
            .setNegativeButton("Cancel", null).show()
    }

    private fun contactDialog() {
        val name = EditText(this).apply { hint = "Name *" }
        val company = EditText(this).apply { hint = "Company" }
        val phone = EditText(this).apply { hint = "Phone"; inputType = InputType.TYPE_CLASS_PHONE }
        val email = EditText(this).apply { hint = "Email"; inputType = InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS }
        val kind = EditText(this).apply { setText("customer"); hint = "customer, lead or vendor" }
        AlertDialog.Builder(this).setTitle("New contact").setView(form(name, company, phone, email, kind))
            .setPositiveButton("Save") { _, _ ->
                val body = JSONObject()
                    .put("name", name.text.toString()).put("company", company.text.toString())
                    .put("phone", phone.text.toString()).put("email", email.text.toString()).put("kind", kind.text.toString().trim())
                bg({ api.obj("POST", "/api/contacts", body) }) { showSection("contacts") }
            }
            .setNegativeButton("Cancel", null).show()
    }

    // ---------- jobs ----------

    private fun showJobs() {
        pageTitle("Jobs")
        bg({ Pair(api.list("jobs"), contactNames(api.list("contacts"))) }) { (jobs, names) ->
            val rows = jobs.objs().filter { it.getString("status") == "open" || it.getString("status") == "in_progress" }.map { job ->
                val who = names[job.optInt("contactId")] ?: "No client"
                val due = job.optString("dueDate").ifBlank { "no due date" }
                rowCard(job.getString("title"), "$who · $due", job.getString("status")) { jobTapped(job) }
            }
            setScreen(listPage(text("Tap a job to change its status.", 13f, MUTED).apply { setPadding(dp(16), dp(10), dp(16), 0) },
                rows, "No open jobs."))
        }
    }

    // Edit a job: title, status, due date, amount and notes. The full record goes back, as the API replaces it.
    private fun jobTapped(job: JSONObject) {
        val statuses = arrayOf("open", "in_progress", "done", "cancelled")
        val title = EditText(this).apply { hint = "Title"; setText(job.optString("title")) }
        val status = Spinner(this).apply {
            adapter = ArrayAdapter(this@MainActivity, android.R.layout.simple_spinner_dropdown_item, statuses)
            setSelection(statuses.indexOf(job.optString("status")).coerceAtLeast(0))
        }
        val due = EditText(this).apply { hint = "Due date (YYYY-MM-DD)"; setText(job.optString("dueDate")) }
        val amount = EditText(this).apply {
            hint = "Amount"
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
            if (job.optLong("amountCents") > 0) setText(String.format(Locale.US, "%.2f", job.getLong("amountCents") / 100.0))
        }
        val notes = EditText(this).apply { hint = "Notes"; setText(job.optString("notes")) }
        val scroll = ScrollView(this).apply { addView(form(title, status, due, amount, notes)) }
        AlertDialog.Builder(this).setTitle("Edit job").setView(scroll)
            .setPositiveButton("Save") { _, _ ->
                val cents = if (amount.text.isBlank()) 0L else Money.parse(amount.text.toString())
                if (cents == null) { toast("Enter the amount in dollars and cents"); return@setPositiveButton }
                val body = JSONObject(job.toString()).put("title", title.text.toString().trim())
                    .put("status", statuses[status.selectedItemPosition]).put("dueDate", due.text.toString().trim())
                    .put("amountCents", cents).put("notes", notes.text.toString())
                bg({ api.obj("PUT", "/api/jobs/${job.getInt("id")}", body) }) { showSection("jobs") }
            }
            .setNegativeButton("Cancel", null).show()
    }

    // ---------- pipeline ----------

    // Each stage with the customers in it, as on the web app.
    private fun showPipeline() {
        pageTitle("Pipeline")
        bg({ api.list("pipeline") }) { stages ->
            val rows = stages.objs().map { st ->
                val people = st.getJSONArray("contacts").objs()
                card(
                    LinearLayout(this).apply {
                        orientation = LinearLayout.HORIZONTAL
                        gravity = Gravity.CENTER_VERTICAL
                        addView(text(st.getString("label"), 16f, INK, true), LinearLayout.LayoutParams(0, WRAP, 1f))
                        addView(pill(people.size.toString(), if (people.isEmpty()) MUTED else ACCENT_LIGHT))
                    },
                    text(people.joinToString(", ") { it.getString("name") }.ifBlank { "Nobody here yet" }, 13f, MUTED)
                        .apply { setPadding(0, dp(6), 0, 0) },
                )
            }
            setScreen(listPage(text("Customers at the furthest step reached.", 13f, MUTED).apply { setPadding(dp(16), dp(10), dp(16), 0) },
                rows, "No stages."))
        }
    }

    // ---------- invoices, quotes and expenses ----------

    // One screen with a switch between the three, so the tab bar stays short.
    private fun showMoney(tab: String) {
        pageTitle(when (tab) { "quotes" -> "Quotes"; "expenses" -> "Expenses"; else -> "Invoices" })
        val tabs = if (api.isField) listOf("expenses" to "Expenses")
            else listOf("invoices" to "Invoices", "quotes" to "Quotes", "expenses" to "Expenses")
        val switch = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(dp(12), dp(10), dp(12), 0)
            tabs.forEach { (key, label) ->
                addView(segment(label, key == tab) { showMoney(key) },
                    LinearLayout.LayoutParams(0, WRAP, 1f).apply { setMargins(dp(3), 0, dp(3), 0) })
            }
        }
        val body = FrameLayout(this)
        setScreen(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(PAGE)
            addView(switch)
            addView(body, LinearLayout.LayoutParams(MATCH, 0, 1f))
        })
        when (tab) {
            "quotes" -> loadQuotes(body)
            "expenses" -> loadExpenses(body)
            else -> loadInvoices(body)
        }
    }

    private fun segment(label: String, active: Boolean, onTap: () -> Unit) = TextView(this).apply {
        text = label
        textSize = 14f
        gravity = Gravity.CENTER
        setPadding(dp(8), dp(10), dp(8), dp(10))
        setTextColor(if (active) Color.WHITE else INK)
        if (active) setTypeface(typeface, Typeface.BOLD)
        background = if (active) rounded(ACCENT, null, 12) else rounded(SURFACE, BORDER, 12)
        setOnClickListener { onTap() }
    }

    private fun loadInvoices(body: FrameLayout) {
        bg({ Pair(api.list("invoices"), contactNames(api.list("contacts"))) }) { (invoices, names) ->
            val rows = invoices.objs().map { inv ->
                val who = names[inv.optInt("contactId")] ?: "No client"
                val detail = "balance ${Money.format(inv.getLong("balanceCents"))} · due ${inv.optString("dueDate", "-")}"
                rowCard("${inv.getString("number")} · $who", detail, inv.getString("state")) { invoiceTapped(inv) }
            }
            body.removeAllViews()
            body.addView(listPage(text("Tap a sent invoice to record a payment.", 13f, MUTED).apply { setPadding(dp(16), dp(10), dp(16), 0) },
                rows, "No invoices yet."))
        }
    }

    private fun invoiceTapped(inv: JSONObject) {
        val state = inv.getString("state")
        if (state != "sent" && state != "overdue") {
            toast("Only sent invoices take payments (this one is $state).")
            return
        }
        val amount = EditText(this).apply {
            setText(String.format(Locale.US, "%.2f", inv.getLong("balanceCents") / 100.0))
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
        }
        val method = EditText(this).apply { setText("Cash"); hint = "Method" }
        AlertDialog.Builder(this).setTitle("Record payment").setView(form(amount, method))
            .setPositiveButton("Save") { _, _ ->
                val cents = Money.parse(amount.text.toString())
                if (cents == null || cents <= 0L) { toast("Enter an amount above zero"); return@setPositiveButton }
                val body = JSONObject().put("amountCents", cents).put("date", LocalDate.now().toString()).put("method", method.text.toString())
                bg({ api.obj("POST", "/api/invoices/${inv.getInt("id")}/payments", body) }) { showSection("money") }
            }
            .setNegativeButton("Cancel", null).show()
    }

    private fun loadQuotes(body: FrameLayout) {
        bg({ Pair(api.list("quotes"), contactNames(api.list("contacts"))) }) { (quotes, names) ->
            val rows = quotes.objs().map { q ->
                val who = names[q.optInt("contactId")] ?: "No client"
                val signed = when {
                    q.optString("signedAt").isNotBlank() -> " · signed"
                    q.optString("signature") == "customer signs" -> " · needs customer signature"
                    else -> ""
                }
                rowCard("${q.getString("number")} · $who", "total ${Money.format(q.getLong("totalCents"))}$signed",
                    q.getString("status")) { quoteTapped(q) }
            }
            body.removeAllViews()
            body.addView(listPage(text("Tap a quote to change its status or notes. Lines are edited on the web app.", 13f, MUTED)
                .apply { setPadding(dp(16), dp(10), dp(16), 0) }, rows, "No quotes yet."))
        }
    }

    private fun quoteTapped(q: JSONObject) {
        if (q.optString("signedAt").isNotBlank()) { toast("Signed contracts are locked."); return }
        val statuses = arrayOf("draft", "sent", "accepted", "declined")
        val status = Spinner(this).apply {
            adapter = ArrayAdapter(this@MainActivity, android.R.layout.simple_spinner_dropdown_item, statuses)
            setSelection(statuses.indexOf(q.optString("status")).coerceAtLeast(0))
        }
        val notes = EditText(this).apply { hint = "Notes"; setText(q.optString("notes")) }
        AlertDialog.Builder(this).setTitle(q.getString("number")).setView(form(status, notes))
            .setPositiveButton("Save") { _, _ ->
                val body = JSONObject(q.toString()).put("status", statuses[status.selectedItemPosition]).put("notes", notes.text.toString())
                bg({ api.obj("PUT", "/api/quotes/${q.getInt("id")}", body) }) { showSection("money") }
            }
            .setNeutralButton("Share view link") { _, _ -> shareViewLink("quotes", q.getInt("id")) }
            .setNegativeButton("Cancel", null).show()
    }

    // The server makes (or reuses) the quick view link for a sent document; the phone hands it to any app.
    private fun shareViewLink(coll: String, id: Int) {
        bg({ api.obj("POST", "/api/$coll/$id/link").getString("url") }) { path ->
            val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, api.baseUrl + path)
            startActivity(Intent.createChooser(send, "Share view link"))
        }
    }

    private fun loadExpenses(body: FrameLayout) {
        val header = primary("Add expense") { expenseDialog() }
        bg({ api.list("expenses") }) { arr ->
            val rows = arr.objs().map { e ->
                val title = "${Money.format(e.getLong("amountCents"))} · ${e.optString("vendor").ifBlank { e.getString("category") }}"
                rowCard(title, "${e.getString("date")} · ${e.getString("category")}", null) {
                    toast(e.optString("description").ifBlank { "No description" })
                }
            }
            body.removeAllViews()
            body.addView(listPage(header, rows, "No expenses logged yet."))
        }
    }

    private fun expenseDialog() {
        val amount = EditText(this).apply { hint = "Amount"; inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL }
        val vendor = EditText(this).apply { hint = "Vendor" }
        val category = EditText(this).apply { setText("other"); hint = "supplies, travel, software, rent, utilities, wages or other" }
        val note = EditText(this).apply { hint = "Description" }
        AlertDialog.Builder(this).setTitle("New expense").setView(form(amount, vendor, category, note))
            .setPositiveButton("Save") { _, _ ->
                val cents = Money.parse(amount.text.toString())
                if (cents == null || cents <= 0L) { toast("Enter an amount above zero"); return@setPositiveButton }
                val body = JSONObject().put("date", LocalDate.now().toString()).put("amountCents", cents)
                    .put("vendor", vendor.text.toString()).put("category", category.text.toString().trim()).put("description", note.text.toString())
                bg({ api.obj("POST", "/api/expenses", body) }) { showSection("expenses") }
            }
            .setNegativeButton("Cancel", null).show()
    }

    // ---------- scan ----------

    // The camera writes the full-size photo to a cache file; the result comes back in onActivityResult.
    private var pendingScan: File? = null

    private fun startScan() {
        val file = File(File(cacheDir, "scans").apply { mkdirs() }, "scan-${System.currentTimeMillis()}.jpg")
        val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE)
            .putExtra(MediaStore.EXTRA_OUTPUT, FileProvider.getUriForFile(this, "app.businesscrm.files", file))
            .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        if (intent.resolveActivity(packageManager) == null) { toast("No camera app found"); return }
        pendingScan = file
        startActivityForResult(intent, REQ_SCAN)
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        val file = pendingScan ?: return
        pendingScan = null
        if (requestCode != REQ_SCAN || resultCode != RESULT_OK || !file.exists()) { file.delete(); return }
        bg({ api.list("contacts") }) { arr ->
            val people = arr.objs()
            val labels = (listOf<CharSequence>("No contact") + people.map { it.getString("name") }).toTypedArray()
            AlertDialog.Builder(this).setTitle("Attach scan to").setItems(labels) { _, which ->
                uploadScan(file, if (which == 0) null else people[which - 1].getInt("id"))
            }.setNegativeButton("Cancel") { _, _ -> file.delete() }.show()
        }
    }

    private fun uploadScan(file: File, contactId: Int?) {
        bg({
            val body = JSONObject().put("name", "Scan ${LocalDate.now()}").put("mime", "image/jpeg")
                .put("data", Base64.encodeToString(shrinkToJpeg(file), Base64.NO_WRAP))
            if (contactId != null) body.put("contactId", contactId)
            file.delete()
            api.obj("POST", "/api/attachments", body)
        }) { toast("Scan saved"); showSection("home") }
    }

    // Camera photos are large and often stored sideways; send a rotated JPEG at most 1600px on its long side.
    private fun shrinkToJpeg(file: File): ByteArray {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, bounds)
        var sample = 1
        while (max(bounds.outWidth, bounds.outHeight) / sample > 3200) sample *= 2
        val photo = BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample })
            ?: throw ApiException("Could not read the photo")
        val turn = when (ExifInterface(file.path).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
            ExifInterface.ORIENTATION_ROTATE_90 -> 90f
            ExifInterface.ORIENTATION_ROTATE_180 -> 180f
            ExifInterface.ORIENTATION_ROTATE_270 -> 270f
            else -> 0f
        }
        val scale = minOf(1f, 1600f / max(photo.width, photo.height))
        val matrix = Matrix().apply { postRotate(turn); postScale(scale, scale) }
        val fixed = Bitmap.createBitmap(photo, 0, 0, photo.width, photo.height, matrix, true)
        val out = ByteArrayOutputStream()
        fixed.compress(Bitmap.CompressFormat.JPEG, 80, out)
        return out.toByteArray()
    }

    companion object {
        private const val REQ_SCAN = 7
        private const val SPLASH_MS = 900L
        // Colours from the web app's dark theme.
        private const val PAGE = 0xFF0C0B10.toInt()
        private const val SURFACE = 0xFF16151D.toInt()
        private const val SURFACE2 = 0xFF1F1E28.toInt()
        private const val INK = 0xFFF4EFE6.toInt()
        private const val MUTED = 0xFF8E8A9A.toInt()
        private const val BORDER = 0xFF28262F.toInt()
        private const val ACCENT = 0xFF5B5BD6.toInt()
        private const val ACCENT_LIGHT = 0xFFA7A7FF.toInt()
        private const val GOOD = 0xFF3FD38C.toInt()
        private const val BAD = 0xFFFF6B6B.toInt()
        private const val MATCH = LinearLayout.LayoutParams.MATCH_PARENT
        private const val WRAP = LinearLayout.LayoutParams.WRAP_CONTENT
    }
}

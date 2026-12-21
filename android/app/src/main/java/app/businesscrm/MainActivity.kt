package app.businesscrm

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.graphics.Matrix
import android.provider.MediaStore
import android.util.Base64
import androidx.core.content.FileProvider
import androidx.exifinterface.media.ExifInterface
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.View
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.HorizontalScrollView
import android.widget.Spinner
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.time.LocalDate
import java.util.Locale
import java.util.concurrent.Executors
import kotlin.math.max

// Companion app: sign in, see the dashboard, look up contacts, record invoice payments,
// move jobs along and log expenses. Setup, quotes and reports stay in the web app.
class MainActivity : Activity() {
    private lateinit var api: Api
    private lateinit var nav: LinearLayout
    private lateinit var screen: FrameLayout
    private val ui = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        api = Api(this)
        nav = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        screen = FrameLayout(this)
        setContentView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(HorizontalScrollView(this@MainActivity).apply { addView(nav) }, LinearLayout.LayoutParams(MATCH, WRAP))
            addView(screen, LinearLayout.LayoutParams(MATCH, 0, 1f))
        })
        showSplash()
        ui.postDelayed({ if (api.signedIn) showSection("home") else showLogin() }, SPLASH_MS)
    }

    // Loading screen: the logo on the page colour while the app checks whether you are signed in.
    private fun showSplash() {
        nav.removeAllViews()
        setScreen(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = android.view.Gravity.CENTER
            setBackgroundColor(PAGE)
            addView(ImageView(this@MainActivity).apply { setImageResource(R.drawable.ic_logo) },
                LinearLayout.LayoutParams(dp(96), dp(96)))
            addView(text("Hearthside", 22f, true).apply { setTextColor(INK); gravity = android.view.Gravity.CENTER; setPadding(0, dp(16), 0, 0) })
            addView(text("Loading…", 13f).apply { setTextColor(MUTED); gravity = android.view.Gravity.CENTER })
        })
    }

    // ---------- helpers ----------

    private fun dp(n: Int) = (n * resources.displayMetrics.density).toInt()

    private fun text(s: String, size: Float = 16f, bold: Boolean = false) = TextView(this).apply {
        text = s
        textSize = size
        if (bold) setTypeface(typeface, android.graphics.Typeface.BOLD)
        setPadding(0, dp(4), 0, dp(4))
    }

    private fun button(label: String, onClick: () -> Unit) = Button(this).apply {
        text = label
        setOnClickListener { onClick() }
    }

    private fun column(vararg views: View) = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(12), dp(12), dp(12), dp(12))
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
                ui.post { toast(e.message ?: e.toString()) }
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

    private class Row(val title: String, val detail: String, val onTap: () -> Unit)

    private fun listScreen(header: View, rows: List<Row>, empty: String): View {
        val list = column()
        if (rows.isEmpty()) list.addView(text(empty))
        for (r in rows) {
            list.addView(LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(8), dp(10), dp(8), dp(10))
                isClickable = true
                setBackgroundResource(android.R.drawable.list_selector_background)
                setOnClickListener { r.onTap() }
                addView(text(r.title, 16f, true))
                addView(text(r.detail, 14f))
            })
        }
        val scroll = ScrollView(this).apply { addView(list) }
        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, 0, 0, 0)
            addView(header)
            addView(scroll, LinearLayout.LayoutParams(MATCH, 0, 1f))
        }
    }

    // ---------- sign in ----------

    private fun showLogin() {
        nav.removeAllViews()
        fun field(hintText: String, value: String = "", type: Int = InputType.TYPE_CLASS_TEXT) = EditText(this).apply {
            hint = hintText; setText(value); inputType = type
            setTextColor(INK); setHintTextColor(MUTED)
            background = rounded(INPUT_FILL, BORDER, 12)
            setPadding(dp(14), dp(12), dp(14), dp(12))
        }
        fun label(s: String) = text(s, 13f).apply { setTextColor(MUTED); setPadding(0, dp(12), 0, dp(4)) }
        val url = field("crm.yourdomain.com", api.baseUrl, InputType.TYPE_TEXT_VARIATION_URI)
        val user = field("Username")
        val pass = field("Password", "", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD)
        val signIn = Button(this).apply {
            text = "Sign in"; isAllCaps = false; textSize = 16f
            setTextColor(Color.WHITE)
            background = rounded(ACCENT, null, 12)
            setPadding(dp(14), dp(12), dp(14), dp(12))
            setOnClickListener {
                bg({ api.signIn(url.text.toString(), user.text.toString(), pass.text.toString()) }) { showSection("home") }
            }
        }
        val logo = ImageView(this).apply { setImageResource(R.drawable.ic_logo) }
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = rounded(SURFACE, BORDER, 16)
            setPadding(dp(24), dp(28), dp(24), dp(24))
            addView(logo, LinearLayout.LayoutParams(dp(64), dp(64)))
            addView(text("Hearthside", 24f, true).apply { setTextColor(INK); setPadding(0, dp(12), 0, 0) })
            addView(text("Sign in with the account you created in the web app.", 14f).apply { setTextColor(MUTED) })
            addView(label("Server address"))
            addView(url)
            addView(label("Username"))
            addView(user)
            addView(label("Password"))
            addView(pass)
            addView(signIn, LinearLayout.LayoutParams(MATCH, WRAP).apply { topMargin = dp(20) })
        }
        setScreen(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = android.view.Gravity.CENTER_VERTICAL
            setBackgroundColor(PAGE)
            setPadding(dp(20), dp(20), dp(20), dp(20))
            addView(card, LinearLayout.LayoutParams(MATCH, WRAP))
        })
    }

    private fun rounded(fill: Int, stroke: Int?, radiusDp: Int) = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = dp(radiusDp).toFloat()
        if (stroke != null) setStroke(dp(1), stroke)
    }

    // ---------- navigation ----------

    private fun showSection(name: String) {
        if (!api.signedIn) return showLogin()
        nav.removeAllViews()
        val tabs = mutableListOf("home" to "Home", "contacts" to "Contacts", "jobs" to "Jobs", "pipeline" to "Pipeline")
        if (!api.isField) tabs += listOf("quotes" to "Quotes", "invoices" to "Invoices")
        tabs += "expenses" to "Expenses"
        tabs.forEach { (key, label) ->
            nav.addView(Button(this).apply {
                text = label
                textSize = 12f
                isEnabled = key != name
                setOnClickListener { showSection(key) }
                layoutParams = LinearLayout.LayoutParams(WRAP, WRAP)
            })
        }
        when (name) {
            "home" -> showHome()
            "contacts" -> showContacts()
            "invoices" -> showInvoices()
            "quotes" -> showQuotes()
            "pipeline" -> showPipeline()
            "jobs" -> showJobs()
            "expenses" -> showExpenses()
        }
    }

    // ---------- home ----------

    private fun showHome() {
        bg({ Triple(api.obj("GET", "/api/dashboard"), api.list("attachments"), contactNames(api.list("contacts"))) }) { (d, scans, names) ->
            val overdue = d.getLong("overdueCents")
            val profit = d.getLong("monthProfitCents")
            val recent = scans.objs().take(5)
            val scanCard = column(text("Recent scans", 16f, true).apply { setTextColor(INK) }).apply {
                background = rounded(SURFACE, BORDER, 16)
                if (recent.isEmpty()) addView(text("No scans yet.").apply { setTextColor(MUTED) })
                recent.forEach { sc ->
                    addView(text("${sc.getString("name")} · ${names[sc.optInt("contactId")] ?: "No contact"}", 14f).apply { setTextColor(INK) })
                }
            }
            val items = mutableListOf<View>(
                text("Overview", 22f, true).apply { setTextColor(INK) },
                statRow(statCard("Income this month", Money.format(d.getLong("monthIncomeCents")), "Costs ${Money.format(d.getLong("monthExpenseCents"))}"),
                    statCard("Owed to you", Money.format(d.getLong("receivableCents")),
                        if (overdue > 0) "${d.getInt("overdueCount")} overdue, ${Money.format(overdue)}" else "Nothing overdue", if (overdue > 0) BAD else INK)),
                statRow(statCard("Profit this month", Money.format(profit), "${d.getInt("openJobs")} open jobs", if (profit < 0) BAD else GOOD),
                    statCard("Quotes waiting", d.getInt("openQuotes").toString(), "Awaiting a reply")),
                accentButton("Scan document") { startScan() },
                scanCard,
                ghostButton("Sign out") { bg({ api.signOut() }) { showLogin() } },
            )
            setScreen(ScrollView(this).apply { addView(column(*items.toTypedArray())) })
        }
    }

    // A stat tile: muted label, large figure, one line of context.
    private fun statCard(label: String, value: String, note: String, tone: Int = INK) = column(
        text(label, 13f).apply { setTextColor(MUTED) },
        text(value, 22f, true).apply { setTextColor(tone) },
        text(note, 12f).apply { setTextColor(MUTED) },
    ).apply {
        background = rounded(SURFACE, BORDER, 16)
        setPadding(dp(16), dp(14), dp(16), dp(14))
    }

    private fun statRow(a: View, b: View) = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        addView(a, LinearLayout.LayoutParams(0, WRAP, 1f).apply { setMargins(0, dp(6), dp(6), dp(6)) })
        addView(b, LinearLayout.LayoutParams(0, WRAP, 1f).apply { setMargins(dp(6), dp(6), 0, dp(6)) })
    }

    private fun accentButton(label: String, onClick: () -> Unit) = Button(this).apply {
        text = label; isAllCaps = false; textSize = 16f; setTextColor(Color.WHITE)
        background = rounded(ACCENT, null, 12)
        setPadding(dp(14), dp(12), dp(14), dp(12))
        layoutParams = LinearLayout.LayoutParams(MATCH, WRAP).apply { setMargins(dp(6), dp(12), dp(6), dp(6)) }
        setOnClickListener { onClick() }
    }

    private fun ghostButton(label: String, onClick: () -> Unit) = Button(this).apply {
        text = label; isAllCaps = false; textSize = 15f; setTextColor(INK)
        background = rounded(PAGE, BORDER, 12)
        layoutParams = LinearLayout.LayoutParams(MATCH, WRAP).apply { setMargins(dp(6), dp(6), dp(6), dp(6)) }
        setOnClickListener { onClick() }
    }

    // ---------- contacts ----------

    private fun showContacts() {
        val results = FrameLayout(this)
        fun load(q: String) = bg({ api.list("contacts", q) }) { arr ->
            val rows = arr.objs().map { c ->
                val detail = listOf(c.optString("company"), c.optString("phone"), c.optString("email"))
                    .filter { it.isNotBlank() }.joinToString(" · ")
                Row(c.getString("name"), detail) { contactDetail(c) }
            }
            results.removeAllViews()
            results.addView(listScreen(text(""), rows, "No contacts match."))
        }
        val search = EditText(this).apply {
            hint = "Search contacts"
            isSingleLine = true
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
                override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
                override fun afterTextChanged(s: Editable?) { load(s.toString().trim()) }
            })
        }
        setScreen(column(
            search,
            button("New contact") { contactDialog() },
            results,
        ).apply { (getChildAt(2).layoutParams as LinearLayout.LayoutParams).weight = 1f })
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
        val form = ScrollView(this).apply { addView(column(*inputs.map { it.second }.toTypedArray())) }
        AlertDialog.Builder(this).setTitle("Edit contact").setView(form)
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
        AlertDialog.Builder(this).setTitle("New contact").setView(column(name, company, phone, email, kind))
            .setPositiveButton("Save") { _, _ ->
                val body = JSONObject()
                    .put("name", name.text.toString()).put("company", company.text.toString())
                    .put("phone", phone.text.toString()).put("email", email.text.toString()).put("kind", kind.text.toString().trim())
                bg({ api.obj("POST", "/api/contacts", body) }) { showSection("contacts") }
            }
            .setNegativeButton("Cancel", null).show()
    }

    // ---------- invoices ----------

    private fun showInvoices() {
        bg({ Pair(api.list("invoices"), contactNames(api.list("contacts"))) }) { (invoices, names) ->
            val rows = invoices.objs().map { inv ->
                val who = names[inv.optInt("contactId")] ?: "No client"
                val detail = "${inv.getString("state")} · balance ${Money.format(inv.getLong("balanceCents"))} · due ${inv.optString("dueDate", "-")}"
                Row("${inv.getString("number")} · $who", detail) { invoiceTapped(inv) }
            }
            setScreen(listScreen(text("Tap a sent invoice to record a payment.", 13f), rows, "No invoices yet."))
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
        AlertDialog.Builder(this).setTitle("Record payment").setView(column(amount, method))
            .setPositiveButton("Save") { _, _ ->
                val cents = Money.parse(amount.text.toString())
                if (cents == null || cents <= 0L) { toast("Enter an amount above zero"); return@setPositiveButton }
                val body = JSONObject().put("amountCents", cents).put("date", LocalDate.now().toString()).put("method", method.text.toString())
                bg({ api.obj("POST", "/api/invoices/${inv.getInt("id")}/payments", body) }) { showSection("invoices") }
            }
            .setNegativeButton("Cancel", null).show()
    }

    // ---------- jobs ----------

    private fun showJobs() {
        bg({ Pair(api.list("jobs"), contactNames(api.list("contacts"))) }) { (jobs, names) ->
            val rows = jobs.objs().filter { it.getString("status") == "open" || it.getString("status") == "in_progress" }.map { job ->
                val who = names[job.optInt("contactId")] ?: "No client"
                val due = job.optString("dueDate").ifBlank { "no due date" }
                Row(job.getString("title"), "$who · ${job.getString("status")} · $due") { jobTapped(job) }
            }
            setScreen(listScreen(text("Open jobs. Tap one to change its status.", 13f), rows, "No open jobs."))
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
        val form = ScrollView(this).apply { addView(column(title, status, due, amount, notes)) }
        AlertDialog.Builder(this).setTitle("Edit job").setView(form)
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

    // ---------- quotes and pipeline ----------

    private fun showQuotes() {
        bg({ Pair(api.list("quotes"), contactNames(api.list("contacts"))) }) { (quotes, names) ->
            val rows = quotes.objs().map { q ->
                val who = names[q.optInt("contactId")] ?: "No client"
                val signed = if (q.optString("signedAt").isNotBlank()) " · signed" else ""
                Row("${q.getString("number")} · $who", "${q.getString("status")}$signed · total ${Money.format(q.getLong("totalCents"))}") { quoteTapped(q) }
            }
            setScreen(listScreen(text("Tap a quote to change its status or notes. Lines are edited on the web app.", 13f), rows, "No quotes yet."))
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
        AlertDialog.Builder(this).setTitle(q.getString("number")).setView(column(status, notes))
            .setPositiveButton("Save") { _, _ ->
                val body = JSONObject(q.toString()).put("status", statuses[status.selectedItemPosition]).put("notes", notes.text.toString())
                bg({ api.obj("PUT", "/api/quotes/${q.getInt("id")}", body) }) { showSection("quotes") }
            }
            .setNegativeButton("Cancel", null).show()
    }

    // Each stage of the pipeline with the customers in it, as on the web app.
    private fun showPipeline() {
        bg({ api.list("pipeline") }) { stages ->
            val rows = stages.objs().map { st ->
                val people = st.getJSONArray("contacts").objs()
                Row("${st.getString("label")} · ${people.size}", people.joinToString(", ") { it.getString("name") }.ifBlank { "Nobody here yet" }) {}
            }
            setScreen(listScreen(text("Customers at the furthest step reached.", 13f), rows, "No stages."))
        }
    }

    // ---------- expenses ----------

    private fun showExpenses() {
        val header = button("Add expense") { expenseDialog() }
        bg({ api.list("expenses") }) { arr ->
            val rows = arr.objs().map { e ->
                val title = "${Money.format(e.getLong("amountCents"))} · ${e.optString("vendor").ifBlank { e.getString("category") }}"
                Row(title, "${e.getString("date")} · ${e.getString("category")}") { toast(e.optString("description").ifBlank { "No description" }) }
            }
            setScreen(listScreen(header, rows, "No expenses logged yet."))
        }
    }

    private fun expenseDialog() {
        val amount = EditText(this).apply { hint = "Amount"; inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL }
        val vendor = EditText(this).apply { hint = "Vendor" }
        val category = EditText(this).apply { setText("other"); hint = "supplies, travel, software, rent, utilities, wages or other" }
        val note = EditText(this).apply { hint = "Description" }
        AlertDialog.Builder(this).setTitle("New expense").setView(column(amount, vendor, category, note))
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
        private const val INK = 0xFFF4EFE6.toInt()
        private const val MUTED = 0xFF8E8A9A.toInt()
        private const val BORDER = 0xFF28262F.toInt()
        private const val INPUT_FILL = 0xFF1F1E28.toInt()
        private const val ACCENT = 0xFF5B5BD6.toInt()
        private const val GOOD = 0xFF3FD38C.toInt()
        private const val BAD = 0xFFFF6B6B.toInt()
        private const val MATCH = LinearLayout.LayoutParams.MATCH_PARENT
        private const val WRAP = LinearLayout.LayoutParams.WRAP_CONTENT
    }
}

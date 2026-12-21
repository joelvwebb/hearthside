# Business CRM

A small, self-hosted CRM for a small business: contacts, jobs, projects, quotes, invoices, expenses,
basic accounting (cash-basis profit and loss) and an Android companion app.

- **Server:** one Node.js process, no npm dependencies, data in a single JSON file.
- **Web app:** served by the server at `/`. Works in any browser.
- **Android app:** `android/`. Signs in to the same server and handles the everyday jobs
  (look up contacts, record invoice payments, move jobs along, log expenses).

## Run it locally

```bash
npm test          # business rules and HTTP tests
npm start         # http://localhost:18792  (data in ./data/crm.json)
```

The first visit asks you to create the owner account (username plus a password of at least 10 characters).
There is no reset, so keep that password somewhere safe.

## Deploy on CasaOS

1. Copy this folder to the server, e.g. `/DATA/AppData/business-crm-src`.
2. Create the data folder and make sure it is writable by the container user (uid 1000):
   `mkdir -p /DATA/AppData/business-crm/data && chown 1000:1000 /DATA/AppData/business-crm/data`
3. Build and start: `sh /DATA/AppData/business-crm-src/casaos-redeploy.sh`
4. Optional: in CasaOS, App Store > Custom Install > Import, paste `casaos-app.yml`, so it shows on the dashboard.
   Stop the container from step 3 first (`docker rm -f business-crm`), because the names would clash.
5. Back up `/DATA/AppData/business-crm/data/crm.json` regularly. That single file is the whole database.

To expose it outside your network, put it behind an HTTPS reverse proxy. The Android app
allows plain HTTP so it can reach a LAN address, which means sign-in traffic is not encrypted on an open network.

## Android app

Open `android/` in Android Studio, or build from the command line (needs the Android SDK):

```bash
cd android && ./gradlew :app:assembleDebug   # APK in app/build/outputs/apk/debug/
```

On first launch enter the server address (for example `http://192.168.1.50:18792`), your username and password.

## What is in the box

| Area | What you can do |
| --- | --- |
| Contacts | Customers, leads and vendors with contact details and notes |
| Jobs | Work items with status, due date, amount and client. Can belong to a project |
| Projects | A client piece of work with a description and a checklist of tasks |
| Quotes | Line items, tax rate, status. Convert to an invoice in one click |
| Invoices | Draft, sent, void. Record payments; shows paid, overdue and balance due |
| Expenses | Dated costs by category, with vendor and notes |
| Dashboard | Open jobs, money owed, overdue amount, this month's income, expenses and profit |
| Reports | Monthly income, expenses and profit for a year, plus expenses by category |

## Design choices and limits

- Money is stored as whole cents everywhere. Tax is one rate per quote or invoice, applied to the whole subtotal.
- Income is counted when a payment is recorded (cash basis). This is not a double-entry ledger, and it is not tax advice.
- Invoices that have been sent cannot be deleted, only voided, so the books keep their history.
- A contact, job or quote cannot be deleted while other records point at it.
- Numbers (`Q-0001`, `INV-0001`) are assigned by the server and never reused.
- The database is a JSON file rewritten on each change. Fine for a small business; for heavy multi-user use,
  move to SQLite or Postgres.
- The data file is not encrypted at rest. Protect the server and its backups.
- Dates use UTC for "today" on the server (overdue and month totals).
- The Android app does not yet edit contacts or jobs beyond status, and it does not create quotes or invoices. Use the web app for those.

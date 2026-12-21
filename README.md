# Hearthside

Website and FAQ: https://hearthside.joelvwebb.com

A self-hosted business CRM for a small trade or shop: customers, a sales pipeline from first contact to
paid, quotes that become contracts and invoices, jobs and projects, expenses, profit reports, and a
companion Android app for the field. It runs on your own server (built for CasaOS) and keeps all data in one file.

- **Server:** one Node.js process, no npm dependencies beyond `nodemailer` for email. Data lives in a single JSON file.
- **Web app:** served by the server at `/`. Works in any browser, light or dark, on desktop and phone.
- **Android app:** `android/`. Signs in to the same server; look up customers, record payments, move jobs,
  log expenses and scan documents into a customer's file.

## Screenshots

**Dashboard, dark mode.** Headline money figures, income and costs for the year, and the open jobs list.

![Dashboard in dark mode](docs/screenshots/dashboard-dark.png)

**Dashboard, light mode.** The same layout on a light background.

![Dashboard in light mode](docs/screenshots/dashboard-light.png)

**Pipeline.** Each customer sits at the furthest step reached: contact, quote sent, contract, in progress,
invoiced, paid.

![Pipeline](docs/screenshots/pipeline-dark.png)

**Jobs board.** Open, in progress and done, with client, due date and amount on each card.

![Jobs board](docs/screenshots/jobs-light.png)

**Reports.** A profit and loss statement for any date range, a monthly profit table, and CSV exports.

![Reports](docs/screenshots/reports-light.png)

**Settings.** Business name, logo, accent colour, and the email (SMTP) setup used to send quotes and invoices.

![Settings](docs/screenshots/settings-light.png)

**Android sign-in.** The phone app uses the same colours and logo as the web app.

<img src="docs/screenshots/android-sign-in.png" alt="Android sign-in screen" width="300">

## What it does

| Area | What you can do |
| --- | --- |
| Pipeline | See every customer at its furthest step: contact, quote sent, contract (accepted quote), in progress, invoiced, paid |
| Contacts | Customers, leads and vendors, with company, phone, email, address and notes |
| Services | Preset services with a unit and price. Add one to a quote or invoice line in a click |
| Quotes | Line items from presets or typed in, tax rate, validity date, live totals. Accept it to make a contract, convert it to an invoice, or email it to the customer |
| Jobs | Work items with status (open, in progress, done), due date, amount and client. Board view |
| Projects | Longer pieces of client work with a description and a task checklist |
| Invoices | Draft, sent, void. Record payments; shows paid, overdue and balance due. Email to the customer |
| Expenses | Dated costs by category (supplies, travel, software, rent, utilities, wages, other) with vendor and notes |
| Scanning | Photograph a document on the phone and attach it to a customer. Stored on the server, shown in the Android app |
| Dashboard | Revenue and costs this month, money owed, overdue amount, open jobs, yearly chart |
| Reports | Profit and loss for any date range; monthly profit for a year; expenses by category; CSV exports of invoices, quotes, payments, expenses, jobs and contacts for any date range |
| Email | Set up your mail server once in Settings, then send quotes and invoices straight to a customer |
| Branding | Business name, logo and accent colour in the sidebar, sign-in page and browser tab |

## Run it locally

```bash
npm test          # business rules and HTTP tests
npm start         # http://localhost:18792  (data in ./data/crm.json)
```

The first visit asks you to create the owner account: a username and a password of at least 10 characters.
There is no password reset, so keep that password somewhere safe.

## Deploy with Docker (any host)

The app is one container. It listens on port **18792** and keeps its data in `/data` inside the container,
which you map to a folder on the host. The port is deliberately unusual so it is unlikely to clash with other
services. To use a different port, change it in `Dockerfile` (`PORT`, `EXPOSE`, `HEALTHCHECK`) and in the `-p` mapping.

```bash
docker build -t business-crm:latest .
mkdir -p ./data && sudo chown 1000:1000 ./data      # the container runs as uid 1000 and must write here
docker run -d --name business-crm --restart unless-stopped \
  -p 18792:18792 \
  -v "$PWD/data:/data" \
  business-crm:latest
```

Then open `http://<host>:18792` and create the owner account. To update later, rebuild and replace the container:

```bash
docker build -t business-crm:latest . && docker rm -f business-crm
docker run -d --name business-crm --restart unless-stopped -p 18792:18792 -v "$PWD/data:/data" business-crm:latest
```

Back up `data/crm.json`. That single file is the whole database; the scanned documents are in `data/attachments/`.

To reach it from outside your network, put it behind an HTTPS reverse proxy or a tunnel (Cloudflare Tunnel works).
See the security notes below before doing so.

## Install on CasaOS

CasaOS shows Docker apps on its dashboard with a name and logo, using the `casaos-app.yml` in this folder.

1. Copy this folder to the server, e.g. `/DATA/AppData/business-crm-src`.
2. Create the data folder and make it writable by the container user (uid 1000):
   `mkdir -p /DATA/AppData/business-crm/data && chown 1000:1000 /DATA/AppData/business-crm/data`
3. Build the image: `docker build -t business-crm:latest /DATA/AppData/business-crm-src`
4. In CasaOS, open App Store > Custom Install > Import (top right), and paste the contents of `casaos-app.yml`.
   The dashboard then shows Hearthside with its logo. The icon loads from `http://<server>:18792/icon-512.png`,
   so change the address in `casaos-app.yml` if your server's LAN address is not `192.168.0.102`.
5. Future updates: `sh /DATA/AppData/business-crm-src/casaos-redeploy.sh` (rebuilds and restarts the container).

If a container called `business-crm` already exists from an earlier run, remove it first with `docker rm -f business-crm`,
because the names would clash.

## Email setup

Settings > Email takes your mail provider's SMTP details: server, port, user, password and a "from" address.
Most providers want an app password rather than your normal login. Leaving the server blank turns email off.
Use "Email to customer" on a quote or invoice; the address defaults to the customer's email.

## Android app

Open `android/` in Android Studio, or build from the command line (needs the Android SDK):

```bash
cd android && ./gradlew :app:testDebugUnitTest :app:assembleDebug   # APK in app/build/outputs/apk/debug/
```

On first launch enter the server address (for example `http://192.168.1.50:18792`, or your tunnel's https address),
then your username and password. The scan button on the home screen opens the camera; pick the customer the
document belongs to and it uploads.

## Design choices and limits

- Money is stored as whole cents everywhere. Tax is one rate per quote or invoice, applied to the whole subtotal.
- Income is counted when a payment is recorded (cash basis). This is not a double-entry ledger, and it is not tax advice.
- A "contract" is an accepted quote. There is no separate contract document yet.
- Invoices that have been sent cannot be deleted, only voided, so the books keep their history.
- A contact, job or quote cannot be deleted while other records point at it.
- Numbers (`Q-0001`, `INV-0001`) are assigned by the server and never reused.
- The database is a JSON file rewritten on each change. Fine for a small business; for heavy multi-user use,
  move to SQLite or Postgres.
- Dates use UTC for "today" on the server (overdue and month totals).
- Emailed quotes and invoices are HTML only; there is no PDF attachment yet.
- The Android app edits contacts and jobs only in part, and it does not create quotes or invoices. Use the web app for those.

## Security notes

- **Plain HTTP on the LAN.** The Android app allows cleartext HTTP so it can reach a LAN address. Sign-in and data
  travel unencrypted on an untrusted network. Use HTTPS (a reverse proxy or tunnel) for anything beyond your home network.
- **Email password is stored in the data file in plain text.** Anyone who can read `crm.json` can read it.
  Protect the file and its backups accordingly.
- **Data is not encrypted at rest.** Protect the server and its backups.
- **The first-run setup is open until the owner exists.** Create the owner account as soon as you deploy.
- Login attempts are throttled per username (10 failures locks that name for 15 minutes).

## Planned features

These are ideas, not promises, roughly in the order I would build them:

1. **PDF attachments** for emailed quotes and invoices, so the customer gets a document they can file.
2. **Contracts you can sign.** Turn an accepted quote into a contract with a signature line and a signed copy kept on file.
3. **Pipeline and quote/invoice views on Android**, so the phone shows the same stages as the web app.
4. **Editing contacts, jobs and quotes on Android**, not only status changes and payments.
5. **Recurring invoices** for maintenance or retainer work.
6. **Encryption of the data file and the stored email password**, with the key kept outside the data folder.
7. **Backup from Settings:** download the data file and restore it, without SSH.
8. **Team logins with roles** (owner, office, field) once more than one person uses it.
9. **Scanned documents in the web app**, with upload from a computer as well as the phone.
10. **Tax summaries** (sales tax collected, by period) built from the same invoice data.

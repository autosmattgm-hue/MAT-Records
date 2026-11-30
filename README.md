# MAT Records

## 1. Try it on your computer
1. Install Node.js (the LTS version) from nodejs.org.
2. Unzip this folder.
3. Windows: double-click `start-windows.bat`. Mac or Linux: open a terminal in the folder and run `node server.js`.
4. Open http://localhost:3000, choose **Register a business**.

No other packages are needed. Keep the black window open while using it.

### Local configuration and health check

### Vercel and reliable online records

Vercel functions do not have permanent disk storage. For an online MAT Records
deployment, configure a Firebase service account in Vercel (not in browser
code). The simplest and least error-prone option is one encrypted Vercel
Production variable: `FIREBASE_SERVICE_ACCOUNT_JSON`, containing the complete
JSON file downloaded from Firebase Console → Project settings → Service
accounts → Generate new private key. The app also supports the three separate
fields `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and
`FIREBASE_PRIVATE_KEY` (including escaped `\n`). The Firebase web config/API
key is public client configuration; it cannot securely save the shared shop
database. Without the server identity, Vercel returns a setup screen rather
than accepting a registration that would disappear on the next serverless
request.

Do not set `DATA_DIR` or `PORT` in Vercel: Vercel supplies its own port and
does not provide a permanent disk. Those settings are for a self-hosted Node
server only.

Copy `.env.example` to your host's environment configuration if you need to
change the port or keep records outside the project folder. The server exposes
`GET /health`, which returns a minimal JSON readiness response and is suitable
for a container or hosting-platform health probe.

## 2. Install on mobile and use offline
MAT Records is a Progressive Web App (PWA). After it has been opened once on a secure **https** address, the app shell can be installed and opened without a connection.

* **Android (Chrome):** open the browser menu and choose **Install app**. Do not choose **Add to Home screen** when Install app is available: that can make a normal Chrome shortcut instead of the standalone app.
* **iPhone/iPad (Safari):** tap **Share**, then **Add to Home Screen**.
* **Computer (Chrome/Edge):** use the install icon in the address bar.

The installed app downloads the app itself plus the signed-in user's permitted catalogue, documents, customer data, and operational data. It is password-gated on that device, and staff do not receive boss-only data. Sales and permitted changes made without internet are placed in a device-local sync queue and sent to the server when the connection returns. The **Sync** button downloads the latest permitted data and sends the queue immediately.

When signing in on another device, use the same online address and enter the
same shop's details: the boss uses business email + password; every manager or
worker uses the `MAT-...` shop registration code + their own username + their
own password. Products and permitted shop data are shared through Firestore;
they are not copied manually between devices.

Signed credit agreements keep the customer signature together with the
agreement record in Firestore, so the signature appears when the document is
opened, printed, or downloaded from any authorized device.

For safe financial records, each offline receipt or invoice receives its final number only after synchronization. A device must connect and sign in once before offline use, and the boss should open any required report once while online before expecting that exact cached report offline. AI drafting and payment-provider actions always need an internet connection.

## 3. Put it online (needed for staff phones and "Download app")
Phones need a secure **https** address for installing the app and for live camera scanning.
Use any host that runs Node.js or Docker **and gives you a permanent (persistent) disk**
(examples: Railway, Render with a paid disk, Fly.io with a volume, or your own server).
Check the host's current prices and terms.

* Start command: `node server.js`
* Set the setting `DATA_DIR` to the folder on the permanent disk, for example `/data`.
* Configure the host health check as `GET /health`.
* WARNING: without a permanent disk, all your records can be erased when the host restarts.
* Run only ONE copy (instance) of the server.
* On your own server, put an HTTPS proxy in front that sends the `X-Forwarded-Proto: https` header.

Set up the online address **before printing QR labels**, because each label holds the address.

## 4. GitHub and deployment readiness

Before publishing, run:

```powershell
npm test
git init
git add .
git commit -m "Prepare MAT Records for deployment"
```

The `.gitignore` excludes the private `data/` directory, including records, staff accounts, password hashes, backups, and product photos. Do not force-add it to GitHub.

### Vercel note

This repository includes a Vercel function adapter so the page and PWA files can load after a Vercel redeploy. Vercel functions have an ephemeral filesystem, however, so records, logins, photos, and backups created there can disappear or differ between function instances. It is suitable only for a preview of the interface, never a live shop.

For production, deploy the same repository to a Node host with a persistent volume (Railway, Render with a disk, Fly.io volume, or your own server), set `DATA_DIR` to that volume, and then install that secure URL as the mobile app. Do not use Vercel for live shop data until storage is migrated to a managed database and object storage.

## 5. Who can do what
| Action | Boss | Manager | Worker |
|---|---|---|---|
| See prices, scan, sell, in process, price check, invoice, print receipt | Yes | Yes | Yes |
| Complete pending orders / mark invoice paid | Yes | Yes | Yes |
| Cancel pending orders | Yes | Yes | No |
| Add products | Yes | Yes (boss can switch off) | No |
| Edit product details, stock, photo, print QR labels | Yes | Yes | No |
| Change prices / give discounts | Yes | Only if boss allows | No |
| Delete products | Yes | No | No |
| Records, reports, void sales, exports, backup | Yes (password again) | No | No |
| Sign up staff, reset or turn off accounts, settings | Yes | No | No |
| Reset own password with 6-digit PIN | Yes | Yes | No (boss resets it) |

## 6. Daily use
* **Boss sign in:** business email + password (username empty).
* **Staff sign in:** shop code (such as MAT-AB12CD) + username + password.
* **Add a product:** Products > Add product > take photo (optional) > price > Save > print the QR label.
* **Sell:** Scan QR (or tap Open) > Sold / In process / Checking price. Use Add for several items or an invoice.
* **Receipt:** appears after a sale. Print, Save as picture, or Save as PDF.
  Staff only get it at that moment. The boss can reopen it any time in Records.
* **Closing report:** after closing time it pops up for the boss while the app is open, or at the next opening.
  It asks for the password. It cannot wake a phone when the app is fully closed, and it is not emailed.
* A closing time before 06:00 counts as overnight: sales before it belong to the previous day.
* Records lock again 10 minutes after you enter the password.

## 7. Good to know
* A device must connect and sign in once before offline use. After the initial Sync, workers can record permitted sales and changes offline; they remain in the encrypted device-local queue until a connection returns. A new device cannot sign in for the first time while offline, and AI drafting, cloud sync, and notifications that need the server still need a connection.
* Forgotten password: use **Forgot password?** with the PIN. 5 wrong tries cause a 15-minute wait.
  If the boss loses BOTH password and PIN, the app has no way back in. Keep the PIN somewhere safe.
* Backups: the server keeps a daily copy in `data/backups` (same disk), including password hashes for all shops.
  Also copy the whole `data` folder somewhere else regularly. It holds the photos too.
  The in-app "Download backup" holds the records as a file for safekeeping. It has no photos and no restore button.
* Privacy: staff cannot open the boss's records. Whoever runs the server can read the data folder,
  so only the owner or a trusted person should have access to the hosting account.
* One server can hold several businesses, each kept separate. Registration is open to anyone with the address.
  Business emails are not verified by a message.
* Built for small shops. A very large history would need a full database later.
* Printing uses your device's print window, so the printer must be set up on that device.

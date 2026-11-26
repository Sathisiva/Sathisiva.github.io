# MRB Transports

A mobile-friendly, local-first app for managing LPG cylinder deliveries, MRB stock, trips, franchises, rent, and truck documents. It can be installed from a supported mobile browser as a Progressive Web App (PWA).

## Run locally

For local development, install the **Live Server** extension in VS Code, then right-click `index.html` and choose **Open with Live Server**. Opening the file directly works for basic use, but offline support and notifications require localhost or HTTPS.

The app itself has no runtime dependencies. Internet is only used to load the optional Google Fonts.

## Deploy to Cloudflare Pages

This project publishes as a static website. The build copies only the browser app into `dist`, so the Android wrapper and APK are not included.

To deploy from a Git repository, create a **Pages** project in Cloudflare and set:

- **Framework preset:** None
- **Build command:** `npm run build`
- **Build output directory:** `dist`

For a one-time manual upload, run `npm run build`, then upload the generated `dist` folder in the Cloudflare Pages dashboard. The included `wrangler.toml` also points Wrangler deployments at `dist`.

The build requires Node.js and npm but installs no application dependencies.

No server or database is configured. Data remains in each browser's local storage and is not shared across devices or users.

## Included

- Dashboard with trip, franchise, rent, and empty-stock summaries.
- One trip can contain loads for multiple franchises, with counts by cylinder size (4, 12, 17, 21, 33 Kg).
- Each franchise load records cylinders sent out, empty cylinders returned, and the owner's **My Empty** cylinders used.
- Empty-stock calculation: returned empties increase stock; My Empty used on trips decreases it.
- Trip rows open a full trip-only page with franchise breakdown and date-appropriate rent.
- Trips in the recent list are grouped under one date heading, with driver, truck, franchises, cylinder sizes, and counts visible.
- Franchise-specific rent rates are saved with an effective date; a later rate change does not rewrite older trip rent.
- Date filter and CSV export with the load date in YYYY-MM-DD format, franchise, driver, truck, cylinder counts, rent rate, and rent total.
- Franchise add/remove and trip removal.
- Central MRB totals, franchise allocations, returns, transfers, available-stock validation, and stock movement audit history for each cylinder size.
- Editable central MRB totals and effective-dated franchise rent rates, with before/after audit records when rates are edited.
- Truck records with FC, insurance, and pollution dates; enabled reminders are keyed to the truck, document, and expiry date and are scheduled exactly two calendar months before expiry.
- Installable PWA with a cached app shell for offline access after the first visit.
- Browser `localStorage` persistence on this device.
- Responsive layout designed for phones and tablets.

## Data and backup

The sample screen starts with demonstration trips, franchises, and rent rates. Existing local data is migrated when this updated app is opened. Updates are saved in browser storage on this device; data is not synchronized between users or devices. Download trip CSVs and back up the browser profile before clearing site data.

## Optional mobile install

The hosted website can also be installed from a supported mobile browser using **Install app** or **Add to Home Screen**. The service worker caches the app shell; the first visit requires a network connection. Since the app has no server or push service, expiry reminders can be delivered only when the app is open on the scheduled reminder date. Browser notifications also require permission.

## Stock rules

Each trip load records total cylinders sent, MRB cylinders loaded, and MRB cylinders returned. MRB allocations reduce central available stock and increase the franchise holding; MRB returns reverse that movement. Transfers move a holding between franchises without changing central availability. Deleting a trip writes inverse movement records. Stock movements and rent edits are saved in the same local state document as their audit entries.

Before production use, confirm the stock rules and starting inventory with the business owner. Add authenticated cloud synchronization and backups if data must be shared between users or devices. The current app has no login or role-based permissions; browser storage is local to one device.

# MRB Transports

A responsive web app for managing LPG deliveries, MRB stock, trips, franchises, rent, and truck documents. GitHub Pages hosts the website; Supabase provides sign-in, shared data, and database-enforced section permissions.

## Deploy the website to GitHub Pages

The `main` branch deploys automatically with GitHub Actions.

1. In the repository, open **Settings → Pages** and set the source to **GitHub Actions**.
2. Under **Settings → Secrets and variables → Actions → Variables**, add:
   - `MRB_SUPABASE_URL`: the Supabase project URL.
   - `MRB_SUPABASE_PUBLISHABLE_KEY`: the project's publishable key (safe to use in a browser).
3. Push a commit or run **Deploy website to GitHub Pages** from the **Actions** tab.

The workflow builds only the browser app into `dist`. It does not publish Supabase migrations, Edge Function source, or local development files. To run locally, fill in `url` and `publishableKey` in `supabase-config.js`, then serve this folder from localhost with VS Code Live Server.

## Set up Supabase

Complete this one-time setup before signing in. GitHub Pages alone cannot provide authentication or shared data.

1. Create a Supabase project and open its **SQL Editor**. Run [`supabase/migrations/20261126000000_auth_and_section_permissions.sql`](./supabase/migrations/20261126000000_auth_and_section_permissions.sql), then [`supabase/migrations/20261126170000_username_auth.sql`](./supabase/migrations/20261126170000_username_auth.sql).
2. In Supabase **Authentication → Providers**, enable email/password authentication and disable public sign-ups. In **URL Configuration**, set the site URL and allowed redirect URL to `https://sathisiva.github.io/`.
3. Create the first administrator in **Authentication → Users** using the internal Auth email `sathi@users.mrb-transports.invalid` and a strong password; make sure the user is confirmed. This address is only an internal username mapping, not a real mailbox. In the SQL Editor, replace `sathi` below if you choose a different username, then run:

   ```sql
   insert into public.profiles (user_id, email, username, is_admin, permissions)
   select id, email, 'sathi', true, array['trips', 'stock', 'franchises', 'rents', 'trucks']::text[]
   from auth.users
   where lower(email) = lower('sathi@users.mrb-transports.invalid')
   on conflict (user_id) do update
   set email = excluded.email,
       username = excluded.username,
       is_admin = true,
       permissions = excluded.permissions;
   ```

4. Deploy the `manage-users` Edge Function from this repository using the Supabase CLI:

   ```powershell
   npx supabase login
   npx supabase link --project-ref ydvsvjbfcfbumdwjjqdr
   npx supabase secrets set APP_URL=https://sathisiva.github.io/
   npx supabase functions deploy manage-users
   ```

   Supabase supplies its project URL and server keys to Edge Functions. Keep the service-role key on Supabase only; never put it in this repository or GitHub Pages variables.
5. Add the project URL and publishable key as the GitHub Actions variables listed above, then enable GitHub Pages.

## Accounts and access

- Users sign in with a username and password. There is no public sign-up form; an administrator creates usernames, initial passwords, and section permissions from **Manage users**.
- Supabase Auth requires an email-shaped identity, so the app maps each username to a non-deliverable internal address ending in `@users.mrb-transports.invalid`. No email is sent or needed for routine account creation.
- Users can change their password while signed in. If they forget it, an administrator must set a new password from **Manage users**; there is no email-based recovery.
- The administrator grants view access per section: trips/load data, MRB stock, franchise records, rent, and truck documents. Users cannot edit business records; only administrators can.
- PostgreSQL row-level security protects each section. The browser only hides sections as a convenience; Supabase enforces access for database requests.
- Trip, rent, and stock records include only the franchise names needed to understand those records. Franchise contact details are available only to users with franchise access.
- The first administrator is created through the Supabase dashboard and the one-time SQL step above; the website never lets a user promote themselves.
- On the first administrator sign-in, if this browser has older saved app data and the shared database is empty, the app asks whether to import it. No data is uploaded without confirmation. Choosing not to import starts with empty shared records and leaves the old local copy on that browser.
- Admin changes sync to the shared Supabase database. Users see only the sections they were granted. Passwords are set directly by the administrator and can be changed by users after sign-in.

## Features

- A focused dashboard showing the latest trip by default, with a date filter and a table row for each franchise load, including loaded and empty-return counts for every cylinder size.
- Separate pages for trips, MRB stock, franchises, rent, and trucks. Administrator user access is kept in its own sidebar section.
- A trip can contain loads for multiple franchises with counts for 4, 12, 17, 21, and 33 Kg cylinders.
- Scan or upload one invoice image per franchise while adding a trip. The scan is accepted only when it reads the trip date, matching franchise, truck number, and at least one loaded cylinder quantity. It prefills those details; enter the driver, review the form, and save the trip. Empty returns are set to zero. Images are processed on the device, never uploaded or saved, and cleared from the app after scanning.
- Central MRB totals, franchise allocations, returns, transfers, stock validation, and movement audit history.
- Effective-dated franchise rent rates and an audit of changes.
- Trip details, date filtering, and CSV export.
- Truck document dates and expiry reminders.
- Responsive layout and optional install as a Progressive Web App.

Invoice scanning loads Tesseract.js and its English language data from jsDelivr when first used, so an internet connection is required. OCR accuracy depends on the photo and invoice layout. Incomplete scans are rejected without changing trip fields; verify all accepted values and enter the driver before saving.

## Data, email, and backups

The shared business data is stored in the Supabase project, not in GitHub or browser storage. Configure Supabase backups and review its access and retention settings before production use. Truck notifications are browser notifications and require the app to be open on the reminder date.

The project has no application build dependencies. The website build requires Node.js and npm; deployment runs automatically on GitHub Actions.

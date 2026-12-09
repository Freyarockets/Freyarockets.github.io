# Secure Maqhaka complaints setup

The static complaint pages use Supabase for persistent private storage. Until the steps below are completed, the form intentionally does not submit complaints.

## 1. Configure Supabase

1. Create a Supabase project and keep its database and storage private.
2. Run `supabase/maqhaka-complaints.sql` in the Supabase SQL Editor.
3. Create an admin user in Supabase Authentication. In the Supabase dashboard, set that user's **app_metadata** to `{"role":"admin"}`. Do not use editable user metadata for authorization. Sign out/in after changing the role so the JWT refreshes.
4. Copy `maqhaka-supabase-config.example.js` to `maqhaka-supabase-config.js` and set the project URL and publishable/anon key. This public key belongs in frontend code; never put the service-role key there.
5. Deploy the Edge Function from the repository root with the Supabase CLI: `supabase functions deploy submit-complaint`.
6. Configure function secrets: `APP_ORIGIN` must exactly equal the deployed website origin (for example `https://YOUR_ACCOUNT.github.io`), and `RATE_LIMIT_SECRET` must be a long random secret. The hosted function receives `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` from Supabase. Never commit secrets.
7. Ensure Edge Function JWT verification is enabled. The function only accepts the configured site origin and limits each IP hash to 5 submissions per hour.

The form accepts up to 100 JPG/PNG/WebP photos, at most 5 MB each and 50 MB combined per complaint. The bucket is private; only users with the trusted `app_metadata.role=admin` claim can read complaint rows and images. The public can submit via the Edge Function but cannot query stored complaints. Configure project backups/retention and review local privacy requirements before collecting personal information.

## 2. Verify access controls

- Submit a test complaint with no photos and with a few photos.
- Confirm unauthenticated queries to `maqhaka_complaints` and the private storage bucket are denied.
- Confirm a non-admin authenticated user cannot read or update complaints.
- Confirm the designated admin can sign in at `admin.html`, view complaints, and update status.
- Do not use a service-role key in the browser or a public GitHub Issue for private complaints.

# Supabase migration (stage 1 of the plan)

**The app still runs on SQLite.** server.js has not been converted yet.

## Set up
1. In the Supabase SQL Editor, run `supabase/migrations/001_schema.sql`, then `002_subjects.sql`.
2. Add your confirmed student domain (the part after @):
   `insert into allowed_domains values ('your-domain-here');`
3. Authentication settings: require email confirmation, OTP length 6, expiry 600 seconds,
   and put `{{ .Token }}` in the "Confirm signup" email template. Set up custom SMTP to send to students.
4. Copy `.env.example` to `.env` and fill in the two values.

## Next
1. server.js + db.js: Supabase queries and Supabase Auth, OTP screen, delete SQLite.
2. Verified-only access and profile completion fields.
3. Request messages, report and block UI.
4. Admin routes, rate limits, security headers, tests.

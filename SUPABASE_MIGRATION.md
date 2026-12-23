# Supabase migration (stage 1 of the plan)

The app now runs on Supabase. Start it with `npm start`.

## Set up
1. In the Supabase SQL Editor, run `supabase/migrations/001_schema.sql`, then `002_subjects.sql`.
2. Add your confirmed student domain (the part after @):
   `insert into allowed_domains values ('your-domain-here');`
3. Authentication settings: require email confirmation, OTP length 6, expiry 600 seconds,
   and put `{{ .Token }}` in the "Confirm signup" email template. Set up custom SMTP to send to students.
4. Copy `.env.example` to `.env` and fill in the two values.

## Still to do
Verified badge, profile completion indicator, report and block screens, admin moderation, tests, README update.

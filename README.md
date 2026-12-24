# CommonRoom

A study partner web app for COMSATS University students. Find classmates who share your subjects and free time, and send them a study request.

## Features

- Sign up with an approved university email and verify it with a 6-digit code
- Study directory with search and filters (subject, day, shared subjects)
- Send, accept, decline and cancel study requests
- View accepted study partners and their emails
- Profile with subjects and weekly free hours

## Safety rules

- Only approved email domains can register
- A complete profile is required to send requests
- At most 5 pending requests, and 20 new requests per day
- One pending request per student
- 7-day wait after a rejected request
- Rate limits on login, signup and code entry
- Row Level Security on the database

## Tech stack

HTML, CSS and JavaScript on the frontend, Node.js on the backend, and Supabase (PostgreSQL and Auth) for data and login.

## Setup

1. Install the packages:
   ```
   npm install
   ```
2. Create a Supabase project. In the SQL Editor, run `supabase/migrations/001_schema.sql`, then `002_subjects.sql`.
3. Allow your university domain:
   ```sql
   insert into allowed_domains values ('cuiwah.edu.pk');
   ```
4. In Supabase Authentication:
   - Turn on **Confirm email**
   - Set the email OTP length to 6 and expiry to 600 seconds
   - Set up custom SMTP
   - Add `{{ .Token }}` to the **Confirm signup** email template
5. Copy `.env.example` to `.env` and add your values:
   ```
   SUPABASE_URL=
   SUPABASE_SECRET_KEY=
   ```
   Never commit `.env`.
6. Start the app:
   ```
   npm start
   ```
   Then open http://localhost:3000

## Demo data

After creating and verifying your account:

```
node --env-file=.env seed.js your-email@cuiwah.edu.pk
node --env-file=.env seed.js --remove
```

## Project structure

| Path | Purpose |
|---|---|
| `server.js` | API routes and access rules |
| `supabaseClient.js` | Supabase connection |
| `public/` | Pages, styles and browser script |
| `supabase/migrations/` | Database tables, security rules and courses |
| `seed.js` | Adds or removes demo data |

## Deployment

Serve the app over HTTPS and set `NODE_ENV=production`.

## Not built yet

- Report and block screens
- Admin moderation panel
- Verified badge and profile completion indicator
- Automated tests
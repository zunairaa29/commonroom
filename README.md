# CommonRoom — University Study Partner Finder

A lightweight web app that helps university students find study partners with shared courses and overlapping weekly availability.

Built with **zero external packages** — just Node.js (built-in `node:http`, `node:sqlite`, `node:crypto`) and plain HTML, CSS, and JavaScript.

## Features

- **Student accounts & profiles** — Register with university email, set major, year, study note, and preferred campus study spot.
- **Subjects & availability** — Pick courses grouped by department (or add a new course to the shared catalog) and click blocks on a weekly Mon–Sun timetable.
- **Study partner directory** — Automatically ranks students by shared courses and overlapping time slots, with search, subject, day, and shared-only filters.
- **Study requests** — Send a request for a specific subject with a suggested time and short note.
- **Accept or decline** — Manage incoming requests, cancel pending sent requests, and view connected partners' university emails once accepted.

## How to run

Requires **Node.js 22.5+** (tested on Node.js v26).

```bash
node server.js
```

Then open **http://localhost:3000** in your browser.

On first launch, a SQLite database is created automatically at `data/study.db` and seeded with sample courses, 10 student profiles, and a few sample requests.

Sample account for trying it out:
- **Email:** `hannah.park@campus.edu`
- **Password:** `study1234`

(You can also register a brand-new student account directly on the page.)

## Project structure

```text
├── server.js          # HTTP server, sessions, REST API routes, static files
├── db.js              # SQLite schema, password hashing, and seed data
├── package.json       # Minimal metadata (zero dependencies)
├── data/
│   └── study.db       # SQLite database (auto-created on startup)
└── public/
    ├── index.html     # Semantic HTML layout and request modal
    ├── styles.css     # Custom editorial stylesheet
    └── app.js         # Plain client-side JS using fetch()
```

## Database schema (`data/study.db`)

- **`users`** — `id`, `name`, `email`, `password_hash`, `major`, `year`, `bio`, `study_spot`, `availability` (JSON array of slots like `Mon-evening`), `created_at`
- **`subjects`** — `id`, `code`, `name`, `department`
- **`user_subjects`** — `user_id`, `subject_id` (many-to-many link between students and subjects)
- **`study_requests`** — `id`, `sender_id`, `receiver_id`, `subject_id`, `proposed_time`, `message`, `status` (`pending` / `accepted` / `rejected`), `created_at`, `updated_at`
- **`sessions`** — `token`, `user_id`, `created_at`

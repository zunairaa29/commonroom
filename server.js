// server.js - Lightweight HTTP server + REST API + static file serving.
// Uses only built-in Node.js modules so anyone can run it with `node server.js`.

const http = require('node:http'); // Load Node's built-in HTTP module so we can create a web server
const fs = require('node:fs'); // Load the built-in file system module so we can read files from disk
const path = require('node:path'); // Load the built-in path module for safely building file paths
const crypto = require('node:crypto'); // Load the built-in crypto module to generate random session tokens
const { db, hashPassword, verifyPassword } = require('./db'); // Import the database connection and password helpers from db.js

const PORT = Number(process.env.PORT) || 3000; // Use the PORT environment variable as a number, or fall back to 3000
const PUBLIC_DIR = path.join(__dirname, 'public'); // Absolute path of the "public" folder that holds the website files
const SESSION_COOKIE = 'cr_session'; // Name of the cookie that stores the login session token

const MIME_TYPES = { // Map of file extensions to the Content-Type header sent to the browser
  '.html': 'text/html; charset=utf-8', // HTML pages
  '.css': 'text/css; charset=utf-8', // Stylesheets
  '.js': 'application/javascript; charset=utf-8', // JavaScript files
  '.json': 'application/json; charset=utf-8', // JSON data files
  '.svg': 'image/svg+xml', // SVG images
  '.ico': 'image/x-icon' // Favicon icons
}; // End of the MIME_TYPES object

// --- Small HTTP helpers ---

function sendJson(res, status, data, headers = {}) { // Helper that replies with JSON: response object, status code, data, optional extra headers
  res.writeHead(status, { // Write the status code and the response headers
    'Content-Type': 'application/json; charset=utf-8', // Tell the browser the body is JSON
    'X-Content-Type-Options': 'nosniff', // Stop the browser from guessing a different content type
    ...headers // Spread in any extra headers (such as Set-Cookie) passed by the caller
  }); // End of the headers object and writeHead call
  res.end(JSON.stringify(data)); // Convert the data to a JSON string and finish the response
} // End of sendJson

function readJsonBody(req) { // Helper that reads the request body and parses it as JSON
  return new Promise((resolve, reject) => { // Return a Promise because the body arrives in pieces over time
    let raw = ''; // Accumulates the raw body text as chunks arrive
    req.on('data', (chunk) => { // Runs each time a new chunk of the body arrives
      raw += chunk; // Add the new chunk to the accumulated text
      if (raw.length > 1e6) { // If the body is bigger than about 1 million characters...
        reject(new Error('Request body too large.')); // ...fail the promise with a "too large" error
        req.destroy(); // ...and close the connection to stop receiving more data
      } // End of the size check
    }); // End of the 'data' listener
    req.on('end', () => { // Runs once the whole body has been received
      if (!raw) return resolve({}); // An empty body is treated as an empty object
      try { // Try to parse the text as JSON
        resolve(JSON.parse(raw)); // Success: give the parsed object back to the caller
      } catch { // Parsing failed because the text was not valid JSON
        reject(new Error('Invalid JSON body.')); // Fail the promise with an "invalid JSON" error
      } // End of try/catch
    }); // End of the 'end' listener
    req.on('error', reject); // If the request stream errors, reject the promise with that error
  }); // End of the Promise
} // End of readJsonBody

function parseCookies(req) { // Helper that turns the Cookie header into a plain object
  const header = req.headers.cookie || ''; // Get the raw Cookie header, or an empty string if there is none
  const cookies = {}; // Object that will hold the cookie names and values
  for (const part of header.split(';')) { // Cookies are separated by semicolons, so loop over each one
    const idx = part.indexOf('='); // Find where the name ends and the value begins
    if (idx === -1) continue; // Skip anything without an "=" sign because it is malformed
    const key = part.slice(0, idx).trim(); // The text before "=" is the cookie name (trimmed of spaces)
    const value = part.slice(idx + 1).trim(); // The text after "=" is the cookie value (trimmed of spaces)
    cookies[key] = decodeURIComponent(value); // Store the value, decoding any %-encoded characters
  } // End of the loop
  return cookies; // Return the finished cookie object
} // End of parseCookies

function buildSessionCookie(token, maxAgeSeconds = 60 * 60 * 24 * 14) { // Builds a Set-Cookie header value; default lifetime is 14 days in seconds
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}`; // Cookie valid on the whole site, hidden from JS (HttpOnly), limited cross-site sending (Lax), with an expiry
} // End of buildSessionCookie

function parseAvailability(raw) { // Helper that turns the stored availability JSON text into an array of strings
  try { // Try to parse; the stored text might be broken
    const parsed = JSON.parse(raw || '[]'); // Parse the text, using an empty list if the value is empty
    return Array.isArray(parsed) ? parsed.filter((v) => typeof v === 'string') : []; // Keep only string items if it is an array, otherwise return an empty array
  } catch { // Parsing failed
    return []; // Fall back to an empty availability list
  } // End of try/catch
} // End of parseAvailability

// --- Database query helpers ---

function getUserSubjects(userId) { // Helper that returns the list of subjects a user is studying
  return db // Start building the database query
    .prepare(`
      SELECT s.id, s.code, s.name, s.department
      FROM subjects s
      JOIN user_subjects us ON us.subject_id = s.id
      WHERE us.user_id = ?
      ORDER BY s.code ASC
    `) // End of the SQL text: picks subject columns linked to this user, sorted by course code
    .all(userId); // Run the query with the user id filling the "?" and return every matching row
} // End of getUserSubjects

function formatUser(row, options = {}) { // Converts a raw database user row into the safe object sent to the browser
  const { includeEmail = false } = options; // Read the includeEmail option, defaulting to false
  const user = { // Build the public version of the user
    id: row.id, // The user's id number
    name: row.name, // The user's full name
    major: row.major, // The user's field of study
    year: row.year, // The user's year (Freshman, Sophomore, etc.)
    bio: row.bio, // The user's short biography
    study_spot: row.study_spot, // The user's favourite place to study
    availability: parseAvailability(row.availability), // Turn the stored availability text into an array
    subjects: getUserSubjects(row.id), // Look up the subjects this user is studying
    created_at: row.created_at // When the account was created
  }; // End of the user object (note: password hash is deliberately left out)
  if (includeEmail) { // Only add the email when the caller explicitly asks for it
    user.email = row.email; // Attach the email address to the result
  } // End of the includeEmail check
  return user; // Return the finished user object
} // End of formatUser

function getAuthenticatedUser(req) { // Finds the logged-in user from the session cookie, or returns null
  const cookies = parseCookies(req); // Read all cookies from the request
  const token = cookies[SESSION_COOKIE]; // Pick out our session token cookie
  if (!token) return null; // No token means nobody is logged in

  const row = db // Start a query to look up the session
    .prepare(`
      SELECT u.*
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token = ?
    `) // End of the SQL text: finds the user who owns this session token
    .get(token); // Run the query with the token and get the first matching row (or undefined)

  return row ? { user: row, token } : null; // Return the user and token if found, otherwise null
} // End of getAuthenticatedUser

function createSession(userId) { // Creates a new login session for a user and returns its token
  const token = crypto.randomBytes(24).toString('hex'); // Generate 24 random bytes and write them as a 48-character hex string
  db.prepare('INSERT INTO sessions (token, user_id) VALUES (?, ?)').run(token, userId); // Save the token and user id in the sessions table
  return token; // Return the token so it can be put in a cookie
} // End of createSession

// --- Route handlers ---

async function handleApi(req, res, url) { // Main handler for every URL that starts with /api
  const method = req.method; // The HTTP method (GET, POST, ...)
  const pathname = url.pathname; // The path part of the URL, e.g. /api/stats

  // 1. Public summary stats for the signed-out bulletin view
  if (method === 'GET' && pathname === '/api/stats') { // Only handle GET requests to /api/stats
    const students = db.prepare('SELECT COUNT(*) AS count FROM users').get().count; // Count all registered students
    const subjects = db.prepare('SELECT COUNT(*) AS count FROM subjects').get().count; // Count all subjects
    const accepted = db // Start a query for accepted study requests
      .prepare("SELECT COUNT(*) AS count FROM study_requests WHERE status = 'accepted'") // SQL that counts requests whose status is accepted
      .get().count; // Run it and read the count number
    const sampleSubjects = db // Start a query for the most popular subjects
      .prepare(`
        SELECT s.code, s.name, COUNT(us.user_id) AS student_count
        FROM subjects s
        LEFT JOIN user_subjects us ON us.subject_id = s.id
        GROUP BY s.id
        ORDER BY student_count DESC, s.code ASC
        LIMIT 6
      `) // End of the SQL text: top 6 subjects by number of students, ties broken by code
      .all(); // Run the query and return all rows

    return sendJson(res, 200, { students, subjects, accepted, sampleSubjects }); // Reply with status 200 and the four stats
  } // End of the stats route

  // 2. Auth: register
  if (method === 'POST' && pathname === '/api/auth/register') { // Only handle POST requests to /api/auth/register
    const body = await readJsonBody(req); // Wait for and parse the JSON body
    const name = String(body.name || '').trim(); // Get the name as text with spaces trimmed
    const email = String(body.email || '').trim().toLowerCase(); // Get the email trimmed and lowercased for consistent matching
    const password = String(body.password || ''); // Get the password as text (not trimmed)
    const major = String(body.major || '').trim(); // Get the major as trimmed text
    const year = String(body.year || 'Freshman').trim(); // Get the year, defaulting to Freshman

    if (!name || name.length < 2) { // Name must exist and have at least 2 characters
      return sendJson(res, 400, { error: 'Please enter your full name.' }); // Reply 400 (bad request) with a message
    } // End of the name check
    if (!email || !email.includes('@')) { // Email must exist and contain an @ symbol
      return sendJson(res, 400, { error: 'Please enter a valid university email.' }); // Reply 400 with a message
    } // End of the email check
    if (password.length < 6) { // Password must be at least 6 characters
      return sendJson(res, 400, { error: 'Password must be at least 6 characters.' }); // Reply 400 with a message
    } // End of the password check

    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email); // Look for an existing user with the same email
    if (existing) { // If one was found...
      return sendJson(res, 409, { error: 'An account with this email already exists.' }); // ...reply 409 (conflict) because emails must be unique
    } // End of the duplicate check

    const passwordHash = hashPassword(password); // Hash the password so the plain text is never stored
    const result = db // Start the insert query
      .prepare(`
        INSERT INTO users (name, email, password_hash, major, year)
        VALUES (?, ?, ?, ?, ?)
      `) // End of the SQL text: adds a new row to the users table
      .run(name, email, passwordHash, major, year); // Run the insert, filling the five "?" placeholders in order

    const userId = Number(result.lastInsertRowid); // Get the id of the new user as a normal number
    const token = createSession(userId); // Log the new user in by creating a session
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId); // Re-read the full user row from the database

    return sendJson( // Send the response
      res, // The response object
      201, // Status 201 means "created"
      { user: formatUser(row, { includeEmail: true }) }, // Body: the new user's public data including their email
      { 'Set-Cookie': buildSessionCookie(token) } // Header: set the session cookie in the browser
    ); // End of sendJson call
  } // End of the register route

  // 3. Auth: login
  if (method === 'POST' && pathname === '/api/auth/login') { // Only handle POST requests to /api/auth/login
    const body = await readJsonBody(req); // Wait for and parse the JSON body
    const email = String(body.email || '').trim().toLowerCase(); // Get the email trimmed and lowercased
    const password = String(body.password || ''); // Get the password as text

    const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email); // Look up the user by email
    if (!row || !verifyPassword(password, row.password_hash)) { // If no user exists or the password does not match the stored hash...
      return sendJson(res, 401, { error: 'Incorrect email or password.' }); // ...reply 401 (unauthorized) with a vague message
    } // End of the credentials check

    const token = createSession(row.id); // Create a new session for this user
    return sendJson( // Send the response
      res, // The response object
      200, // Status 200 means "OK"
      { user: formatUser(row, { includeEmail: true }) }, // Body: the user's public data including their email
      { 'Set-Cookie': buildSessionCookie(token) } // Header: set the session cookie in the browser
    ); // End of sendJson call
  } // End of the login route

  // 4. Auth: logout
  if (method === 'POST' && pathname === '/api/auth/logout') { // Only handle POST requests to /api/auth/logout
    const auth = getAuthenticatedUser(req); // Find who is currently logged in, if anyone
    if (auth) { // If there is an active session...
      db.prepare('DELETE FROM sessions WHERE token = ?').run(auth.token); // ...delete it from the database
    } // End of the session check
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': buildSessionCookie('', 0) }); // Reply OK and expire the cookie immediately (max age 0)
  } // End of the logout route

  // 5. Public subjects list (used both signed-out and signed-in)
  if (method === 'GET' && pathname === '/api/subjects') { // Only handle GET requests to /api/subjects
    const rows = db // Start a query for all subjects
      .prepare(`
        SELECT s.id, s.code, s.name, s.department, COUNT(us.user_id) AS student_count
        FROM subjects s
        LEFT JOIN user_subjects us ON us.subject_id = s.id
        GROUP BY s.id
        ORDER BY s.department ASC, s.code ASC
      `) // End of the SQL text: every subject with its student count, sorted by department then code
      .all(); // Run the query and return all rows
    return sendJson(res, 200, { subjects: rows }); // Reply with the list of subjects
  } // End of the subjects route

  // --- Everything below requires a signed-in user ---
  const auth = getAuthenticatedUser(req); // Look up the logged-in user from the session cookie
  if (!auth) { // If nobody is logged in...
    return sendJson(res, 401, { error: 'Please sign in to continue.' }); // ...reply 401 (unauthorized) and stop
  } // End of the login check
  const currentUser = auth.user; // Keep the logged-in user's database row for the routes below

  // 6. Current user profile
  if (method === 'GET' && pathname === '/api/me') { // Only handle GET requests to /api/me
    const pendingIncoming = db // Start a query to count requests waiting for this user's answer
      .prepare("SELECT COUNT(*) AS count FROM study_requests WHERE receiver_id = ? AND status = 'pending'") // SQL: count pending requests sent TO this user
      .get(currentUser.id).count; // Run it with the user's id and read the count
    return sendJson(res, 200, { // Reply with status 200 and a JSON body
      user: formatUser(currentUser, { includeEmail: true }), // The user's own profile, including their email
      pendingIncoming // Number of pending incoming requests (shorthand for pendingIncoming: pendingIncoming)
    }); // End of the response
  } // End of the GET /api/me route

  if (method === 'PUT' && pathname === '/api/me') { // Only handle PUT requests to /api/me (profile update)
    const body = await readJsonBody(req); // Wait for and parse the JSON body
    const name = String(body.name || '').trim(); // Get the name as trimmed text
    const major = String(body.major || '').trim(); // Get the major as trimmed text
    const year = String(body.year || 'Freshman').trim(); // Get the year, defaulting to Freshman
    const bio = String(body.bio || '').trim().slice(0, 320); // Get the bio and cut it to at most 320 characters
    const studySpot = String(body.study_spot || '').trim().slice(0, 120); // Get the study spot and cut it to at most 120 characters

    if (!name || name.length < 2) { // Name must exist and have at least 2 characters
      return sendJson(res, 400, { error: 'Name must be at least 2 characters.' }); // Reply 400 with a message
    } // End of the name check

    const allowedYears = new Set(['Freshman', 'Sophomore', 'Junior', 'Senior', 'Graduate']); // The only year values we accept
    const safeYear = allowedYears.has(year) ? year : 'Freshman'; // Use the year if it is allowed, otherwise default to Freshman

    const availability = Array.isArray(body.availability) // Check that availability was sent as an array
      ? [...new Set(body.availability.filter((v) => typeof v === 'string' && v.length <= 24))] // Keep short strings only and remove duplicates
      : []; // If it was not an array, use an empty list

    const subjectIds = Array.isArray(body.subjectIds) // Check that subjectIds was sent as an array
      ? [...new Set(body.subjectIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))] // Convert to numbers, keep positive whole numbers, remove duplicates
      : []; // If it was not an array, use an empty list

    // The SQL below updates the user's profile columns for this user id
    db.prepare(`
      UPDATE users
      SET name = ?, major = ?, year = ?, bio = ?, study_spot = ?, availability = ?
      WHERE id = ?
    `).run(name, major, safeYear, bio, studySpot, JSON.stringify(availability), currentUser.id); // Run the update; availability is stored as JSON text

    // Replace the student's selected subjects inside user_subjects.
    db.prepare('DELETE FROM user_subjects WHERE user_id = ?').run(currentUser.id); // First remove all of this user's existing subject links
    const checkSubject = db.prepare('SELECT id FROM subjects WHERE id = ?'); // Prepared query to confirm a subject id really exists
    const insertLink = db.prepare( // Start preparing the query that links a user to a subject
      'INSERT OR IGNORE INTO user_subjects (user_id, subject_id) VALUES (?, ?)' // SQL: add the link, silently skipping duplicates
    ); // End of the insertLink preparation
    for (const sid of subjectIds) { // Loop over each chosen subject id
      if (checkSubject.get(sid)) { // Only continue if the subject exists in the database
        insertLink.run(currentUser.id, sid); // Link this user to that subject
      } // End of the existence check
    } // End of the loop

    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(currentUser.id); // Re-read the freshly updated user row
    return sendJson(res, 200, { user: formatUser(updated, { includeEmail: true }) }); // Reply with the updated profile
  } // End of the PUT /api/me route

  // 7. Add a custom subject
  if (method === 'POST' && pathname === '/api/subjects') { // Only handle POST requests to /api/subjects
    const body = await readJsonBody(req); // Wait for and parse the JSON body
    const code = String(body.code || '').trim().toUpperCase().slice(0, 16); // Course code: trimmed, uppercase, max 16 characters
    const name = String(body.name || '').trim().slice(0, 80); // Subject name: trimmed, max 80 characters
    const department = String(body.department || 'General').trim().slice(0, 40) || 'General'; // Department: trimmed, max 40 characters, "General" if empty

    if (!code || !name) { // Both code and name are required
      return sendJson(res, 400, { error: 'Both course code and subject name are required.' }); // Reply 400 with a message
    } // End of the required-fields check

    const existing = db.prepare('SELECT * FROM subjects WHERE code = ?').get(code); // Look for a subject with the same code
    if (existing) { // If one already exists...
      return sendJson(res, 409, { error: `${code} already exists in the catalog.` }); // ...reply 409 (conflict) naming the code
    } // End of the duplicate check

    const result = db // Start the insert query
      .prepare('INSERT INTO subjects (code, name, department) VALUES (?, ?, ?)') // SQL: add a new subject row
      .run(code, name, department); // Run the insert with the three values
    const created = db // Start a query to read back the new subject
      .prepare('SELECT id, code, name, department, 0 AS student_count FROM subjects WHERE id = ?') // SQL: get the subject and show 0 students for it
      .get(Number(result.lastInsertRowid)); // Run it with the id of the row just inserted

    return sendJson(res, 201, { subject: created }); // Reply 201 (created) with the new subject
  } // End of the POST /api/subjects route

  // 8. Find matching students
  if (method === 'GET' && pathname === '/api/students') { // Only handle GET requests to /api/students
    const q = (url.searchParams.get('q') || '').trim().toLowerCase(); // Search text from the URL, trimmed and lowercased
    const subjectIdFilter = Number(url.searchParams.get('subjectId') || 0); // Subject id filter from the URL (0 means no filter)
    const dayFilter = (url.searchParams.get('day') || '').trim(); // Day-of-week filter from the URL
    const sharedOnly = url.searchParams.get('sharedOnly') === 'true'; // True when the user wants only students who share a subject

    const mySubjects = getUserSubjects(currentUser.id); // The subjects the current user studies
    const mySubjectIds = new Set(mySubjects.map((s) => s.id)); // Just the ids, in a Set for fast lookup
    const myAvailability = new Set(parseAvailability(currentUser.availability)); // The current user's free time slots, in a Set

    // Fetch all requests involving the current user to show accurate button states.
    const myRequests = db // Start a query for this user's requests
      .prepare(`
        SELECT id, sender_id, receiver_id, subject_id, status
        FROM study_requests
        WHERE sender_id = ? OR receiver_id = ?
      `) // End of the SQL text: requests the user sent or received
      .all(currentUser.id, currentUser.id); // Run it, using the user id for both "?" placeholders

    const rows = db // Start a query for every other user
      .prepare('SELECT * FROM users WHERE id != ? ORDER BY name ASC') // SQL: all users except the current one, sorted by name
      .all(currentUser.id); // Run it with the current user's id

    const students = rows // Build the list of student cards from the rows
      .map((row) => { // Turn each user row into a richer object
        const subjects = getUserSubjects(row.id); // This student's subjects
        const availability = parseAvailability(row.availability); // This student's free time slots
        const sharedSubjects = subjects.filter((s) => mySubjectIds.has(s.id)); // Subjects both of us study
        const sharedSlots = availability.filter((slot) => myAvailability.has(slot)); // Time slots when both of us are free

        const relatedRequests = myRequests.filter( // Find requests between me and this student
          (r) => r.sender_id === row.id || r.receiver_id === row.id // Keep requests where this student is the sender or receiver
        ); // End of the filter
        const isConnected = relatedRequests.some((r) => r.status === 'accepted'); // True if any request between us was accepted
        const incomingPending = relatedRequests.find( // Find a pending request that this student sent to me
          (r) => r.receiver_id === currentUser.id && r.status === 'pending' // I am the receiver and it is still pending
        ); // End of the find
        const outgoingPending = relatedRequests.find( // Find a pending request that I sent to this student
          (r) => r.sender_id === currentUser.id && r.status === 'pending' // I am the sender and it is still pending
        ); // End of the find

        let relation = 'none'; // Default relationship: no requests at all
        if (isConnected) relation = 'connected'; // Already study partners
        else if (incomingPending) relation = 'incoming_pending'; // They asked me and I have not answered
        else if (outgoingPending) relation = 'outgoing_pending'; // I asked them and they have not answered

        return { // The object sent to the browser for this student
          id: row.id, // Student id
          name: row.name, // Student name
          major: row.major, // Student major
          year: row.year, // Student year
          bio: row.bio, // Student bio
          study_spot: row.study_spot, // Preferred study place
          availability, // All free time slots (shorthand property)
          subjects, // All subjects (shorthand property)
          sharedSubjects, // Subjects in common with me (shorthand property)
          sharedSlots, // Time slots in common with me (shorthand property)
          matchCount: sharedSubjects.length, // How many subjects we share
          overlapCount: sharedSlots.length, // How many time slots we share
          relation, // Request relationship status (shorthand property)
          // Share email only after a study request is accepted.
          email: isConnected ? row.email : null // Reveal the email only if we are connected, otherwise null
        }; // End of the returned object
      }) // End of the map
      .filter((student) => { // Now remove students who do not match the search filters
        if (sharedOnly && student.matchCount === 0) return false; // Drop students with no shared subject when sharedOnly is on
        if (subjectIdFilter > 0 && !student.subjects.some((s) => s.id === subjectIdFilter)) { // If filtering by subject and the student lacks it...
          return false; // ...drop this student
        } // End of the subject filter
        if (dayFilter && !student.availability.some((slot) => slot.startsWith(`${dayFilter}-`))) { // If filtering by day and no slot starts with that day...
          return false; // ...drop this student
        } // End of the day filter
        if (q) { // If there is search text
          const haystack = [ // Build one big text block of searchable fields
            student.name, // Include the name
            student.major, // Include the major
            student.year, // Include the year
            student.bio, // Include the bio
            student.study_spot, // Include the study spot
            ...student.subjects.map((s) => `${s.code} ${s.name}`) // Include each subject as "CODE Name"
          ] // End of the array of fields
            .join(' ') // Join all fields into one string separated by spaces
            .toLowerCase(); // Lowercase it so the search ignores case
          if (!haystack.includes(q)) return false; // Drop the student if the search text is not found
        } // End of the text search
        return true; // The student passed every filter, so keep them
      }) // End of the filter
      .sort((a, b) => { // Sort the best matches first
        if (b.matchCount !== a.matchCount) return b.matchCount - a.matchCount; // More shared subjects comes first
        if (b.overlapCount !== a.overlapCount) return b.overlapCount - a.overlapCount; // Then more shared time slots
        return a.name.localeCompare(b.name); // Finally sort alphabetically by name
      }); // End of the sort

    return sendJson(res, 200, { students }); // Reply with the filtered, sorted students
  } // End of the GET /api/students route

  // 9. Study requests (incoming, outgoing, connected partners)
  if (method === 'GET' && pathname === '/api/requests') { // Only handle GET requests to /api/requests
    const myAvailability = new Set(parseAvailability(currentUser.availability)); // The current user's free time slots

    const incoming = db // Start a query for requests sent TO this user
      .prepare(`
        SELECT
          sr.id, sr.subject_id, sr.proposed_time, sr.message, sr.status, sr.created_at, sr.updated_at,
          u.id AS user_id, u.name, u.email, u.major, u.year, u.study_spot, u.availability,
          s.code AS subject_code, s.name AS subject_name
        FROM study_requests sr
        JOIN users u ON u.id = sr.sender_id
        JOIN subjects s ON s.id = sr.subject_id
        WHERE sr.receiver_id = ?
        ORDER BY CASE sr.status WHEN 'pending' THEN 0 WHEN 'accepted' THEN 1 ELSE 2 END, sr.created_at DESC
      `) // End of the SQL text: requests to me with sender and subject details, pending first, then accepted, then newest
      .all(currentUser.id) // Run the query with the current user's id
      .map((row) => { // Reshape each row into the format the browser expects
        const availability = parseAvailability(row.availability); // The sender's free time slots
        return { // The reshaped request
          id: row.id, // Request id
          subject_id: row.subject_id, // Subject id
          subject_code: row.subject_code, // Subject code
          subject_name: row.subject_name, // Subject name
          proposed_time: row.proposed_time, // Time suggested for studying
          message: row.message, // Message from the sender
          status: row.status, // pending, accepted or rejected
          created_at: row.created_at, // When the request was made
          person: { // The other person involved (the sender)
            id: row.user_id, // Their user id
            name: row.name, // Their name
            email: row.status === 'accepted' ? row.email : null, // Show their email only once accepted
            major: row.major, // Their major
            year: row.year, // Their year
            study_spot: row.study_spot, // Their study spot
            availability, // Their free time slots (shorthand property)
            sharedSlots: availability.filter((slot) => myAvailability.has(slot)) // Slots when both of us are free
          } // End of the person object
        }; // End of the reshaped request
      }); // End of the map

    const sent = db // Start a query for requests sent BY this user
      .prepare(`
        SELECT
          sr.id, sr.subject_id, sr.proposed_time, sr.message, sr.status, sr.created_at, sr.updated_at,
          u.id AS user_id, u.name, u.email, u.major, u.year, u.study_spot, u.availability,
          s.code AS subject_code, s.name AS subject_name
        FROM study_requests sr
        JOIN users u ON u.id = sr.receiver_id
        JOIN subjects s ON s.id = sr.subject_id
        WHERE sr.sender_id = ?
        ORDER BY CASE sr.status WHEN 'pending' THEN 0 WHEN 'accepted' THEN 1 ELSE 2 END, sr.created_at DESC
      `) // End of the SQL text: requests from me with receiver and subject details, pending first, then accepted, then newest
      .all(currentUser.id) // Run the query with the current user's id
      .map((row) => { // Reshape each row into the format the browser expects
        const availability = parseAvailability(row.availability); // The receiver's free time slots
        return { // The reshaped request
          id: row.id, // Request id
          subject_id: row.subject_id, // Subject id
          subject_code: row.subject_code, // Subject code
          subject_name: row.subject_name, // Subject name
          proposed_time: row.proposed_time, // Time suggested for studying
          message: row.message, // Message from the sender
          status: row.status, // pending, accepted or rejected
          created_at: row.created_at, // When the request was made
          person: { // The other person involved (the receiver)
            id: row.user_id, // Their user id
            name: row.name, // Their name
            email: row.status === 'accepted' ? row.email : null, // Show their email only once accepted
            major: row.major, // Their major
            year: row.year, // Their year
            study_spot: row.study_spot, // Their study spot
            availability, // Their free time slots (shorthand property)
            sharedSlots: availability.filter((slot) => myAvailability.has(slot)) // Slots when both of us are free
          } // End of the person object
        }; // End of the reshaped request
      }); // End of the map

    // Combine accepted requests into a unique connected partners list.
    const partnerMap = new Map(); // Map from partner id to partner info, so each partner appears once
    const acceptedRows = [...incoming, ...sent].filter((r) => r.status === 'accepted'); // Merge both lists and keep only accepted requests
    for (const reqRow of acceptedRows) { // Loop over each accepted request
      const pid = reqRow.person.id; // The partner's user id
      if (!partnerMap.has(pid)) { // If we have not seen this partner yet...
        partnerMap.set(pid, { // ...add them to the map
          ...reqRow.person, // Copy all the person's fields
          subjects: [], // Start an empty list of shared subjects
          since: reqRow.created_at, // Remember when the connection started
          note: reqRow.proposed_time // Keep the proposed time as a note
        }); // End of the new partner entry
      } // End of the "not seen yet" check
      const entry = partnerMap.get(pid); // Get the partner's entry (new or existing)
      if (!entry.subjects.some((s) => s.code === reqRow.subject_code)) { // If this subject is not in their list yet...
        entry.subjects.push({ code: reqRow.subject_code, name: reqRow.subject_name }); // ...add it
      } // End of the subject check
    } // End of the loop

    return sendJson(res, 200, { // Reply with status 200 and a JSON body
      incoming, // Requests sent to me
      sent, // Requests I sent
      partners: [...partnerMap.values()], // The unique list of connected partners
      pendingIncoming: incoming.filter((r) => r.status === 'pending').length // How many incoming requests are still pending
    }); // End of the response
  } // End of the GET /api/requests route

  // 10. Create a study request
  if (method === 'POST' && pathname === '/api/requests') { // Only handle POST requests to /api/requests
    const body = await readJsonBody(req); // Wait for and parse the JSON body
    const receiverId = Number(body.receiverId); // Who the request is for, as a number
    const subjectId = Number(body.subjectId); // Which subject it is about, as a number
    const proposedTime = String(body.proposedTime || '').trim().slice(0, 80); // Suggested study time, trimmed, max 80 characters
    const message = String(body.message || '').trim().slice(0, 400); // Optional message, trimmed, max 400 characters

    if (!receiverId || receiverId === currentUser.id) { // Receiver must exist and cannot be yourself
      return sendJson(res, 400, { error: 'Invalid recipient.' }); // Reply 400 with a message
    } // End of the recipient check
    const receiver = db.prepare('SELECT id FROM users WHERE id = ?').get(receiverId); // Look up the receiver in the database
    if (!receiver) { // If no such user exists...
      return sendJson(res, 404, { error: 'Student not found.' }); // ...reply 404 (not found)
    } // End of the receiver check
    const subject = db.prepare('SELECT id, code FROM subjects WHERE id = ?').get(subjectId); // Look up the subject in the database
    if (!subject) { // If no such subject exists...
      return sendJson(res, 400, { error: 'Please select a valid subject.' }); // ...reply 400 with a message
    } // End of the subject check

    const duplicate = db // Start a query to find an identical pending request
      .prepare(`
        SELECT id FROM study_requests
        WHERE sender_id = ? AND receiver_id = ? AND subject_id = ? AND status = 'pending'
      `) // End of the SQL text: a pending request from me to this student for this subject
      .get(currentUser.id, receiverId, subjectId); // Run it with sender, receiver and subject
    if (duplicate) { // If one already exists...
      return sendJson(res, 409, { // ...reply 409 (conflict)
        error: `You already have a pending request with this student for ${subject.code}.` // Error message naming the subject code
      }); // End of the response
    } // End of the duplicate check

    const result = db // Start the insert query
      .prepare(`
        INSERT INTO study_requests (sender_id, receiver_id, subject_id, proposed_time, message, status)
        VALUES (?, ?, ?, ?, ?, 'pending')
      `) // End of the SQL text: adds a new request row with status pending
      .run(currentUser.id, receiverId, subjectId, proposedTime, message); // Run the insert filling the five "?" placeholders

    return sendJson(res, 201, { id: Number(result.lastInsertRowid), status: 'pending' }); // Reply 201 (created) with the new request id
  } // End of the POST /api/requests route

  // 11. Accept or reject an incoming study request
  const patchMatch = pathname.match(/^\/api\/requests\/(\d+)$/); // Match URLs like /api/requests/12 and capture the number
  if (method === 'PATCH' && patchMatch) { // Only handle PATCH requests that matched that URL pattern
    const requestId = Number(patchMatch[1]); // The request id taken from the URL
    const body = await readJsonBody(req); // Wait for and parse the JSON body
    const status = String(body.status || ''); // The new status sent by the browser

    if (status !== 'accepted' && status !== 'rejected') { // Only these two answers are allowed
      return sendJson(res, 400, { error: 'Status must be accepted or rejected.' }); // Reply 400 with a message
    } // End of the status check

    const existing = db.prepare('SELECT * FROM study_requests WHERE id = ?').get(requestId); // Load the request from the database
    if (!existing) { // If it does not exist...
      return sendJson(res, 404, { error: 'Request not found.' }); // ...reply 404 (not found)
    } // End of the existence check
    if (existing.receiver_id !== currentUser.id) { // Only the receiver may answer
      return sendJson(res, 403, { error: 'Only the recipient can respond to this request.' }); // Reply 403 (forbidden)
    } // End of the ownership check
    if (existing.status !== 'pending') { // It must still be waiting for an answer
      return sendJson(res, 400, { error: 'This request has already been answered.' }); // Reply 400 with a message
    } // End of the pending check

    // The SQL below sets the new status and records the update time for this request
    db.prepare(`
      UPDATE study_requests
      SET status = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(status, requestId); // Run the update with the new status and the request id

    return sendJson(res, 200, { id: requestId, status }); // Reply with the request id and its new status
  } // End of the PATCH route

  // 12. Cancel a sent pending request
  if (method === 'DELETE' && patchMatch) { // Only handle DELETE requests that matched the /api/requests/:id pattern
    const requestId = Number(patchMatch[1]); // The request id taken from the URL
    const existing = db.prepare('SELECT * FROM study_requests WHERE id = ?').get(requestId); // Load the request from the database
    if (!existing) { // If it does not exist...
      return sendJson(res, 404, { error: 'Request not found.' }); // ...reply 404 (not found)
    } // End of the existence check
    if (existing.sender_id !== currentUser.id) { // Only the sender may cancel
      return sendJson(res, 403, { error: 'You can only cancel requests you sent.' }); // Reply 403 (forbidden)
    } // End of the ownership check
    if (existing.status !== 'pending') { // Only pending requests can be canceled
      return sendJson(res, 400, { error: 'Only pending requests can be canceled.' }); // Reply 400 with a message
    } // End of the pending check

    db.prepare('DELETE FROM study_requests WHERE id = ?').run(requestId); // Delete the request from the database
    return sendJson(res, 200, { ok: true }); // Reply that the cancel succeeded
  } // End of the DELETE route

  return sendJson(res, 404, { error: 'API endpoint not found.' }); // No route matched, so reply 404
} // End of handleApi

// --- Static file server ---

function serveStatic(req, res, pathname) { // Serves files from the public folder
  let filePath = pathname === '/' ? '/index.html' : pathname; // The home page "/" maps to index.html; otherwise use the requested path
  filePath = path.normalize(filePath).replace(/^(\.\.(\/|\\|$))+/, ''); // Clean the path and strip leading "../" pieces to block directory traversal
  const fullPath = path.join(PUBLIC_DIR, filePath); // Build the full path on disk inside the public folder

  if (!fullPath.startsWith(PUBLIC_DIR)) { // Safety check: the final path must still be inside the public folder
    res.writeHead(403); // Send status 403 (forbidden)
    res.end('Forbidden'); // Send a short message and finish
    return; // Stop here
  } // End of the safety check

  fs.readFile(fullPath, (err, content) => { // Read the file from disk, then run this callback with an error or the file content
    if (err) { // The file could not be read
      // Fallback to index.html for client routes like /requests or /profile
      if (err.code === 'ENOENT' && !path.extname(filePath)) { // File not found and the path has no extension (looks like a page route)
        fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (indexErr, html) => { // Read index.html instead
          if (indexErr) { // Even index.html could not be read
            res.writeHead(404); // Send status 404 (not found)
            res.end('Not found'); // Send a short message and finish
            return; // Stop here
          } // End of the index.html error check
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); // Send status 200 with an HTML content type
          res.end(html); // Send the index.html content
        }); // End of the inner readFile
        return; // Stop here so we do not also send a 404
      } // End of the fallback check
      res.writeHead(404); // Any other error: send status 404
      res.end('Not found'); // Send a short message and finish
      return; // Stop here
    } // End of the error check

    const ext = path.extname(fullPath); // Get the file extension, such as ".css"
    res.writeHead(200, { // Send status 200 with headers
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream', // Use the matching content type, or a generic binary type if unknown
      'X-Content-Type-Options': 'nosniff' // Stop the browser from guessing a different content type
    }); // End of the headers
    res.end(content); // Send the file content
  }); // End of the readFile callback
} // End of serveStatic

// --- Start server ---

const server = http.createServer(async (req, res) => { // Create the HTTP server; this function runs for every incoming request
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`); // Parse the request URL into an object (a base is needed because req.url is only a path)

  try { // Catch any error thrown while handling the request
    if (url.pathname.startsWith('/api/')) { // URLs starting with /api/ are API calls
      await handleApi(req, res, url); // Let the API handler deal with it
    } else { // Everything else is a normal file request
      serveStatic(req, res, url.pathname); // Serve a file from the public folder
    } // End of the API/static branch
  } catch (err) { // Something went wrong
    console.error('Server error:', err); // Print the error in the server console
    if (!res.headersSent) { // Only reply if a response has not already started
      sendJson(res, 500, { error: err.message || 'Internal server error.' }); // Reply 500 (server error) with a message
    } // End of the headersSent check
  } // End of try/catch
}); // End of createServer

server.listen(PORT, () => { // Start listening for connections on the chosen port
  console.log(`CommonRoom is running at http://localhost:${PORT}`); // Print the address to the console once the server is ready
}); // End of the listen callback

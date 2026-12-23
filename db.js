// db.js - SQLite setup, schema, and initial sample data using Node's built-in node:sqlite.
// (Comment above: describes the purpose of this whole file.)

// Load Node's file system module so we can create folders.
const fs = require('node:fs');
// Load Node's path module so we can build file paths safely on any OS.
const path = require('node:path');
// Load Node's crypto module for password hashing and random salts.
const crypto = require('node:crypto');
// Load the built-in synchronous SQLite database class.
const { DatabaseSync } = require('node:sqlite');

// Folder (next to this file) where the database file will be stored.
const DATA_DIR = path.join(__dirname, 'data');
// Full path of the SQLite database file inside that folder.
const DB_PATH = path.join(DATA_DIR, 'study.db');

// Ensure the /data folder exists before opening the SQLite file.
// Create the folder (and any parents); do nothing if it already exists.
fs.mkdirSync(DATA_DIR, { recursive: true });

// Open (or create) the SQLite database file and keep the connection in `db`.
const db = new DatabaseSync(DB_PATH);

// Enable foreign keys so related rows stay consistent.
// Turn on foreign key enforcement (SQLite has it off by default).
db.exec('PRAGMA foreign_keys = ON;');
// Use write-ahead logging for better read/write concurrency.
db.exec('PRAGMA journal_mode = WAL;');

// Password hashing helpers (salted scrypt from Node's built-in crypto module).
// Function that turns a plain password into a storable salted hash.
function hashPassword(password) {
  // Make 16 random bytes and write them as hex text: this is the unique salt.
  const salt = crypto.randomBytes(16).toString('hex');
  // Run scrypt on the password + salt to get a 64-byte key, as hex text.
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  // Return "salt:hash" as one string so both parts are stored together.
  return `${salt}:${derived}`;
// End of hashPassword.
}

// Function that checks a typed password against a stored "salt:hash" string.
function verifyPassword(password, storedHash) {
  // Split the stored value into the salt and the hex key.
  const [salt, keyHex] = String(storedHash).split(':');
  // If either part is missing, the stored value is invalid, so fail.
  if (!salt || !keyHex) return false;
  // Hash the typed password using the same salt and settings.
  const derived = crypto.scryptSync(password, salt, 64);
  // Convert the stored hex key back into raw bytes.
  const stored = Buffer.from(keyHex, 'hex');
  // If the lengths differ the hashes cannot match (and timingSafeEqual would throw).
  if (derived.length !== stored.length) return false;
  // Compare the two hashes in constant time to avoid timing attacks.
  return crypto.timingSafeEqual(derived, stored);
// End of verifyPassword.
}

// Create the database tables if they do not exist yet.
// Function that creates all tables on startup.
function initSchema() {
  // Notes on the SQL string below (comments cannot go inside the string itself):
  // - CREATE TABLE users: one row per student account.
  //   - id: auto-incrementing unique primary key.
  //   - name: required display name.
  //   - email: required and must be unique (used for login).
  //   - password_hash: required salted hash, never the plain password.
  //   - major: required text, defaults to empty.
  //   - year: required text (e.g. Junior), defaults to 'Freshman'.
  //   - bio: required text, defaults to empty.
  //   - study_spot: required text, defaults to empty.
  //   - availability: JSON array stored as text, defaults to '[]'.
  //   - created_at: timestamp filled in automatically with the current time.
  // - CREATE TABLE subjects: the list of courses students can pick.
  //   - id: auto-incrementing primary key.
  //   - code: unique course code like 'CS 101'.
  //   - name: course title.
  //   - department: grouping label, defaults to 'General'.
  // - CREATE TABLE user_subjects: links users to the subjects they study (many-to-many).
  //   - user_id / subject_id: both required.
  //   - PRIMARY KEY (user_id, subject_id): prevents duplicate pairs.
  //   - Both FOREIGN KEYs point to the parent tables and delete the link if the parent is deleted.
  // - CREATE TABLE study_requests: invitations from one student to another.
  //   - id: auto-incrementing primary key.
  //   - sender_id / receiver_id: the two users involved.
  //   - subject_id: the subject to study.
  //   - proposed_time / message: free text, default to empty.
  //   - status: must be 'pending', 'accepted' or 'rejected' (CHECK), defaults to 'pending'.
  //   - created_at / updated_at: automatic timestamps.
  //   - Three FOREIGN KEYs tie it to users and subjects, deleting the request if they are deleted.
  // - CREATE TABLE sessions: login sessions.
  //   - token: unique random string that identifies a login.
  //   - user_id: which user owns it.
  //   - created_at: automatic timestamp.
  //   - FOREIGN KEY: removes the session if the user is deleted.
  // Run all the CREATE TABLE statements below in one go.
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      major TEXT NOT NULL DEFAULT '',
      year TEXT NOT NULL DEFAULT 'Freshman',
      bio TEXT NOT NULL DEFAULT '',
      study_spot TEXT NOT NULL DEFAULT '',
      availability TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS subjects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      department TEXT NOT NULL DEFAULT 'General'
    );

    CREATE TABLE IF NOT EXISTS user_subjects (
      user_id INTEGER NOT NULL,
      subject_id INTEGER NOT NULL,
      PRIMARY KEY (user_id, subject_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS study_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sender_id INTEGER NOT NULL,
      receiver_id INTEGER NOT NULL,
      subject_id INTEGER NOT NULL,
      proposed_time TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (receiver_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `); // End of the SQL string and the exec call.
// End of initSchema.
}

// Seed realistic subjects, student profiles, and a few sample requests on first run.
// Function that fills an empty database with demo data.
function seedDatabase() {
  // Count how many subjects already exist.
  const existingSubjects = db.prepare('SELECT COUNT(*) AS count FROM subjects').get();
  // Only insert subjects if the table is empty (first run).
  if (existingSubjects.count === 0) {
    // Prepare a reusable INSERT statement for one subject.
    const insertSubject = db.prepare(
      // SQL with 3 placeholders: code, name, department.
      'INSERT INTO subjects (code, name, department) VALUES (?, ?, ?)'
    // End of the prepare call.
    );

    // Start the list of sample subjects: [code, name, department].
    const subjects = [
      ['CS 101', 'Introduction to Programming', 'Computer Science'], // Computer Science subject
      ['CS 201', 'Data Structures & Algorithms', 'Computer Science'], // Computer Science subject
      ['CS 240', 'Database Systems', 'Computer Science'], // Computer Science subject
      ['CS 310', 'Operating Systems', 'Computer Science'], // Computer Science subject
      ['MATH 152', 'Calculus II', 'Mathematics'], // Mathematics subject
      ['MATH 221', 'Linear Algebra', 'Mathematics'], // Mathematics subject
      ['STAT 200', 'Probability & Statistics', 'Mathematics'], // Mathematics subject
      ['PHYS 180', 'Classical Mechanics', 'Physics & Sciences'], // Physics & Sciences subject
      ['CHEM 110', 'General Chemistry', 'Physics & Sciences'], // Physics & Sciences subject
      ['BIO 125', 'Cell Biology', 'Physics & Sciences'], // Physics & Sciences subject
      ['ECON 101', 'Microeconomics', 'Economics & Business'], // Economics & Business subject
      ['ECON 205', 'Econometrics', 'Economics & Business'], // Economics & Business subject
      ['FIN 210', 'Corporate Finance', 'Economics & Business'], // Economics & Business subject
      ['HIST 140', 'Modern World History', 'Humanities'], // Humanities subject
      ['PSYC 105', 'Cognitive Psychology', 'Humanities'], // Humanities subject
      ['WRIT 202', 'Academic Writing & Rhetoric', 'Humanities'] // Humanities subject (last item)
    // End of the subjects list.
    ];

    // Loop over each subject, unpacking its three parts.
    for (const [code, name, dept] of subjects) {
      // Insert this subject into the database.
      insertSubject.run(code, name, dept);
    // End of the loop.
    }
  // End of the "no subjects yet" block.
  }

  // Count how many users already exist.
  const existingUsers = db.prepare('SELECT COUNT(*) AS count FROM users').get();
  // Only insert demo students if the users table is empty.
  if (existingUsers.count === 0) {
    // Notes on the SQL string below: it inserts one user row using 8 placeholders
    // (name, email, password_hash, major, year, bio, study_spot, availability).
    // Prepare a reusable INSERT statement for one user.
    const insertUser = db.prepare(`
      INSERT INTO users (name, email, password_hash, major, year, bio, study_spot, availability)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `); // End of the multi-line SQL string.
    // Prepare a statement that links a user to a subject (ignores duplicates).
    const insertUserSubject = db.prepare(
      // SQL with 2 placeholders: user_id, subject_id.
      'INSERT OR IGNORE INTO user_subjects (user_id, subject_id) VALUES (?, ?)'
    // End of the prepare call.
    );

    // Fetch every subject's id and code from the database.
    const subjectRows = db.prepare('SELECT id, code FROM subjects').all();
    // Build a lookup Map from course code to subject id.
    const subjectIdByCode = new Map(subjectRows.map((row) => [row.code, row.id]));

    // Hash the shared demo password once; every demo user reuses it.
    const demoPasswordHash = hashPassword('study1234');

    // Start the list of demo student profiles.
    const students = [
      // First student object begins.
      {
        name: 'Hannah Park', // Student's full name
        email: 'hannah.park@campus.edu', // Login email
        major: 'Computer Science', // Field of study
        year: 'Junior', // Academic year
        bio: 'Working through problem sets for Data Structures and Databases. Prefer quiet whiteboard work before midterms.', // Short profile text
        study_spot: 'Main Library, 3rd floor tables', // Favourite place to study
        availability: ['Mon-evening', 'Wed-evening', 'Fri-afternoon', 'Sat-morning'], // Free time slots
        courses: ['CS 201', 'CS 240', 'MATH 221', 'STAT 200'] // Course codes they are taking
      // End of this student.
      },
      // Next student object begins.
      {
        name: 'Daniel Okafor', // Student's full name
        email: 'daniel.okafor@campus.edu', // Login email
        major: 'Computer Science', // Field of study
        year: 'Sophomore', // Academic year
        bio: 'Looking for 1-2 people to trace graph algorithms and review SQL query optimization every week.', // Short profile text
        study_spot: 'Engineering Commons', // Favourite place to study
        availability: ['Mon-evening', 'Tue-afternoon', 'Wed-evening', 'Sun-afternoon'], // Free time slots
        courses: ['CS 201', 'CS 240', 'MATH 152'] // Course codes they are taking
      // End of this student.
      },
      // Next student object begins.
      {
        name: 'Priya Nair', // Student's full name
        email: 'priya.nair@campus.edu', // Login email
        major: 'Data Science', // Field of study
        year: 'Junior', // Academic year
        bio: 'Comfortable with proofs in Linear Algebra, still getting faster with SQL joins and probability distributions.', // Short profile text
        study_spot: 'Science Library reading room', // Favourite place to study
        availability: ['Tue-morning', 'Thu-afternoon', 'Fri-afternoon', 'Sat-morning'], // Free time slots
        courses: ['MATH 221', 'STAT 200', 'CS 240', 'ECON 205'] // Course codes they are taking
      // End of this student.
      },
      // Next student object begins.
      {
        name: 'Tom Kowalski', // Student's full name
        email: 'tom.kowalski@campus.edu', // Login email
        major: 'Applied Mathematics', // Field of study
        year: 'Senior', // Academic year
        bio: 'Preparing for exams in OS and Linear Algebra. Happy to compare notes or run timed practice quizzes.', // Short profile text
        study_spot: 'Math Hall lounge', // Favourite place to study
        availability: ['Mon-afternoon', 'Wed-evening', 'Thu-evening', 'Sat-afternoon'], // Free time slots
        courses: ['MATH 221', 'CS 310', 'CS 201', 'PHYS 180'] // Course codes they are taking
      // End of this student.
      },
      // Next student object begins.
      {
        name: 'Samira Haddad', // Student's full name
        email: 'samira.haddad@campus.edu', // Login email
        major: 'Economics', // Field of study
        year: 'Junior', // Academic year
        bio: 'Reviewing regression models and microeconomics problem sets. Coffee shop or library both work for me.', // Short profile text
        study_spot: 'Union Cafe, upstairs', // Favourite place to study
        availability: ['Mon-morning', 'Wed-afternoon', 'Fri-afternoon', 'Sun-morning'], // Free time slots
        courses: ['ECON 101', 'ECON 205', 'STAT 200', 'FIN 210'] // Course codes they are taking
      // End of this student.
      },
      // Next student object begins.
      {
        name: 'Ben Morales', // Student's full name
        email: 'ben.morales@campus.edu', // Login email
        major: 'Software Engineering', // Field of study
        year: 'Sophomore', // Academic year
        bio: 'First time taking Calculus II and Intro Systems. Best in focused 90-minute sessions with short breaks.', // Short profile text
        study_spot: 'Main Library, 2nd floor', // Favourite place to study
        availability: ['Tue-evening', 'Thu-evening', 'Sat-morning', 'Sun-afternoon'], // Free time slots
        courses: ['CS 101', 'CS 201', 'MATH 152', 'WRIT 202'] // Course codes they are taking
      // End of this student.
      },
      // Next student object begins.
      {
        name: 'Claire Bennett', // Student's full name
        email: 'claire.bennett@campus.edu', // Login email
        major: 'Biology', // Field of study
        year: 'Sophomore', // Academic year
        bio: 'Making flashcard decks for Cell Biology and General Chemistry. Would love a regular Wednesday review group.', // Short profile text
        study_spot: 'Bio Annex study booths', // Favourite place to study
        availability: ['Mon-afternoon', 'Wed-afternoon', 'Thu-morning', 'Sat-morning'], // Free time slots
        courses: ['BIO 125', 'CHEM 110', 'STAT 200', 'PSYC 105'] // Course codes they are taking
      // End of this student.
      },
      // Next student object begins.
      {
        name: 'Owen Takahashi', // Student's full name
        email: 'owen.takahashi@campus.edu', // Login email
        major: 'History & Economics', // Field of study
        year: 'Senior', // Academic year
        bio: 'Drafting seminar papers and prepping for Microeconomics finals. Prefer quiet reading rooms.', // Short profile text
        study_spot: 'Humanities Reading Room', // Favourite place to study
        availability: ['Tue-afternoon', 'Thu-afternoon', 'Fri-morning', 'Sun-evening'], // Free time slots
        courses: ['HIST 140', 'ECON 101', 'WRIT 202', 'PSYC 105'] // Course codes they are taking
      // End of this student.
      },
      // Next student object begins.
      {
        name: 'Farah Siddiqui', // Student's full name
        email: 'farah.siddiqui@campus.edu', // Login email
        major: 'Physics', // Field of study
        year: 'Sophomore', // Academic year
        bio: 'Working through Classical Mechanics derivations and Calc II integrals. Open to teaching what I know.', // Short profile text
        study_spot: 'Physics building, room 204', // Favourite place to study
        availability: ['Mon-evening', 'Tue-evening', 'Fri-afternoon', 'Sun-afternoon'], // Free time slots
        courses: ['PHYS 180', 'MATH 152', 'MATH 221', 'CS 101'] // Course codes they are taking
      // End of this student.
      },
      // Last student object begins.
      {
        name: 'Luke Novak', // Student's full name
        email: 'luke.novak@campus.edu', // Login email
        major: 'Finance', // Field of study
        year: 'Junior', // Academic year
        bio: 'Practicing valuation sheets for Corporate Finance and reviewing Econometrics problem sets before Friday labs.', // Short profile text
        study_spot: 'Business Atrium', // Favourite place to study
        availability: ['Mon-morning', 'Wed-morning', 'Thu-evening', 'Sat-afternoon'], // Free time slots
        courses: ['FIN 210', 'ECON 205', 'ECON 101', 'STAT 200'] // Course codes they are taking
      // End of this student.
      }
    // End of the students list.
    ];

    // Map from email to the new user's database id (used for sample requests).
    const userIdByEmail = new Map();
    // Loop over every demo student.
    for (const student of students) {
      // Insert the student; the result holds the new row's id.
      const result = insertUser.run(
        student.name, // Value for the name placeholder
        student.email, // Value for the email placeholder
        demoPasswordHash, // Shared demo password hash
        student.major, // Value for the major placeholder
        student.year, // Value for the year placeholder
        student.bio, // Value for the bio placeholder
        student.study_spot, // Value for the study_spot placeholder
        JSON.stringify(student.availability) // Store the availability array as JSON text
      // End of the run call.
      );
      // Get the id of the row we just inserted as a normal number.
      const userId = Number(result.lastInsertRowid);
      // Remember this user's id by their email.
      userIdByEmail.set(student.email, userId);

      // Loop over this student's course codes.
      for (const code of student.courses) {
        // Look up the subject id for this course code.
        const subjectId = subjectIdByCode.get(code);
        // If the subject exists, link this user to it.
        if (subjectId) insertUserSubject.run(userId, subjectId);
      // End of the courses loop.
      }
    // End of the students loop.
    }

    // Seed a few sample study requests so Requests page looks alive immediately.
    // Notes on the SQL string below: it inserts one request using 6 placeholders
    // (sender_id, receiver_id, subject_id, proposed_time, message, status).
    // Prepare a reusable INSERT statement for one study request.
    const insertRequest = db.prepare(`
      INSERT INTO study_requests (sender_id, receiver_id, subject_id, proposed_time, message, status)
      VALUES (?, ?, ?, ?, ?, ?)
    `); // End of the multi-line SQL string.

    // Insert sample request 1: Daniel asks Hannah about CS 201.
    insertRequest.run(
      userIdByEmail.get('daniel.okafor@campus.edu'), // Sender: Daniel
      userIdByEmail.get('hannah.park@campus.edu'), // Receiver: Hannah
      subjectIdByCode.get('CS 201'), // Subject: Data Structures
      'Wed evening around 6:30 PM', // Proposed time
      'Want to go over Assignment 4 (shortest paths) on the whiteboards in Engineering Commons or Main Library?', // Message
      'pending' // Status: waiting for an answer
    // End of the run call.
    );

    // Insert sample request 2: Priya asks Hannah about STAT 200.
    insertRequest.run(
      userIdByEmail.get('priya.nair@campus.edu'), // Sender: Priya
      userIdByEmail.get('hannah.park@campus.edu'), // Receiver: Hannah
      subjectIdByCode.get('STAT 200'), // Subject: Probability & Statistics
      'Sat morning, 10:00 AM', // Proposed time
      'Working through the practice midterm for Chapter 5 and 6. Happy to compare solutions over coffee.', // Message
      'pending' // Status: waiting for an answer
    // End of the run call.
    );

    // Insert sample request 3: Hannah asks Tom about MATH 221 (already accepted).
    insertRequest.run(
      userIdByEmail.get('hannah.park@campus.edu'), // Sender: Hannah
      userIdByEmail.get('tom.kowalski@campus.edu'), // Receiver: Tom
      subjectIdByCode.get('MATH 221'), // Subject: Linear Algebra
      'Wed evening, 7:00 PM', // Proposed time
      'Would you be free to review eigenvalues and diagonalization before Friday quiz?', // Message
      'accepted' // Status: Tom accepted
    // End of the run call.
    );

    // Insert sample request 4: Samira asks Luke about ECON 205 (already accepted).
    insertRequest.run(
      userIdByEmail.get('samira.haddad@campus.edu'), // Sender: Samira
      userIdByEmail.get('luke.novak@campus.edu'), // Receiver: Luke
      subjectIdByCode.get('ECON 205'), // Subject: Econometrics
      'Thu evening', // Proposed time
      'Checking Stata outputs for Problem Set 3 if you have an hour.', // Message
      'accepted' // Status: Luke accepted
    // End of the run call.
    );
  // End of the "no users yet" block.
  }
// End of seedDatabase.
}

// Create the tables as soon as this file is loaded.
initSchema();
// Then fill them with demo data if they are empty.
seedDatabase();

// Export these items so other files (like server.js) can use them.
module.exports = {
  db, // The open database connection
  DB_PATH, // Path to the database file
  hashPassword, // Function to hash a new password
  verifyPassword // Function to check a password against a hash
// End of the exported object.
};

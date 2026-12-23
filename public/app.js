// app.js - Plain client-side JavaScript for CommonRoom.
// Talks to the Node.js REST API using fetch() and updates the DOM directly.

// List of weekday labels, used to build the availability grid and summaries.
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
// Start of the list describing the three parts of a day a student can be free.
const TIME_SLOTS = [
  // Morning slot: key is used in saved data, label/range are shown to the user.
  { key: 'morning', label: 'Morning', range: '8 AM – 12 PM' },
  // Afternoon slot definition.
  { key: 'afternoon', label: 'Afternoon', range: '12 PM – 5 PM' },
  // Evening slot definition (last item, so no trailing comma).
  { key: 'evening', label: 'Evening', range: '5 PM – 10 PM' }
// End of the TIME_SLOTS array.
];

// Simple in-memory app state.
// "state" is one object holding everything the page needs to remember.
const state = {
  // The logged-in user (null means nobody is logged in).
  user: null,
  // All subjects (courses) fetched from the server.
  subjects: [],
  // The students currently shown in the directory.
  students: [],
  // Study requests: incoming, sent, connected partners, and a pending counter.
  requests: { incoming: [], sent: [], partners: [], pendingIncoming: 0 },
  // Which main view is currently showing.
  view: 'directory',
  // Which tab is active on the requests page.
  reqTab: 'incoming',
  // Start of the directory filter settings.
  filters: {
    // Text search query.
    q: '',
    // Selected subject id ('' means all subjects).
    subjectId: '',
    // Selected weekday ('' means any day).
    day: '',
    // Whether to show only students who share a subject with me.
    sharedOnly: false
  // End of the filters object.
  },
  // Draft selections while editing Profile
  // Set of subject ids checked in the profile form (not saved yet).
  draftSubjectIds: new Set(),
  // Set of availability slot keys chosen in the profile form (not saved yet).
  draftAvailability: new Set()
// End of the state object.
};

// --- Small utilities ---

// Makes text safe to put inside HTML so it can't be treated as code.
function escapeHtml(value) {
  // Turn the value into a string (null/undefined become empty text).
  return String(value ?? '')
    // Replace & first so later replacements are not double-escaped.
    .replaceAll('&', '&amp;')
    // Replace < with its safe HTML form.
    .replaceAll('<', '&lt;')
    // Replace > with its safe HTML form.
    .replaceAll('>', '&gt;')
    // Replace double quotes with their safe HTML form.
    .replaceAll('"', '&quot;')
    // Replace single quotes with their safe HTML form.
    .replaceAll("'", '&#39;');
// End of escapeHtml.
}

// Builds avatar initials from a person's name (e.g. "Hannah Park" -> "HP").
function getInitials(name) {
  // Start with the name as text, defaulting to empty.
  const parts = String(name || '')
    // Remove spaces at both ends.
    .trim()
    // Split into words on any run of whitespace.
    .split(/\s+/)
    // Drop empty pieces.
    .filter(Boolean);
  // No words at all: show a question mark.
  if (parts.length === 0) return '?';
  // Only one word: use its first two letters.
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  // Several words: use first letter of the first and last words.
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
// End of getInitials.
}

// Turns a slot key like "Mon-morning" into "Mon morning" for display.
function formatSlot(slot) {
  // Split the key into the day part and the period part at the dash.
  const [day, period] = String(slot).split('-');
  // If either part is missing, return the original value unchanged.
  if (!day || !period) return slot;
  // Join day and period with a space.
  return `${day} ${period}`;
// End of formatSlot.
}

// Creates a short text summary of a student's free hours.
function formatAvailabilitySummary(slots) {
  // Nothing listed: show a friendly placeholder.
  if (!slots || slots.length === 0) return 'No hours listed yet';
  // Will hold the slots in Monday-to-Sunday, morning-to-evening order.
  const ordered = [];
  // Go through each weekday in order.
  for (const day of DAYS) {
    // For each day, go through each time period in order.
    for (const period of TIME_SLOTS) {
      // Build the key that would be stored for this day and period.
      const key = `${day}-${period.key}`;
      // If the student has this slot, add a readable version to the list.
      if (slots.includes(key)) ordered.push(`${day} ${period.key}`);
    // End of the periods loop.
    }
  // End of the days loop.
  }
  // Four or fewer slots: list them all.
  if (ordered.length <= 4) return ordered.join(', ');
  // More than four: list four and show how many more there are.
  return `${ordered.slice(0, 4).join(', ')} +${ordered.length - 4} more`;
// End of formatAvailabilitySummary.
}

// Converts a database timestamp into a short date like "Dec 21".
function formatDate(sqliteTimestamp) {
  // No timestamp given: return empty text.
  if (!sqliteTimestamp) return '';
  // Convert SQLite's "YYYY-MM-DD HH:MM:SS" format into proper ISO format (UTC).
  const iso = sqliteTimestamp.includes('T') ? sqliteTimestamp : sqliteTimestamp.replace(' ', 'T') + 'Z';
  // Create a Date object from the ISO text.
  const date = new Date(iso);
  // If the date could not be parsed, return empty text.
  if (Number.isNaN(date.getTime())) return '';
  // Format as short month name plus day number in the user's locale.
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
// End of formatDate.
}

// Helper that calls the server API and returns the parsed JSON (or throws an error).
async function api(path, options = {}) {
  // Send the request, waiting for the response.
  const response = await fetch(path, {
    // Include the login cookie with the request.
    credentials: 'same-origin',
    // Start of the request headers.
    headers: {
      // Tell the server we are sending JSON.
      'Content-Type': 'application/json',
      // Merge in any extra headers the caller provided.
      ...(options.headers || {})
    // End of headers.
    },
    // Spread the caller's options (method, body, etc.) into the request.
    ...options
  // End of fetch options.
  });
  // Read the JSON body; if it is not valid JSON, use an empty object.
  const data = await response.json().catch(() => ({}));
  // If the server answered with an error status...
  if (!response.ok) {
    // Create an Error using the server's message or a generic one.
    const error = new Error(data.error || 'Something went wrong.');
    // Attach the HTTP status code to the error.
    error.status = response.status;
    error.needsCode = data.needsCode;
    // Throw it so callers can handle it in catch blocks.
    throw error;
  // End of the error branch.
  }
  // Success: return the parsed data.
  return data;
// End of api.
}

// --- View switching ---

// Shows one main screen and hides the others.
function showView(viewName) {
  // Remember which view is active.
  state.view = viewName;

  // Hide the loading spinner screen.
  document.getElementById('loading-view').hidden = true;
  // Show the login screen only when nobody is logged in.
  document.getElementById('auth-view').hidden = Boolean(state.user);
  // Show the top header only when someone is logged in.
  document.getElementById('app-header').hidden = !state.user;

  // Loop over every logged-in screen...
  for (const section of document.querySelectorAll('.app-view')) {
    // ...and hide it first.
    section.hidden = true;
  // End of the hiding loop.
  }

  // If nobody is logged in, stop here (only the auth view shows).
  if (!state.user) return;

  // Work out the element id of the requested view, e.g. "directory-view".
  const targetId = `${viewName}-view`;
  // Look that element up in the page.
  const target = document.getElementById(targetId);
  // If it exists, make it visible.
  if (target) target.hidden = false;

  // Loop over the navigation buttons...
  for (const btn of document.querySelectorAll('.nav-link')) {
    // ...highlighting only the one that matches the current view.
    btn.classList.toggle('active', btn.dataset.nav === viewName);
  // End of the nav loop.
  }

  // If the directory is shown...
  if (viewName === 'directory') {
    // ...load the student list.
    loadDirectory();
  // Otherwise, if the requests page is shown...
  } else if (viewName === 'requests') {
    // ...load requests.
    loadRequests();
  // Otherwise, if the profile page is shown...
  } else if (viewName === 'profile') {
    // ...fill in the profile form.
    renderProfileForm();
  // End of the view-specific loading.
  }
// End of showView.
}

// Updates the little number badge showing pending incoming requests.
function updateHeaderBadge(count) {
  // Find the badge element.
  const badge = document.getElementById('nav-pending-count');
  // Put the count in it as text.
  badge.textContent = String(count);
  // Hide the badge when the count is zero or less.
  badge.hidden = count <= 0;
// End of updateHeaderBadge.
}

// Shows the logged-in user's name in the header.
function updateHeaderUser() {
  // Do nothing if no user is logged in.
  if (!state.user) return;
  // Write the user's name into the header.
  document.getElementById('header-user-name').textContent = state.user.name;
// End of updateHeaderUser.
}

// --- Signed-out bulletin & auth ---

// Loads public numbers and sample courses for the signed-out page.
async function loadPublicStats() {
  // Try block so any failure falls back gracefully.
  try {
    // Ask the server for public statistics.
    const data = await api('/api/stats');
    // Show the student and course totals.
    document.getElementById('stats-summary').textContent =
      `${data.students} students · ${data.subjects} courses`;

    // Find the list where sample courses are shown.
    const list = document.getElementById('bulletin-subjects');
    // If there are no sample courses...
    if (!data.sampleSubjects || data.sampleSubjects.length === 0) {
      // ...show a "none yet" message.
      list.innerHTML = '<li class="muted">No courses listed yet.</li>';
      // Stop here.
      return;
    // End of the empty case.
    }

    // The next statement builds one <li> per sample course, in this order:
    // course code label, course name, then a student count ("1 student"/"N students").
    list.innerHTML = data.sampleSubjects
      // Turn each subject into an HTML string.
      .map(
        // The arrow function receives one subject "s" and returns its HTML.
        (s) => `
          <li>
            <span class="bulletin-course">
              <span class="code-label">${escapeHtml(s.code)}</span>
              <span>${escapeHtml(s.name)}</span>
            </span>
            <span class="mono-meta">${s.student_count} ${s.student_count === 1 ? 'student' : 'students'}</span>
          </li>
        `
      // End of map.
      )
      // Join all the HTML strings into one.
      .join('');
  // If anything above failed...
  } catch {
    // ...show a simple fallback label.
    document.getElementById('stats-summary').textContent = 'Live catalog';
  // End of try/catch.
  }
// End of loadPublicStats.
}

// Sets up the login/register tabs, forms, demo button and logout button.
function setupAuth() {
  // Get both tab buttons (Login and Register).
  const tabs = document.querySelectorAll('[data-auth-tab]');
  // Get the login form element.
  const loginForm = document.getElementById('login-form');
  // Get the register form element.
  const registerForm = document.getElementById('register-form');

  // Attach a click handler to each tab.
  for (const tab of tabs) {
    // When this tab is clicked...
    tab.addEventListener('click', () => {
      // ...read which mode it represents ("login" or "register").
      const mode = tab.dataset.authTab;
      // Loop over all tabs to update their look.
      for (const t of tabs) {
        // Is this tab the one that was clicked?
        const isActive = t.dataset.authTab === mode;
        // Add or remove the "active" style.
        t.classList.toggle('active', isActive);
        // Tell screen readers whether it is selected.
        t.setAttribute('aria-selected', String(isActive));
      // End of the inner tabs loop.
      }
      // Show the login form only in login mode.
      loginForm.hidden = mode !== 'login';
      document.getElementById('code-form').hidden = true;
      // Show the register form only in register mode.
      registerForm.hidden = mode !== 'register';
      // Hide any old login error.
      document.getElementById('login-error').hidden = true;
      // Hide any old register error.
      document.getElementById('register-error').hidden = true;
    // End of the click handler.
    });
  // End of the tabs loop.
  }

  // When the "fill demo" button is clicked...

  // When the login form is submitted...
  loginForm.addEventListener('submit', async (event) => {
    // ...stop the browser from reloading the page.
    event.preventDefault();
    // Find the element that shows login errors.
    const errorEl = document.getElementById('login-error');
    // Hide any previous error.
    errorEl.hidden = true;

    // Try to log in.
    try {
      // Send the credentials to the server.
      const data = await api('/api/auth/login', {
        // Use the POST method to send data.
        method: 'POST',
        // Convert the data to a JSON string for the request body.
        body: JSON.stringify({
          // Email typed by the user (spaces trimmed).
          email: document.getElementById('login-email').value.trim(),
          // Password typed by the user.
          password: document.getElementById('login-password').value
        // End of the body object.
        })
      // End of the api options.
      });
      // Login worked: enter the app on the directory view.
      await enterApp(data.user, 'directory');
    // If login failed...
    } catch (err) {
      if (err.needsCode) return showCodeForm(document.getElementById('login-email').value.trim());
      // ...show the error message.
      errorEl.textContent = err.message;
      // ...and make the error element visible.
      errorEl.hidden = false;
    // End of try/catch.
    }
  // End of the login submit handler.
  });

  // When the register form is submitted...
  registerForm.addEventListener('submit', async (event) => {
    // ...stop the browser from reloading the page.
    event.preventDefault();
    // Find the element that shows registration errors.
    const errorEl = document.getElementById('register-error');
    // Hide any previous error.
    errorEl.hidden = true;

    // Try to register.
    try {
      // Send the new account details to the server.
      await api('/api/auth/register', {
        // Use POST to create the account.
        method: 'POST',
        // Convert the details to JSON.
        body: JSON.stringify({
          // Full name from the form.
          name: document.getElementById('reg-name').value.trim(),
          // Email from the form.
          email: document.getElementById('reg-email').value.trim(),
          // Major (field of study) from the form.
          major: document.getElementById('reg-major').value.trim(),
          // Year of study from the dropdown.
          year: document.getElementById('reg-year').value,
          // Chosen password.
          password: document.getElementById('reg-password').value
        // End of the body object.
        })
      // End of the api options.
      });
      // Send newly registered students straight to Profile to pick subjects & hours.
      // Enter the app and open the Profile view.
      showCodeForm(document.getElementById('reg-email').value.trim());
    // If registration failed...
    } catch (err) {
      // ...show the error message.
      errorEl.textContent = err.message;
      // ...and make the error element visible.
      errorEl.hidden = false;
    // End of try/catch.
    }
  // End of the register submit handler.
  });

  // When the logout button is clicked...
  document.getElementById('logout-btn').addEventListener('click', async () => {
    // ...tell the server to end the session (ignore any error).
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    // Forget the user locally.
    state.user = null;
    // Reload the public stats for the signed-out page.
    loadPublicStats();
    // Show the login screen.
    showView('auth');
  // End of logout handler.
  });
// End of setupAuth.
}

// Called after login/registration to load data and show the first screen.
let codeEmail = '';

function showCodeForm(email) {
  codeEmail = email;
  document.getElementById('login-form').hidden = true;
  document.getElementById('register-form').hidden = true;
  document.getElementById('code-form').hidden = false;
  document.getElementById('code-msg').hidden = true;
}

async function codeAction(path, body, done) {
  const msg = document.getElementById('code-msg');
  msg.hidden = true;
  try {
    const data = await api(path, { method: 'POST', body: JSON.stringify(body) });
    await done(data, msg);
  } catch (err) {
    msg.textContent = err.message;
    msg.hidden = false;
  }
}

document.getElementById('code-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const code = document.getElementById('code-input').value.trim();
  codeAction('/api/auth/verify', { email: codeEmail, code }, async (data) => {
    document.getElementById('code-form').hidden = true;
    document.getElementById('login-form').hidden = false;
    await enterApp(data.user, 'profile');
  });
});

document.getElementById('resend-btn').addEventListener('click', () => {
  codeAction('/api/auth/resend', { email: codeEmail }, (data, msg) => {
    msg.textContent = 'A new code is on its way.';
    msg.hidden = false;
  });
});

async function enterApp(user, initialView = 'directory') {
  // Save the logged-in user in state.
  state.user = user;
  // Show their name in the header.
  updateHeaderUser();
  // Load subjects and the request summary at the same time.
  await Promise.all([loadSubjects(), loadRequestsSummary()]);
  // Display the chosen starting view.
  showView(initialView);
// End of enterApp.
}

// --- Subjects & filters ---

// Fetches all subjects from the server.
async function loadSubjects() {
  // Ask the API for the subject list.
  const data = await api('/api/subjects');
  // Store them in state.
  state.subjects = data.subjects;
  // Refresh the subject dropdown in the filters.
  populateSubjectFilter();
// End of loadSubjects.
}

// Fetches requests so the header badge can show the pending count.
async function loadRequestsSummary() {
  // Ask the API for all requests.
  const data = await api('/api/requests');
  // Store them in state.
  state.requests = data;
  // Update the badge with the pending incoming count.
  updateHeaderBadge(data.pendingIncoming);
// End of loadRequestsSummary.
}

// Fills the subject filter dropdown with options.
function populateSubjectFilter() {
  // Find the dropdown element.
  const select = document.getElementById('filter-subject');
  // Remember which subject is currently selected.
  const current = state.filters.subjectId;
  // Replace the dropdown's HTML with the first "All subjects" option...
  select.innerHTML =
    '<option value="">All subjects</option>' +
    // ...followed by one option per subject.
    state.subjects
      // Turn each subject into an <option> string.
      .map(
        // Mark the option "selected" if it matches the current filter.
        (s) =>
          `<option value="${s.id}" ${String(s.id) === String(current) ? 'selected' : ''}>${escapeHtml(s.code)} — ${escapeHtml(s.name)}</option>`
      // End of map.
      )
      // Join all option strings together.
      .join('');
// End of populateSubjectFilter.
}

// --- Directory view ---

// Loads students from the server using the current filters.
async function loadDirectory() {
  // Find the subtitle element under the page title.
  const subtitle = document.getElementById('directory-subtitle');
  // Get my courses (or an empty list if none).
  const myCourses = state.user.subjects || [];
  // If I have courses...
  if (myCourses.length > 0) {
    // ...list their codes in the subtitle.
    subtitle.textContent = `Matching against your courses: ${myCourses.map((s) => s.code).join(', ')}.`;
  // Otherwise...
  } else {
    // ...show a generic subtitle.
    subtitle.textContent = 'Students ranked by shared subjects and overlapping hours.';
  // End of if/else.
  }

  // Show the "finish your setup" prompt unless I have both courses and hours.
  document.getElementById('setup-prompt').hidden =
    myCourses.length > 0 && (state.user.availability || []).length > 0;

  // Create an object to build the URL query string.
  const params = new URLSearchParams();
  // Add the search text if there is any.
  if (state.filters.q) params.set('q', state.filters.q);
  // Add the subject filter if chosen.
  if (state.filters.subjectId) params.set('subjectId', state.filters.subjectId);
  // Add the day filter if chosen.
  if (state.filters.day) params.set('day', state.filters.day);
  // Add the shared-only flag if turned on.
  if (state.filters.sharedOnly) params.set('sharedOnly', 'true');

  // Find the container where student rows are drawn.
  const listEl = document.getElementById('students-list');
  // Try to fetch students.
  try {
    // Request the filtered student list.
    const data = await api(`/api/students?${params.toString()}`);
    // Save the students in state.
    state.students = data.students;
    // Draw them on the page.
    renderDirectory();
  // If the request failed...
  } catch (err) {
    // ...show the error message in an empty-state box (escaped for safety).
    listEl.innerHTML = `<div class="empty-state"><p>${escapeHtml(err.message)}</p></div>`;
  // End of try/catch.
  }
// End of loadDirectory.
}

// Draws the student cards in the directory.
function renderDirectory() {
  // Element showing "N students".
  const countEl = document.getElementById('results-count');
  // Container for the student rows.
  const listEl = document.getElementById('students-list');
  // Shortcut to the students in state.
  const students = state.students;

  // Write the result count, using singular/plural wording.
  countEl.textContent = `${students.length} ${students.length === 1 ? 'student' : 'students'}`;

  // If no students match...
  if (students.length === 0) {
    // The next statement shows an empty message with a "Clear filters" button.
    listEl.innerHTML = `
      <div class="empty-state">
        <p>No students match these filters.</p>
        <button type="button" class="btn btn-secondary btn-sm" id="empty-reset-btn">Clear filters</button>
      </div>
    `;
    // Find the newly created reset button.
    const btn = document.getElementById('empty-reset-btn');
    // Make it clear the filters when clicked.
    if (btn) btn.addEventListener('click', resetFilters);
    // Nothing more to draw.
    return;
  // End of the empty case.
  }

  // The next statement builds the HTML for every student and puts it in the list.
  listEl.innerHTML = students
    // Convert each student object into an HTML string.
    .map((student) => {
      // Set of subject ids this student shares with me (for highlighting).
      const sharedIds = new Set(student.sharedSubjects.map((s) => s.id));
      // Build the subject tags: one per subject, or a "none listed" message.
      const subjectTags =
        // If the student has at least one subject...
        student.subjects.length > 0
          // ...make a tag for each, marked "is-shared" when I share it
          // (each tag shows the course code and the course name).
          ? student.subjects
              .map(
                (s) => `
                  <span class="subject-tag ${sharedIds.has(s.id) ? 'is-shared' : ''}">
                    <span class="tag-code">${escapeHtml(s.code)}</span>
                    <span>${escapeHtml(s.name)}</span>
                  </span>
                `
              // End of the inner map.
              )
              // Join the tags into one string.
              .join('')
          // Otherwise show a muted placeholder.
          : '<span class="muted small">No subjects listed yet.</span>';

      // Text describing overlapping free time (empty if there is none).
      const overlapText =
        // If there is at least one overlapping slot...
        student.overlapCount > 0
          // ...show the count (singular/plural) and the first two slots.
          ? `<span class="overlap-highlight">${student.overlapCount} overlapping ${student.overlapCount === 1 ? 'slot' : 'slots'} (${student.sharedSlots.slice(0, 2).map(formatSlot).join(', ')})</span>`
          // ...otherwise show nothing.
          : '';

      // Will hold the button/badge on the right side of the row.
      let actionHtml = '';
      // Already connected: show a "Connected" badge.
      if (student.relation === 'connected') {
        // Badge for accepted connections.
        actionHtml = `<span class="status-badge status-accepted">Connected</span>`;
      // I already sent them a request that is waiting.
      } else if (student.relation === 'outgoing_pending') {
        // Badge saying the request was sent.
        actionHtml = `<span class="status-badge status-pending">Request sent</span>`;
      // They sent me a request that I haven't answered.
      } else if (student.relation === 'incoming_pending') {
        // "Respond" button that jumps to the requests page.
        actionHtml = `<button type="button" class="btn btn-secondary btn-sm" data-goto-requests>Respond</button>`;
      // No relationship yet.
      } else {
        // "Send request" button carrying this student's id.
        actionHtml = `<button type="button" class="btn btn-primary btn-sm" data-request-student="${student.id}">Send request</button>`;
      // End of the if/else chain.
      }

      // Small note about how many courses we share.
      const matchNote =
        // If we share at least one course...
        student.matchCount > 0
          // ...show the number (singular/plural).
          ? `<span class="match-note">${student.matchCount} shared ${student.matchCount === 1 ? 'course' : 'courses'}</span>`
          // ...otherwise say there is no overlap.
          : '<span class="muted small">No overlap</span>';

      // The next return builds the full student card, in order: avatar initials,
      // name, major/year, optional bio, subject tags, free hours, optional study spot,
      // overlap text, then the match note and action button on the right.
      return `
        <article class="student-row">
          <div class="avatar-initials" aria-hidden="true">${escapeHtml(getInitials(student.name))}</div>
          <div>
            <div class="student-header">
              <h3 class="student-name">${escapeHtml(student.name)}</h3>
              <span class="student-meta">${escapeHtml(student.major || 'Undeclared')} · ${escapeHtml(student.year)}</span>
            </div>
            ${student.bio ? `<p class="student-bio">${escapeHtml(student.bio)}</p>` : ''}
            <div class="tag-row">${subjectTags}</div>
            <div class="student-schedule">
              <span>Free: ${escapeHtml(formatAvailabilitySummary(student.availability))}</span>
              ${student.study_spot ? `<span>Spot: ${escapeHtml(student.study_spot)}</span>` : ''}
              ${overlapText}
            </div>
          </div>
          <div class="student-action">
            ${matchNote}
            ${actionHtml}
          </div>
        </article>
      `;
    // End of the map callback.
    })
    // Join all student cards into one HTML string.
    .join('');

  // Loop over every "Send request" button just drawn.
  for (const btn of listEl.querySelectorAll('[data-request-student]')) {
    // When it is clicked...
    btn.addEventListener('click', () => {
      // ...read the student id stored on the button.
      const id = btn.dataset.requestStudent;
      // Find that student in our list.
      const student = state.students.find((s) => s.id === id);
      // If found, open the request dialog for them.
      if (student) openRequestDialog(student);
    // End of click handler.
    });
  // End of the loop.
  }

  // Loop over every "Respond" button just drawn.
  for (const btn of listEl.querySelectorAll('[data-goto-requests]')) {
    // Clicking it opens the requests view.
    btn.addEventListener('click', () => showView('requests'));
  // End of the loop.
  }
// End of renderDirectory.
}

// Clears all filters and reloads the directory.
function resetFilters() {
  // Reset the stored filter values.
  state.filters = { q: '', subjectId: '', day: '', sharedOnly: false };
  // Clear the search box.
  document.getElementById('filter-search').value = '';
  // Reset the subject dropdown.
  document.getElementById('filter-subject').value = '';
  // Uncheck the "shared only" checkbox.
  document.getElementById('filter-shared-only').checked = false;
  // Update the day chips to show nothing selected.
  syncDayChipState();
  // Reload the list without filters.
  loadDirectory();
// End of resetFilters.
}

// Highlights the day chip that matches the current day filter.
function syncDayChipState() {
  // Loop over every day chip.
  for (const chip of document.querySelectorAll('#filter-days .chip')) {
    // Mark it active only if it matches the selected day.
    chip.classList.toggle('active', chip.dataset.day === state.filters.day);
  // End of the loop.
  }
// End of syncDayChipState.
}

// Connects the filter controls to the directory reload logic.
function setupDirectoryFilters() {
  // Timer id used to delay searching until typing pauses ("debounce").
  let searchTimer = null;
  // When the user types in the search box...
  document.getElementById('filter-search').addEventListener('input', (event) => {
    // ...cancel any pending search.
    clearTimeout(searchTimer);
    // Schedule a new search shortly after typing stops.
    searchTimer = setTimeout(() => {
      // Save the typed text (trimmed) as the filter.
      state.filters.q = event.target.value.trim();
      // Reload the list.
      loadDirectory();
    // Wait 180 milliseconds before running.
    }, 180);
  // End of the input handler.
  });

  // When the subject dropdown changes...
  document.getElementById('filter-subject').addEventListener('change', (event) => {
    // ...save the chosen subject id.
    state.filters.subjectId = event.target.value;
    // Reload the list.
    loadDirectory();
  // End of the change handler.
  });

  // When the "shared only" checkbox changes...
  document.getElementById('filter-shared-only').addEventListener('change', (event) => {
    // ...save whether it is checked.
    state.filters.sharedOnly = event.target.checked;
    // Reload the list.
    loadDirectory();
  // End of the change handler.
  });

  // Loop over each day chip.
  for (const chip of document.querySelectorAll('#filter-days .chip')) {
    // When a chip is clicked...
    chip.addEventListener('click', () => {
      // ...save its day as the filter.
      state.filters.day = chip.dataset.day;
      // Update which chip looks active.
      syncDayChipState();
      // Reload the list.
      loadDirectory();
    // End of the click handler.
    });
  // End of the loop.
  }

  // The "clear filters" button resets everything.
  document.getElementById('clear-filters-btn').addEventListener('click', resetFilters);
  // Set the initial chip highlight.
  syncDayChipState();
// End of setupDirectoryFilters.
}

// --- Study request modal ---

// Opens the "send a study request" dialog for one student.
function openRequestDialog(student) {
  // Find the <dialog> element.
  const dialog = document.getElementById('request-dialog');
  // Set the dialog title with the student's name.
  document.getElementById('modal-title').textContent = `Request to study with ${student.name}`;
  // Set the subtitle to the student's major and year.
  document.getElementById('modal-subtitle').textContent =
    `${student.major || 'Student'} · ${student.year}`;
  // Store the receiver's id in a hidden field.
  document.getElementById('req-receiver-id').value = String(student.id);
  // Clear the proposed-time field.
  document.getElementById('req-time').value = '';
  // Clear the message field.
  document.getElementById('req-message').value = '';
  // Hide any old error.
  document.getElementById('req-error').hidden = true;

  // Put shared subjects first so the user can pick one immediately.
  // Set of subject ids we share with this student.
  const sharedIds = new Set(student.sharedSubjects.map((s) => s.id));
  // The ordered list of subjects to offer in the dropdown.
  const orderedSubjects = [
    // First: subjects we share.
    ...student.sharedSubjects,
    // Next: the student's other subjects.
    ...student.subjects.filter((s) => !sharedIds.has(s.id)),
    // Last: every other subject in the system.
    ...state.subjects.filter((s) => !student.subjects.some((ss) => ss.id === s.id))
  // End of the array.
  ];

  // Find the subject dropdown in the dialog.
  const select = document.getElementById('req-subject-id');
  // Fill it with one option per subject.
  select.innerHTML = orderedSubjects
    // Convert each subject to an <option> string.
    .map((s) => {
      // Add " (shared)" to the label when we share this subject.
      const tag = sharedIds.has(s.id) ? ' (shared)' : '';
      // Return the option HTML with code, name and tag.
      return `<option value="${s.id}">${escapeHtml(s.code)} — ${escapeHtml(s.name)}${tag}</option>`;
    // End of the map callback.
    })
    // Join the options into one string.
    .join('');

  // Find the hint element about overlapping hours.
  const overlapHint = document.getElementById('modal-overlap-hint');
  // If we have overlapping slots...
  if (student.sharedSlots && student.sharedSlots.length > 0) {
    // ...list up to four of them.
    overlapHint.textContent = `You both listed: ${student.sharedSlots.slice(0, 4).map(formatSlot).join(', ')}.`;
  // Otherwise...
  } else {
    // ...tell the user to suggest their own time.
    overlapHint.textContent = 'No overlapping weekly slots listed yet — suggest a time that works for you.';
  // End of if/else.
  }

  // Show the dialog as a modal window.
  dialog.showModal();
// End of openRequestDialog.
}

// Connects the dialog's buttons and form submission.
function setupRequestDialog() {
  // Find the dialog element.
  const dialog = document.getElementById('request-dialog');
  // Small helper function that closes the dialog.
  const close = () => dialog.close();
  // The X button closes the dialog.
  document.getElementById('modal-close-btn').addEventListener('click', close);
  // The Cancel button closes the dialog.
  document.getElementById('modal-cancel-btn').addEventListener('click', close);

  // When the request form is submitted...
  document.getElementById('request-form').addEventListener('submit', async (event) => {
    // ...stop the normal page reload.
    event.preventDefault();
    // Element for showing errors.
    const errorEl = document.getElementById('req-error');
    // The submit button.
    const submitBtn = document.getElementById('modal-submit-btn');
    // Hide any old error.
    errorEl.hidden = true;
    // Disable the button to prevent double submits.
    submitBtn.disabled = true;

    // Try to send the request.
    try {
      // POST the new request to the server.
      await api('/api/requests', {
        // Use POST to create a request.
        method: 'POST',
        // Convert the data to JSON.
        body: JSON.stringify({
          // Who receives the request (number from the hidden field).
          receiverId: document.getElementById('req-receiver-id').value,
          // Which subject it is about.
          subjectId: Number(document.getElementById('req-subject-id').value),
          // The suggested meeting time text.
          proposedTime: document.getElementById('req-time').value.trim(),
          // The optional message.
          message: document.getElementById('req-message').value.trim()
        // End of the body object.
        })
      // End of api options.
      });
      // Success: close the dialog.
      dialog.close();
      // Refresh the directory and the pending badge together.
      await Promise.all([loadDirectory(), loadRequestsSummary()]);
    // If sending failed...
    } catch (err) {
      // ...show the error message.
      errorEl.textContent = err.message;
      // ...and make it visible.
      errorEl.hidden = false;
    // Whether it worked or not...
    } finally {
      // ...re-enable the submit button.
      submitBtn.disabled = false;
    // End of try/catch/finally.
    }
  // End of the submit handler.
  });
// End of setupRequestDialog.
}

// --- Requests & partners view ---

// Fetches requests and draws them.
async function loadRequests() {
  // Try to fetch.
  try {
    // Ask the API for all requests.
    const data = await api('/api/requests');
    // Save them in state.
    state.requests = data;
    // Update the header badge.
    updateHeaderBadge(data.pendingIncoming);
    // Draw the lists.
    renderRequests();
  // If it failed...
  } catch (err) {
    // ...show the error message in the incoming panel (escaped for safety).
    document.getElementById('requests-panel-incoming').innerHTML =
      `<div class="empty-state"><p>${escapeHtml(err.message)}</p></div>`;
  // End of try/catch.
  }
// End of loadRequests.
}

// Returns a colored badge for a request status.
function statusBadgeHtml(status) {
  // Pick a human-friendly label for the status.
  const label =
    // "accepted" shows "Accepted", "rejected" shows "Declined", anything else "Pending".
    status === 'accepted' ? 'Accepted' : status === 'rejected' ? 'Declined' : 'Pending';
  // Return the badge HTML with a status-specific CSS class.
  return `<span class="status-badge status-${escapeHtml(status)}">${label}</span>`;
// End of statusBadgeHtml.
}

// Draws the three request tabs: incoming, sent, partners.
function renderRequests() {
  // Pull the four values out of the stored requests data.
  const { incoming, sent, partners, pendingIncoming } = state.requests;

  // Show the incoming count on its tab (pending count, or total if zero).
  document.getElementById('tab-incoming-count').textContent = String(pendingIncoming || incoming.length);
  // Show the sent count on its tab.
  document.getElementById('tab-sent-count').textContent = String(sent.length);
  // Show the partners count on its tab.
  document.getElementById('tab-partners-count').textContent = String(partners.length);

  // Incoming
  // Panel that lists incoming requests.
  const incomingEl = document.getElementById('requests-panel-incoming');
  // If there are none...
  if (incoming.length === 0) {
    // ...show an empty-state message with a hint.
    incomingEl.innerHTML = `
      <div class="empty-state">
        <p>No incoming study requests yet.</p>
        <span class="small muted">Once classmates send you a request, it will appear here.</span>
      </div>
    `;
  // Otherwise...
  } else {
    // The next statement builds a card per incoming request, in order: avatar, name,
    // major/year, course code, message, suggested time, overlap, sent date, email (if
    // accepted), then Accept/Decline buttons (if pending) or a status badge.
    incomingEl.innerHTML = incoming
      // Convert each request to HTML.
      .map(
        (req) => `
          <article class="request-row">
            <div class="avatar-initials" aria-hidden="true">${escapeHtml(getInitials(req.person.name))}</div>
            <div>
              <div class="student-header">
                <h3 class="student-name">${escapeHtml(req.person.name)}</h3>
                <span class="student-meta">${escapeHtml(req.person.major || 'Student')} · ${escapeHtml(req.person.year)}</span>
                <span class="code-label">${escapeHtml(req.subject_code)}</span>
              </div>
              ${req.message ? `<p class="request-message">${escapeHtml(req.message)}</p>` : ''}
              <div class="request-meta-line">
                ${req.proposed_time ? `<span>Suggested: ${escapeHtml(req.proposed_time)}</span>` : ''}
                ${req.person.sharedSlots.length > 0 ? `<span class="overlap-highlight">Overlap: ${req.person.sharedSlots.slice(0, 3).map(formatSlot).join(', ')}</span>` : ''}
                <span>Sent ${escapeHtml(formatDate(req.created_at))}</span>
              </div>
              ${req.status === 'accepted' && req.person.email ? `<div class="request-meta-line" style="margin-top:6px"><span class="partner-email">${escapeHtml(req.person.email)}</span></div>` : ''}
            </div>
            <div class="request-actions">
              ${
                req.status === 'pending'
                  ? `
                    <div class="action-pair">
                      <button type="button" class="btn btn-primary btn-sm" data-respond-id="${req.id}" data-respond-status="accepted">Accept</button>
                      <button type="button" class="btn btn-danger-outline btn-sm" data-respond-id="${req.id}" data-respond-status="rejected">Decline</button>
                    </div>
                  `
                  : statusBadgeHtml(req.status)
              }
            </div>
          </article>
        `
      // End of map.
      )
      // Join the cards into one string.
      .join('');
  // End of the incoming if/else.
  }

  // Sent
  // Panel that lists requests I sent.
  const sentEl = document.getElementById('requests-panel-sent');
  // If there are none...
  if (sent.length === 0) {
    // ...show an empty-state message with a "Browse directory" button.
    sentEl.innerHTML = `
      <div class="empty-state">
        <p>You haven’t sent any study requests yet.</p>
        <button type="button" class="btn btn-secondary btn-sm" id="sent-browse-btn">Browse directory</button>
      </div>
    `;
    // Find the new button.
    const btn = document.getElementById('sent-browse-btn');
    // Clicking it opens the directory view.
    if (btn) btn.addEventListener('click', () => showView('directory'));
  // Otherwise...
  } else {
    // The next statement builds a card per sent request: avatar, name, major/year,
    // course code, message, suggested time, sent date, email (if accepted), then
    // the status badge and a Cancel link (only while pending).
    sentEl.innerHTML = sent
      // Convert each request to HTML.
      .map(
        (req) => `
          <article class="request-row">
            <div class="avatar-initials" aria-hidden="true">${escapeHtml(getInitials(req.person.name))}</div>
            <div>
              <div class="student-header">
                <h3 class="student-name">${escapeHtml(req.person.name)}</h3>
                <span class="student-meta">${escapeHtml(req.person.major || 'Student')} · ${escapeHtml(req.person.year)}</span>
                <span class="code-label">${escapeHtml(req.subject_code)}</span>
              </div>
              ${req.message ? `<p class="request-message">${escapeHtml(req.message)}</p>` : ''}
              <div class="request-meta-line">
                ${req.proposed_time ? `<span>Suggested: ${escapeHtml(req.proposed_time)}</span>` : ''}
                <span>Sent ${escapeHtml(formatDate(req.created_at))}</span>
              </div>
              ${req.status === 'accepted' && req.person.email ? `<div class="request-meta-line" style="margin-top:6px"><span class="partner-email">${escapeHtml(req.person.email)}</span></div>` : ''}
            </div>
            <div class="request-actions">
              ${statusBadgeHtml(req.status)}
              ${req.status === 'pending' ? `<button type="button" class="btn-link" data-cancel-id="${req.id}">Cancel</button>` : ''}
            </div>
          </article>
        `
      // End of map.
      )
      // Join the cards into one string.
      .join('');
  // End of the sent if/else.
  }

  // Connected partners
  // Panel that lists connected partners.
  const partnersEl = document.getElementById('requests-panel-partners');
  // If there are none...
  if (partners.length === 0) {
    // ...show an empty-state message with a hint.
    partnersEl.innerHTML = `
      <div class="empty-state">
        <p>No connected study partners yet.</p>
        <span class="small muted">Once a request is accepted, your partner’s university email appears here.</span>
      </div>
    `;
  // Otherwise...
  } else {
    // The next statement builds a card per partner: avatar, name, major/year,
    // subject tags, free hours, study spot, a mailto email link and "Since" date.
    partnersEl.innerHTML = partners
      // Convert each partner to HTML.
      .map(
        (partner) => `
          <article class="request-row">
            <div class="avatar-initials" aria-hidden="true">${escapeHtml(getInitials(partner.name))}</div>
            <div>
              <div class="student-header">
                <h3 class="student-name">${escapeHtml(partner.name)}</h3>
                <span class="student-meta">${escapeHtml(partner.major || 'Student')} · ${escapeHtml(partner.year)}</span>
              </div>
              <div class="tag-row" style="margin-top:8px">
                ${partner.subjects
                  .map(
                    (s) =>
                      `<span class="subject-tag is-shared"><span class="tag-code">${escapeHtml(s.code)}</span><span>${escapeHtml(s.name)}</span></span>`
                  )
                  .join('')}
              </div>
              <div class="request-meta-line">
                <span>Free: ${escapeHtml(formatAvailabilitySummary(partner.availability))}</span>
                ${partner.study_spot ? `<span>Spot: ${escapeHtml(partner.study_spot)}</span>` : ''}
              </div>
            </div>
            <div class="request-actions">
              <a class="partner-email" href="mailto:${encodeURIComponent(partner.email || '')}">${escapeHtml(partner.email || '')}</a>
              <span class="small muted">Since ${escapeHtml(formatDate(partner.since))}</span>
            </div>
          </article>
        `
      // End of map.
      )
      // Join the cards into one string.
      .join('');
  // End of the partners if/else.
  }

  // Wire Accept / Decline buttons
  // Loop over every Accept/Decline button just drawn.
  for (const btn of incomingEl.querySelectorAll('[data-respond-id]')) {
    // When clicked...
    btn.addEventListener('click', async () => {
      // ...read the request id from the button.
      const id = Number(btn.dataset.respondId);
      // ...read the new status ("accepted" or "rejected").
      const status = btn.dataset.respondStatus;
      // Disable the button while working.
      btn.disabled = true;
      // Try to update the request.
      try {
        // Send a PATCH request with the new status.
        await api(`/api/requests/${id}`, {
          // PATCH means "update part of this item".
          method: 'PATCH',
          // Body holds the new status as JSON.
          body: JSON.stringify({ status })
        // End of api options.
        });
        // Reload the requests so the page reflects the change.
        await loadRequests();
      // If it failed...
      } catch (err) {
        // ...tell the user with an alert.
        alert(err.message);
        // ...and let them try again.
        btn.disabled = false;
      // End of try/catch.
      }
    // End of the click handler.
    });
  // End of the loop.
  }

  // Wire Cancel buttons
  // Loop over every Cancel link just drawn.
  for (const btn of sentEl.querySelectorAll('[data-cancel-id]')) {
    // When clicked...
    btn.addEventListener('click', async () => {
      // ...read the request id.
      const id = Number(btn.dataset.cancelId);
      // Disable the button while working.
      btn.disabled = true;
      // Try to cancel the request.
      try {
        // Send a DELETE request to remove it.
        await api(`/api/requests/${id}`, { method: 'DELETE' });
        // Reload the requests.
        await loadRequests();
      // If it failed...
      } catch (err) {
        // ...tell the user with an alert.
        alert(err.message);
        // ...and let them try again.
        btn.disabled = false;
      // End of try/catch.
      }
    // End of the click handler.
    });
  // End of the loop.
  }
// End of renderRequests.
}

// Makes the Incoming / Sent / Partners tabs switch panels.
function setupRequestTabs() {
  // Get all request tab buttons.
  const tabs = document.querySelectorAll('[data-req-tab]');
  // Attach a click handler to each.
  for (const tab of tabs) {
    // When a tab is clicked...
    tab.addEventListener('click', () => {
      // ...read which tab it is.
      const selected = tab.dataset.reqTab;
      // Remember it in state.
      state.reqTab = selected;
      // Loop over all tabs to update their look.
      for (const t of tabs) {
        // Is this the selected tab?
        const isActive = t.dataset.reqTab === selected;
        // Add or remove the "active" style.
        t.classList.toggle('active', isActive);
        // Tell screen readers whether it is selected.
        t.setAttribute('aria-selected', String(isActive));
      // End of the inner loop.
      }
      // Show the incoming panel only when selected.
      document.getElementById('requests-panel-incoming').hidden = selected !== 'incoming';
      // Show the sent panel only when selected.
      document.getElementById('requests-panel-sent').hidden = selected !== 'sent';
      // Show the partners panel only when selected.
      document.getElementById('requests-panel-partners').hidden = selected !== 'partners';
    // End of the click handler.
    });
  // End of the loop.
  }
// End of setupRequestTabs.
}

// --- Profile editor ---

// Fills the profile form with the logged-in user's saved data.
function renderProfileForm() {
  // Shortcut to the current user.
  const user = state.user;
  // Fill in the name field.
  document.getElementById('prof-name').value = user.name || '';
  // Fill in the email field.
  document.getElementById('prof-email').value = user.email || '';
  // Fill in the major field.
  document.getElementById('prof-major').value = user.major || '';
  // Fill in the year dropdown (default Freshman).
  document.getElementById('prof-year').value = user.year || 'Freshman';
  // Fill in the favourite study spot.
  document.getElementById('prof-campus').value = user.campus || '';
  document.getElementById('prof-department').value = user.department || '';
  document.getElementById('prof-degree').value = user.degree_program || '';
  document.getElementById('prof-semester').value = user.semester || '';
  document.getElementById('prof-spot').value = user.study_spot || '';
  // Fill in the bio.
  document.getElementById('prof-bio').value = user.bio || '';
  // Hide any old error.
  document.getElementById('profile-error').hidden = true;

  // Start the draft subject selection from the saved subject ids.
  state.draftSubjectIds = new Set((user.subjects || []).map((s) => s.id));
  // Start the draft availability from the saved slots.
  state.draftAvailability = new Set(user.availability || []);

  // Draw the subjects checklist.
  renderSubjectsPicker();
  // Draw the availability grid.
  renderAvailabilityGrid();
// End of renderProfileForm.
}

// Draws the subject checkboxes grouped by department.
function renderSubjectsPicker() {
  // The container element for the picker.
  const container = document.getElementById('subjects-picker');
  // A Map from department name to its list of subjects.
  const groups = new Map();

  // Go through every subject.
  for (const subject of state.subjects) {
    // Use "General" if the subject has no department.
    const dept = subject.department || 'General';
    // Create the department's list the first time we see it.
    if (!groups.has(dept)) groups.set(dept, []);
    // Add the subject to its department's list.
    groups.get(dept).push(subject);
  // End of the loop.
  }

  // The next statement builds one block per department with a checkbox per subject
  // (checked if it is in the draft selection), showing code and name.
  container.innerHTML = [...groups.entries()]
    // Convert each [department, subjects] pair to HTML.
    .map(
      ([dept, list]) => `
        <div>
          <h3 class="dept-group-title">${escapeHtml(dept)}</h3>
          <div class="dept-subject-list">
            ${list
              .map(
                (s) => `
                  <label class="subject-option">
                    <input type="checkbox" value="${s.id}" ${state.draftSubjectIds.has(s.id) ? 'checked' : ''}>
                    <span class="code-label">${escapeHtml(s.code)}</span>
                    <span>${escapeHtml(s.name)}</span>
                  </label>
                `
              )
              .join('')}
          </div>
        </div>
      `
    // End of map.
    )
    // Join all department blocks together.
    .join('');

  // Loop over every checkbox just drawn.
  for (const checkbox of container.querySelectorAll('input[type="checkbox"]')) {
    // When it is toggled...
    checkbox.addEventListener('change', () => {
      // ...read the subject id from the checkbox.
      const id = Number(checkbox.value);
      // If now checked, add it to the draft selection...
      if (checkbox.checked) state.draftSubjectIds.add(id);
      // ...otherwise remove it.
      else state.draftSubjectIds.delete(id);
      // Update the "N selected" text.
      updateSelectedSubjectCount();
    // End of change handler.
    });
  // End of the loop.
  }

  // Show the correct count right after drawing.
  updateSelectedSubjectCount();
// End of renderSubjectsPicker.
}

// Updates the "N selected" label.
function updateSelectedSubjectCount() {
  // Write how many subjects are in the draft selection.
  document.getElementById('selected-subjects-count').textContent =
    `${state.draftSubjectIds.size} selected`;
// End of updateSelectedSubjectCount.
}

// Draws the weekly availability table (rows = periods, columns = days).
function renderAvailabilityGrid() {
  // The table body element.
  const tbody = document.getElementById('availability-grid');
  // The next statement builds one table row per time period: a label cell with the
  // period name and hours, then one button cell per weekday. Selected cells show "Free".
  tbody.innerHTML = TIME_SLOTS.map(
    (slot) => `
      <tr>
        <td class="slot-label">
          ${escapeHtml(slot.label)}
          <small>${escapeHtml(slot.range)}</small>
        </td>
        ${DAYS.map((day) => {
          const key = `${day}-${slot.key}`;
          const selected = state.draftAvailability.has(key);
          return `
            <td>
              <button
                type="button"
                class="slot-btn ${selected ? 'selected' : ''}"
                data-slot="${key}"
                aria-pressed="${selected}"
                aria-label="${day} ${slot.label}"
                title="${day} ${slot.label} (${slot.range})"
              >${selected ? 'Free' : ''}</button>
            </td>
          `;
        }).join('')}
      </tr>
    `
  // Join all rows into one string.
  ).join('');

  // Loop over every slot button just drawn.
  for (const btn of tbody.querySelectorAll('.slot-btn')) {
    // When clicked...
    btn.addEventListener('click', () => {
      // ...read the slot key (e.g. "Mon-morning").
      const key = btn.dataset.slot;
      // If it is already selected...
      if (state.draftAvailability.has(key)) {
        // ...unselect it in state.
        state.draftAvailability.delete(key);
        // ...remove the highlight.
        btn.classList.remove('selected');
        // ...tell screen readers it is not pressed.
        btn.setAttribute('aria-pressed', 'false');
        // ...clear the "Free" text.
        btn.textContent = '';
      // Otherwise it was not selected...
      } else {
        // ...select it in state.
        state.draftAvailability.add(key);
        // ...add the highlight.
        btn.classList.add('selected');
        // ...tell screen readers it is pressed.
        btn.setAttribute('aria-pressed', 'true');
        // ...show the "Free" text.
        btn.textContent = 'Free';
      // End of if/else.
      }
    // End of click handler.
    });
  // End of the loop.
  }
// End of renderAvailabilityGrid.
}

// Connects the "add subject" button and the profile save form.
function setupProfileForm() {
  // When the "add subject" button is clicked...
  document.getElementById('add-subject-btn').addEventListener('click', async () => {
    // Input for the new course code.
    const codeInput = document.getElementById('new-subj-code');
    // Input for the new course name.
    const nameInput = document.getElementById('new-subj-name');
    // Dropdown for the new course's department.
    const deptSelect = document.getElementById('new-subj-dept');
    // Element used to show success or error messages.
    const feedback = document.getElementById('add-subject-feedback');

    // Hide any old message.
    feedback.hidden = true;
    // Remove the error styling.
    feedback.classList.remove('is-error');

    // Try to create the subject.
    try {
      // POST the new subject to the server.
      const data = await api('/api/subjects', {
        // Use POST to create.
        method: 'POST',
        // Convert the details to JSON.
        body: JSON.stringify({
          // Course code typed by the user.
          code: codeInput.value.trim(),
          // Course name typed by the user.
          name: nameInput.value.trim(),
          // Chosen department.
          department: deptSelect.value
        // End of body object.
        })
      // End of api options.
      });
      // Add the new subject to the local list.
      state.subjects.push(data.subject);
      // Automatically select it in the draft.
      state.draftSubjectIds.add(data.subject.id);
      // Clear the code input.
      codeInput.value = '';
      // Clear the name input.
      nameInput.value = '';
      // Refresh the directory subject dropdown.
      populateSubjectFilter();
      // Redraw the subject checklist.
      renderSubjectsPicker();
      // Show a success message.
      feedback.textContent = `Added ${data.subject.code} and selected it for you.`;
      // Make the message visible.
      feedback.hidden = false;
    // If it failed...
    } catch (err) {
      // ...show the error text.
      feedback.textContent = err.message;
      // ...use the error styling.
      feedback.classList.add('is-error');
      // ...make the message visible.
      feedback.hidden = false;
    // End of try/catch.
    }
  // End of the add-subject click handler.
  });

  // When the profile form is submitted...
  document.getElementById('profile-form').addEventListener('submit', async (event) => {
    // ...stop the page reload.
    event.preventDefault();
    // Element for error messages.
    const errorEl = document.getElementById('profile-error');
    // Element for the "Saved at ..." message.
    const statusEl = document.getElementById('profile-save-status');
    // The save button.
    const saveBtn = document.getElementById('save-profile-btn');

    // Hide any old error.
    errorEl.hidden = true;
    // Clear any old saved message.
    statusEl.textContent = '';
    // Disable the button to prevent double saves.
    saveBtn.disabled = true;

    // Try to save the profile.
    try {
      // PUT the updated profile to the server.
      const data = await api('/api/me', {
        // PUT means "replace/update this item".
        method: 'PUT',
        // Convert the profile to JSON.
        body: JSON.stringify({
          // Name from the form.
          name: document.getElementById('prof-name').value.trim(),
          // Major from the form.
          major: document.getElementById('prof-major').value.trim(),
          // Year from the dropdown.
          year: document.getElementById('prof-year').value,
          // Favourite study spot.
          campus: document.getElementById('prof-campus').value,
          department: document.getElementById('prof-department').value,
          degree_program: document.getElementById('prof-degree').value,
          semester: document.getElementById('prof-semester').value,
          study_spot: document.getElementById('prof-spot').value.trim(),
          // Short bio.
          bio: document.getElementById('prof-bio').value.trim(),
          // Selected subject ids, turned from a Set into an array.
          subjectIds: [...state.draftSubjectIds],
          // Selected availability slots, turned from a Set into an array.
          availability: [...state.draftAvailability]
        // End of body object.
        })
      // End of api options.
      });
      // Save the updated user returned by the server.
      state.user = data.user;
      // Refresh the name in the header.
      updateHeaderUser();
      // Get the current time in a short format (e.g. "3:32 PM").
      const time = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      // Show a "Saved at ..." message.
      statusEl.textContent = `Saved at ${time}`;
    // If saving failed...
    } catch (err) {
      // ...show the error text.
      errorEl.textContent = err.message;
      // ...make it visible.
      errorEl.hidden = false;
    // Whether it worked or not...
    } finally {
      // ...re-enable the save button.
      saveBtn.disabled = false;
    // End of try/catch/finally.
    }
  // End of the submit handler.
  });
// End of setupProfileForm.
}

// --- Boot ---

// Makes the navigation links switch views.
function setupNavigation() {
  // Loop over every element that has a data-nav attribute.
  for (const el of document.querySelectorAll('[data-nav]')) {
    // When clicked...
    el.addEventListener('click', (event) => {
      // ...stop the link's default navigation.
      event.preventDefault();
      // Ignore clicks if nobody is logged in.
      if (!state.user) return;
      // Show the view named in the data-nav attribute.
      showView(el.dataset.nav);
    // End of click handler.
    });
  // End of the loop.
  }
// End of setupNavigation.
}

// Runs once when the page loads.
async function init() {
  // Hook up navigation links.
  setupNavigation();
  // Hook up login/register/logout.
  setupAuth();
  // Hook up directory filters.
  setupDirectoryFilters();
  // Hook up the request dialog.
  setupRequestDialog();
  // Hook up request tabs.
  setupRequestTabs();
  // Hook up the profile form.
  setupProfileForm();

  // Check whether the user already has a login session.
  try {
    // Ask the server who I am.
    const data = await api('/api/me');
    // Logged in: enter the app on the directory.
    await enterApp(data.user, 'directory');
  // Not logged in (or request failed)...
  } catch {
    // ...make sure there is no user.
    state.user = null;
    // ...load the public stats for the signed-out page.
    await loadPublicStats();
    // ...show the login screen.
    showView('auth');
  // End of try/catch.
  }
// End of init.
}

// Start the app.
init();

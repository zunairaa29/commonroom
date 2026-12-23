// Server-side only. Never copy the secret key into anything under public/.
const { createClient } = require('@supabase/supabase-js');

const { SUPABASE_URL, SUPABASE_SECRET_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_SECRET_KEY) {
  throw new Error('Set SUPABASE_URL and SUPABASE_SECRET_KEY in .env');
}

// Call this again for sign-up / sign-in, so a user session never
// replaces the secret key on the shared database client.
const newClient = () =>
  createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

module.exports = { supabase: newClient(), newClient };

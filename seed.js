// Demo data for testing.
//   node --env-file=.env seed.js your-email@cuiwah.edu.pk   -> add demo students and requests
//   node --env-file=.env seed.js --remove                   -> delete all demo data
const crypto = require('node:crypto');
const { supabase: db } = require('./supabaseClient');
const DOMAIN = 'demo.invalid'; // not a real domain, so it can never clash with a real student

async function q(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

const people = [
  ['Ayesha Khan', 'Graph algorithms ki practice kar rahi hoon.'],
  ['Hamza Ali', 'Database project ke liye study partner chahiye.'],
  ['Fatima Noor', 'Linear algebra ke numericals saath solve karein.'],
  ['Usman Tariq', 'Operating systems midterm ki tayyari.'],
  ['Zainab Malik', 'Probability aur statistics revise karni hai.'],
  ['Bilal Ahmed', 'Programming labs mein help kar sakta hoon.'],
  ['Maryam Siddiqui', 'Academic writing par saath kaam karein.'],
  ['Ali Raza', 'DSA aur databases, shaam ko library mein.']
];

async function remove() {
  const demo = await q(db.from('profiles').select('id').like('email', `%@${DOMAIN}`));
  for (const { id } of demo) await q(db.auth.admin.deleteUser(id));
  console.log(`Removed ${demo.length} demo students.`);
}

async function seed(myEmail) {
  const me = await q(db.from('profiles').select('id').eq('email', myEmail.toLowerCase()).maybeSingle());
  if (!me) throw new Error('Pehle website par is email se account banayein aur verify karein.');
  await remove();
  const subjects = await q(db.from('subjects').select('id').order('id').limit(6));
  const slots = ['Mon-evening', 'Tue-afternoon', 'Wed-evening', 'Thu-morning', 'Fri-afternoon', 'Sat-morning'];
  const ids = [];
  await q(db.from('allowed_domains').upsert({ domain: DOMAIN }));
  try {
    for (const [i, [name, bio]] of people.entries()) {
      const { user } = await q(db.auth.admin.createUser({
        email: `student${i + 1}@${DOMAIN}`, password: crypto.randomUUID(),
        email_confirm: true, user_metadata: { name }
      }));
      ids.push(user.id);
      await q(db.from('profiles').update({
        bio, campus: 'Wah', department: 'Computer Science', degree_program: 'BS Computer Science',
        major: 'Computer Science', year: ['Sophomore', 'Junior', 'Senior'][i % 3], semester: (i % 6) + 2,
        study_spot: 'CUI Wah Library', availability: [slots[i % 6], slots[(i + 2) % 6]]
      }).eq('id', user.id));
      await q(db.from('user_subjects').insert(
        [0, 1].map((n) => ({ user_id: user.id, subject_id: subjects[(i + n) % 6].id }))));
    }
  } finally {
    await q(db.from('allowed_domains').delete().eq('domain', DOMAIN));
  }
  // 3 pending requests to you, plus 1 accepted study partner
  for (let i = 0; i < 4; i++) {
    const row = await q(db.from('study_requests').insert({
      sender_id: ids[i], receiver_id: me.id, subject_id: subjects[i].id,
      proposed_time: 'Friday 4:00 PM', message: 'Salam! Kya hum is course ki tayyari saath kar sakte hain?'
    }).select('id').single());
    if (i === 3) await q(db.from('study_requests').update({ status: 'accepted' }).eq('id', row.id));
  }
  console.log('Demo data added. Website refresh karein.');
}

const arg = process.argv[2];
if (!arg) console.log('Usage: node --env-file=.env seed.js <your-email> | --remove');
else (arg === '--remove' ? remove() : seed(arg)).catch((e) => { console.error(e.message); process.exitCode = 1; });

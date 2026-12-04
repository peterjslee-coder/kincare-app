const { Pool, types } = require("pg");
const pg = require("pg");
const fs = require("fs");
const path = require("path");

// ─── v1.110.2 — publishing a legal document version from git ───
// Raw SQL (exec takes no placeholders), so the text is dollar-quoted. Idempotent: inserts only
// if this doc_type+version is absent, and deactivates older versions only in the same case.
function legalPublishStatements(version, docs) {
  const q = (txt) => {
    if (String(txt).includes("$ipc$")) throw new Error("legal text may not contain $ipc$");
    return "$ipc$" + txt + "$ipc$";
  };
  const stmts = [];
  for (const d of docs) {
    const content = fs.readFileSync(path.join(__dirname, "..", "legal", d.file), "utf8");
    const id = `legal-${d.docType}-${version}`;
    const absent = `NOT EXISTS (SELECT 1 FROM legal_documents WHERE doc_type = '${d.docType}' AND version = '${version}')`;
    stmts.push(`INSERT INTO legal_documents (id, doc_type, version, title, content, change_summary, previous_version, published_by, is_active)
      SELECT '${id}', '${d.docType}', '${version}',
        COALESCE((SELECT title FROM legal_documents WHERE doc_type = '${d.docType}' ORDER BY published_at DESC LIMIT 1), ${q(d.fallbackTitle)}),
        ${q(content)}, ${q(d.summary)},
        (SELECT version FROM legal_documents WHERE doc_type = '${d.docType}' ORDER BY published_at DESC LIMIT 1),
        NULL, 0
      WHERE ${absent}`);
    stmts.push(`UPDATE legal_documents SET is_active = CASE WHEN id = '${id}' THEN 1 ELSE 0 END
      WHERE doc_type = '${d.docType}' AND (is_active = 1 OR id = '${id}')`);
  }
  return stmts;
}


// Return timestamps as strings (not Date objects) for frontend compatibility
pg.types.setTypeParser(1114, (str) => str); // timestamp without tz
pg.types.setTypeParser(1184, (str) => str); // timestamptz

let pool;

function getPool() {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error(
        "DATABASE_URL environment variable is required. Set it in .env for local dev or Railway dashboard for production."
      );
    }
    // v1.73.0 — pg returns NUMERIC as *strings* by default. The v1.62.0 money
    // migration (REAL → NUMERIC(10,2)) silently changed every amount from JS
    // number to string, crashing frontend .toFixed() calls (blank Payments page)
    // and threatening server-side money arithmetic. Parse NUMERIC back to
    // numbers — the contract the whole app was written against. 2-decimal money
    // is exactly representable; precision is enforced by the column type.
    types.setTypeParser(types.builtins.NUMERIC, (v) => (v === null ? null : parseFloat(v)));
    pool = new Pool({
      connectionString,
      max: 10, // explicit (pg default) — raise deliberately, with data (review H4)
      idleTimeoutMillis: 30000, // recycle idle clients
      connectionTimeoutMillis: 10000, // fail loudly if the pool is exhausted instead of queueing forever
      // v1.105.50 — the backstop for the failure this version is about: a transaction left
      // open across a hung network call, holding one of ten pool clients forever. Ten of
      // those is a total outage, and nothing in the app would have said why.
      //
      // Deliberately NOT setting statement_timeout: migrations and index builds run through
      // this same pool at boot and can legitimately take minutes. This setting only fires
      // on a transaction that is open and IDLE, which no healthy path here ever is.
      idle_in_transaction_session_timeout: 30000,
    });

    // ─── v1.105.127 — the whole API used to die here ───
    //
    // node-postgres emits 'error' on a client sitting IDLE in the pool when the
    // connection drops underneath it — a Postgres restart, a Railway network blip, an
    // idle reaper on the server side. EventEmitter's contract is that an 'error' event
    // with NO listener is re-thrown, and there is no process-level uncaughtException
    // handler in this codebase to catch it. So the process exits.
    //
    // This is not theoretical. Sentry INPLACE-C, 2026-08-22T17:43:51Z, on release
    // 17e3b016 (v1.105.126): "Connection terminated unexpectedly", from
    // pg/lib/client.js, tagged mechanism=auto.node.onuncaughtexception, handled=no,
    // level=fatal. The app had booted at 16:47:57Z. It ran fifty-six minutes and then
    // the API was gone. Railway restarted it, which is the only reason nobody noticed —
    // but every request in flight died with it.
    //
    // A dropped idle client is NORMAL and pg recovers from it by itself: the client is
    // discarded and the next caller gets a fresh one. The only thing that made it fatal
    // was that nobody was listening. So listen, report, and carry on. Do not rethrow,
    // do not exit, and do not try to "reconnect" — the pool already does that.
    // ─── v1.106.5 — a deadline on every statement ───
    //
    // There was none. One query that never finishes holds one of ten pool clients forever;
    // ten of those is a total outage with nothing in the logs to say why, and it does not
    // take an attacker — one missing index on a growing table gets there on its own.
    //
    // Set here, on the connection, rather than in the Pool options string: pg queues queries
    // per client in FIFO order, so this SET is enqueued before the pool hands the client to
    // its first caller. That avoids depending on the server accepting an `options` startup
    // parameter, which would turn a rejected parameter into "no database at all".
    //
    // 20 seconds, not 2: this is the runaway backstop, not a latency budget. Nothing healthy
    // in this app is within an order of magnitude of it. Migrations and index builds legitimately
    // are, which is why the migration runner clears it with SET LOCAL inside its transaction —
    // that was the reason there was no timeout here before.
    pool.on("connect", (client) => {
      client.query("SET statement_timeout = 20000").catch((err) => {
        console.error("[db] could not set statement_timeout (continuing without one):", err && err.message);
      });
    });

    pool.on("error", (err, client) => {
      console.error("[db] idle client error (pool recovers, process must not die):", err && err.message);
      try {
        require("../utils/sentry").captureException(err, {
          where: "db: idle pool client error",
          // Distinguishes this from the same message arriving as a rejected query,
          // which routes already catch. This one had no owner.
          fatal_without_handler: true,
          hadClient: !!client,
        });
      } catch { /* reporting must never be the thing that throws */ }
    });
  }
  return pool;
}

// Convert SQLite-style ? params to PostgreSQL $1, $2, ...
function convertParams(sql) {
  let idx = 0;
  // v1.105.90 — skip anything that is not actually a placeholder.
  //
  // This was a naive global replace, so EVERY `?` in the string became a bind parameter —
  // including one inside a SQL comment. A comment quoting Pete ("why can't i see the job i
  // posted?") silently became placeholder #11 on a 10-argument query, and every caregiver
  // dashboard 500'd with "bind message supplies 10 parameters, but prepared statement requires
  // 11". The query was correct; the comment was not code.
  //
  // Single-quoted literals are skipped for the same reason: a '?' inside one is data, and
  // there are already queries in this codebase with LIKE patterns and punctuation in strings.
  let out = "";
  for (let i = 0; i < sql.length; i++) {
    const two = sql.slice(i, i + 2);
    if (two === "--") {                       // line comment
      const nl = sql.indexOf("\n", i);
      const end = nl === -1 ? sql.length : nl;
      out += sql.slice(i, end); i = end - 1; continue;
    }
    if (two === "/*") {                       // block comment
      const close = sql.indexOf("*/", i + 2);
      const end = close === -1 ? sql.length : close + 2;
      out += sql.slice(i, end); i = end - 1; continue;
    }
    if (sql[i] === "'") {                     // string literal, '' escapes a quote
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'" && sql[j + 1] === "'") { j += 2; continue; }
        if (sql[j] === "'") break;
        j++;
      }
      out += sql.slice(i, j + 1); i = j; continue;
    }
    out += sql[i] === "?" ? `$${++idx}` : sql[i];
  }
  return out;
}

/**
 * Wrapper that mimics the sql.js prepare/run/get/all API
 * so route files need minimal changes (just adding await).
 */
class DatabaseWrapper {
  prepare(sql) {
    const pgSql = convertParams(sql);
    const p = getPool();

    return {
      async run(...params) {
        const result = await p.query(pgSql, params);
        return { changes: result.rowCount };
      },
      async get(...params) {
        const result = await p.query(pgSql, params);
        return result.rows[0] || undefined;
      },
      async all(...params) {
        const result = await p.query(pgSql, params);
        return result.rows;
      },
    };
  }

  async exec(sql) {
    await getPool().query(sql);
  }

  /**
   * Run a callback inside a PostgreSQL transaction.
   * The callback receives a transactional db object with the same prepare/exec API.
   * If the callback throws, the transaction is rolled back.
   *
   * Usage:
   *   await db.transaction(async (tx) => {
   *     await tx.prepare("UPDATE ...").run(param1);
   *     await tx.prepare("DELETE ...").run(param2);
   *   });
   */
  async transaction(fn) {
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const tx = {
        prepare(sql) {
          const pgSql = convertParams(sql);
          return {
            async run(...params) {
              const result = await client.query(pgSql, params);
              return { changes: result.rowCount };
            },
            async get(...params) {
              const result = await client.query(pgSql, params);
              return result.rows[0] || undefined;
            },
            async all(...params) {
              const result = await client.query(pgSql, params);
              return result.rows;
            },
          };
        },
        async exec(sql) {
          await client.query(sql);
        },
      };
      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}

let db;

async function getDb() {
  if (!db) {
    db = new DatabaseWrapper();
  }
  return db;
}


// ─── Batch 5 (v1.63.0): pre-migration safety snapshot ───
// Saves a JSON copy of the money/evidence-critical tables into boot_snapshots
// BEFORE any boot-time migration/backfill runs, so a bad migration can be
// recovered from the previous boot's data. This protects against migration
// bugs (the demo-reseed class of failure) — it is NOT an off-box backup;
// pg_dump via "Backup InPlace DB.command" is still the real backup.
// Fail-open: a snapshot failure logs loudly + reports to Sentry but never
// blocks boot (a blocked boot would be a worse outage than a missing snapshot).
const SNAPSHOT_TABLES = {
  // v1.106.9 — every blob column is excluded EXPLICITLY, not left to the 4 MB byte cap. The
  // Sept 2 root cause was base64 in `messages` being copied here five times over; the cap
  // catches that now, but a cap is a backstop and an exclude list is the intent. `avatar_url`
  // joins the list because it held a duplicate of profile_photo until v1.106.8, and rows
  // written before then still do.
  users: { exclude: ["profile_photo", "avatar_url"] },
  care_recipients: { exclude: ["photo"] },
  caregiver_profiles: {},
  payments: {},
  care_sessions: {},
  visit_logs: {},
  session_offers: {},
  background_check_payments: {},
  conversations: {},
  conversation_members: {},
  messages: { exclude: ["metadata"] },   // photo data URIs live in here
  admin_audit_log: {},
  audit_log: {},
  reviews: {},
};
const SNAPSHOT_MAX_ROWS_PER_TABLE = 20000; // safety valve against runaway snapshot size
// ─── v1.105.178 — the valve that was missing ───
//
// Railway warned Postgres was at 81% of its volume. `boot_snapshots` was 130.7 MB of a 259.8 MB
// database — HALF of it — in five rows.
//
// The row valve above never fired: `messages` has 433 rows, nowhere near 20,000. But a photo
// message stores its image as a base64 data URI in `content`, and the biggest is 6 MB, so those
// 433 rows are 24 MB — and every boot copied all of it, five times over.
//
// Rows were never the thing worth capping; bytes are. `users.profile_photo` and
// `care_recipients.photo` are already excluded above, which shows the author knew blobs were the
// risk — the miss is that a blob can hide inside an ordinary-looking TEXT column too.
const SNAPSHOT_MAX_BYTES_PER_TABLE = 4 * 1024 * 1024;
const SNAPSHOT_KEEP = 5;

async function preMigrationSnapshot(db) {
  try {
    await db.exec(`CREATE TABLE IF NOT EXISTS boot_snapshots (
      id SERIAL PRIMARY KEY,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      data JSONB NOT NULL
    )`);
    const snap = { _meta: { taken_at: new Date().toISOString(), note: "pre-migration boot snapshot" } };
    for (const [table, opts] of Object.entries(SNAPSHOT_TABLES)) {
      const reg = await db.prepare("SELECT to_regclass(?) AS t").get("public." + table);
      if (!reg || !reg.t) continue; // table doesn't exist yet (fresh DB)
      const cols = await db.prepare(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ?"
      ).all(table);
      const keep = cols.map((c) => c.column_name).filter((c) => !(opts.exclude || []).includes(c));
      if (!keep.length) continue;
      const cnt = await db.prepare(`SELECT COUNT(*)::int AS n FROM ${table}`).get();
      if (cnt.n > SNAPSHOT_MAX_ROWS_PER_TABLE) {
        snap._meta["skipped_" + table] = `row count ${cnt.n} exceeds cap`;
        continue;
      }
      // v1.105.178 — and how big those rows actually are. pg_total_relation_size includes
      // TOAST, which is exactly where a base64 photo in a TEXT column lives; measuring the
      // main fork alone would report `messages` as small and copy 24 MB anyway.
      const size = await db.prepare(
        "SELECT pg_total_relation_size(to_regclass(?))::bigint AS bytes"
      ).get("public." + table);
      const bytes = Number(size?.bytes || 0);
      if (bytes > SNAPSHOT_MAX_BYTES_PER_TABLE) {
        // Loud in _meta rather than silent: a snapshot that quietly stopped covering the
        // messages table would be a safety net with a hole in it that nobody could see. The
        // real backup is still the nightly pg_dump — this is only the pre-migration undo.
        snap._meta["skipped_" + table] = `size ${(bytes / 1048576).toFixed(1)} MB exceeds ${(SNAPSHOT_MAX_BYTES_PER_TABLE / 1048576).toFixed(0)} MB cap`;
        continue;
      }
      const colList = keep.map((c) => `"${c}"`).join(", ");
      snap[table] = await db.prepare(`SELECT ${colList} FROM ${table}`).all();
    }
    await db.prepare("INSERT INTO boot_snapshots (data) VALUES (?)").run(JSON.stringify(snap));
    await db.prepare(
      "DELETE FROM boot_snapshots WHERE id NOT IN (SELECT id FROM boot_snapshots ORDER BY created_at DESC, id DESC LIMIT ?)"
    ).run(SNAPSHOT_KEEP);
    const tableCount = Object.keys(snap).length - 1;
    console.log(`\u2705 Pre-migration snapshot saved (${tableCount} tables, keeping last ${SNAPSHOT_KEEP})`);
  } catch (err) {
    console.error("\u26a0\ufe0f  Pre-migration snapshot FAILED (boot continues):", err.message);
    try { require("../utils/sentry").captureException(err, { where: "preMigrationSnapshot" }); } catch (_) { /* noop */ }
  }
}

async function initializeDatabase() {
  const db = await getDb();

  // Snapshot critical tables BEFORE any migration/backfill below can touch them.
  await preMigrationSnapshot(db);

  // ┌──────────────────────────────────────────────────────────────────────┐
  // │  ⚠️  PHI (Protected Health Information) FIELD REGISTRY             │
  // │                                                                      │
  // │  HIPAA Decision Pending — see ROADMAP.md "HIPAA & PHI" section.     │
  // │  Fields tagged /* PHI */ below contain or may contain health info    │
  // │  tied to identifiable individuals. Before going live with real       │
  // │  users, we must either:                                              │
  // │   (A) Obtain BAAs from all services that store/process these fields  │
  // │       (Railway, Turso, any AI APIs), OR                              │
  // │   (B) Remove these fields entirely and add a disclaimer:             │
  // │       "InPlace does not store or process medical information."        │
  // │                                                                      │
  // │  Tables with PHI fields:                                             │
  // │   • care_recipients: health_conditions, medications,                 │
  // │     medical_conditions, food_allergies, pet_allergies,               │
  // │     care_preferences (follow-up details may contain medical info)    │
  // │   • users: medical_conditions, food_allergies, pet_allergies         │
  // │   • visit_logs: summary, notes, mood_rating, tasks_completed        │
  // │   • recipient_notes: content                                         │
  // │   • messages: content (may contain health discussions)               │
  // │   • care_sessions: special_instructions (may reference health)       │
  // │                                                                      │
  // │  Safe fields (NOT PHI): names, emails, phones, addresses,           │
  // │   ages, payment data, caregiver profiles/rates, consent records,    │
  // │   scheduling data, assignment records.                               │
  // └──────────────────────────────────────────────────────────────────────┘

  const statements = [
    `CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL, first_name TEXT NOT NULL, last_name TEXT NOT NULL, phone TEXT, avatar_url TEXT, notification_prefs TEXT, is_active INTEGER DEFAULT 1, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())`,
    /* PHI fields in care_recipients: health_conditions, medications, preferences (care_preferences follow-ups) */
    `CREATE TABLE IF NOT EXISTS care_recipients (id TEXT PRIMARY KEY, family_user_id TEXT NOT NULL REFERENCES users(id), first_name TEXT NOT NULL, last_name TEXT NOT NULL, age INTEGER, location_address TEXT, location_city TEXT, location_state TEXT, location_zip TEXT, latitude REAL, longitude REAL, health_conditions TEXT /* PHI */, medications TEXT /* PHI */, preferences TEXT, emergency_contact_name TEXT, emergency_contact_phone TEXT, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS caregiver_profiles (id TEXT PRIMARY KEY, user_id TEXT UNIQUE NOT NULL REFERENCES users(id), bio TEXT, years_experience INTEGER DEFAULT 0, hourly_rate REAL NOT NULL, specialties TEXT, certifications TEXT, max_travel_miles REAL DEFAULT 10, is_background_checked INTEGER DEFAULT 0, is_available INTEGER DEFAULT 0 /* v1.104.2: new caregivers start unavailable; wizard completion flips it */, rating_avg REAL DEFAULT 0, rating_count INTEGER DEFAULT 0, location_city TEXT, location_state TEXT, latitude REAL, longitude REAL, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS availability (id TEXT PRIMARY KEY, caregiver_id TEXT NOT NULL REFERENCES caregiver_profiles(id), day_of_week INTEGER NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL, is_recurring INTEGER DEFAULT 1, specific_date TEXT, created_at TIMESTAMPTZ DEFAULT NOW())`,
    /* PHI risk in care_sessions: special_instructions — may reference health needs */
    `CREATE TABLE IF NOT EXISTS care_sessions (id TEXT PRIMARY KEY, care_recipient_id TEXT NOT NULL REFERENCES care_recipients(id), family_user_id TEXT NOT NULL REFERENCES users(id), caregiver_id TEXT REFERENCES caregiver_profiles(id), service_type TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', scheduled_date TEXT NOT NULL, scheduled_time TEXT NOT NULL, duration_hours REAL NOT NULL DEFAULT 2, special_instructions TEXT /* PHI-risk */, estimated_cost REAL, actual_cost REAL, cancellation_reason TEXT, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())`,
    /* PHI fields in visit_logs: summary, mood_rating, tasks_completed, notes — caregivers may document health observations */
    `CREATE TABLE IF NOT EXISTS visit_logs (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES care_sessions(id), caregiver_id TEXT NOT NULL REFERENCES caregiver_profiles(id), check_in_time TIMESTAMPTZ, check_out_time TIMESTAMPTZ, summary TEXT /* PHI */, mood_rating TEXT /* PHI */, tasks_completed TEXT /* PHI */, notes TEXT /* PHI */, created_at TIMESTAMPTZ DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS visit_photos (id TEXT PRIMARY KEY, visit_log_id TEXT NOT NULL REFERENCES visit_logs(id), photo_url TEXT NOT NULL, caption TEXT, created_at TIMESTAMPTZ DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS activity_feed (id TEXT PRIMARY KEY, family_user_id TEXT NOT NULL REFERENCES users(id), care_recipient_id TEXT REFERENCES care_recipients(id), event_type TEXT NOT NULL, title TEXT NOT NULL, message TEXT, metadata TEXT, is_read INTEGER DEFAULT 0, created_at TIMESTAMPTZ DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS reviews (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES care_sessions(id), family_user_id TEXT NOT NULL REFERENCES users(id), caregiver_id TEXT NOT NULL REFERENCES caregiver_profiles(id), rating INTEGER NOT NULL, comment TEXT, created_at TIMESTAMPTZ DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS payments (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES care_sessions(id), family_user_id TEXT NOT NULL REFERENCES users(id), caregiver_id TEXT NOT NULL REFERENCES caregiver_profiles(id), amount REAL NOT NULL, platform_fee REAL NOT NULL, caregiver_payout REAL NOT NULL, status TEXT NOT NULL DEFAULT 'pending', payment_method TEXT, created_at TIMESTAMPTZ DEFAULT NOW())`,
    /* PHI risk in messages: content — families and caregivers may discuss health topics */
    `CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, sender_id TEXT NOT NULL REFERENCES users(id), recipient_id TEXT NOT NULL REFERENCES users(id), content TEXT NOT NULL /* PHI-risk */, is_read INTEGER DEFAULT 0, created_at TIMESTAMPTZ DEFAULT NOW())`,
    /* PHI fields in recipient_notes: content — free-text notes about care recipients likely contain health info */
    `CREATE TABLE IF NOT EXISTS recipient_notes (id TEXT PRIMARY KEY, care_recipient_id TEXT NOT NULL REFERENCES care_recipients(id), author_id TEXT NOT NULL REFERENCES users(id), content TEXT NOT NULL /* PHI */, note_type TEXT DEFAULT 'general', created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS caregiver_assignments (id TEXT PRIMARY KEY, care_recipient_id TEXT NOT NULL REFERENCES care_recipients(id), family_user_id TEXT NOT NULL REFERENCES users(id), caregiver_profile_id TEXT NOT NULL REFERENCES caregiver_profiles(id), is_active INTEGER DEFAULT 1, is_favorite INTEGER DEFAULT 0, created_at TIMESTAMPTZ DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS waitlist (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT, role TEXT DEFAULT 'family', source TEXT DEFAULT 'splash', created_at TIMESTAMPTZ DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS password_reset_tokens (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), token TEXT UNIQUE NOT NULL, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())`,
  ];

  for (const sql of statements) {
    await db.exec(sql);
  }

  // Email verification tokens table
  await db.exec(`CREATE TABLE IF NOT EXISTS email_verification_tokens (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), token TEXT UNIQUE NOT NULL, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())`);

  // Signup intents — email-first signup flow (pre-registration)
  await db.exec(`CREATE TABLE IF NOT EXISTS signup_intents (id TEXT PRIMARY KEY, email TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'family', token TEXT UNIQUE NOT NULL, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())`);

  // Push notification subscriptions table
  await db.exec(`CREATE TABLE IF NOT EXISTS push_subscriptions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), endpoint TEXT NOT NULL, subscription_json TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())`);

  // Shared care recipients — allow multiple family members to access the same care recipient
  await db.exec(`CREATE TABLE IF NOT EXISTS care_recipient_shares (id TEXT PRIMARY KEY, care_recipient_id TEXT NOT NULL REFERENCES care_recipients(id), shared_with_user_id TEXT NOT NULL REFERENCES users(id), permission TEXT DEFAULT 'view', shared_by_user_id TEXT NOT NULL REFERENCES users(id), created_at TIMESTAMPTZ DEFAULT NOW())`);

  // OAuth linked accounts (Google, Apple, etc.)
  await db.exec(`CREATE TABLE IF NOT EXISTS oauth_accounts (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), provider TEXT NOT NULL, provider_user_id TEXT NOT NULL, provider_email TEXT, access_token TEXT, refresh_token TEXT, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())`);

  // TOTP two-factor authentication
  await db.exec(`CREATE TABLE IF NOT EXISTS user_2fa (id TEXT PRIMARY KEY, user_id TEXT UNIQUE NOT NULL REFERENCES users(id), totp_secret TEXT NOT NULL, is_enabled INTEGER DEFAULT 0, backup_codes TEXT, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())`);

  // Trusted devices (remember this device for 2FA bypass)
  await db.exec(`CREATE TABLE IF NOT EXISTS trusted_devices (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), device_fingerprint TEXT NOT NULL, device_name TEXT, last_used TIMESTAMPTZ DEFAULT NOW(), expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())`);

  // Care teams — group of people coordinating care for one recipient
  await db.exec(`CREATE TABLE IF NOT EXISTS care_teams (id TEXT PRIMARY KEY, name TEXT NOT NULL, care_recipient_id TEXT NOT NULL REFERENCES care_recipients(id), created_by TEXT NOT NULL REFERENCES users(id), created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())`);

  // Care team members
  await db.exec(`CREATE TABLE IF NOT EXISTS care_team_members (id TEXT PRIMARY KEY, care_team_id TEXT NOT NULL REFERENCES care_teams(id), user_id TEXT NOT NULL REFERENCES users(id), role TEXT NOT NULL DEFAULT 'member', invited_by TEXT REFERENCES users(id), joined_at TIMESTAMPTZ DEFAULT NOW(), created_at TIMESTAMPTZ DEFAULT NOW())`);

  // Care team invites (email-based, token-verified)
  await db.exec(`CREATE TABLE IF NOT EXISTS care_team_invites (id TEXT PRIMARY KEY, care_team_id TEXT NOT NULL REFERENCES care_teams(id), invited_email TEXT NOT NULL, invited_by TEXT NOT NULL REFERENCES users(id), role TEXT NOT NULL DEFAULT 'member', token TEXT UNIQUE NOT NULL, status TEXT NOT NULL DEFAULT 'pending', expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())`);

  // Platform-wide invites (admin-sent, for onboarding new users)
  await db.exec(`CREATE TABLE IF NOT EXISTS platform_invites (id TEXT PRIMARY KEY, invited_email TEXT NOT NULL, invited_by TEXT NOT NULL REFERENCES users(id), role TEXT NOT NULL DEFAULT 'caregiver', token TEXT UNIQUE NOT NULL, status TEXT NOT NULL DEFAULT 'pending', expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())`);

  // Caregiver identity/certification document images
  await db.exec(`CREATE TABLE IF NOT EXISTS caregiver_documents (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), document_type TEXT NOT NULL, file_data TEXT NOT NULL, file_name TEXT, metadata TEXT, created_at TIMESTAMPTZ DEFAULT NOW())`);

  // User feedback submissions
  await db.exec(`CREATE TABLE IF NOT EXISTS feedback (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), category TEXT NOT NULL, description TEXT NOT NULL, mood TEXT, screenshot TEXT, page_context TEXT, tags TEXT, status TEXT NOT NULL DEFAULT 'new', admin_notes TEXT, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())`);

  // Background check payments (one-time $30 fee for caregivers)
  await db.exec(`CREATE TABLE IF NOT EXISTS background_check_payments (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), stripe_payment_intent TEXT UNIQUE, amount REAL DEFAULT 30, status TEXT DEFAULT 'pending', created_at TIMESTAMPTZ DEFAULT NOW(), completed_at TIMESTAMPTZ)`);

  // Payout preferences (caregiver payout speed selection)
  await db.exec(`CREATE TABLE IF NOT EXISTS payout_preferences (id TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE REFERENCES users(id), speed TEXT DEFAULT 'standard', updated_at TIMESTAMPTZ DEFAULT NOW())`);

  // Conversations (direct, group, care_team)
  await db.exec(`CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, type TEXT NOT NULL DEFAULT 'direct', name TEXT, care_team_id TEXT REFERENCES care_teams(id), created_by TEXT REFERENCES users(id), created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())`);

  // Conversation members
  await db.exec(`CREATE TABLE IF NOT EXISTS conversation_members (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id), user_id TEXT NOT NULL REFERENCES users(id), role TEXT NOT NULL DEFAULT 'member', joined_at TIMESTAMPTZ DEFAULT NOW(), last_read_at TIMESTAMPTZ)`);

  // User connections (friend/contact requests)
  await db.exec(`CREATE TABLE IF NOT EXISTS connections (id TEXT PRIMARY KEY, requester_id TEXT NOT NULL REFERENCES users(id), recipient_id TEXT NOT NULL REFERENCES users(id), status TEXT NOT NULL DEFAULT 'pending', created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())`);

  // Help/FAQ articles (admin-managed, dynamic)
  await db.exec(`CREATE TABLE IF NOT EXISTS help_articles (id TEXT PRIMARY KEY, category TEXT NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL, link_page TEXT, link_label TEXT, role_visibility TEXT, sort_order INTEGER DEFAULT 0, is_published INTEGER DEFAULT 1, related_feedback_ids TEXT, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())`);

  // Blocked emails (admin-managed registration blocklist)
  await db.exec(`CREATE TABLE IF NOT EXISTS blocked_emails (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, reason TEXT, blocked_by TEXT REFERENCES users(id), created_at TIMESTAMPTZ DEFAULT NOW())`);

  // Session offers (negotiation / counter-offer chain)
  await db.exec(`CREATE TABLE IF NOT EXISTS session_offers (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES care_sessions(id), from_user_id TEXT NOT NULL REFERENCES users(id), to_user_id TEXT NOT NULL REFERENCES users(id), offered_rate REAL NOT NULL, message TEXT, status TEXT NOT NULL DEFAULT 'pending', parent_offer_id TEXT, round_number INTEGER NOT NULL DEFAULT 1, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())`);

  // Platform settings (key-value store for auto-generated config like VAPID keys)
  await db.exec(`CREATE TABLE IF NOT EXISTS platform_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())`);

  // Passkeys (WebAuthn) — passwordless login via biometrics/security keys
  await db.exec(`CREATE TABLE IF NOT EXISTS user_passkeys (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), credential_id TEXT NOT NULL UNIQUE, public_key TEXT NOT NULL, counter BIGINT DEFAULT 0, device_type TEXT, backed_up INTEGER DEFAULT 0, transports TEXT, name TEXT DEFAULT 'Passkey', created_at TIMESTAMPTZ DEFAULT NOW(), last_used TIMESTAMPTZ)`);

  // Admin audit log — tracks all admin actions for accountability
  await db.exec(`CREATE TABLE IF NOT EXISTS admin_audit_log (id TEXT PRIMARY KEY, admin_user_id TEXT NOT NULL, action TEXT NOT NULL, target_type TEXT, target_id TEXT, details TEXT, ip_address TEXT, created_at TIMESTAMPTZ DEFAULT NOW())`);

  // ─── v1.64.0 (honest-override batch): admin vouches ───
  // A vouch is an admin's approval of ONE caregiver working for ONE family
  // ("I can vouch for this pair") — it is NOT a background check and never
  // displays as one. Gates: vouched caregivers can claim/work jobs only for
  // their vouched family; a real Checkr result (is_background_checked=1) is
  // required for everything else. bg_check_admin_approved is deprecated from
  // all gates in favor of this table.
  await db.exec(`CREATE TABLE IF NOT EXISTS bg_admin_vouches (
    id TEXT PRIMARY KEY,
    caregiver_user_id TEXT NOT NULL REFERENCES users(id),
    family_user_id TEXT NOT NULL REFERENCES users(id),
    vouched_by TEXT NOT NULL,
    note TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    revoked_at TIMESTAMPTZ,
    revoked_by TEXT
  )`);
  await db.exec(`CREATE INDEX IF NOT EXISTS idx_vouches_caregiver ON bg_admin_vouches(caregiver_user_id) WHERE revoked_at IS NULL`);

  // Migrations for existing databases
  // ⚠️  FROZEN as baseline '000_legacy_baseline' (v1.82.0) — runs ONCE per database.
  // DO NOT add new statements here; they will never execute on existing databases.
  // Add new schema changes to MIGRATIONS_V2 (defined after this array runs).
  const migrations = [
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS notification_prefs TEXT`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified INTEGER DEFAULT 0`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS recurrence_rule TEXT`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS recurrence_group_id TEXT`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS is_demo INTEGER DEFAULT 0`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password INTEGER DEFAULT 0`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS linked_user_id TEXT REFERENCES users(id)`,
    `ALTER TABLE messages ADD COLUMN IF NOT EXISTS conversation_id TEXT REFERENCES conversations(id)`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin INTEGER DEFAULT 0`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS is_tester INTEGER DEFAULT 0`,
    // Availability table: add type and note columns
    `ALTER TABLE availability ADD COLUMN IF NOT EXISTS type TEXT DEFAULT 'available'`,
    `ALTER TABLE availability ADD COLUMN IF NOT EXISTS note TEXT`,
    // Ensure admin_role column exists before the promote below (its dedicated
    // ADD COLUMN runs later in this list, which previously made this UPDATE fail).
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_role TEXT`,
    // Auto-promote Pete's real account to admin    // Backfill is_demo flag for demo accounts seeded before the column existed.
    // Batch 5 (v1.63.0): guarded one-time via platform_settings marker — previously
    // this re-ran every boot, so a real user later registered with one of these
    // legacy addresses would silently be flagged demo. Runs once more, then never again.
    `UPDATE users SET is_demo = 1
       WHERE email IN ('pete@inplace.care', 'david.lee@inplace.care', 'susan.lee@inplace.care', 'maria@inplace.care', 'betty@inplace.care')
         AND NOT EXISTS (SELECT 1 FROM platform_settings WHERE key = 'migr_is_demo_backfill_v1')`,
    `INSERT INTO platform_settings (key, value) VALUES ('migr_is_demo_backfill_v1', 'done') ON CONFLICT (key) DO NOTHING`,
    // Caregiver profile: Checkr background check fields
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS legal_first_name TEXT`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS legal_last_name TEXT`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS date_of_birth TEXT`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS ssn_last4 TEXT`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS address_line1 TEXT`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS address_line2 TEXT`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS zip TEXT`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS dl_number TEXT`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS dl_state TEXT`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS checkr_status TEXT DEFAULT 'pending'`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS checkr_candidate_id TEXT`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS checkr_invitation_id TEXT`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS checkr_report_id TEXT`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS background_check_consent INTEGER DEFAULT 0`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS background_check_consent_at TIMESTAMPTZ`,
    // v1.5.0 — Caregiver work location, stoplight, terms
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS work_location_address TEXT`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS work_latitude REAL`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS work_longitude REAL`,
    // v1.105.121 — how we came to know where she is: 'address' (geocoded from what she typed)
    // or 'device' (her phone, coarsened to ~1 mile). NULL means we do not know, which is now a
    // state with consequences rather than a quiet gap.
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS location_source TEXT`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS care_stoplight TEXT`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS terms_accepted_at TIMESTAMPTZ`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS terms_version TEXT`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS onboarding_complete INTEGER DEFAULT 0`,
    // v1.5.0 — Care recipient health profile
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS pets TEXT`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS pet_allergies TEXT`, /* PHI */
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS food_allergies TEXT`, /* PHI */
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS medical_conditions TEXT`, /* PHI */
    // v1.5.0 — User health/pet profile (for caregivers and family)
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS pets TEXT`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS pet_allergies TEXT`, /* PHI */
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS food_allergies TEXT`, /* PHI */
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS medical_conditions TEXT`, /* PHI */
    // v1.5.0 — Message type for special messages (video_call, system, etc.)
    `ALTER TABLE messages ADD COLUMN IF NOT EXISTS message_type TEXT DEFAULT 'text'`,
    `ALTER TABLE messages ADD COLUMN IF NOT EXISTS metadata TEXT`,
    // Profile photo for user avatars
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_photo TEXT`,
    // Medical care disclaimer
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS disclaimer_accepted_at TIMESTAMPTZ`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS disclaimer_version TEXT`,
    // Stripe Connect for caregivers
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS stripe_account_id TEXT`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS stripe_onboard_complete INTEGER DEFAULT 0`,
    // Stripe checkout reference on payments
    `ALTER TABLE payments ADD COLUMN IF NOT EXISTS stripe_checkout_id TEXT`,
    `ALTER TABLE payments ADD COLUMN IF NOT EXISTS stripe_payment_intent TEXT`,
    // v1.9.0 — Payout speed tracking on payments
    `ALTER TABLE payments ADD COLUMN IF NOT EXISTS payout_speed TEXT DEFAULT 'standard'`,
    // v1.9.0 — Background check payment tracking on caregiver profiles
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS background_check_paid INTEGER DEFAULT 0`,
    // v1.10.0 — Per-user relationship label for care team members
    `ALTER TABLE care_team_members ADD COLUMN IF NOT EXISTS relationship_label TEXT`,
    // v1.12.0 — Tiered rates for caregivers (daytime / nighttime / overnight)
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS rate_daytime REAL`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS rate_nighttime REAL`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS rate_overnight REAL`,
    // v1.12.0 — Session pricing: agreed rate, surcharge, tier breakdown, budget
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS agreed_rate REAL`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS short_notice_surcharge REAL DEFAULT 0`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS rate_tier TEXT`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS budget_max REAL`,
    // v1.13.0 — Proposed rate (family's offered hourly rate)
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS proposed_rate REAL`,
    // v1.13.2 — Academic program tracking for caregivers
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS academic_program TEXT`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS academic_program_year TEXT`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS needs_hour_reports INTEGER DEFAULT 0`,
    // v1.12.0 — Backfill tiered rates from hourly_rate
    // H1 guard (v1.69.0): one-time; reads COALESCE(rate_daytime, hourly_rate) everywhere, so new profiles don't need this
    `UPDATE caregiver_profiles SET rate_daytime = hourly_rate WHERE rate_daytime IS NULL AND hourly_rate IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM platform_settings WHERE key = 'migr_rate_daytime_backfill_v1')`,
    `INSERT INTO platform_settings (key, value) VALUES ('migr_rate_daytime_backfill_v1', 'done') ON CONFLICT (key) DO NOTHING`,
    // v1.20.2 — Allow group/team messages without a single recipient
    `ALTER TABLE messages ALTER COLUMN recipient_id DROP NOT NULL`,
    // v1.14.0 — Dual-role support: users can have multiple roles
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS roles TEXT`,
    // Backfill roles from existing single role column
    // H1 guard (v1.69.0): one-time; registration + seed always write roles now
    `UPDATE users SET roles = '["' || role || '"]' WHERE roles IS NULL AND role IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM platform_settings WHERE key = 'migr_roles_backfill_v1')`,
    `INSERT INTO platform_settings (key, value) VALUES ('migr_roles_backfill_v1', 'done') ON CONFLICT (key) DO NOTHING`,
    // v1.20.4 — Care recipient photo
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS photo TEXT`,
    // v1.21.0 — Care recipient emoji avatar
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS emoji TEXT`,
    // v1.21.7 — Cancellation tracking
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS cancelled_by TEXT`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS late_cancel INTEGER DEFAULT 0`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS cancelled_caregiver_id TEXT`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS cancel_reason TEXT`,
    // v1.21.7 — Reviews: allow review_type to track cancellation reviews
    `ALTER TABLE reviews ADD COLUMN IF NOT EXISTS review_type TEXT DEFAULT 'completion'`,
    // v1.21.9 — Onboarding event tracking (errors, completions, drop-offs)
    `CREATE TABLE IF NOT EXISTS onboarding_events (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      email TEXT,
      event_type TEXT NOT NULL,
      step INTEGER,
      step_name TEXT,
      error_message TEXT,
      error_source TEXT,
      metadata TEXT,
      user_agent TEXT,
      ip_address TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_onboarding_events_user ON onboarding_events(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_onboarding_events_type ON onboarding_events(event_type)`,
    `CREATE INDEX IF NOT EXISTS idx_onboarding_events_created ON onboarding_events(created_at)`,
    // v1.22.1 — Add flow column to distinguish login/register/onboarding/password-reset/demo events
    `ALTER TABLE onboarding_events ADD COLUMN IF NOT EXISTS flow TEXT DEFAULT 'onboarding'`,
    `CREATE INDEX IF NOT EXISTS idx_onboarding_events_flow ON onboarding_events(flow)`,
    // v1.27.7 — Soft-delete: anonymize users instead of hard-deleting
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_email TEXT`,
    // v1.31.0 — Care recipient permission tier (full/collaborative/managed)
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS permission_tier TEXT DEFAULT 'full'`,
    // v1.31.1 — Visibility settings: which sections the care recipient can see (JSON)
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS visibility_settings TEXT`,
    // v1.32.0 — Check-in/check-out fields on visit_logs
    `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS arrival_mood TEXT`,
    `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS departure_mood TEXT`,
    `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS condition_tags TEXT`,
    `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS care_feedback TEXT`,
    `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS service_feedback TEXT`,
    // v1.33.0 — Check-in timing gate: admin override for early check-in
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS early_check_in_allowed INTEGER DEFAULT 0`,
    // v1.33.0 — Location tagging on check-in
    `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS check_in_latitude REAL`,
    `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS check_in_longitude REAL`,
    // v1.57.72 — Test mode flag for admin impersonation check-ins
    `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS is_test INTEGER DEFAULT 0`,
    // v1.33.0 — Track which notifications have been sent per session (prevents duplicates)
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS notifications_sent TEXT`,
    // v1.70.0 — REMOVED: the v1.31.0 boot backfill that linked care_recipients to
    // care_for users BY NAME MATCH. linked_user_id grants CaredForView (schedule,
    // care details, messages) — at scale, two people with the same name meant the
    // wrong person could be silently granted another person's PHI on the next boot.
    // Linking must only happen via unique identifiers: self-signup links by user id
    // at INSERT (auth.js/oauth.js); a claim-by-invite flow (token + email match) is
    // the intended path for family-created recipients.
    // v1.33.12 — Reply-to support for messages
    `ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_to_id TEXT`,
    // v1.33.12 — Emoji reactions on messages
    `CREATE TABLE IF NOT EXISTS message_reactions (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id),
      emoji TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(message_id, user_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_message_reactions_message ON message_reactions(message_id)`,
    // v1.33.17 — Care preferences (rated importance) and AI-generated care summary
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS care_preferences TEXT`, /* PHI-risk — follow-up details may contain medical info */
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS care_preference_details TEXT`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS ai_care_summary TEXT`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS ai_care_summary_updated_at TIMESTAMPTZ`,
    // v1.33.32 — Timezone per care recipient (enables multi-state expansion)
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS timezone TEXT DEFAULT 'America/New_York'`,
    // v1.33.86 — Caregiver-configurable overnight minimum hours (default 6)
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS min_overnight_hours REAL DEFAULT 6`,
    // v1.34.5 — Direct offers: track which caregiver an offer was sent to
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS offered_to_caregiver_id TEXT`,
    // v1.34.34 — Exclusive timer: when the direct offer expires and becomes open
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS exclusive_until TIMESTAMPTZ`,
    // v1.34.35 — Accessibility preferences (text size, etc.) stored as JSON
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS accessibility_prefs TEXT`,
    // v1.70.0 — REMOVED: the v1.34.36 boot backfill (CROSS JOIN users) that linked
    // any unlinked care_recipient to an ARBITRARY care_for user — no name, email, or
    // family condition tied the user to the recipient. Same PHI hazard as above, worse.
    // v1.34.38 — SMS session reminders for care recipients (Tier 1)
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS sms_phone TEXT`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS notification_channel TEXT DEFAULT 'push'`,
    // v1.34.46 — Caregiver-facing care briefing (concise, AI-summarized)
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS caregiver_briefing TEXT`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS caregiver_briefing_updated_at TIMESTAMPTZ`,
    `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS briefing_acknowledged_at TIMESTAMPTZ`,
    // v1.34.55 — Caregiver interview openness preference
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS open_to_interview INTEGER`,
    // v1.34.59 — Caregiver care preferences (JSON: green/yellow/red per service type)
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS care_preferences TEXT`,
    // v1.35.0 — Consent & Authorization Verification System (Phase 1a)
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS authorization_tier TEXT DEFAULT 'unset'`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS consent_status TEXT DEFAULT 'pending'`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS consent_method TEXT`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS consent_verified_at TIMESTAMPTZ`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS consent_reviewed_by TEXT`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS consent_notes TEXT`,
    // v1.35.0 — Authorization documents (Tier 2: POA, guardianship uploads)
    `CREATE TABLE IF NOT EXISTS authorization_documents (
      id TEXT PRIMARY KEY,
      care_recipient_id TEXT NOT NULL,
      submitted_by TEXT NOT NULL,
      document_type TEXT NOT NULL,
      file_data TEXT NOT NULL,
      file_name TEXT,
      file_size INTEGER,
      mime_type TEXT,
      upload_status TEXT DEFAULT 'uploaded',
      admin_notes TEXT,
      reviewed_by TEXT,
      reviewed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_auth_docs_recipient ON authorization_documents(care_recipient_id)`,
    `CREATE INDEX IF NOT EXISTS idx_auth_docs_submitted ON authorization_documents(submitted_by)`,
    // v1.35.0 — Attestations (Tier 3: family member attests care recipient is aware)
    `CREATE TABLE IF NOT EXISTS attestations (
      id TEXT PRIMARY KEY,
      care_recipient_id TEXT NOT NULL,
      attesting_user_id TEXT NOT NULL,
      relationship_to_recipient TEXT,
      attestation_text TEXT NOT NULL,
      signature_name TEXT NOT NULL,
      signed_at TIMESTAMPTZ DEFAULT NOW(),
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_attestations_recipient ON attestations(care_recipient_id)`,
    // v1.35.0 — Verification attempts (Tier 3: phone/SMS/video/code verification of care recipient)
    `CREATE TABLE IF NOT EXISTS verification_attempts (
      id TEXT PRIMARY KEY,
      attestation_id TEXT,
      care_recipient_id TEXT NOT NULL,
      verification_code TEXT,
      verification_method TEXT DEFAULT 'code_entry',
      status TEXT DEFAULT 'pending',
      attempted_at TIMESTAMPTZ,
      verified_at TIMESTAMPTZ,
      expires_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_verification_recipient ON verification_attempts(care_recipient_id)`,
    `CREATE INDEX IF NOT EXISTS idx_verification_status ON verification_attempts(status)`,
    // v1.35.0 — First-visit confirmations (caregiver confirms care recipient awareness)
    `CREATE TABLE IF NOT EXISTS first_visit_confirmations (
      id TEXT PRIMARY KEY,
      care_recipient_id TEXT NOT NULL,
      caregiver_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      confirmation TEXT NOT NULL,
      notes TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_fvc_recipient ON first_visit_confirmations(care_recipient_id)`,
    `CREATE INDEX IF NOT EXISTS idx_fvc_session ON first_visit_confirmations(session_id)`,
    // v1.35.9 — Unique constraint to prevent double-submit race condition
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_fvc_session_unique ON first_visit_confirmations(session_id)`,
    // v1.35.0 — Backfill: existing care recipients with linked_user_id → tier1/verified/self_signup    // v1.35.0 — Backfill: existing care recipients without linked_user_id → tier3/verified/legacy_account (don't break existing users)    // v1.35.4 — Phase 2a: Add failed_attempts counter to verification_attempts
    `ALTER TABLE verification_attempts ADD COLUMN IF NOT EXISTS failed_attempts INTEGER DEFAULT 0`,
    // v1.36.0 — Phase 4a: Unified document verification system
    `CREATE TABLE IF NOT EXISTS verified_documents (
      id TEXT PRIMARY KEY,
      owner_type TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      uploaded_by TEXT NOT NULL,
      category TEXT NOT NULL,
      document_type TEXT NOT NULL,
      file_data TEXT NOT NULL,
      file_name TEXT,
      file_size INTEGER,
      mime_type TEXT,
      status TEXT DEFAULT 'pending',
      ai_classification TEXT,
      ai_reviewed_at TIMESTAMPTZ,
      admin_reviewed_by TEXT,
      admin_reviewed_at TIMESTAMPTZ,
      admin_notes TEXT,
      expires_at TIMESTAMPTZ,
      replaced_by TEXT,
      metadata TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_vdocs_owner ON verified_documents(owner_type, owner_id)`,
    `CREATE INDEX IF NOT EXISTS idx_vdocs_status ON verified_documents(status)`,
    `CREATE INDEX IF NOT EXISTS idx_vdocs_category ON verified_documents(category)`,
    `CREATE INDEX IF NOT EXISTS idx_vdocs_uploaded_by ON verified_documents(uploaded_by)`,
    // v1.36.0 — Consent audit log (family-facing timeline)
    `CREATE TABLE IF NOT EXISTS consent_audit_log (
      id TEXT PRIMARY KEY,
      care_recipient_id TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      event_type TEXT NOT NULL,
      description TEXT NOT NULL,
      metadata TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_cal_recipient ON consent_audit_log(care_recipient_id)`,
    `CREATE INDEX IF NOT EXISTS idx_cal_event ON consent_audit_log(event_type)`,
    // v1.36.0 — Managed mode columns on care_recipients
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS managed_by_user_id TEXT`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS managed_reason TEXT`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS managed_at TIMESTAMPTZ`,
    // v1.36.0 — Backfill: copy authorization_documents → verified_documents (idempotent via INSERT ... ON CONFLICT DO NOTHING)    // v1.36.0 — Backfill: copy caregiver_documents → verified_documents    // v1.37.0 — Consent redesign: care recipient email + outreach tracking
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS email TEXT`,
    // v1.37.0 — Consent outreach: track what was sent to care recipient and their response
    `CREATE TABLE IF NOT EXISTS consent_outreach (
      id TEXT PRIMARY KEY,
      care_recipient_id TEXT NOT NULL,
      attestation_id TEXT,
      sent_to_email TEXT,
      sent_to_phone TEXT,
      outreach_type TEXT DEFAULT 'email',
      outreach_token TEXT UNIQUE,
      recipient_response TEXT,
      recipient_response_notes TEXT,
      responded_at TIMESTAMPTZ,
      expires_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_outreach_recipient ON consent_outreach(care_recipient_id)`,
    `CREATE INDEX IF NOT EXISTS idx_outreach_token ON consent_outreach(outreach_token)`,
    // v1.37.0 — Admin review fields on attestations
    `ALTER TABLE attestations ADD COLUMN IF NOT EXISTS admin_reviewed_by TEXT`,
    `ALTER TABLE attestations ADD COLUMN IF NOT EXISTS admin_reviewed_at TIMESTAMPTZ`,
    `ALTER TABLE attestations ADD COLUMN IF NOT EXISTS admin_notes TEXT`,
    `ALTER TABLE attestations ADD COLUMN IF NOT EXISTS admin_status TEXT DEFAULT 'pending'`,
    // v1.37.0 — Consent notes on care_recipients (admin rejection reason, etc.)
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS consent_notes TEXT`,
    // v1.37.0 — First-visit confirmation: add booking_paused flag for "no"/"unable" responses
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS bookings_paused INTEGER DEFAULT 0`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS bookings_paused_reason TEXT`,
    // v1.37.0 — Caregiver production readiness: admin-managed background check override
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS bg_check_admin_approved INTEGER DEFAULT 0`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS bg_check_admin_approved_by TEXT`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS bg_check_admin_approved_at TIMESTAMPTZ`,
    // v1.38.0 — User address fields (for billing, care coordination)
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS address_line1 TEXT`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS address_line2 TEXT`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS city TEXT`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS state TEXT`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS zip TEXT`,
    // v1.39.4 — Stripe Identity Verification for caregivers
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS stripe_verification_session_id TEXT`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS identity_verified INTEGER DEFAULT 0`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS identity_verification_status TEXT DEFAULT 'none'`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS identity_verified_at TIMESTAMPTZ`,
    // v1.39.21 — IP fraud detection on consent outreach
    `ALTER TABLE attestations ADD COLUMN IF NOT EXISTS attester_ip TEXT`, /* PHI-risk */
    `ALTER TABLE consent_outreach ADD COLUMN IF NOT EXISTS responder_ip TEXT`, /* PHI-risk */
    `ALTER TABLE consent_outreach ADD COLUMN IF NOT EXISTS ip_match_flag INTEGER DEFAULT 0`,
    `ALTER TABLE consent_outreach ADD COLUMN IF NOT EXISTS phone_verification_required INTEGER DEFAULT 0`,
    `ALTER TABLE consent_outreach ADD COLUMN IF NOT EXISTS phone_verification_code TEXT`,
    `ALTER TABLE consent_outreach ADD COLUMN IF NOT EXISTS phone_verification_sent_at TIMESTAMPTZ`,
    `ALTER TABLE consent_outreach ADD COLUMN IF NOT EXISTS phone_verified_at TIMESTAMPTZ`,
    // v1.39.38 — Account lockout after failed logins
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_login_attempts INTEGER DEFAULT 0`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS last_failed_login TIMESTAMPTZ`,
    // v1.39.43 — Refresh tokens for session revocation
    `CREATE TABLE IF NOT EXISTS refresh_tokens (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), token_hash TEXT UNIQUE NOT NULL, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())`,
    // v1.39.47 — Stripe Customer ID for family payment setup
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS stripe_customer_id TEXT`,
    // v1.39.59 — Time proposals (caregiver counter-offers for scheduling conflicts)
    // v1.39.60 — Admin review tracking for customer service
    `ALTER TABLE reviews ADD COLUMN IF NOT EXISTS admin_status TEXT DEFAULT 'pending'`,
    `ALTER TABLE reviews ADD COLUMN IF NOT EXISTS admin_notes TEXT`,
    `ALTER TABLE reviews ADD COLUMN IF NOT EXISTS admin_reviewed_by TEXT`,
    `ALTER TABLE reviews ADD COLUMN IF NOT EXISTS admin_reviewed_at TIMESTAMPTZ`,
    // Auto-flag reviews < 3 stars as 'flagged' on insert is handled in application logic

    // v1.39.65 — Audit logging for security monitoring
    `CREATE TABLE IF NOT EXISTS audit_log (
      id SERIAL PRIMARY KEY,
      user_id TEXT,
      user_email TEXT,
      user_role TEXT,
      action TEXT NOT NULL,
      endpoint TEXT,
      method TEXT,
      ip_address TEXT,
      user_agent TEXT,
      details JSONB,
      severity TEXT DEFAULT 'info',
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_audit_log_user ON audit_log(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_audit_log_action ON audit_log(action)`,
    `CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_audit_log_severity ON audit_log(severity)`,

    `CREATE TABLE IF NOT EXISTS time_proposals (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES care_sessions(id),
      caregiver_profile_id TEXT NOT NULL REFERENCES caregiver_profiles(id),
      caregiver_user_id TEXT NOT NULL REFERENCES users(id),
      proposed_date TEXT NOT NULL,
      proposed_time TEXT NOT NULL,
      message TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      expires_at TIMESTAMPTZ,
      responded_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`,

    // ─── v1.39.75 — Session Accountability System ───

    // Payment authorization tracking (Stripe PaymentIntent with manual capture)
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS stripe_payment_intent_id TEXT`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS payment_authorized_at TIMESTAMPTZ`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS payment_captured_at TIMESTAMPTZ`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS payment_voided_at TIMESTAMPTZ`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS authorized_amount INTEGER`, // cents
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS payment_status TEXT`, // 'authorized' | 'paid' | 'voided'

    // Late check-in tracking
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS late_check_in INTEGER DEFAULT 0`, // boolean
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS late_minutes INTEGER`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS late_resolution TEXT`, // 'extend' | 'truncate' | null (pending)
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS late_resolution_at TIMESTAMPTZ`,

    // No-show tracking
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS caregiver_no_show INTEGER DEFAULT 0`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS caregiver_no_show_at TIMESTAMPTZ`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS family_no_show INTEGER DEFAULT 0`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS family_no_show_flagged_at TIMESTAMPTZ`,

    // Review requirement tracking
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS review_required INTEGER DEFAULT 0`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS review_completed INTEGER DEFAULT 0`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS review_reminded_at TIMESTAMPTZ`,

    // On-my-way / ETA tracking
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS on_my_way_at TIMESTAMPTZ`,

    // Session disputes
    `CREATE TABLE IF NOT EXISTS session_disputes (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES care_sessions(id),
      filed_by TEXT NOT NULL REFERENCES users(id),
      filed_by_role TEXT NOT NULL,
      reason TEXT NOT NULL,
      description TEXT,
      evidence_notes TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      admin_notes TEXT,
      resolved_by TEXT REFERENCES users(id),
      resolved_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_disputes_session ON session_disputes(session_id)`,
    `CREATE INDEX IF NOT EXISTS idx_disputes_status ON session_disputes(status)`,

    // ─── v1.39.76 — Admin Approval Gate for New Signups ───
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS account_approved INTEGER DEFAULT 0`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS approved_by TEXT`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ`,
    // Auto-approve demo and admin users only (real signups require manual approval)    // Backfill: rename session_booked → session_requested + fix message text
    // H1 guard (v1.69.0): one-time; nothing writes 'session_booked' anymore
    `UPDATE activity_feed SET event_type = 'session_requested', message = REPLACE(message, 'booked', 'requested') WHERE event_type = 'session_booked'
       AND NOT EXISTS (SELECT 1 FROM platform_settings WHERE key = 'migr_activity_feed_rename_v1')`,
    `INSERT INTO platform_settings (key, value) VALUES ('migr_activity_feed_rename_v1', 'done') ON CONFLICT (key) DO NOTHING`,
    // v1.43.0 — 2hr response window for time proposals
    `ALTER TABLE time_proposals ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ`,

    // v1.45.0 — Interview Flow System
    // Interviews table: tracks interview requests between family and caregiver
    `CREATE TABLE IF NOT EXISTS interviews (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES care_sessions(id),
      requested_by TEXT NOT NULL REFERENCES users(id),
      requested_of TEXT NOT NULL REFERENCES users(id),
      interview_type TEXT NOT NULL DEFAULT 'video',
      status TEXT NOT NULL DEFAULT 'pending',
      conversation_id TEXT REFERENCES conversations(id),
      call_started_at TIMESTAMPTZ,
      call_ended_at TIMESTAMPTZ,
      call_duration_seconds INTEGER,
      cancelled_by TEXT,
      cancel_reason TEXT,
      reminder_48h_sent INTEGER DEFAULT 0,
      reminder_24h_sent INTEGER DEFAULT 0,
      reminder_2h_sent INTEGER DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_interviews_session ON interviews(session_id)`,
    `CREATE INDEX IF NOT EXISTS idx_interviews_requested_by ON interviews(requested_by)`,
    `CREATE INDEX IF NOT EXISTS idx_interviews_requested_of ON interviews(requested_of)`,
    `CREATE INDEX IF NOT EXISTS idx_interviews_status ON interviews(status)`,
    // Interview columns on care_sessions
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS interview_required INTEGER DEFAULT 0`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS interview_type TEXT`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS interview_status TEXT`,

    // v1.46.0 — Caregiver account pause on no-show
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS account_paused INTEGER DEFAULT 0`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS account_paused_reason TEXT`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS account_paused_at TIMESTAMPTZ`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS account_reinstated_at TIMESTAMPTZ`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS account_reinstated_by TEXT`,
    // v1.46.10 — Admin service messaging
    `ALTER TABLE messages ADD COLUMN IF NOT EXISTS sender_label TEXT`,
    // v1.58.46 — Soft-delete messages (tombstone)
    `ALTER TABLE messages ADD COLUMN IF NOT EXISTS is_deleted INTEGER DEFAULT 0`,
    `ALTER TABLE messages ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP`,
    // v1.47.1 — iPAi session summaries + coaching
    `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS ai_summary TEXT`,
    `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS ai_coaching TEXT`,
    // v1.48.1 — Family AI notes + care plan
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS family_ai_notes TEXT`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS ai_care_plan TEXT`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS ai_care_plan_updated_at TIMESTAMPTZ`,
    // v1.49.10 — Safety flags table
    `CREATE TABLE IF NOT EXISTS safety_flags (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      flag_type TEXT NOT NULL,
      user_message TEXT,
      conversation_id TEXT,
      ipai_response TEXT,
      status TEXT DEFAULT 'pending',
      reviewed_by TEXT REFERENCES users(id),
      reviewed_at TIMESTAMPTZ,
      admin_notes TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    // v1.46.12 — Cost tracking
    `CREATE TABLE IF NOT EXISTS platform_costs (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      description TEXT,
      amount NUMERIC(10,2) NOT NULL,
      period_month TEXT NOT NULL,
      source TEXT DEFAULT 'manual',
      created_by TEXT REFERENCES users(id),
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    // v1.46.15 — Recurring expenses
    `ALTER TABLE platform_costs ADD COLUMN IF NOT EXISTS recurrence TEXT DEFAULT 'one-time'`,
    `ALTER TABLE platform_costs ADD COLUMN IF NOT EXISTS active INTEGER DEFAULT 1`,
    `CREATE TABLE IF NOT EXISTS recurring_expenses (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      description TEXT,
      amount NUMERIC(10,2) NOT NULL,
      recurrence TEXT NOT NULL DEFAULT 'monthly',
      start_month TEXT NOT NULL,
      end_month TEXT,
      active INTEGER DEFAULT 1,
      created_by TEXT REFERENCES users(id),
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    // v1.48.0 — AI Care Plan Generation
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS ai_care_plan TEXT`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS ai_care_plan_updated_at TIMESTAMPTZ`,
    // v1.50.19 — Early departure tracking
    `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS early_departure_reason TEXT`,
    `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS early_departure_minutes REAL`,
    // v1.50.27 — Admin alert dismiss snapshot
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_alerts_snapshot TEXT`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_alerts_seen_at TIMESTAMPTZ`,
    // v1.50.29 — BG check rejection flow
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS bg_check_rejection_reason TEXT`,
    // v1.50.32 — Checkr certification: legal_middle_name + ETA tracking
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS legal_middle_name TEXT`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS checkr_eta TIMESTAMPTZ`,
    // v1.50.40 — Safety flag evidence threads
    `ALTER TABLE safety_flags ADD COLUMN IF NOT EXISTS admin_read_at TIMESTAMPTZ`,
    `ALTER TABLE safety_flags ADD COLUMN IF NOT EXISTS severity TEXT`,
    `CREATE TABLE IF NOT EXISTS safety_flag_events (
      id TEXT PRIMARY KEY,
      safety_flag_id TEXT NOT NULL REFERENCES safety_flags(id),
      event_type TEXT NOT NULL,
      actor_id TEXT REFERENCES users(id),
      actor_label TEXT,
      content TEXT,
      metadata JSONB,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS safety_flag_threads (
      id TEXT PRIMARY KEY,
      safety_flag_id TEXT NOT NULL REFERENCES safety_flags(id),
      conversation_id TEXT NOT NULL REFERENCES conversations(id),
      participant_user_id TEXT NOT NULL REFERENCES users(id),
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    // v1.50.42 — Notes on cost entries
    `ALTER TABLE platform_costs ADD COLUMN IF NOT EXISTS notes TEXT`,

    // v1.50.78 — Referrals & milestones
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS referral_code TEXT`,
    `CREATE TABLE IF NOT EXISTS referrals (
      id TEXT PRIMARY KEY,
      referrer_user_id TEXT NOT NULL REFERENCES users(id),
      referred_email TEXT,
      referred_phone TEXT,
      referred_user_id TEXT REFERENCES users(id),
      referral_code TEXT,
      status TEXT DEFAULT 'pending',
      sent_at TIMESTAMPTZ DEFAULT NOW(),
      claimed_at TIMESTAMPTZ
    )`,
    `CREATE TABLE IF NOT EXISTS milestones (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      milestone_type TEXT NOT NULL,
      milestone_value INTEGER NOT NULL,
      acknowledged INTEGER DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`,

    // v1.50.80 — Background check archive (permanent record that survives user deletion)
    `CREATE TABLE IF NOT EXISTS background_check_archive (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      user_email TEXT,
      user_first_name TEXT,
      user_last_name TEXT,
      caregiver_profile_id TEXT,
      checkr_candidate_id TEXT,
      checkr_report_id TEXT,
      checkr_invitation_id TEXT,
      checkr_status TEXT,
      is_background_checked INTEGER DEFAULT 0,
      background_check_paid INTEGER DEFAULT 0,
      bg_check_admin_approved INTEGER DEFAULT 0,
      bg_check_admin_approved_by TEXT,
      bg_check_admin_approved_at TIMESTAMPTZ,
      legal_first_name TEXT,
      legal_last_name TEXT,
      archived_at TIMESTAMPTZ DEFAULT NOW(),
      archived_reason TEXT,
      original_created_at TIMESTAMPTZ,
      metadata JSONB
    )`,

    // v1.51.15 — Kindred access flag
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS companion_access INTEGER DEFAULT 0`,

    // v1.51.42 — Fix: clear review_required on cancelled sessions that aren't no-shows
    // v1.51.48 — Kindred: configurable name for care recipient (what family calls them)
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS called_by TEXT`,

    // v1.51.49 — Tips & gratitude feature
    `CREATE TABLE IF NOT EXISTS tips (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES care_sessions(id),
      family_user_id TEXT NOT NULL REFERENCES users(id),
      caregiver_id TEXT NOT NULL,
      amount_cents INTEGER NOT NULL DEFAULT 0,
      reason_text TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS gratitude_keywords TEXT`,

    // v1.51.66 — Billing contact on care teams (delegate payment to a team member)
    `ALTER TABLE care_teams ADD COLUMN IF NOT EXISTS billing_user_id TEXT REFERENCES users(id)`,

    // v1.51.81 — Server-side message archive (was localStorage-only, lost on login)
    `ALTER TABLE conversation_members ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ`,
    `ALTER TABLE conversation_members ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ`, // Batch 4: per-user soft-delete of a conversation (messages are never hard-deleted)

    // v1.51.82 — Push reliability: track consecutive failures to auto-remove dead tokens
    `ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS fail_count INTEGER DEFAULT 0`,

    `ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS last_success_at TIMESTAMPTZ`,
    `ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS last_failure_at TIMESTAMPTZ`,

    // ─── v1.53.0 — Admin rebuild: tickets, role levels, geolocation ───

    // Tickets table — replaces/upgrades the feedback pipeline
    `CREATE TABLE IF NOT EXISTS admin_tickets (
      id TEXT PRIMARY KEY,
      subject TEXT NOT NULL,
      description TEXT,
      category TEXT NOT NULL DEFAULT 'general',
      priority TEXT NOT NULL DEFAULT 'medium',
      status TEXT NOT NULL DEFAULT 'open',
      reporter_user_id TEXT REFERENCES users(id),
      assigned_to TEXT REFERENCES users(id),
      related_session_id TEXT REFERENCES care_sessions(id),
      related_user_id TEXT REFERENCES users(id),
      related_safety_flag_id TEXT,
      source TEXT DEFAULT 'user',
      admin_notes TEXT,
      resolved_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )`,

    // Ticket comments/thread
    `CREATE TABLE IF NOT EXISTS admin_ticket_comments (
      id TEXT PRIMARY KEY,
      ticket_id TEXT NOT NULL REFERENCES admin_tickets(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES users(id),
      content TEXT NOT NULL,
      is_internal INTEGER DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`,

    // Admin role level on users (god, ops, cs, view — null = not admin)
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_role TEXT`,

    // Admin sticky notes on users
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_notes TEXT`,

    // Visit geolocation — check-in/out coordinates
    `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS check_in_lat REAL`,
    `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS check_in_lng REAL`,
    `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS check_out_lat REAL`,
    `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS check_out_lng REAL`,
    `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS check_in_distance_ft REAL`,
    // Batch 2 (v1.60.0) — proof-of-presence evidence: geofence flag + check-out distance
    `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS check_in_geo_flag TEXT`,
    `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS check_out_distance_ft REAL`,
    `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS check_out_geo_flag TEXT`,

    // ─── v1.54.0 — Tip-with-payment & auto-pay ───
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS payment_due_at TIMESTAMPTZ`,
    `ALTER TABLE payments ADD COLUMN IF NOT EXISTS tip_cents INTEGER DEFAULT 0`,
    `ALTER TABLE payments ADD COLUMN IF NOT EXISTS tip_reason TEXT`,
    `ALTER TABLE payments ADD COLUMN IF NOT EXISTS auto_charged INTEGER DEFAULT 0`,
    // ─── v1.54.7 — Private-only requests ───
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS private_only INTEGER DEFAULT 0`,
    // ─── v1.55.0 — Manual payments (Send Payment feature) ───
    `CREATE TABLE IF NOT EXISTS manual_payments (
      id TEXT PRIMARY KEY,
      from_user_id TEXT NOT NULL REFERENCES users(id),
      to_caregiver_id TEXT NOT NULL REFERENCES caregiver_profiles(id),
      amount_cents INTEGER NOT NULL,
      note TEXT,
      stripe_session_id TEXT,
      stripe_payment_intent_id TEXT,
      status TEXT DEFAULT 'pending',
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    // ─── v1.55.5 — Payout expected date for manual payments ───
    `ALTER TABLE manual_payments ADD COLUMN IF NOT EXISTS payout_expected_date TEXT`,
    // ─── v1.56.0 — In-app notifications table ───
    `CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      body TEXT,
      type TEXT DEFAULT 'general',
      data TEXT,
      read INTEGER DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications(user_id, read, created_at DESC)`,
    // ─── v1.57.0 — Pre-set tip for auto-pay grace period ───
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS pending_tip_cents INTEGER DEFAULT 0`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS pending_tip_reason TEXT`,
    // ─── v1.57.8 — Offline sync support for check-in/check-out ───
    `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS offline_sync INTEGER DEFAULT 0`,
    // ─── v1.57.8 — Document retention on account deletion (fraud/audit protection) ───
    `ALTER TABLE caregiver_documents ADD COLUMN IF NOT EXISTS retained_from_deleted INTEGER DEFAULT 0`,
    `ALTER TABLE caregiver_documents ADD COLUMN IF NOT EXISTS deleted_user_email TEXT`,
    `ALTER TABLE verified_documents ADD COLUMN IF NOT EXISTS retained_from_deleted INTEGER DEFAULT 0`,
    `ALTER TABLE verified_documents ADD COLUMN IF NOT EXISTS deleted_user_email TEXT`,
    `ALTER TABLE authorization_documents ADD COLUMN IF NOT EXISTS retained_from_deleted INTEGER DEFAULT 0`,
    `ALTER TABLE authorization_documents ADD COLUMN IF NOT EXISTS deleted_user_email TEXT`,

    // ─── v1.58.0 — Versioned legal documents (terms, privacy, liability) ───
    `CREATE TABLE IF NOT EXISTS legal_documents (
      id TEXT PRIMARY KEY,
      doc_type TEXT NOT NULL,
      version TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      change_summary TEXT,
      previous_version TEXT,
      published_by TEXT REFERENCES users(id),
      published_at TIMESTAMPTZ DEFAULT NOW(),
      is_active INTEGER DEFAULT 1,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS user_legal_acceptances (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      document_id TEXT NOT NULL REFERENCES legal_documents(id),
      doc_type TEXT NOT NULL,
      version TEXT NOT NULL,
      accepted_at TIMESTAMPTZ DEFAULT NOW(),
      ip_address TEXT,
      user_agent TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_legal_docs_type_active ON legal_documents(doc_type, is_active)`,
    `CREATE INDEX IF NOT EXISTS idx_legal_acceptances_user ON user_legal_acceptances(user_id, doc_type)`,
    // ─── v1.58.1 — Time change proposals for confirmed sessions ───
    `CREATE TABLE IF NOT EXISTS time_change_proposals (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES care_sessions(id),
      proposed_by TEXT NOT NULL,
      proposed_by_user_id TEXT NOT NULL REFERENCES users(id),
      original_time TEXT NOT NULL,
      original_duration REAL NOT NULL,
      proposed_time TEXT NOT NULL,
      proposed_duration REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      acknowledged_by_user_id TEXT REFERENCES users(id),
      acknowledged_at TIMESTAMPTZ,
      cancel_fee_hours REAL,
      reason TEXT,
      is_within_24h INTEGER DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_time_change_session ON time_change_proposals(session_id, status)`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS pending_time_change_id TEXT`,

    // v1.57.12 — Flex timing policy for overtime
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS flex_timing TEXT DEFAULT 'strict'`,
    // flex_timing values: 'strict' (no overtime), 'flexible' (30 min max), 'open' (2 hr max)
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS overtime_minutes INTEGER DEFAULT 0`,
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS overtime_cost REAL DEFAULT 0`,

    // Family-level default flex preference (so they don't re-pick every booking)
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS default_flex_timing TEXT DEFAULT 'flexible'`,

    // v1.57.14 — Trusted admin IPs (passkey-verified)
    `CREATE TABLE IF NOT EXISTS trusted_admin_ips (
      id SERIAL PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      ip_address TEXT NOT NULL,
      user_agent TEXT,
      label TEXT,
      verified_via TEXT DEFAULT 'login',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      last_seen_at TIMESTAMPTZ DEFAULT NOW(),
      expires_at TIMESTAMPTZ DEFAULT (NOW() + INTERVAL '90 days'),
      UNIQUE(user_id, ip_address)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_trusted_ips_user ON trusted_admin_ips(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_trusted_ips_lookup ON trusted_admin_ips(user_id, ip_address)`,

    // v1.57.47 — Self-onboarding for care_for role users
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS self_onboarding_complete INTEGER DEFAULT 0`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS date_of_birth DATE`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS preferred_name TEXT`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS emergency_contact_phone TEXT`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS emergency_contact_relationship TEXT`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS terms_accepted_at TIMESTAMPTZ`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS terms_version TEXT`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS non_medical_acknowledged INTEGER DEFAULT 0`,

    // v1.57.53 — Add self-onboarding ID verification columns to existing verified_documents table
    // (Table was created in v1.36.0 with different schema; CREATE TABLE IF NOT EXISTS was a no-op)
    `ALTER TABLE verified_documents ADD COLUMN IF NOT EXISTS doc_type TEXT`,
    `ALTER TABLE verified_documents ADD COLUMN IF NOT EXISTS file_path TEXT`,
    `ALTER TABLE verified_documents ADD COLUMN IF NOT EXISTS extracted_data TEXT`,
    `ALTER TABLE verified_documents ADD COLUMN IF NOT EXISTS ai_confidence REAL DEFAULT 0`,
    `ALTER TABLE verified_documents ADD COLUMN IF NOT EXISTS ai_concerns TEXT`,
    `ALTER TABLE verified_documents ADD COLUMN IF NOT EXISTS is_verified INTEGER DEFAULT 0`,
    `ALTER TABLE verified_documents ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ`,
    `ALTER TABLE verified_documents ADD COLUMN IF NOT EXISTS verified_by TEXT`,

    // v1.57.85 — Allow caregivers to dismiss no-show alert banners
    `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS no_show_acknowledged INTEGER DEFAULT 0`,

    // v1.58.32 — Arrival SMS reminders for care recipients (customizable intervals)
    // JSON array of minutes before session: e.g. [120, 60, 30] = 2hr, 1hr, 30min
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS sms_reminder_intervals TEXT DEFAULT '[120, 60, 30]'`,

    // v1.58.34 — Dashboard performance indexes
    // Core session queries (dashboard, schedule, notifications) all filter by user + date
    `CREATE INDEX IF NOT EXISTS idx_care_sessions_family_date ON care_sessions(family_user_id, scheduled_date DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_care_sessions_caregiver_date ON care_sessions(caregiver_id, scheduled_date DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_care_sessions_status_date ON care_sessions(status, scheduled_date DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_care_sessions_recipient_date ON care_sessions(care_recipient_id, scheduled_date DESC)`,
    // Activity feed — every dashboard load queries this
    `CREATE INDEX IF NOT EXISTS idx_activity_feed_family ON activity_feed(family_user_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_activity_feed_recipient ON activity_feed(care_recipient_id, created_at DESC)`,
    // Reviews — N+1 lookup per completed session
    `CREATE INDEX IF NOT EXISTS idx_reviews_session_family ON reviews(session_id, family_user_id)`,
    // Visit photos — ordered by created_at in dashboard
    `CREATE INDEX IF NOT EXISTS idx_visit_photos_created ON visit_photos(created_at DESC)`,
    // Visit logs — joined on session_id constantly
    `CREATE INDEX IF NOT EXISTS idx_visit_logs_session ON visit_logs(session_id)`,

    // v1.79.0 — Payments page v2: which card/account paid
    `ALTER TABLE payments ADD COLUMN IF NOT EXISTS card_brand TEXT`,
    `ALTER TABLE payments ADD COLUMN IF NOT EXISTS card_last4 TEXT`,

    // v1.76.0 — Family care observations (session-less notes with AI harvesting)
    `ALTER TABLE recipient_notes ADD COLUMN IF NOT EXISTS needs_attention INTEGER DEFAULT 0`,
    `ALTER TABLE recipient_notes ADD COLUMN IF NOT EXISTS photo TEXT`, /* PHI — streamed via endpoint, never in list payloads */
    `ALTER TABLE recipient_notes ADD COLUMN IF NOT EXISTS categories TEXT`,
    `ALTER TABLE recipient_notes ADD COLUMN IF NOT EXISTS ai_highlights TEXT`,
    `CREATE INDEX IF NOT EXISTS idx_recipient_notes_recipient ON recipient_notes(care_recipient_id, created_at DESC)`,

    // v1.72.0 — Reimbursements: family expense ledger (settlement recorded, no platform money movement)
    `CREATE TABLE IF NOT EXISTS reimbursements (
      id TEXT PRIMARY KEY,
      care_team_id TEXT NOT NULL REFERENCES care_teams(id),
      care_recipient_id TEXT REFERENCES care_recipients(id),
      requested_by TEXT NOT NULL REFERENCES users(id),
      payee_user_id TEXT NOT NULL REFERENCES users(id),
      amount NUMERIC(10,2) NOT NULL,
      description TEXT NOT NULL,
      category TEXT DEFAULT 'other',
      expense_date TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      self_recorded INTEGER DEFAULT 0,
      approved_by TEXT REFERENCES users(id),
      approved_at TIMESTAMPTZ,
      declined_reason TEXT,
      paid_at TIMESTAMPTZ,
      paid_method TEXT,
      paid_reference TEXT,
      paid_by TEXT REFERENCES users(id),
      cancelled_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS reimbursement_receipts (
      id TEXT PRIMARY KEY,
      reimbursement_id TEXT NOT NULL REFERENCES reimbursements(id) ON DELETE CASCADE,
      file_data TEXT NOT NULL, /* base64 data URI — never returned in list payloads (C2 rule) */
      file_name TEXT,
      mime_type TEXT,
      file_size INTEGER,
      uploaded_by TEXT REFERENCES users(id),
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    // v1.74.0 — Recurring reimbursements (standing approval: approver OKs the series once,
    // occurrences are generated pre-approved; settlement still recorded off-platform)
    `CREATE TABLE IF NOT EXISTS reimbursement_schedules (
      id TEXT PRIMARY KEY,
      care_team_id TEXT NOT NULL REFERENCES care_teams(id),
      care_recipient_id TEXT REFERENCES care_recipients(id),
      payee_user_id TEXT NOT NULL REFERENCES users(id),
      created_by TEXT NOT NULL REFERENCES users(id),
      amount NUMERIC(10,2) NOT NULL,
      description TEXT NOT NULL,
      category TEXT DEFAULT 'other',
      day_of_month INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending_approval',
      approved_by TEXT REFERENCES users(id),
      approved_at TIMESTAMPTZ,
      declined_reason TEXT,
      next_run_date TEXT,
      last_run_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_reimb_sched_due ON reimbursement_schedules(status, next_run_date)`,
    `ALTER TABLE reimbursements ADD COLUMN IF NOT EXISTS schedule_id TEXT`,
    `CREATE INDEX IF NOT EXISTS idx_reimb_team_created ON reimbursements(care_team_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_reimb_receipts ON reimbursement_receipts(reimbursement_id)`,
    // v1.72.0 — Venmo handle for off-platform reimbursement settlement
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS venmo_handle TEXT`,
    // v1.73.0 — Zelle contact (email or phone) for off-platform reimbursement settlement
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS zelle_contact TEXT`,

    // v1.67.0 — hot FK indexes (codebase review H3)
    // messages list: WHERE conversation_id = ? ORDER BY created_at DESC
    `CREATE INDEX IF NOT EXISTS idx_messages_conversation_created ON messages(conversation_id, created_at DESC)`,
    // payment lookups by session across payments/sessions/admin/financials/accountability
    `CREATE INDEX IF NOT EXISTS idx_payments_session ON payments(session_id)`,
    // Notifications — queried on every page load
    `CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at DESC)`,
    // v1.57.73 — Client version tracking (web/iOS/Android, app_version, user_agent)
    `CREATE TABLE IF NOT EXISTS user_client_info (
      user_id TEXT PRIMARY KEY REFERENCES users(id),
      app_version TEXT,
      user_agent TEXT,
      platform TEXT,
      last_seen_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_user_client_info_last_seen ON user_client_info(last_seen_at DESC)`,

    // v1.58.71 — Separate column for structured iPAi care intelligence JSON.
    // Before this, /api/care-intelligence was caching its JSON output to ai_care_summary,
    // clobbering the plain-text caregiver-facing summary written by /generate-summary.
    // The profile screen reads ai_care_summary as text, so the JSON rendered as gibberish.
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS ai_care_intelligence TEXT`,
    `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS ai_care_intelligence_updated_at TIMESTAMPTZ`,
    // One-time cleanup: move any existing ai_care_summary values that are clearly the
    // structured JSON (have "headline" and "insights" keys) into the new column.
    `UPDATE care_recipients
       SET ai_care_intelligence = ai_care_summary,
           ai_care_intelligence_updated_at = ai_care_summary_updated_at,
           ai_care_summary = NULL,
           ai_care_summary_updated_at = NULL
     WHERE ai_care_summary IS NOT NULL
       AND ai_care_intelligence IS NULL
       AND TRIM(BOTH FROM ai_care_summary) LIKE '{%}'
       AND ai_care_summary LIKE '%"headline"%'
       AND ai_care_summary LIKE '%"insights"%'
       AND NOT EXISTS (SELECT 1 FROM platform_settings WHERE key = 'migr_ai_summary_json_move_v1')`, /* H1 guard (v1.69.0): one-time; the JSON writer targets ai_care_intelligence since v1.58.71 */
    `INSERT INTO platform_settings (key, value) VALUES ('migr_ai_summary_json_move_v1', 'done') ON CONFLICT (key) DO NOTHING`,

    // ─── Batch 4 (v1.62.0) — money columns REAL(float) → NUMERIC(10,2) ───
    // Guarded + idempotent: only converts a column that is still real/double precision,
    // so it runs exactly once and never rewrites the tables on subsequent boots.
    `DO $$
     DECLARE r RECORD;
     BEGIN
       FOR r IN SELECT * FROM (VALUES
         ('payments','amount'),('payments','platform_fee'),('payments','caregiver_payout'),
         ('care_sessions','estimated_cost'),('care_sessions','actual_cost'),('care_sessions','agreed_rate'),
         ('care_sessions','short_notice_surcharge'),('care_sessions','proposed_rate'),('care_sessions','overtime_cost'),
         ('caregiver_profiles','hourly_rate'),('caregiver_profiles','rate_daytime'),
         ('caregiver_profiles','rate_nighttime'),('caregiver_profiles','rate_overnight'),
         ('session_offers','offered_rate'),
         ('background_check_payments','amount')
       ) AS t(tbl, col)
       LOOP
         IF EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_name = r.tbl AND column_name = r.col
             AND data_type IN ('real','double precision')
         ) THEN
           EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE numeric(10,2) USING %I::numeric(10,2)', r.tbl, r.col, r.col);
           RAISE NOTICE 'Batch4: converted %.% to numeric(10,2)', r.tbl, r.col;
         END IF;
       END LOOP;
     END $$;`,
  ];
  // ─── v1.82.0: statements that must run EVERY boot (deliberately not one-time) ───
  const PER_BOOT_STATEMENTS = [
    // admin promote (safety net if DB restored)
    `UPDATE users SET is_admin = 1, admin_role = 'god' WHERE email = 'peterjslee@gmail.com'`,
    // tier1 backfill — PER-BOOT pending consent policy decision (lawyer agenda)
    `UPDATE care_recipients SET authorization_tier = 'tier1', consent_status = 'verified', consent_method = 'self_signup', consent_verified_at = NOW() WHERE linked_user_id IS NOT NULL AND authorization_tier = 'unset'`,
    // tier3 backfill — PER-BOOT pending consent policy decision (lawyer agenda)
    `UPDATE care_recipients SET authorization_tier = 'tier3', consent_status = 'verified', consent_method = 'legacy_account', consent_verified_at = NOW() WHERE linked_user_id IS NULL AND authorization_tier = 'unset'`,
    // authorization_documents → verified_documents sync (uploads still write the OLD table — real fix is at upload path)
    `INSERT INTO verified_documents (id, owner_type, owner_id, uploaded_by, category, document_type, file_data, file_name, file_size, mime_type, status, admin_notes, admin_reviewed_by, admin_reviewed_at, created_at, updated_at)
     SELECT id, 'care_recipient', care_recipient_id, submitted_by, 'consent', document_type, file_data, file_name, file_size, mime_type,
       CASE upload_status WHEN 'approved' THEN 'approved' WHEN 'rejected' THEN 'rejected' ELSE 'pending' END,
       admin_notes, reviewed_by, reviewed_at, created_at, updated_at
     FROM authorization_documents WHERE id NOT IN (SELECT id FROM verified_documents) AND id IS NOT NULL`,
    // caregiver_documents → verified_documents sync (same)
    `INSERT INTO verified_documents (id, owner_type, owner_id, uploaded_by, category, document_type, file_data, file_name, file_size, mime_type, status, created_at, updated_at)
     SELECT id, 'caregiver', (SELECT cp.id FROM caregiver_profiles cp WHERE cp.user_id = cd.user_id LIMIT 1), user_id,
       CASE WHEN document_type IN ('dl_front', 'dl_back', 'drivers_license', 'id_front', 'id_back') THEN 'identity' ELSE 'certification' END,
       CASE document_type WHEN 'dl_front' THEN 'DL_Front' WHEN 'dl_back' THEN 'DL_Back' WHEN 'drivers_license' THEN 'DL_Front' WHEN 'id_front' THEN 'ID_Front' WHEN 'id_back' THEN 'ID_Back' WHEN 'certification' THEN 'Other_Cert' ELSE 'Other' END,
       file_data, file_name, 0, 'image/jpeg', 'pending', created_at, created_at
     FROM caregiver_documents cd WHERE id NOT IN (SELECT id FROM verified_documents) AND id IS NOT NULL`,
    // auto-approve demo/admin (seed doesn't set it)
    `UPDATE users SET account_approved = 1 WHERE account_approved = 0 AND (is_demo = 1 OR is_admin = 1)`,
    // clear review_required on cancelled non-no-shows (state may still occur)
    `UPDATE care_sessions SET review_required = 0 WHERE status = 'cancelled' AND (caregiver_no_show IS NULL OR caregiver_no_show = 0) AND review_required = 1`,
  ];

  // ─── v1.82.0: versioned migration runner (review H1, step 2) ───
  // The legacy `migrations` array above (~400 statements) used to replay on EVERY
  // boot. It now runs exactly once per database as baseline '000_legacy_baseline',
  // recorded in schema_migrations. New schema changes go in MIGRATIONS_V2 below —
  // DO NOT add to the legacy array; post-baseline databases will never run it again.
  await db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ DEFAULT NOW())`);
  const appliedRows = await db.prepare("SELECT id FROM schema_migrations").all();
  const applied = new Set(appliedRows.map((r) => r.id));

  if (!applied.has('000_legacy_baseline')) {
    console.log(`  Running legacy baseline (${migrations.length} statements, first boot on this database)...`);
    for (const sql of migrations) {
      try { await db.exec(sql); } catch (e) { /* column may already exist */ }
    }
    await db.prepare("INSERT INTO schema_migrations (id) VALUES ('000_legacy_baseline') ON CONFLICT (id) DO NOTHING").run();
    console.log("  Legacy baseline recorded — it will not replay on future boots.");
  }

  // Per-boot safety nets and load-bearing syncs (see labels above) — always run
  for (const sql of PER_BOOT_STATEMENTS) {
    try { await db.exec(sql); } catch (e) {
      try { require("../utils/sentry").captureException(e, { where: "db: per-boot statement" }); } catch {}
    }
  }

  // ─── MIGRATIONS_V2: add new schema changes here as { id, statements } ───
  // Each runs exactly once per database, in order, inside a transaction.
  const MIGRATIONS_V2 = [
    // { id: '001_example', statements: [`ALTER TABLE x ADD COLUMN IF NOT EXISTS y TEXT`] },
    {
      // v1.87.0 (infra #7): one malformed tags/page_context row has been in prod
      // feedback since ~v1.74.2 (tolerated by safeJson, but every list pays for
      // it). NULL any value that does not parse as JSON — version-safe DO block,
      // no pg_input_is_valid dependency.
      id: "001_null_malformed_feedback_json",
      statements: [
        `DO $mig$
         DECLARE r RECORD;
         BEGIN
           FOR r IN SELECT id, tags, page_context FROM feedback
                    WHERE tags IS NOT NULL OR page_context IS NOT NULL LOOP
             BEGIN PERFORM r.tags::json;
             EXCEPTION WHEN others THEN UPDATE feedback SET tags = NULL WHERE id = r.id; END;
             BEGIN PERFORM r.page_context::json;
             EXCEPTION WHEN others THEN UPDATE feedback SET page_context = NULL WHERE id = r.id; END;
           END LOOP;
         END $mig$;`,
      ],
    },
    {
      // v1.95.0 — split DIAGNOSED conditions from OBSERVED concerns (Pete's
      // July 11 insight: "early stage dementia" in health_conditions was a
      // family observation, not a diagnosis, and every AI generator treated it
      // with diagnosis weight). health_conditions now means formal diagnoses;
      // observed_concerns is a JSON array of family/caregiver observations
      // ("serious memory issues suggesting dementia", "tends to fall").
      // Existing entries stay in health_conditions — families move items
      // themselves; the UI explains the split.
      id: "002_observed_concerns",
      statements: [
        `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS observed_concerns TEXT`,
      ],
    },
    {
      // v1.97.0 — push subscription hygiene (July 13 forensic trace):
      // (a) duplicate rows for the same (user_id, endpoint) — subscribe-native
      //     raced against the token-refresh listener and double-inserted
      //     (Sara had 2 identical iOS tokens → double pushes);
      // (b) the same endpoint parked under MULTIPLE users — admin impersonation
      //     sessions auto-subscribed the admin's browser under the impersonated
      //     user, so "Sara's web push" was actually Pete's Chrome.
      // Dedupe keeping the newest row per (user_id, endpoint), then enforce
      // uniqueness so the race can never re-create dupes. Cross-user endpoint
      // squatting self-heals via the reclaim logic in /api/push/subscribe.
      id: "003_push_subscription_dedupe",
      statements: [
        `DELETE FROM push_subscriptions p1
         USING push_subscriptions p2
         WHERE p1.user_id = p2.user_id AND p1.endpoint = p2.endpoint
           AND (p1.updated_at < p2.updated_at
                OR (p1.updated_at = p2.updated_at AND p1.id < p2.id))`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_push_subs_user_endpoint
         ON push_subscriptions(user_id, endpoint)`,
      ],
    },
    {
      // v1.97.0 — "to / from" settlement model (Pete's letter metaphor):
      // the requester picks HOW they want to be paid back (the "to" address),
      // the approver picks WHICH account it comes from (the "from" address).
      // All of these are LABELS ONLY (e.g. "Truist checking ****4321") — full
      // account/routing numbers are never stored; the actual transfer happens
      // in the family's own banking app.
      id: "004_reimbursement_to_from",
      statements: [
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS bank_contact TEXT`,
        `ALTER TABLE reimbursements ADD COLUMN IF NOT EXISTS payout_method TEXT`,
        `ALTER TABLE reimbursements ADD COLUMN IF NOT EXISTS payout_details TEXT`,
        `ALTER TABLE reimbursements ADD COLUMN IF NOT EXISTS paid_from_account_id TEXT`,
        `ALTER TABLE reimbursements ADD COLUMN IF NOT EXISTS paid_from_label TEXT`,
        `CREATE TABLE IF NOT EXISTS team_funding_accounts (
          id TEXT PRIMARY KEY,
          care_team_id TEXT NOT NULL REFERENCES care_teams(id),
          label TEXT NOT NULL,
          type TEXT DEFAULT 'bank',
          is_default INTEGER DEFAULT 0,
          created_by TEXT REFERENCES users(id),
          created_at TIMESTAMPTZ DEFAULT NOW(),
          updated_at TIMESTAMPTZ DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_team_funding_team ON team_funding_accounts(care_team_id)`,
      ],
    },
    {
      // v1.98.0 — in-app ACH reimbursements (Pete accepted the Phase-2 risk to
      // test person-to-person). Any user can become a PAYOUT recipient with
      // their own Stripe Connect account (separate from the pay-IN customer +
      // payment methods). payout_status tracks the async ACH lifecycle
      // (processing → succeeded/failed over ~1-4 business days).
      id: "006_inapp_ach_reimbursements",
      statements: [
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS stripe_account_id TEXT`,
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS stripe_onboard_complete INTEGER DEFAULT 0`,
        `ALTER TABLE reimbursements ADD COLUMN IF NOT EXISTS payout_status TEXT`,
        `ALTER TABLE reimbursements ADD COLUMN IF NOT EXISTS stripe_payment_intent TEXT`,
      ],
    },
    {
      // v1.97.1 — payout destination verification: when the requester picks a
      // bank that is ACTUALLY linked to their InPlace/Stripe profile (vs. a
      // typed description), the server marks it verified so the approver can
      // trust where the money is going.
      id: "005_payout_verified",
      statements: [
        `ALTER TABLE reimbursements ADD COLUMN IF NOT EXISTS payout_verified INTEGER DEFAULT 0`,
      ],
    },
    {
      // v1.98.15 — coalesce reimbursement pushes. When the approver approves,
      // pays, and the charge confirms in one sitting, the requester used to get
      // 3 separate pushes. Instead we enqueue a per-(recipient, reimbursement)
      // digest with a rolling ~2-minute fire time; a sweeper sends ONE push that
      // reflects the reimbursement's final state. A partial unique index keeps a
      // single PENDING digest per pair while allowing sent history rows (so a
      // later, genuinely separate ACH settlement can still notify).
      id: "007_reimbursement_push_digests",
      statements: [
        `CREATE TABLE IF NOT EXISTS reimbursement_push_digests (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          reimbursement_id TEXT NOT NULL,
          care_team_id TEXT,
          fire_at TIMESTAMPTZ NOT NULL,
          sent INTEGER DEFAULT 0,
          sent_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )`,
        `CREATE UNIQUE INDEX IF NOT EXISTS uq_reimb_digest_pending ON reimbursement_push_digests(user_id, reimbursement_id) WHERE sent = 0`,
        `CREATE INDEX IF NOT EXISTS idx_reimb_digest_due ON reimbursement_push_digests(sent, fire_at)`,
      ],
    },
    {
      // v1.98.17 — Bank deposits view. Stripe batches a connected account's
      // balance into one payout per day, so several reimbursements land as a
      // single bank deposit. The connected-account charge carries source_transfer
      // = the platform transfer id (tr_); the platform PaymentIntent's charge
      // carries the same tr_. Caching that tr_ per reimbursement lets us map each
      // Stripe payout back to the exact requests it paid, without re-deriving it
      // from the PaymentIntent on every load.
      id: "008_reimbursement_transfer_id",
      statements: [
        `ALTER TABLE reimbursements ADD COLUMN IF NOT EXISTS stripe_transfer_id TEXT`,
      ],
    },
    {
      // v1.99.0 — Care Tasks: flexible recurring care-task engine (medication
      // tracking first; bathroom visits/baths/anything next — the engine does
      // not care what the task is). Design: Care_Tasks_Plan_2026-07-22.md.
      //  - care_tasks = the definition ("give Betty her evening medication,
      //    nightly 7pm through Sept 30, assigned to Pete, 45-min grace").
      //  - care_task_occurrences = one row per due instance, lazily
      //    materialized by the poller/routes (UNIQUE task+due_date makes
      //    materialization idempotent). THIS is the record of what was done
      //    and what wasn't. Attribution: completed_by_user_id (an app user)
      //    XOR completed_by_name (a manually-entered helper, e.g. a neighbor);
      //    recorded_by = who tapped. /* PHI: details, note */
      //  - care_task_helpers = remembered manual names per recipient, so the
      //    "who did it" picker pre-fills people like Peggy who aren't users.
      id: "009_care_tasks",
      statements: [
        `CREATE TABLE IF NOT EXISTS care_tasks (
          id TEXT PRIMARY KEY,
          care_recipient_id TEXT NOT NULL REFERENCES care_recipients(id),
          created_by TEXT NOT NULL REFERENCES users(id),
          title TEXT NOT NULL,
          task_type TEXT NOT NULL DEFAULT 'custom',
          details TEXT /* PHI — JSON: med name, dose, instructions */,
          recurrence TEXT NOT NULL DEFAULT 'daily',
          recurrence_days TEXT,
          due_time TEXT NOT NULL,
          tz TEXT,
          start_date TEXT NOT NULL,
          end_date TEXT,
          assigned_user_id TEXT REFERENCES users(id),
          grace_minutes INTEGER NOT NULL DEFAULT 45,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TIMESTAMPTZ DEFAULT NOW(),
          updated_at TIMESTAMPTZ DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_care_tasks_recipient ON care_tasks(care_recipient_id, is_active)`,
        `CREATE TABLE IF NOT EXISTS care_task_occurrences (
          id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL REFERENCES care_tasks(id),
          due_date TEXT NOT NULL,
          due_at TIMESTAMPTZ NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          completed_at TIMESTAMPTZ,
          recorded_by TEXT REFERENCES users(id),
          completed_by_user_id TEXT REFERENCES users(id),
          completed_by_name TEXT,
          note TEXT /* PHI */,
          reminders_sent TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ DEFAULT NOW(),
          /* v1.105.147 — which of the day's times this row is. A medication task due at
             08:00, 12:30 and 18:00 makes three rows for one date, and they are told apart by
             slot, not by due_at: an edit to one time must not collide with another. */
          slot_index INTEGER NOT NULL DEFAULT 0,
          UNIQUE (task_id, due_date, slot_index)
        )`,
        `CREATE INDEX IF NOT EXISTS idx_cto_status_due ON care_task_occurrences(status, due_at)`,
        `CREATE INDEX IF NOT EXISTS idx_cto_task_date ON care_task_occurrences(task_id, due_date DESC)`,
        `CREATE TABLE IF NOT EXISTS care_task_helpers (
          id TEXT PRIMARY KEY,
          care_recipient_id TEXT NOT NULL REFERENCES care_recipients(id),
          name TEXT NOT NULL,
          last_used_at TIMESTAMPTZ DEFAULT NOW(),
          UNIQUE (care_recipient_id, name)
        )`,
      ],
    },
    {
      // v1.98.19 — optional "purpose" tag so reimbursements can be bucketed for
      // outside accounts (real-estate taxes, FSA/HSA, Medicaid, etc.), filtered,
      // and exported. Distinct from the expense `category` (what was bought).
      id: "010_reimbursement_purpose",
      statements: [
        `ALTER TABLE reimbursements ADD COLUMN IF NOT EXISTS purpose TEXT`,
      ],
    },
    {
      // v1.100.0 — Care Events (see Care_Events_Plan_2026-07-22.md).
      // Lightweight situational-awareness events ("Betty has cardiology with
      // Dr. Patel Tuesday 2pm"). Deliberately NOT a calendar: no recurrence
      // (recurring = care_tasks), no sync, no escalation/missed — an event is
      // awareness, not an obligation. Renders inline in Next Up; family-only
      // reminder pushes; one-tap .ics export to the user's own calendar.
      //  - event_date/event_time are naive care-location strings (house
      //    timezone rule, same as care_sessions); event_time NULL = all-day.
      //  - starts_at is the derived TIMESTAMPTZ used by the poller and sorts.
      //  - source/source_meta = provenance ('manual' now; 'email' when the
      //    forward-to-iPAi ingestion ships in Phase 2). Never the raw email.
      id: "011_care_events",
      statements: [
        `CREATE TABLE IF NOT EXISTS care_events (
          id TEXT PRIMARY KEY,
          care_recipient_id TEXT NOT NULL REFERENCES care_recipients(id),
          created_by TEXT REFERENCES users(id),
          title TEXT NOT NULL,
          category TEXT NOT NULL DEFAULT 'other',
          event_date TEXT NOT NULL,
          event_time TEXT,
          end_time TEXT,
          tz TEXT,
          starts_at TIMESTAMPTZ NOT NULL,
          location TEXT,
          details TEXT /* PHI — appointment context is health context */,
          source TEXT NOT NULL DEFAULT 'manual',
          source_meta TEXT,
          reminders_sent TEXT NOT NULL DEFAULT '',
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TIMESTAMPTZ DEFAULT NOW(),
          updated_at TIMESTAMPTZ DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_care_events_recipient ON care_events(care_recipient_id, is_active, event_date)`,
        `CREATE INDEX IF NOT EXISTS idx_care_events_active_start ON care_events(is_active, starts_at)`,
      ],
    },
    {
      // v1.104.2 — new caregiver profiles must not default to "available".
      // The old DEFAULT 1 made a bare auto-created stub read as "Available for
      // Jobs" in the admin panel before the caregiver finished (or even
      // started) the onboarding wizard (surfaced by Julia's live signup).
      // Existing rows are deliberately untouched: real caregivers keep
      // whatever availability they have set. The onboarding wizard submit
      // sets is_available=1 on completion (routes/caregivers.js).
      id: "012_caregiver_available_default",
      statements: [
        `ALTER TABLE caregiver_profiles ALTER COLUMN is_available SET DEFAULT 0`,
      ],
    },
    {
      // v1.105.8 — signup age gate. The app collected no date of birth anywhere and
      // enforced no minimum age, while the Privacy Policy claimed under-13s weren't
      // intended users. Both app stores make you DECLARE an age rating, which is a
      // statement about who can use the app, so it has to be true before it's declared.
      // Nullable on purpose: existing accounts predate this and must not be locked out.
      // Numbered 013 because 012 was already taken by 012_caregiver_available_default.
      // Keying is by exact id string so a duplicate prefix would still have applied, but two
      // 012s is a trip hazard for whoever adds 014. The statement is IF NOT EXISTS, so the
      // renumber replays harmlessly on any database that already ran the 012-named version.
      id: "013_users_date_of_birth",
      statements: [
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS date_of_birth DATE`,
      ],
    },
    {
      // ─── v1.105.13 — App Review guideline 1.2: report content, block users ───
      //
      // Three tables, because these are three genuinely different acts and conflating them
      // is how safety features go wrong:
      //
      //   user_blocks     — LOUD. Mutual, disclosed to both parties, reversible. "I don't
      //                     want to deal with this person." Cancels future visits.
      //   content_reports — QUIET. Never disclosed to the reported party, ever. Goes to
      //                     admin. "This person frightened me." Telling an abuser they were
      //                     reported is how you get someone hurt, so this must never notify.
      //   block_requests  — a managed care recipient (someone whose account another person
      //                     administers) asking their care team leader to block on their
      //                     behalf. careRecipients.js already TELLS recipients that "some
      //                     actions may require care team approval" — this is the first
      //                     mechanism that makes that sentence true.
      //
      // safety_flags is deliberately NOT reused. It looks like a report table but has no
      // reporter column at all: its user_id is the AUTHOR of the offending message, and it
      // is written only by the AI screener. Bolting a human reporter onto it would overload
      // one column with two opposite meanings.
      id: "014_user_blocks_and_reports",
      statements: [
        `CREATE TABLE IF NOT EXISTS user_blocks (
          id TEXT PRIMARY KEY,
          blocker_user_id TEXT NOT NULL REFERENCES users(id),
          blocked_user_id TEXT NOT NULL REFERENCES users(id),
          reason TEXT,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )`,
        // A block is a set membership, not an event log: re-blocking must be idempotent
        // rather than accumulating duplicate rows that the unblock path would then miss.
        `CREATE UNIQUE INDEX IF NOT EXISTS user_blocks_pair
           ON user_blocks (blocker_user_id, blocked_user_id)`,
        // Blocking is SYMMETRIC in effect, so every filter has to ask "did either of us
        // block the other". That means lookups by blocked_user_id are as hot as lookups by
        // blocker_user_id, and both need an index.
        `CREATE INDEX IF NOT EXISTS user_blocks_blocked ON user_blocks (blocked_user_id)`,
        `CREATE TABLE IF NOT EXISTS content_reports (
          id TEXT PRIMARY KEY,
          reporter_user_id TEXT NOT NULL REFERENCES users(id),
          reported_user_id TEXT REFERENCES users(id),
          message_id TEXT,
          conversation_id TEXT,
          category TEXT NOT NULL,
          details TEXT,
          content_snapshot TEXT,
          status TEXT NOT NULL DEFAULT 'pending',
          reviewed_by TEXT REFERENCES users(id),
          reviewed_at TIMESTAMPTZ,
          admin_notes TEXT,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )`,
        // content_snapshot exists because a reported message can be deleted (messages
        // support is_deleted) between the report and the admin reading it. Without a copy
        // taken at report time, the reviewer sees an empty thread and the report is
        // unactionable — which is the same as having no report feature.
        `CREATE INDEX IF NOT EXISTS content_reports_status ON content_reports (status, created_at)`,
        `CREATE TABLE IF NOT EXISTS block_requests (
          id TEXT PRIMARY KEY,
          requester_user_id TEXT NOT NULL REFERENCES users(id),
          target_user_id TEXT NOT NULL REFERENCES users(id),
          care_team_id TEXT REFERENCES care_teams(id),
          reason TEXT,
          status TEXT NOT NULL DEFAULT 'pending',
          decided_by TEXT REFERENCES users(id),
          decided_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS block_requests_open
           ON block_requests (care_team_id, status)`,
      ],
    },
    {
      // ─── v1.105.19 — the 24-hour reconcile window on a late-cancellation fee ───
      //
      // Pete's rule (7/31): "24 hours to reconcile or escalate, otherwise handled by the
      // rules. Silence is consent." The default outcome requires zero action from anybody;
      // deviating from what they signed up for is what costs someone a tap.
      //
      // Why the fee is not captured the instant a family cancels late: the money IS the
      // caregiver's lost wage — that is the entire reason it is a pass-through and not a
      // liquidated damage under the Virginia Consumer Protection Act. So the person with
      // standing to forgive it is the CAREGIVER, not InPlace. This window is where they
      // decide, and where a family can escalate a charge they think is wrong.
      //
      // The whole window has to close inside Stripe's authorization lifetime (~7 days) or
      // the hold evaporates and there is nothing left to capture. 24h leaves ample room,
      // and the dispute backstop below is deliberately well inside it.
      id: "015_cancel_fee_window",
      statements: [
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS cancel_fee_status TEXT`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS cancel_fee_cents INTEGER`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS cancel_fee_deadline TIMESTAMPTZ`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS cancel_fee_decided_at TIMESTAMPTZ`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS cancel_fee_decided_by TEXT`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS cancel_fee_note TEXT`,
        // The poller scans on exactly this pair, and it runs on every tick.
        `CREATE INDEX IF NOT EXISTS care_sessions_cancel_fee_due
           ON care_sessions (cancel_fee_status, cancel_fee_deadline)`,
      ],
    },
    {
      // ─── v1.105.23 — coarsen stored check-in/out coordinates ───
      //
      // The forward fix in geocode.js only helps future visits. Every row already written
      // holds a five-decimal fix on the home of an elderly person, timestamped, which is
      // the actual exposure — a rule change does not un-store what is already stored.
      //
      // Proof-of-presence is carried by check_in_distance_ft and check_in_geo_flag, which
      // are computed from the full-precision reading before it is rounded and are NOT
      // touched here. Nothing about the audit trail weakens; what disappears is the ability
      // to point at a house.
      //
      // 2 decimal places is a cell of roughly 1.1 km by 0.9 km at Virginia's latitude, both
      // larger than the 1,750-foot line Washington's My Health My Data Act draws around
      // "precise location". Irreversible on purpose.
      id: "016_coarsen_visit_coordinates",
      statements: [
        `UPDATE visit_logs SET
           check_in_latitude  = ROUND(check_in_latitude::numeric, 2),
           check_in_longitude = ROUND(check_in_longitude::numeric, 2)
         WHERE check_in_latitude IS NOT NULL`,
        `UPDATE visit_logs SET
           check_out_lat = ROUND(check_out_lat::numeric, 2),
           check_out_lng = ROUND(check_out_lng::numeric, 2)
         WHERE check_out_lat IS NOT NULL`,
      ],
    },
    {
      // ─── v1.105.38 — Family visits ───
      //
      // Betty's real care includes Pete, and Peggy bringing dinner most nights. None of
      // that is a paid session, so none of it existed in the record — while the doctor
      // report and iPAi can only reflect what is recorded. A month with eight family
      // visits and two caregiver visits read as a month with two visits.
      //
      // A SEPARATE TABLE, deliberately, rather than nullable columns on visit_logs.
      // visit_logs.session_id and .caregiver_id are both NOT NULL and fifteen files read
      // that table — most of them JOINing care_sessions. Relaxing those columns would make
      // family rows vanish from some queries and silently appear in others, and the worst
      // version of that is a doctor report implying a nurse observed something a son did.
      // With a separate table every consumer opts IN, labelled; forgetting one means
      // family visits don't show up yet, not that they show up misattributed.
      //
      // Coordinates are COARSENED before they ever arrive here (~1.1km, same as check-in).
      // The geofence decision is made at full precision on the device and thrown away.
      id: "017_family_visits",
      statements: [
        `CREATE TABLE IF NOT EXISTS family_visits (
           id                TEXT PRIMARY KEY,
           care_recipient_id TEXT NOT NULL REFERENCES care_recipients(id),
           user_id           TEXT NOT NULL REFERENCES users(id),
           visited_at        TIMESTAMPTZ NOT NULL,
           duration_minutes  INTEGER,
           summary           TEXT,   /* PHI */
           mood_rating       TEXT,   /* PHI */
           activities        TEXT,
           latitude          REAL,
           longitude         REAL,
           distance_ft       INTEGER,
           geo_flag          TEXT,
           logged_via        TEXT NOT NULL DEFAULT 'manual',
           created_at        TIMESTAMPTZ DEFAULT NOW(),
           updated_at        TIMESTAMPTZ DEFAULT NOW()
         )`,
        `CREATE INDEX IF NOT EXISTS idx_family_visits_recipient
           ON family_visits(care_recipient_id, visited_at DESC)`,
      ],
    },
    {
      // v1.105.42 — remember the last app-icon badge pushed to each device, so the silent
      // badge-correction push only goes out when the number actually CHANGED. Without it
      // every return to the foreground would fire an APNs background push, and Apple
      // throttles those (rightly).
      id: "018_push_last_badge",
      statements: [
        `ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS last_badge INTEGER`,
      ],
    },
    {
      // v1.105.43 — forget every badge v1.105.42 thinks it delivered.
      //
      // That version sent the correction as a BACKGROUND push, which iOS drops unless the
      // app declares UIBackgroundModes → remote-notification (InPlace does not). APNs
      // still answered 200 — "queued", not "shown" — so we recorded a last_badge the phone
      // never displayed. Left alone, the `last_badge === n` guard would now suppress the
      // very first correct push on every device that was live during .42.
      id: "019_reset_last_badge",
      statements: [
        `UPDATE push_subscriptions SET last_badge = NULL`,
      ],
    },
    {
      // v1.105.74 — a photo on a family visit. Pete, from his phone at his mother's house:
      // "I need to be able to add a picture when I log a visit. There doesn't seem to be a
      // way for me to add a picture when I am just quickly logging a visit."
      //
      // Same storage shape as recipient_notes.photo (v1.76.0): the base64 data URI itself,
      // validated at the route for mime, size and magic bytes. Never returned in a list —
      // has_photo only — because a 5MB blob per row would make the visit feed unusable.
      id: "020_family_visit_photo",
      statements: [
        `ALTER TABLE family_visits ADD COLUMN IF NOT EXISTS photo TEXT`,
      ],
    },
    {
      // v1.105.78 — per-invitation capabilities, replacing the view/edit string.
      //
      // Additive and nullable on purpose: a NULL capabilities column means "fall back to the
      // permission string", so every existing share keeps working untouched and the migration
      // can never revoke anyone's access on deploy. utils/capabilities.js does the resolving.
      //
      // The invite carries them too, so what the owner ticks when sending is exactly what the
      // share gets at accept time — rather than being re-derived from a role name later.
      id: "021_share_capabilities",
      statements: [
        `ALTER TABLE care_recipient_shares ADD COLUMN IF NOT EXISTS capabilities TEXT`,
        `ALTER TABLE care_team_invites ADD COLUMN IF NOT EXISTS capabilities TEXT`,
        // Who accepted which privacy statement, and when, at the moment they joined a team.
        // POST /accept-invite did not check this at all: someone could join a care team and
        // reach a health record without ever being shown the privacy statement.
        `ALTER TABLE care_team_invites ADD COLUMN IF NOT EXISTS legal_accepted_at TIMESTAMPTZ`,
        `ALTER TABLE care_team_invites ADD COLUMN IF NOT EXISTS legal_version TEXT`,
      ],
    },
    {
      // v1.105.84 — a caregiver can decline a care request that was sent to her by name.
      //
      // Until now the only responses were Accept and Propose a different time. There was no
      // way to say no, so a request she could not take just sat there, and the family had no
      // signal at all. Pete, having sent one to Julia: "it only allows her to accept or
      // propose a new time. not to decline."
      //
      // The request comes back to the FAMILY to decide rather than going to the open pool —
      // they picked this person by name, so the next choice is theirs.
      id: "022_request_decline",
      statements: [
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS declined_by TEXT`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS declined_at TIMESTAMPTZ`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS decline_reason TEXT`,
      ],
    },
    {
      // v1.105.111 — more than one photo per visit (Pete, 40ad8896).
      //
      // A JSON array of data URIs, alongside the existing single `photo` column rather than
      // instead of it. `photo` keeps holding the FIRST image, so every row written before
      // today still renders, `/:id/photo` still answers, and the `has_photo` flag on the feed
      // keeps meaning what it meant. Additive and nullable: nothing has to be backfilled, and
      // a row with only `photo` set reads as a one-photo visit.
      id: "023_family_visit_photos",
      statements: [
        `ALTER TABLE family_visits ADD COLUMN IF NOT EXISTS photos TEXT`,
      ],
    },
    {
      // v1.105.112 — the AI stops deciding identity; it recommends, and a person decides.
      //
      // `ai_recommendation` holds what the model would have said ('recommend_approve',
      // 'recommend_reject', or 'abstain' below the confidence threshold). It is stored NEXT TO
      // the document rather than in `status`, because a recommendation is not a decision:
      // `status` stays 'pending' until an admin grants or rejects, and nothing in the app may
      // gate on this column.
      //
      // Also backfills the identity documents the AI approved on its own before today. They
      // are moved back to 'pending' — with the old automated verdict preserved here — so they
      // appear in Doc Review and get the human look they never had. Pete: "I want to review
      // everything an AI clears."
      id: "024_identity_ai_recommendation",
      statements: [
        `ALTER TABLE verified_documents ADD COLUMN IF NOT EXISTS ai_recommendation TEXT`,
        `ALTER TABLE verified_documents ADD COLUMN IF NOT EXISTS ai_recommendation_reason TEXT`,
        `UPDATE verified_documents
            SET ai_recommendation = 'recommend_approve',
                ai_recommendation_reason = 'Approved automatically before v1.105.112, with no person asked.',
                status = 'pending',
                is_verified = 0
          WHERE category = 'identity'
            AND document_type != 'selfie'
            AND status = 'approved'
            AND admin_reviewed_by IS NULL`,
      ],
    },
    {
      // ─── v1.105.147 — a care task can be due more than once a day ───
      //
      // Pete: "Would like more availability to check this task off three times where I can
      // mark morning lunch and dinner medication." care_tasks held ONE due_time, and
      // care_task_occurrences was UNIQUE on (task_id, due_date) — one dose per day, enforced
      // by the database.
      //
      // It belongs here rather than in the early ALTER list at the top of this file: those run
      // BEFORE migration 009 creates care_tasks, so an ALTER there is an ALTER on a table that
      // does not exist yet. (Which is exactly how the integration suite caught it.)
      //
      // Order matters. The column first — every existing row defaults to slot 0, which is
      // precisely what it is — then the old constraint comes off, then the new one goes on.
      // Dropping first would leave a window in which two identical rows could be written.
      id: "025_care_task_multi_time",
      statements: [
        `ALTER TABLE care_tasks ADD COLUMN IF NOT EXISTS due_times TEXT`,
        `ALTER TABLE care_task_occurrences ADD COLUMN IF NOT EXISTS slot_index INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE care_task_occurrences DROP CONSTRAINT IF EXISTS care_task_occurrences_task_id_due_date_key`,
        `CREATE UNIQUE INDEX IF NOT EXISTS uniq_cto_task_date_slot ON care_task_occurrences(task_id, due_date, slot_index)`,
      ],
    },
    {
      // ─── v1.105.170 — reactions, for anything, not just messages ───
      //
      // Pete: "I'd like the option to carry this same thing over to people reacting to visits
      // and care notes as well...socialize anywhere that we're leaving feedback." Then:
      // "add the reactions into the notes section."
      //
      // So the table is keyed on (target_type, target_id) rather than a message_id. A note
      // and a family visit are the first two types; the next one is a schema change of zero
      // rows. `message_reactions` is deliberately NOT migrated onto this — it works, Pete
      // confirmed the messages UI three versions ago, and moving live data to prove a point
      // about tidiness is how a working feature breaks. The two converge when there is a
      // reason to touch messages anyway.
      //
      // The UNIQUE index is the rule "one reaction per person per thing" put where it cannot
      // be forgotten: picking a second emoji replaces the first, and the toggle is an upsert
      // rather than a read-then-write that two taps can race.
      id: "026_reactions",
      statements: [
        `CREATE TABLE IF NOT EXISTS reactions (
           id TEXT PRIMARY KEY,
           target_type TEXT NOT NULL,
           target_id TEXT NOT NULL,
           user_id TEXT NOT NULL REFERENCES users(id),
           emoji TEXT NOT NULL,
           created_at TIMESTAMPTZ DEFAULT NOW()
         )`,
        `CREATE UNIQUE INDEX IF NOT EXISTS uniq_reaction_per_person
           ON reactions(target_type, target_id, user_id)`,
        `CREATE INDEX IF NOT EXISTS idx_reactions_target
           ON reactions(target_type, target_id)`,
      ],
    },
    {
      // ─── v1.105.171 — which sections you keep folded up ───
      //
      // Pete: "it should stick, too...if I minimize the reimbursements because i don't really
      // look at that...the next time i log in i want it minimized too. if I leave the care
      // notes open because I return to that a lot, I want it to remain up."
      //
      // "The next time I log in" is the requirement, and it rules out localStorage: he uses
      // the phone and the Mac, and a preference that only exists on the device he set it on
      // is one he has to set twice. One TEXT column holding JSON, the same shape as
      // notification_prefs and accessibility_prefs beside it.
      id: "027_ui_prefs",
      statements: [
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS ui_prefs TEXT`,
      ],
    },
    {
      // v1.105.186 — a family leader adds a caregiver it already knows. Rides platform_invites:
      // `kind` tells the wizard to draw the short path, `care_recipient_id` is who they are for,
      // `invited_name`/`phone` are what the leader typed so the caregiver does not retype them.
      id: "028_known_caregiver_invites",
      statements: [
        `ALTER TABLE platform_invites ADD COLUMN IF NOT EXISTS kind TEXT`,
        `ALTER TABLE platform_invites ADD COLUMN IF NOT EXISTS care_recipient_id TEXT REFERENCES care_recipients(id)`,
        `ALTER TABLE platform_invites ADD COLUMN IF NOT EXISTS invited_name TEXT`,
        `ALTER TABLE platform_invites ADD COLUMN IF NOT EXISTS phone TEXT`,
        `CREATE INDEX IF NOT EXISTS idx_platform_invites_kind_recipient ON platform_invites (kind, care_recipient_id) WHERE kind IS NOT NULL`,
      ],
    },
    {
      // v1.105.191 — "hand tonight's task to Daniel". A task has a default person
      // (care_tasks.assigned_user_id); one night's occurrence can be handed to someone else
      // without changing the default. Effective assignee = COALESCE(occurrence, task).
      id: "029_occurrence_assignee",
      statements: [
        `ALTER TABLE care_task_occurrences ADD COLUMN IF NOT EXISTS assigned_user_id TEXT REFERENCES users(id)`,
      ],
    },
    {
      // ─── v1.106.10 — five indexes for five queries that scan ───
      //
      // Each of these is a foreign key the app joins on constantly with nothing to join
      // against. They are cheap now and expensive later, which is exactly when nobody has
      // time to add them.
      //
      // Plain CREATE INDEX rather than CONCURRENTLY, deliberately. CONCURRENTLY cannot run
      // inside a transaction and every V2 migration runs in one; the alternative is a second
      // migration mechanism outside the transaction, whose failure mode is an INVALID index
      // nobody notices. On today's row counts each build is milliseconds, and the migration
      // runner lifts statement_timeout anyway. If a table here ever gets large, build the
      // NEXT index with CONCURRENTLY outside the migration system and say so here.
      id: "035_missing_indexes",
      statements: [
        // visit_photos are read by visit log on every session detail view.
        `CREATE INDEX IF NOT EXISTS idx_visit_photos_visit_log ON visit_photos(visit_log_id)`,
        // Both directions of conversation_members: "which threads am I in" (every 30s, per
        // client — the highest-frequency query in the app) and "who is in this thread".
        `CREATE INDEX IF NOT EXISTS idx_conv_members_user ON conversation_members(user_id)`,
        `CREATE INDEX IF NOT EXISTS idx_conv_members_conversation ON conversation_members(conversation_id)`,
        // Partial: the column is NULL for almost every row, and the queries that use it only
        // ever ask for the non-NULL ones. A partial index is a fraction of the size.
        `CREATE INDEX IF NOT EXISTS idx_sessions_offered_to ON care_sessions(offered_to_caregiver_id) WHERE offered_to_caregiver_id IS NOT NULL`,
        // "Which care teams is this person on" — asked on nearly every authorization check.
        `CREATE INDEX IF NOT EXISTS idx_care_team_members_user ON care_team_members(user_id)`,
        // v1.106.9 added a daily retention sweep over these; without these it is a seq scan
        // per table per night, growing forever.
        `CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at)`,
        `CREATE INDEX IF NOT EXISTS idx_activity_feed_created ON activity_feed(created_at)`,
        `CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at)`,
      ],
    },
    {
      // ─── v1.106.8 — one column of record for a user's photo ───
      //
      // `avatar_url` and `profile_photo` held IDENTICAL bytes, written together at five call
      // sites since the beginning, and both were returned by /api/auth/me — which the app
      // calls nine times on boot. Every avatar was stored twice and sent eighteen times.
      //
      // Two steps, in this order, and both provably lossless:
      //   1. Fill profile_photo from avatar_url wherever profile_photo is empty, so the
      //      column of record is COMPLETE before anything stops reading the other one.
      //   2. Clear avatar_url only where it is now byte-identical to profile_photo. A row
      //      where they differ keeps both, and the read path still falls back to avatar_url,
      //      so nothing can be lost by this migration even if step 1 missed something.
      //
      // Remote https avatars (Google OAuth, demo pravatar URLs) are deliberately NOT copied:
      // profile_photo means "an image we hold", and media.js cannot serve a remote URL anyway.
      id: "034_one_user_photo_column",
      statements: [
        `UPDATE users
            SET profile_photo = avatar_url
          WHERE profile_photo IS NULL
            AND avatar_url IS NOT NULL
            AND (avatar_url LIKE 'data:%' OR avatar_url LIKE 'r2:%')`,
        `UPDATE users
            SET avatar_url = NULL
          WHERE avatar_url IS NOT NULL
            AND profile_photo IS NOT NULL
            AND avatar_url = profile_photo`,
      ],
    },
    {
      // v1.106.5 — a persistent geocode cache. Every save handler and every caregiver search
      // with an ?address= called Nominatim inline, uncached: the same address geocoded again on
      // every edit, and an attacker could make us issue one outbound request per inbound request
      // to a free public API that rate-limits by User-Agent. Caching makes the repeat case free
      // and, with the queue in utils/geocode.js, the attack case bounded.
      id: "033_geocode_cache",
      statements: [
        `CREATE TABLE IF NOT EXISTS geocode_cache (
          query_key TEXT PRIMARY KEY,
          lat DOUBLE PRECISION,
          lng DOUBLE PRECISION,
          display TEXT,
          found INTEGER NOT NULL DEFAULT 1,
          hit_count INTEGER NOT NULL DEFAULT 1,
          created_at TIMESTAMPTZ DEFAULT NOW(),
          last_used_at TIMESTAMPTZ DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_geocode_cache_last_used ON geocode_cache(last_used_at)`,
      ],
    },
    {
      // ─── 030 — reconcile columns stranded in the frozen legacy array ───
      //
      // `location_source` was added on Aug 20 (v1.105.121) INSIDE the `migrations` array above.
      // That array is the `000_legacy_baseline` and it only ever runs on a database that has
      // not recorded the baseline — prod and staging both recorded it in July. So the column
      // was never created on either, and `POST /api/caregivers/me/location` has been throwing
      // since the day it shipped: verified Sep 13, 500 on prod AND staging.
      //
      // The damage was not a null field. The whole UPDATE fails, so latitude and longitude were
      // never written either — a caregiver who tapped "share my location" instead of typing an
      // address got an error and kept NULL coordinates, which by design makes her invisible to
      // families and empties her job list. Exactly the cold-start trap v1.105.121 existed to fix.
      //
      // The four columns after it belong to the older v1.5.0 group (the comment was inserted
      // mid-block), so they are almost certainly present already. IF NOT EXISTS makes including
      // them free, and guessing wrong in the other direction is what caused this. So: all five.
      //
      // `scripts/lint-frozen-migrations.js` now fails CI if anyone edits that array again.
      // v1.106.4 — the old trusted-device fingerprints were a 32-bit browser-computed hash of
      // userAgent|screen|timezone, prefixed "dev_". They are guessable, so every one of them is
      // a standing 2FA bypass for anyone who has the password. Delete them: the affected people
      // see one extra 2FA prompt and their next "remember this device" issues a real token.
      // v1.106.5 — daily usage counters that survive a restart. The iPAi quota lived in a Map
      // in process memory, so every deploy reset it and "30 a day" meant "30 per deploy".
      id: "032_usage_counters",
      statements: [
        `CREATE TABLE IF NOT EXISTS usage_counters (
          user_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          day DATE NOT NULL,
          count INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (user_id, kind, day)
        )`,
        `CREATE INDEX IF NOT EXISTS idx_usage_counters_day ON usage_counters(day)`,
      ],
    },
    {
      id: "031_drop_guessable_trusted_devices",
      statements: [
        `DELETE FROM trusted_devices WHERE device_fingerprint LIKE 'dev\\_%'`,
      ],
    },
    {
      id: "030_reconcile_frozen_array_columns",
      statements: [
        `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS location_source TEXT`,
        `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS care_stoplight TEXT`,
        `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS terms_accepted_at TIMESTAMPTZ`,
        `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS terms_version TEXT`,
        `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS onboarding_complete INTEGER DEFAULT 0`,
      ],
    },
    {
      // v1.106.21 — admins were being locked out of their own admin panel on a schedule.
      //
      // trusted_admin_ips matched the client address EXACTLY. On IPv6 the low 64 bits are the
      // interface identifier, and macOS/iOS/Windows randomise and regenerate it roughly daily
      // (RFC 4941 privacy extensions). So a trusted laptop stops being trusted overnight,
      // without moving, and Pete's own feedback-pull script started answering
      // IP_VERIFICATION_REQUIRED from the same house it was verified in.
      //
      // trust_key is what gets matched: the /64 for IPv6, the exact address for IPv4. See
      // utils/ipTrustKey. ip_address is kept as-is — it is what the admin panel lists and what
      // an audit wants, and it stays the conflict target so existing rows update in place.
      //
      // The backfill computes the key in SQL for the rows already there rather than leaving
      // them to the NULL fallback forever.
      // ─── v1.106.48 — ask how she is once, a quarter of an hour in ───
      //
      // Pete: "There needs to be a mechanism to have the caregiver leave feedback on found
      // condition 15 minutes after start. We're asking them to declare how the patient is
      // doing before they've had a chance to interact when they start their day."
      //
      // One column, and it is about the PROMPT rather than the answer: the answer already has
      // a home in visit_logs.arrival_mood. What was missing is a record that we asked, without
      // which a poller running every minute asks every minute.
      //
      // Deliberately not a boolean. "When did we ask" answers "why has she not replied yet"
      // and "did this visit get asked at all", and a flag answers neither.
      id: "041_condition_prompt_sent",
      statements: [
        `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS condition_prompt_sent_at TIMESTAMPTZ`,
        // The poller's exact question: open visits that have not been asked yet. Partial, so
        // the index stays small — the answered ones are the overwhelming majority.
        `CREATE INDEX IF NOT EXISTS idx_visit_logs_condition_prompt
           ON visit_logs(check_in_time)
           WHERE check_out_time IS NULL AND condition_prompt_sent_at IS NULL`,
      ],
    },
    {
      // ─── v1.106.47 — released with pay ───
      //
      // Pete: "Sara arrives with Betty on Friday. When she gets there, she would like to let
      // Tina take the rest of the day off with pay. Right now there's no ability for Tina to
      // check out without her pay being [cut]. Care team should be able to end session that
      // would send Tina a message, letting her know she can leave with pay."
      //
      // Three columns on care_sessions rather than on visit_logs, because a release is a
      // BILLING decision — somebody chose to pay for hours nobody worked — and care_sessions
      // is the money record. The reason is free text and optional; the two ids are not, because
      // "who decided this" is the whole point of writing it down.
      id: "040_session_released_with_pay",
      statements: [
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS released_by_user_id TEXT REFERENCES users(id)`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS released_at TIMESTAMPTZ`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS release_reason TEXT`,
        `CREATE INDEX IF NOT EXISTS idx_care_sessions_released
           ON care_sessions(released_at) WHERE released_at IS NOT NULL`,
      ],
    },
    {
      // ─── v1.106.41 — stepping out mid-visit ───
      //
      // Pete: "It's possible that Tina will take a job, need to leave for a couple hours,
      // maybe come back... As long as it's inside of the time of the original appointment.
      // Remember that part of the intent here is that caregivers have a little bit more
      // flexibility in their own schedule."
      //
      // A separate table rather than more columns on visit_logs, because a visit can have
      // several breaks and visit_logs is deliberately one row per session — the check-out
      // maths reads exactly one check_in_time and one check_out_time, and turning that into
      // a multi-row scan would rewrite the money path to store a list.
      //
      // ended_at NULL means she is out right now. The partial unique index is what makes
      // that a single fact: two open breaks on one session cannot exist, so a double tap on
      // "Step out" cannot quietly start the clock twice.
      id: "039_visit_breaks",
      statements: [
        `CREATE TABLE IF NOT EXISTS visit_breaks (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES care_sessions(id) ON DELETE CASCADE,
          visit_log_id TEXT REFERENCES visit_logs(id),
          caregiver_user_id TEXT NOT NULL REFERENCES users(id),
          started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          ended_at TIMESTAMPTZ,
          ended_by TEXT,
          start_latitude REAL,
          start_longitude REAL,
          end_latitude REAL,
          end_longitude REAL,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_visit_breaks_one_open
           ON visit_breaks(session_id) WHERE ended_at IS NULL`,
        `CREATE INDEX IF NOT EXISTS idx_visit_breaks_session
           ON visit_breaks(session_id, started_at)`,
      ],
    },
    {
      // ─── v1.106.30 — an appointment other people are part of ───
      //
      // Pete: "today I am going to the Dr. Lambert appointment, but Tina is also going. So I
      // would like to be able to tag her so that she gets updates about that appointment as
      // well." And separately: "Appointments need to be [editable] with notes as well...
      // Otherwise, the only thing that Kitay knows is that an appointment happened."
      //
      // Two tables' worth of intent, one of which already exists. ATTENDEES are new. NOTES
      // are not — recipient_notes is the care record, it already pushes the team and already
      // feeds iPAi's categoriser, so an appointment note is a note that knows which
      // appointment it came from, not a text column on care_events that nothing reads.
      // A second place to write about someone's health is the duplication this batch exists
      // to remove.
      id: "038_care_event_attendees_and_notes",
      statements: [
        `CREATE TABLE IF NOT EXISTS care_event_attendees (
          id TEXT PRIMARY KEY,
          care_event_id TEXT NOT NULL REFERENCES care_events(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id),
          added_by TEXT REFERENCES users(id),
          created_at TIMESTAMPTZ DEFAULT NOW()
        )`,
        // One row per person per appointment. Tagging someone twice is the same fact.
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_event_attendee_unique
           ON care_event_attendees(care_event_id, user_id)`,
        `CREATE INDEX IF NOT EXISTS idx_event_attendee_user
           ON care_event_attendees(user_id)`,
        // The note stays in the care record; this only records which appointment it is about.
        // Nullable and ON DELETE SET NULL: deleting an appointment must never delete what
        // someone wrote about a person's health.
        `ALTER TABLE recipient_notes ADD COLUMN IF NOT EXISTS care_event_id TEXT
           REFERENCES care_events(id) ON DELETE SET NULL`,
        `CREATE INDEX IF NOT EXISTS idx_recipient_notes_event
           ON recipient_notes(care_event_id) WHERE care_event_id IS NOT NULL`,
      ],
    },
    {
      id: "037_trusted_ip_network_key",
      statements: [
        `ALTER TABLE trusted_admin_ips ADD COLUMN IF NOT EXISTS trust_key TEXT`,
        // IPv4 (including ::ffff: mapped) keeps its exact address; IPv6 collapses to its /64.
        // split_part on an EXPANDED address would be wrong for compressed forms, so anything
        // containing '::' is left for the app to rewrite on next use rather than guessed at.
        `UPDATE trusted_admin_ips
            SET trust_key = CASE
              WHEN ip_address ~ '^(\\d{1,3}\\.){3}\\d{1,3}$' THEN ip_address
              WHEN ip_address ~ '^::ffff:(\\d{1,3}\\.){3}\\d{1,3}$' THEN regexp_replace(ip_address, '^::ffff:', '')
              WHEN position('::' in ip_address) > 0 THEN NULL
              WHEN position(':' in ip_address) > 0 THEN
                lpad(split_part(ip_address, ':', 1), 4, '0') || ':' ||
                lpad(split_part(ip_address, ':', 2), 4, '0') || ':' ||
                lpad(split_part(ip_address, ':', 3), 4, '0') || ':' ||
                lpad(split_part(ip_address, ':', 4), 4, '0') || '::/64'
              ELSE ip_address
            END
          WHERE trust_key IS NULL`,
        `CREATE INDEX IF NOT EXISTS idx_trusted_ips_key ON trusted_admin_ips(user_id, trust_key)`,
      ],
    },
    {
      // v1.106.13 — a pending time change never ended.
      //
      // time_proposals (a caregiver bidding on an OPEN request) has expires_at and a sweeper.
      // time_change_proposals (moving an ALREADY-BOOKED visit) had neither. Proposing one sets
      // care_sessions.pending_time_change_id, and the ONLY thing that ever cleared it was the
      // other party explicitly answering. If they never did:
      //
      //   - the session could never take another time change again, forever, because the
      //     propose handler refuses when pending_time_change_id is set;
      //   - the "asked to move a visit" card sat in the other party's Needs You feed with
      //     nothing able to clear it;
      //   - and both survived the visit itself, so a completed session still carried a live
      //     request to move it.
      //
      // The visit was never at risk — an unanswered change is simply not applied, so the
      // original time stands. This is a stuck-state bug, not a scheduling one.
      //
      // Backfill: give existing pending rows a deadline rather than leaving them immortal.
      // 24h from creation, or the session's own start if that comes first — a request to move
      // a visit is meaningless once the visit has begun.
      id: "036_time_change_proposal_expiry",
      statements: [
        `ALTER TABLE time_change_proposals ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ`,
        `UPDATE time_change_proposals tcp
            SET expires_at = LEAST(
                  tcp.created_at + INTERVAL '24 hours',
                  COALESCE(
                    (SELECT cs.scheduled_date::timestamptz
                            + COALESCE(cs.scheduled_time, '00:00')::interval
                       FROM care_sessions cs WHERE cs.id = tcp.session_id),
                    tcp.created_at + INTERVAL '24 hours'
                  )
                )
          WHERE tcp.status = 'pending' AND tcp.expires_at IS NULL`,
        `CREATE INDEX IF NOT EXISTS idx_tcp_pending_expiry
           ON time_change_proposals(expires_at) WHERE status = 'pending'`,
      ],
    },
    {
      // ─── v1.107.3 — quiet hours ───
      //
      // Pete: "Need a quiet hours option to prevent notifications selectable by user/family."
      // The window itself lives in users.notification_prefs (quiet_hours). This table only
      // counts what was held, so one summary can be sent when the window ends. A row exists
      // only while something is waiting; the poller deletes it once the summary goes out.
      id: "042_quiet_hours_held",
      statements: [
        `CREATE TABLE IF NOT EXISTS quiet_hours_held (
           user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
           held_count INTEGER NOT NULL DEFAULT 0,
           first_held_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
           last_held_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
         )`,
      ],
    },
    {
      // v1.108.0 — the visit report. One row per question answered at check-out. `ref` names
      // WHICH meal / dose / appointment ('' for single rows); a dose is "<task_id>:<slot>" so
      // the same dose can be followed up on another day.
      id: "043_visit_report_answers",
      statements: [
        `CREATE TABLE IF NOT EXISTS visit_report_answers (
           id TEXT PRIMARY KEY,
           session_id TEXT NOT NULL REFERENCES care_sessions(id) ON DELETE CASCADE,
           care_recipient_id TEXT NOT NULL REFERENCES care_recipients(id) ON DELETE CASCADE,
           topic TEXT NOT NULL,
           ref TEXT NOT NULL DEFAULT '',
           value TEXT NOT NULL,
           note TEXT /* PHI */,
           answered_by TEXT REFERENCES users(id),
           created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
           UNIQUE (session_id, topic, ref)
         )`,
        `CREATE INDEX IF NOT EXISTS idx_visit_report_recipient ON visit_report_answers (care_recipient_id, created_at DESC)`,
      ],
    },
    {
      // v1.108.1 — a tip is now a real charge of its own. status: 'charging' while the card is
      // being charged (a reservation, so two taps cannot tip twice), 'paid' once it went
      // through. Rows written before this are paid tips (the auto-pay sweep charged them).
      id: "044_tip_charges",
      statements: [
        `ALTER TABLE tips ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'paid'`,
        `ALTER TABLE tips ADD COLUMN IF NOT EXISTS stripe_payment_intent TEXT`,
        `ALTER TABLE tips ADD COLUMN IF NOT EXISTS card_fee_cents INTEGER NOT NULL DEFAULT 0`,
      ],
    },
    {
      // v1.109.3 — archiving a task instead of deleting it. Pete (9/18): "i would like to get
      // the ability to remove tasks like meds. i can pause them, delete them, but they stay
      // there. can we archive? it's a great idea to archive and be able to see how long or who
      // did what previously."
      //
      // Remove already meant is_active = 0 — the same state as Pause — so a finished course of
      // antibiotics sat on the list forever, indistinguishable from one on hold. Archiving
      // takes it off the list and keeps every occurrence, which is the history.
      id: "046_care_task_archive",
      statements: [
        `ALTER TABLE care_tasks ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ`,
        `ALTER TABLE care_tasks ADD COLUMN IF NOT EXISTS archived_by TEXT REFERENCES users(id)`,
        `CREATE INDEX IF NOT EXISTS idx_care_tasks_archived ON care_tasks (care_recipient_id, archived_at)`,
      ],
    },
    {
      // ─── v1.109.4 — snoozing a nudge ───
      //
      // Pete (7e3ff970): "a nudge like a needs you card for Betty has no appointments next
      // week... No gate or anything." A nudge that cannot be put away is a gate, so this is
      // the table that remembers "not now". One row per user per thing, replaced on re-snooze.
      id: "047_nudge_snoozes",
      statements: [
        `CREATE TABLE IF NOT EXISTS nudge_snoozes (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id),
          kind TEXT NOT NULL,
          ref TEXT NOT NULL DEFAULT '',
          snoozed_until TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ DEFAULT NOW(),
          UNIQUE (user_id, kind, ref)
        )`,
        `CREATE INDEX IF NOT EXISTS idx_nudge_snoozes_user ON nudge_snoozes (user_id, snoozed_until)`,
      ],
    },
    {
      // ─── v1.109.0 — the ledger ───
      //
      // Pete (9/18): "def need payment records with breakdown of all costs and adjustments."
      // Four live money paths wrote nothing here: the capture at check-out, the remainder
      // charge, the cancel fee and the new tip. `payments` only ever had rows for the two
      // paths nobody uses any more, so admin financials read estimated_cost × 0.2 instead and
      // the family's history was missing real charges.
      //
      // One row per MOVEMENT of money, append-only, with the arithmetic that produced it
      // frozen in `breakdown` — because check-out overwrites estimated_cost and duration_hours
      // with the adjusted values, so the quote is unrecoverable half a second later.
      // kind: authorization | capture | remainder | cancel_fee | tip | checkout | autopay | refund
      // family_cents = charged to the family · caregiver_cents = hers · platform_cents = ours
      // card_fee_cents = processing passed through (tips) · breakdown = JSON, the arithmetic
      id: "045_ledger_entries",
      statements: [
        `CREATE TABLE IF NOT EXISTS ledger_entries (
           id TEXT PRIMARY KEY,
           session_id TEXT REFERENCES care_sessions(id) ON DELETE SET NULL,
           care_recipient_id TEXT REFERENCES care_recipients(id) ON DELETE SET NULL,
           kind TEXT NOT NULL,
           status TEXT NOT NULL DEFAULT 'succeeded',
           family_user_id TEXT REFERENCES users(id),
           caregiver_id TEXT,
           family_cents INTEGER NOT NULL DEFAULT 0,
           caregiver_cents INTEGER NOT NULL DEFAULT 0,
           platform_cents INTEGER NOT NULL DEFAULT 0,
           card_fee_cents INTEGER NOT NULL DEFAULT 0,
           stripe_payment_intent TEXT,
           breakdown TEXT,
           created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
         )`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_ledger_pi_kind ON ledger_entries (stripe_payment_intent, kind) WHERE stripe_payment_intent IS NOT NULL`,
        `CREATE INDEX IF NOT EXISTS idx_ledger_session ON ledger_entries (session_id, created_at)`,
        `CREATE INDEX IF NOT EXISTS idx_ledger_family ON ledger_entries (family_user_id, created_at DESC)`,
      ],
    },
    {
      // v1.109.5 — a caregiver's identity document is not always a driver's licence.
      // EAD (I-766), permanent resident card, passport and state ID are all acceptable;
      // the wizard used to hard-require a DL front AND back, which turned a form field
      // into an eligibility rule that tracked national origin. id_doc_type records which
      // document she actually presented. NULL means "chosen before this column existed" —
      // read it as drivers_license only where dl_number is also present.
      id: "046_id_doc_type",
      statements: [
        `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS id_doc_type TEXT`,
        `UPDATE caregiver_profiles SET id_doc_type = 'drivers_license'
           WHERE id_doc_type IS NULL AND dl_number IS NOT NULL AND dl_number <> ''`,
      ],
    },
    {
      // ─── v1.109.6 — instructions are acknowledged on their own ───
      //
      // Pete (9/28): Tina "blasting through the check in and missing notes". The briefing had one
      // checkbox for everything, and instructions added mid-visit reached nobody. See
      // utils/instructionAck.js. No backfill: a NULL acknowledgement on a finished visit is
      // simply history from before the question was asked.
      id: "048_instruction_acks",
      statements: [
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS instructions_updated_at TIMESTAMPTZ`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS instructions_acknowledged_at TIMESTAMPTZ`,
      ],
    },
    {
      // ─── v1.109.7 — visit updates need two keys ───
      //
      // Pete (b3c808fd): Julia was told every time Tina arrived or left. The leader allows a
      // member to receive visit updates; the member turns them on. See utils/visitAudience.js.
      // Both start off for everyone (Pete, 9/28: "everyone off, you allow"). opt_in is NULL
      // until the person chooses, which for the leader reads as ON.
      id: "049_visit_update_consent",
      statements: [
        `ALTER TABLE care_team_members ADD COLUMN IF NOT EXISTS visit_updates_allowed INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE care_team_members ADD COLUMN IF NOT EXISTS visit_updates_opt_in INTEGER`,
      ],
    },
    {
      // v1.109.9 — one-time to-dos (feedback e4cd314a). Pete: "something that reminds the next
      // person that shows up at her house to accomplish a task. Like, I need to lock her stove
      // against the wall. It doesn't have a time, it doesn't have to be me."
      //
      // Its OWN table, not a `kind` on care_tasks: care_tasks requires due_time and start_date,
      // and every reader of it — the 107 poller, the nightly roll to 'missed', materialization,
      // the Needs-you overdue query, adherence strips, the visit report — assumes a schedule.
      // A kind column would have to be excluded from each of them, forever; a to-do here is
      // invisible to all of them by construction. No due time, no owner, no missed state.
      id: "052_care_todos",
      statements: [
        `CREATE TABLE IF NOT EXISTS care_todos (
          id TEXT PRIMARY KEY,
          care_recipient_id TEXT NOT NULL REFERENCES care_recipients(id),
          created_by TEXT NOT NULL REFERENCES users(id),
          title TEXT NOT NULL,
          details TEXT /* may be PHI — never in a push */,
          completed_at TIMESTAMPTZ,
          completed_by_user_id TEXT REFERENCES users(id),
          completion_note TEXT,
          removed_at TIMESTAMPTZ,
          removed_by TEXT REFERENCES users(id),
          created_at TIMESTAMPTZ DEFAULT NOW(),
          updated_at TIMESTAMPTZ DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_care_todos_recipient ON care_todos (care_recipient_id, completed_at)`,
      ],
    },
    {
      // ─── Documents Center Phase 1 — medical records ───
      //
      // Pete (10/12): medical records are STORED, not verified. They live in verified_documents
      // with category='medical' and owner_type='care_recipient', never enter the admin review
      // queue, never go to documentAI, and admins get no blanket read. Who may see them is
      // decided in ONE place — src/utils/medicalAccess.js. Caregivers never.
      //
      //   medical_record_access   the leader allows family members one by one
      //   medical_ai_consent      "iPAi may read these records" — the key; default OFF
      //   medical_step_ups        a fresh passkey assertion, ~10 min, per user + session
      //   medical_record_audit    every upload / open / download / delete / grant / AI read
      //   medical_ai_acks         "iPAi is not medical care…" ticked at the point of generation
      //   medical_doc_suggestions items quoted from the document; a human accepts or dismisses
      id: "050_documents_center",
      statements: [
        `CREATE TABLE IF NOT EXISTS medical_record_access (
          care_recipient_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          granted_by TEXT NOT NULL,
          granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (care_recipient_id, user_id)
        )`,
        `CREATE TABLE IF NOT EXISTS medical_ai_consent (
          care_recipient_id TEXT PRIMARY KEY,
          granted INTEGER NOT NULL DEFAULT 0,
          decided_by TEXT,
          decided_at TIMESTAMPTZ,
          method TEXT
        )`,
        `CREATE TABLE IF NOT EXISTS medical_step_ups (
          user_id TEXT NOT NULL,
          session_key TEXT NOT NULL,
          verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          expires_at TIMESTAMPTZ NOT NULL,
          PRIMARY KEY (user_id, session_key)
        )`,
        `CREATE TABLE IF NOT EXISTS medical_record_audit (
          id TEXT PRIMARY KEY,
          care_recipient_id TEXT NOT NULL,
          document_id TEXT,
          actor_id TEXT,
          event_type TEXT NOT NULL,
          detail TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_medical_audit_recipient ON medical_record_audit (care_recipient_id, created_at DESC)`,
        `CREATE TABLE IF NOT EXISTS medical_ai_acks (
          id TEXT PRIMARY KEY,
          care_recipient_id TEXT NOT NULL,
          document_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          ack_text TEXT NOT NULL,
          acknowledged_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE TABLE IF NOT EXISTS medical_doc_suggestions (
          id TEXT PRIMARY KEY,
          document_id TEXT NOT NULL,
          care_recipient_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          detail TEXT,
          source_quote TEXT NOT NULL,
          suggested_date TEXT,
          status TEXT NOT NULL DEFAULT 'pending',
          created_by TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          decided_by TEXT,
          decided_at TIMESTAMPTZ,
          result_ref TEXT
        )`,
        `CREATE INDEX IF NOT EXISTS idx_medical_suggestions_recipient ON medical_doc_suggestions (care_recipient_id, status)`,
      ],
    },
    {
      // ─── v1.110 — Legal & Financial Readiness, phase 1 ───
      //
      // Three small tables. Readiness itself is COMPUTED from verified_documents; the answers
      // table only holds what the family tells us when there is no upload ("we have one but
      // haven't uploaded it", "not sure", "we don't have one"). local_resources is a hand-kept
      // directory — no money changes hands, nobody pays to be listed. financial_concerns holds
      // a family's own report, or an admin's decision to share resources after a screener flag.
      // Nothing reaches a family from a flag until an admin chooses to share it.
      // See src/routes/legalReadiness.js.
      id: "051_legal_readiness",
      statements: [
        `CREATE TABLE IF NOT EXISTS legal_readiness_answers (
          id TEXT PRIMARY KEY,
          care_recipient_id TEXT NOT NULL REFERENCES care_recipients(id),
          item TEXT NOT NULL,
          answer TEXT NOT NULL,
          answered_by TEXT REFERENCES users(id),
          answered_at TIMESTAMPTZ DEFAULT NOW(),
          UNIQUE (care_recipient_id, item)
        )`,
        `CREATE TABLE IF NOT EXISTS local_resources (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          name TEXT NOT NULL,
          phone TEXT,
          url TEXT,
          region_key TEXT NOT NULL DEFAULT 'VA',
          notes TEXT,
          source_url TEXT,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_by TEXT REFERENCES users(id),
          created_at TIMESTAMPTZ DEFAULT NOW(),
          updated_at TIMESTAMPTZ DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_local_resources_kind ON local_resources(kind, is_active)`,
        `CREATE TABLE IF NOT EXISTS financial_concerns (
          id TEXT PRIMARY KEY,
          care_recipient_id TEXT NOT NULL REFERENCES care_recipients(id),
          reported_by TEXT REFERENCES users(id),
          source TEXT NOT NULL,
          safety_flag_id TEXT REFERENCES safety_flags(id),
          description TEXT,
          status TEXT NOT NULL DEFAULT 'open',
          admin_notes TEXT,
          shared_with_user_id TEXT REFERENCES users(id),
          shared_at TIMESTAMPTZ,
          acknowledged_at TIMESTAMPTZ,
          acknowledged_by TEXT REFERENCES users(id),
          created_at TIMESTAMPTZ DEFAULT NOW(),
          reviewed_by TEXT REFERENCES users(id),
          reviewed_at TIMESTAMPTZ
        )`,
        `CREATE INDEX IF NOT EXISTS idx_financial_concerns_recipient ON financial_concerns(care_recipient_id)`,
        `CREATE INDEX IF NOT EXISTS idx_financial_concerns_shared ON financial_concerns(shared_with_user_id) WHERE acknowledged_at IS NULL`,
        // One share per flag per care recipient — a second click is a 409, not a second card.
        `CREATE UNIQUE INDEX IF NOT EXISTS uq_financial_concerns_flag ON financial_concerns(safety_flag_id, care_recipient_id) WHERE safety_flag_id IS NOT NULL`,
        // Seed: public, institutional entries only, each verified against source_url on
        // 2026-10-12. Private firms and advisors are added by hand in Admin → Local Help.
        `INSERT INTO local_resources (id, kind, name, phone, url, region_key, notes, source_url) VALUES
          ('lr_va_aps', 'aps', 'Virginia Adult Protective Services hotline', '(888) 832-3858', 'https://dss.virginia.gov/about/abuse.cgi', 'VA', 'Virginia Department of Social Services. Toll-free, 24 hours. For suspected abuse, neglect or financial exploitation of an adult.', 'https://dss.virginia.gov/about/abuse.cgi'),
          ('lr_va_vlrs', 'elder_law', 'Virginia Lawyer Referral Service (Virginia State Bar)', '(800) 552-7977', 'https://vsb.org/Site/legal-help/vlrs.aspx', 'VA', 'Refers you to a Virginia lawyer for a first consultation of up to 30 minutes for a $35 referral fee. Weekdays 9am-5pm.', 'https://vsb.org/Site/legal-help/vlrs.aspx'),
          ('lr_us_naela', 'elder_law', 'NAELA — find an elder law attorney', NULL, 'https://www.naela.org/findlawyer', 'US', 'National Academy of Elder Law Attorneys member directory. Search by state or city.', 'https://www.naela.org/findlawyer'),
          ('lr_us_napfa', 'financial_advisor', 'NAPFA — find a fee-only financial advisor', NULL, 'https://www.napfa.org/find-an-advisor', 'US', 'Directory of fee-only advisors (paid by you, not by commissions on products they sell).', 'https://www.napfa.org/find-an-advisor'),
          ('lr_us_cfp', 'financial_advisor', 'CFP Board — Let''s Make a Plan', NULL, 'https://www.letsmakeaplan.org/', 'US', 'CFP Board search for CERTIFIED FINANCIAL PLANNER professionals near you.', 'https://www.letsmakeaplan.org/'),
          ('lr_va_legalaid', 'legal_aid', 'Virginia Legal Aid (Virginia Law Help)', '(866) 534-5243', 'https://www.virginialawhelp.org/', 'VA', 'Free civil legal help for people with low income and for seniors. 866-LEGLAID connects you to your local legal aid office.', 'https://www.virginialawhelp.org/'),
          ('lr_nrv_aaa', 'aaa', 'New River Valley Agency on Aging', '(540) 980-7720', 'https://www.nrvaoa.org/', 'Floyd County; Giles County; Montgomery County; Pulaski County; Radford city', 'Area Agency on Aging for Floyd, Giles, Montgomery and Pulaski counties and the City of Radford. Toll-free (866) 260-4417.', 'https://virginianavigator.org/node/21002'),
          ('lr_us_elderfraud', 'other', 'National Elder Fraud Hotline (U.S. Dept. of Justice)', '(833) 372-8311', 'https://ovc.ojp.gov/program/stop-elder-fraud/providing-help-restoring-hope', 'US', '833-FRAUD-11. Weekdays 10am-6pm Eastern. Helps report fraud and find next steps. The real hotline never asks you to send money.', 'https://ovc.ojp.gov/program/stop-elder-fraud/providing-help-restoring-hope')
          ON CONFLICT (id) DO NOTHING`,
      ],
    },
    {
      // v1.110.1 — Pete, 10/12: "Caregivers should not be able to open any legal documents
      // unless the careteam explicitly allows it." One row = one document shared with one
      // caregiver, by the owner, the leader or the member. See src/utils/recipientDocAccess.js.
      id: "053_recipient_doc_shares",
      statements: [
        `CREATE TABLE IF NOT EXISTS recipient_doc_shares (
          document_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          care_recipient_id TEXT NOT NULL,
          granted_by TEXT NOT NULL,
          granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (document_id, user_id)
        )`,
        `CREATE INDEX IF NOT EXISTS idx_recipient_doc_shares_recipient ON recipient_doc_shares (care_recipient_id)`,
      ],
    },
    {
      // v1.110.2 — Privacy Policy + Terms of Use, version 2026-10-12. Pete, 10/12: "change the
      // legal front matter to reflect the reality of users sharing and consenting FOR someone
      // whose care they're managing." Adds "Information You Provide About Someone Else" /
      // "Acting for Someone Else", §7/§7A documents and medical records (who sees them, the
      // iPAi key, passkeys, no care decisions, no selling), Cloudflare R2, HBNR breach notice,
      // and replaces the "non-confidential" User Contributions clause with Private Care
      // Content. Published as a migration so staging and prod get the same words from git;
      // the text lives in src/legal/<doc>_<version>.txt. Every user re-accepts through /api/legal/pending.
      id: "054_legal_docs_2026_10_12",
      statements: legalPublishStatements("2026-10-12", [
        { docType: "privacy", fallbackTitle: "Privacy Policy", file: "privacy_2026-10-12.txt",
          summary: "Explains that family members usually enter information and upload documents for the person whose care they manage, and what they confirm when they do. Adds how uploaded legal documents and medical records are stored, who can see them (caregivers only when the family shares a legal document; never medical records), passkey protection, the iPAi setting for reading medical records, that InPlace does not use medical records to make care decisions or sell them, Cloudflare R2 storage, and breach notice." },
        { docType: "terms", fallbackTitle: "Terms of Use", file: "terms_2026-10-12.txt",
          summary: "Adds \"Acting for Someone Else\": what you confirm when you manage care, share information or make choices for a care recipient. Care profiles, notes, messages, documents and medical records are now Private Care Content — confidential, used only to run the service, never sold. Clarifies that InPlace does not review medical records or use them for care decisions, and that iPAi suggestions are not medical advice." },
      ]),
    },
    {
      // v1.111.0 — per-family special service fee. Pete, 10/12: friends who bring their own
      // caregivers pay a reduced fee; "20% as a default unless I go in and change their rate to
      // lower. Set the floor at 5%." See src/utils/platformFee.js for the resolution order.
      //
      // care_sessions.platform_fee_percent is the percent LOCKED onto a visit when money first
      // moves for it. Every visit that has already moved money is backfilled with today's
      // global percent, so tagging a family later can never re-price their history.
      id: "055_special_fee_rate",
      statements: [
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS special_fee_percent REAL`,
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS special_fee_set_at TIMESTAMPTZ`,
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS special_fee_set_by TEXT`,
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS special_fee_note TEXT`,
        `ALTER TABLE users DROP CONSTRAINT IF EXISTS users_special_fee_floor`,
        `ALTER TABLE users ADD CONSTRAINT users_special_fee_floor CHECK (special_fee_percent IS NULL OR (special_fee_percent >= 5 AND special_fee_percent <= 50))`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS platform_fee_percent REAL`,
        `UPDATE care_sessions SET platform_fee_percent = COALESCE(
            (SELECT CASE WHEN value ~ '^[0-9]+(\\.[0-9]+)?$' THEN value::real END
               FROM platform_settings WHERE key = 'platform_fee_percent'),
            20)
          WHERE platform_fee_percent IS NULL
            AND (status = 'completed'
                 OR payment_status IN ('paid', 'authorized', 'pending', 'waived')
                 OR stripe_payment_intent_id IS NOT NULL
                 OR EXISTS (SELECT 1 FROM payments p WHERE p.session_id = care_sessions.id))`,
      ],
    },
    {
      // v1.111.2 — Pete, 10/12: "why is Kit Conn showing as betty lee's own account? … kit is
      // in no way related to betty." Betty's profile was created 2026-03-03 by a care_for
      // SELF-SIGNUP that typed the name "Betty Lee" (consent_method 'self_signup'); auth.js
      // links the new profile to the signer. Pete took the profile over the next day but the
      // link stayed, and that account (ccf867e0…) is a real, unrelated person, Kit Conn, who
      // is not on the care team. Remove that one link, only if it is still exactly that one,
      // and write the prior id into the consent audit trail so it can be reversed.
      // v1.111.4 — actor is Pete (the leader who asked for it). The first version wrote NULL into
      // consent_audit_log.actor_id, which is NOT NULL: on prod (the only DB where the row
      // exists) the migration rolled back, boot failed, and Railway kept v1.110.3 running.
      id: "055_unlink_kit_from_betty_and_authorities",
      statements: [
        `INSERT INTO consent_audit_log (id, care_recipient_id, actor_id, actor_role, event_type, description, metadata)
         SELECT 'unlink-055-betty', id, '6f3d7018-ceb4-4d7a-a252-1e431fa92405', 'family', 'linked_account_removed',
           'Removed a linked "own account" that was not this person (created by a 2026-03-03 self-signup; account not on the care team). Requested by the care team leader 2026-10-12.',
           '{"previous_linked_user_id":"ccf867e0-aeaf-4f06-8c40-1a4824d1aa2a","migration":"055"}'
         FROM care_recipients
         WHERE id = '024c3cb9-425e-4c9c-a066-87fd90402f61' AND linked_user_id = 'ccf867e0-aeaf-4f06-8c40-1a4824d1aa2a'
           AND NOT EXISTS (SELECT 1 FROM consent_audit_log WHERE id = 'unlink-055-betty')`,
        `UPDATE care_recipients SET linked_user_id = NULL
         WHERE id = '024c3cb9-425e-4c9c-a066-87fd90402f61' AND linked_user_id = 'ccf867e0-aeaf-4f06-8c40-1a4824d1aa2a'`,
        // Pete, 10/12: "IP should know that Sara Huber is the Durable POA." Who the document
        // names, recorded by the leader. Record + show only — grants nothing (Pete's call).
        `CREATE TABLE IF NOT EXISTS recipient_authorities (
          care_recipient_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          user_id TEXT,
          agent_name TEXT NOT NULL,
          document_id TEXT,
          set_by TEXT NOT NULL,
          set_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (care_recipient_id, kind)
        )`,
      ],
    },
    {
      // v1.112.0 — the identity gate (src/utils/careAccess.js). Pete, 10/12: "We should
      // absolutely require someone to verify their ID before they are able to sign up for care."
      //
      // id_gate_grace_until: every account that exists today and is not admin/demo and has no
      // APPROVED identity document of its own gets 14 days, then loses care access until a
      // person approves their ID. New accounts get NULL — gated from the first request.
      // The NOT EXISTS mirrors identity.js personIdentityDoc; it only decides who gets a
      // deadline, and the resolver decides everything at read time, so a verified person who
      // slipped through here is still "verified", never "grace".
      //
      // pending_self_care: a care_for self-signup no longer creates a care recipient in the
      // register request. The intent (and the wizard's profile) waits here until the ID is
      // approved — see careAccess.materializeSelfCare.
      id: "056_identity_gate",
      statements: [
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS id_gate_grace_until TIMESTAMPTZ`,
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_self_care TEXT`,
        `UPDATE users u SET id_gate_grace_until = NOW() + INTERVAL '14 days'
          WHERE u.id_gate_grace_until IS NULL
            AND COALESCE(u.is_admin, 0) = 0
            AND COALESCE(u.is_demo, 0) = 0
            AND NOT EXISTS (
              SELECT 1 FROM verified_documents vd
               WHERE vd.category = 'identity' AND vd.document_type != 'selfie'
                 AND (vd.status = 'approved' OR vd.is_verified = 1)
                 AND (   (vd.owner_type = 'user' AND vd.owner_id = u.id)
                      OR (vd.owner_type = 'caregiver' AND vd.owner_id IN (SELECT cp.id FROM caregiver_profiles cp WHERE cp.user_id = u.id))
                      OR (vd.owner_type = 'care_recipient' AND vd.uploaded_by = u.id
                          AND vd.owner_id IN (SELECT cr.id FROM care_recipients cr WHERE cr.linked_user_id = u.id)))
            )`, // identity-read-ok: one-time grace backfill; the resolver decides at read time
      ],
    },
    {
      // v1.112.1 — Pete, 10/12: "yes, add the 'verified in person' switch." An admin who has
      // seen the person's ID face to face can open care access without an uploaded document.
      // Care access only: caregiver vetting (Checkr, payment identity) is unchanged.
      id: "057_id_verified_in_person",
      statements: [
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS id_verified_in_person_at TIMESTAMPTZ`,
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS id_verified_in_person_by TEXT`,
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS id_verified_in_person_note TEXT`,
      ],
    },
    {
      // v1.112.4 — What's New (src/whatsNew/entries.js). The ids of the entries this person has
      // closed. Per id, not a timestamp: two entries can ship hours apart on one day.
      id: "058_whats_new_seen",
      statements: [
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS whats_new_seen JSONB NOT NULL DEFAULT '[]'::jsonb`,
      ],
    },
    {
      // v1.113.0 — Admin → Outreach. Pete, 10/13: a list of ~70 private-pay sitters from the NRV
      // Agency on Aging, reached by text, with every reply coming back into the app instead of
      // onto his phone. One row per PHONE NUMBER (one number = one thread); two names that share
      // a number are merged at import. No FK to users: created_by is always an admin, and a
      // contact is not a user until she signs up (matched at read time by email or phone).
      id: "059_caregiver_outreach",
      statements: [
        `CREATE TABLE IF NOT EXISTS outreach_contacts (
           id TEXT PRIMARY KEY,
           first_name TEXT,
           last_name TEXT,
           phone TEXT NOT NULL UNIQUE,
           email TEXT,
           notes TEXT,
           source TEXT,
           status TEXT NOT NULL DEFAULT 'new',
           invite_id TEXT,
           unread INTEGER NOT NULL DEFAULT 0,
           opted_out_at TIMESTAMPTZ,
           intro_sent_at TIMESTAMPTZ,
           last_message_at TIMESTAMPTZ,
           last_inbound_at TIMESTAMPTZ,
           created_by TEXT,
           created_at TIMESTAMPTZ DEFAULT NOW(),
           updated_at TIMESTAMPTZ DEFAULT NOW()
         )`,
        `CREATE TABLE IF NOT EXISTS outreach_messages (
           id TEXT PRIMARY KEY,
           contact_id TEXT NOT NULL REFERENCES outreach_contacts(id) ON DELETE CASCADE,
           direction TEXT NOT NULL,
           body TEXT NOT NULL,
           twilio_sid TEXT,
           status TEXT,
           error TEXT,
           automated INTEGER NOT NULL DEFAULT 0,
           sent_by TEXT,
           created_at TIMESTAMPTZ DEFAULT NOW()
         )`,
        `CREATE INDEX IF NOT EXISTS idx_outreach_messages_contact ON outreach_messages (contact_id, created_at)`,
        `CREATE INDEX IF NOT EXISTS idx_outreach_messages_sid ON outreach_messages (twilio_sid) WHERE twilio_sid IS NOT NULL`,
      ],
    },
    {
      // v1.114.5 — text-reminder consent for care recipients (utils/smsConsent.js). Carriers
      // require a recorded opt-in; consent is tied to the number it was given for.
      id: "060_sms_consent",
      statements: [
        `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS sms_consent_at TIMESTAMPTZ`,
        `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS sms_consent_by TEXT`,
        `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS sms_consent_phone TEXT`,
      ],
    },
    {
      // v1.114.6 — Pete, 10/14: "change the privacy policy language and publish it on the site ...
      // I'll have the lawyer approve what we publish." Adds 7B Text Messages (the carrier-required
      // SMS language, matching /sms and the A2P registration) and removes a stale duplicate of
      // sections 6 and 7 that the 2026-10-12 text carried by mistake. ON THE LAWYER AGENDA.
      id: "061_privacy_2026_10_14",
      statements: legalPublishStatements("2026-10-14", [
        { docType: "privacy", fallbackTitle: "Privacy Policy", file: "privacy_2026-10-14.txt",
          summary: "Adds a Text Messages section: the two kinds of texts InPlace sends (care notifications and caregiver opportunities), how you agree to them, that STOP always works, and that your mobile number and consent are never shared or sold. Also removes a section that was accidentally repeated." },
      ]),
    },
    {
      // v1.115.0 — account-holder visit texts are opt-in (utils/smsConsent.js). Default OFF.
      id: "062_account_sms_alerts",
      statements: [
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS sms_alerts_consent_at TIMESTAMPTZ`,
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS sms_alerts_phone TEXT`,
      ],
    },
    {
      // v1.116.0 — voicemail and browser calls in the Outreach thread (routes/smsWebhooks.js).
      id: "063_outreach_voice",
      statements: [
        `ALTER TABLE outreach_messages ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'sms'`,
        `ALTER TABLE outreach_messages ADD COLUMN IF NOT EXISTS media_url TEXT`,
        `ALTER TABLE outreach_messages ADD COLUMN IF NOT EXISTS duration INTEGER`,
      ],
    },
    {
      // v1.117.0 — a declined card hold, recorded on the visit (utils/holdDecline.js): how many
      // declines (it is also the idempotency attempt number), the last one's card and reason,
      // and when it was last tried, so retries are spaced instead of replayed every minute.
      id: "064_hold_retry",
      statements: [
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS hold_attempts INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS hold_failed_at TIMESTAMPTZ`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS hold_failure_code TEXT`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS hold_failure_card TEXT`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS hold_failed_pm TEXT`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS hold_last_attempt_at TIMESTAMPTZ`,
      ],
    },
    {
      // v1.117.0 — late-cancel fees were ledgered as caregiver $0 / InPlace 100% (fixed going
      // forward in v1.116.3). Stripe paid the caregiver her share: the hold names her account as
      // destination and InPlace's fee as application_fee_amount, and the hold's own ledger row
      // (kind 'authorization', same PaymentIntent) recorded that fee. Pete approved correcting
      // the existing rows, 10/14. Verified in Stripe for Tina's Oct 12–14 fees: $211.20 charged,
      // $176.00 transferred to her, $35.20 application fee. Only full captures (the only kind the
      // cancel fee makes) whose split was recorded as all-InPlace are touched.
      id: "065_cancel_fee_split_fix",
      statements: [
        `UPDATE ledger_entries cf
            SET platform_cents = a.platform_cents,
                caregiver_cents = cf.family_cents - a.platform_cents,
                breakdown = (COALESCE(NULLIF(cf.breakdown, ''), '{}')::jsonb || jsonb_build_object(
                  'platformFeeCents', a.platform_cents,
                  'caregiverCents', cf.family_cents - a.platform_cents,
                  'corrected', 'v1.117.0 — first recorded as caregiver $0; Stripe paid her share (hold destination + application fee)'))::text
           FROM ledger_entries a
          WHERE cf.kind = 'cancel_fee' AND a.kind = 'authorization'
            AND a.stripe_payment_intent = cf.stripe_payment_intent
            AND cf.caregiver_cents = 0 AND cf.platform_cents = cf.family_cents
            AND a.family_cents = cf.family_cents
            AND a.platform_cents > 0 AND a.platform_cents < cf.family_cents`,
      ],
    },
    {
      // v1.114.0 — care tools come with care booked through InPlace (utils/careTools.js).
      // care_tools_open_at: an admin turned this person's care tools on regardless of bookings
      // (Admin → People → Care tools). NULL = the normal rule.
      id: "060_care_tools_open",
      statements: [
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS care_tools_open_at TIMESTAMPTZ`,
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS care_tools_open_by TEXT`,
      ],
    },
    {
      // v1.117.0 — journey tracking (utils/tracking.js). Pete, 10/14: "we need to know where
      // it's succeeding, underperforming, effective, a waste of time." Personal and campaign
      // links, an anonymous visitor per phone, and screen-level visits — first-party only.
      id: "066_journey_tracking",
      statements: [
        `CREATE TABLE IF NOT EXISTS track_links (
           code TEXT PRIMARY KEY,
           kind TEXT NOT NULL,
           audience TEXT,
           outreach_contact_id TEXT REFERENCES outreach_contacts(id) ON DELETE SET NULL,
           owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
           label TEXT,
           created_by TEXT,
           created_at TIMESTAMPTZ DEFAULT NOW()
         )`,
        `CREATE INDEX IF NOT EXISTS idx_track_links_contact ON track_links (outreach_contact_id) WHERE outreach_contact_id IS NOT NULL`,
        `CREATE TABLE IF NOT EXISTS visitors (
           id TEXT PRIMARY KEY,
           user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
           first_seen_at TIMESTAMPTZ DEFAULT NOW(),
           last_seen_at TIMESTAMPTZ DEFAULT NOW(),
           linked_at TIMESTAMPTZ,
           first_link_code TEXT,
           first_ref_host TEXT,
           first_utm_source TEXT,
           first_utm_medium TEXT,
           first_utm_campaign TEXT,
           first_click_id TEXT,
           first_page TEXT,
           platform TEXT
         )`,
        `CREATE INDEX IF NOT EXISTS idx_visitors_user ON visitors (user_id) WHERE user_id IS NOT NULL`,
        `CREATE INDEX IF NOT EXISTS idx_visitors_link ON visitors (first_link_code) WHERE first_link_code IS NOT NULL`,
        `CREATE INDEX IF NOT EXISTS idx_visitors_last_seen ON visitors (last_seen_at)`,
        `CREATE TABLE IF NOT EXISTS visit_events (
           id BIGSERIAL PRIMARY KEY,
           visitor_id TEXT NOT NULL,
           session_id TEXT,
           user_id TEXT,
           kind TEXT NOT NULL,
           page TEXT,
           ms INTEGER,
           link_code TEXT,
           ref_host TEXT,
           utm_source TEXT,
           utm_medium TEXT,
           utm_campaign TEXT,
           utm_content TEXT,
           click_id TEXT,
           demo BOOLEAN NOT NULL DEFAULT FALSE,
           created_at TIMESTAMPTZ DEFAULT NOW()
         )`,
        `CREATE INDEX IF NOT EXISTS idx_visit_events_visitor ON visit_events (visitor_id, created_at)`,
        `CREATE INDEX IF NOT EXISTS idx_visit_events_user ON visit_events (user_id, created_at) WHERE user_id IS NOT NULL`,
        `CREATE INDEX IF NOT EXISTS idx_visit_events_link ON visit_events (link_code) WHERE link_code IS NOT NULL`,
        `CREATE INDEX IF NOT EXISTS idx_visit_events_created ON visit_events (created_at)`,
      ],
    },
    {
      // v1.117.0 — Privacy Policy 2026-10-14b. Pete, 10/14: "change the plausible wording then ...
      // if we don't use it, it's not in our terms. scan for others too and ask where needed."
      // §4 Analytics now describes the first-party journey tracking above; §12 lists the visit
      // identifier; §6 names ElevenLabs (voice-note transcription) and Twilio voice/voicemail
      // (Pete chose both, 10/14); §7B says outreach texts may carry a personal link. ON THE
      // LAWYER AGENDA with the 2026-10-14 text.
      id: "067_privacy_2026_10_14b",
      statements: legalPublishStatements("2026-10-14b", [
        { docType: "privacy", fallbackTitle: "Privacy Policy", file: "privacy_2026-10-14b.txt",
          summary: "Explains how InPlace measures visits on its own systems: which screens are used, how people found us, and whether a personal link we sent was opened. Removes a third-party analytics service we no longer use, and names our voice-note transcription and voicemail providers." },
      ]),
    },
    {
      // v1.119.1 — quiet hours remembers WHAT it held (feedback 0783ec12). Pete: "I got a push
      // notification that there was one update while I was away. I clicked on it… I have no
      // idea what it was." Held notifications are marked as they are held, and claimed by the
      // summary that lists them. See utils/quietHours.js.
      id: "068_quiet_hours_items",
      statements: [
        `ALTER TABLE notifications ADD COLUMN IF NOT EXISTS quiet_held_at TIMESTAMPTZ`,
        `ALTER TABLE notifications ADD COLUMN IF NOT EXISTS quiet_summarized_at TIMESTAMPTZ`,
        `CREATE INDEX IF NOT EXISTS idx_notifications_quiet_unclaimed ON notifications (user_id)
           WHERE quiet_held_at IS NOT NULL AND quiet_summarized_at IS NULL`,
      ],
    },
    {
      // v1.119.1 — a check or cash reimbursement can be closed by the person it paid
      // (feedback bfbb79bd). planned_method is what the approver said they'd use; the
      // received_* pair records that the PAYEE, not the approver, said it arrived.
      id: "069_reimbursement_received",
      statements: [
        `ALTER TABLE reimbursements ADD COLUMN IF NOT EXISTS planned_method TEXT`,
        `ALTER TABLE reimbursements ADD COLUMN IF NOT EXISTS received_confirmed_by TEXT REFERENCES users(id)`,
        `ALTER TABLE reimbursements ADD COLUMN IF NOT EXISTS received_confirmed_at TIMESTAMPTZ`,
      ],
    },
    {
      // v1.120.1 — the payer is reminded until a reimbursement is paid (Pete, 10/15: "we need
      // to keep pinging members until they pay"). See utils/reimbursementReminders.js.
      id: "070_reimbursement_pay_reminders",
      statements: [
        `ALTER TABLE reimbursements ADD COLUMN IF NOT EXISTS pay_reminder_last_at TIMESTAMPTZ`,
        `ALTER TABLE reimbursements ADD COLUMN IF NOT EXISTS pay_reminder_count INTEGER DEFAULT 0`,
      ],
    },
    {
      // v1.120.2 — care-recipient texts need the recipient's own YES (utils/smsConsent.js).
      id: "071_sms_recipient_confirm",
      statements: [
        `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS sms_confirmed_at TIMESTAMPTZ`,
        `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS sms_confirmed_phone TEXT`,
        `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS sms_confirm_sent_at TIMESTAMPTZ`,
      ],
    },
    {
      // v1.122.0 — outreach texts need a recorded OK (a call with a yes, or they texted in).
      id: "072_outreach_texts_ok",
      statements: [
        `ALTER TABLE outreach_contacts ADD COLUMN IF NOT EXISTS texts_ok_at TIMESTAMPTZ`,
        `ALTER TABLE outreach_contacts ADD COLUMN IF NOT EXISTS texts_ok_source TEXT`,
        `ALTER TABLE outreach_contacts ADD COLUMN IF NOT EXISTS texts_ok_by TEXT`,
        `ALTER TABLE outreach_contacts ADD COLUMN IF NOT EXISTS texts_ok_evidence TEXT`,
        `ALTER TABLE outreach_contacts ADD COLUMN IF NOT EXISTS texts_ok_message_id TEXT`,
        `ALTER TABLE outreach_messages ADD COLUMN IF NOT EXISTS transcript TEXT`,
        `ALTER TABLE outreach_messages ADD COLUMN IF NOT EXISTS ai_notes TEXT`,
        // Anyone who already texted the outreach number opted in by doing so.
        `UPDATE outreach_contacts c SET texts_ok_at = COALESCE(c.last_inbound_at, NOW()), texts_ok_source = 'texted_in',
                texts_ok_evidence = 'They texted the outreach number first.'
          WHERE c.texts_ok_at IS NULL AND EXISTS (SELECT 1 FROM outreach_messages m WHERE m.contact_id = c.id AND m.direction = 'in' AND COALESCE(m.kind, 'sms') = 'sms')`,
      ],
    },
    {
      // v1.124.0 — a time change can move a visit to another DAY (Pete, 10/19: Tina asked to
      // move Nov 7 to Nov 14 and neither side could ask in the app). NULL proposed_date on old
      // rows = same day, which is what every proposal before this was.
      id: "073_time_change_date",
      statements: [
        `ALTER TABLE time_change_proposals ADD COLUMN IF NOT EXISTS original_date TEXT`,
        `ALTER TABLE time_change_proposals ADD COLUMN IF NOT EXISTS proposed_date TEXT`,
      ],
    },
    {
      // v1.124.3 — Privacy Policy 7B matches the A2P registrations (carriers rejected the outreach
      // campaign twice on CTA; 7B still said outreach texts went to "caregivers ... through a local
      // agency's referral list"). Texts now go only to people who texted first (JOIN); a care
      // recipient's texts need their own YES; outreach calls may be recorded. Pete: publish first,
      // the lawyer approves what we publish (agenda L12/L13).
      id: "074_privacy_2026_10_19",
      statements: legalPublishStatements("2026-10-19", [
        { docType: "privacy", fallbackTitle: "Privacy Policy", file: "privacy_2026-10-19.txt",
          summary: "Clarifies our text messages: we text about caregiving work only to people who text us first (for example by texting JOIN), a person receiving care confirms reminder texts by replying YES, and calls on our caregiver line may be recorded and transcribed for our notes." },
      ]),
    },
    {
      // v1.126.1 — visit mileage (Pete, 10/28: "make sure cost/gas is covered", not road trips).
      // The family turns it on per care recipient and sets a rate and a per-visit cap. The
      // caregiver logs errand trips during the visit; the SERVER computes every distance. At
      // check-out the trips lock: miles up to the cap are charged to the visit's card as their
      // own charge (caregiver gets all of it, the family covers the card fee — same as a tip);
      // miles past the cap wait for the care team leader. utils/mileage.js.
      // No user FKs on purpose: a completed visit's trips are the family's record and must not
      // block (or vanish with) an admin deleting the caregiver's account.
      id: "075_visit_mileage",
      statements: [
        `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS mileage_enabled INTEGER DEFAULT 0`,
        `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS mileage_rate_cents INTEGER DEFAULT 50`,
        `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS mileage_cap_miles REAL DEFAULT 20`,
        `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS mileage_updated_by TEXT`,
        `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS mileage_updated_at TIMESTAMPTZ`,
        `CREATE TABLE IF NOT EXISTS visit_trips (
           id TEXT PRIMARY KEY,
           session_id TEXT NOT NULL REFERENCES care_sessions(id),
           care_recipient_id TEXT NOT NULL REFERENCES care_recipients(id),
           caregiver_user_id TEXT NOT NULL,
           start_kind TEXT NOT NULL,
           start_label TEXT,
           stops TEXT NOT NULL,
           round_trip INTEGER NOT NULL DEFAULT 1,
           miles REAL NOT NULL,
           minutes INTEGER,
           distance_source TEXT NOT NULL,
           note TEXT NOT NULL,
           rate_cents INTEGER NOT NULL,
           created_at TIMESTAMPTZ DEFAULT NOW(),
           deleted_at TIMESTAMPTZ
         )`,
        `CREATE INDEX IF NOT EXISTS idx_visit_trips_session ON visit_trips (session_id) WHERE deleted_at IS NULL`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS mileage_locked_at TIMESTAMPTZ`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS mileage_total_miles REAL`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS mileage_paid_miles REAL`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS mileage_extra_miles REAL`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS mileage_rate_cents INTEGER`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS mileage_cents INTEGER`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS mileage_status TEXT`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS mileage_pi TEXT`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS mileage_fee_cents INTEGER`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS mileage_attempts INTEGER DEFAULT 0`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS mileage_error TEXT`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS mileage_extra_cents INTEGER`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS mileage_extra_status TEXT`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS mileage_extra_pi TEXT`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS mileage_extra_fee_cents INTEGER`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS mileage_extra_decided_by TEXT`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS mileage_extra_decided_at TIMESTAMPTZ`,
      ],
    },
    {
      // v1.126.2 — review fixes: each mileage charge keeps its own retry state (a decline waits
      // and moves to a new idempotency key), and the per-visit cap is frozen at check-out.
      id: "076_visit_mileage_retry",
      statements: [
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS mileage_extra_attempts INTEGER DEFAULT 0`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS mileage_declines INTEGER DEFAULT 0`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS mileage_extra_declines INTEGER DEFAULT 0`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS mileage_next_try_at TIMESTAMPTZ`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS mileage_extra_next_try_at TIMESTAMPTZ`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS mileage_cap_miles REAL`,
      ],
    },
    {
      // v1.126.7 — Privacy Policy names Google Maps Platform (place search since v1.126.0, driving
      // distances for mileage) before the store submission. Pete, 10/29: "go with privacy policy
      // update for google routes." Publish first, the lawyer reviews what we publish.
      id: "077_privacy_2026_10_29",
      statements: legalPublishStatements("2026-10-29", [
        { docType: "privacy", fallbackTitle: "Privacy Policy", file: "privacy_2026-10-29.txt",
          summary: "Names Google Maps Platform: when you type an address or place name, it is sent to Google to suggest matching places, and when a care team turns on mileage, a caregiver's errand stops are sent to Google to work out the driving distance." },
      ]),
    },
    {
      // v1.127.0 — mileage legs chain. Pete, 10/30: "It tracks from Betty's home to lunch, and
      // then Betty's home to the doctor appointment. We have to figure out how to log legs from
      // where the trip initiates to where it ends." A leg can now start where the last one
      // ended, so the start point itself has to be kept (a "Use my location" start was never
      // stored, only its label).
      id: "078_visit_trip_start_point",
      statements: [
        `ALTER TABLE visit_trips ADD COLUMN IF NOT EXISTS start_lat REAL`,
        `ALTER TABLE visit_trips ADD COLUMN IF NOT EXISTS start_lng REAL`,
      ],
    },
    {
      // v1.128.0 — the family's "give her more time". Minutes past the scheduled start by which
      // the caregiver should have checked in; NULL means the visit's own arrival window
      // (strict 10, flexible/open 30 — utils/checkinWindow.js).
      id: "079_checkin_window",
      statements: [
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS checkin_window_minutes INTEGER`,
      ],
    },
    {
      // v1.128.3 — one identity check per person (utils/identityReview.js). The AI's analysis of
      // a person's selfie + front + back, keyed by the documents' owner, and the exact set of
      // document ids it looked at — a newer upload makes it stale rather than silently wrong.
      id: "080_identity_reviews",
      statements: [
        `CREATE TABLE IF NOT EXISTS identity_reviews (
          owner_key TEXT PRIMARY KEY,
          doc_ids TEXT NOT NULL,
          analysis TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
      ],
    },
    {
      // v1.130.0 — the care recipient's simple phone screen, set by the care team leader.
      // JSON: { on: boolean, callUserIds: [user id, …] } (routes/careRecipients.js).
      id: "081_simple_mode",
      statements: [
        `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS simple_mode TEXT`,
      ],
    },
    {
      // v1.130.1 — Pete: "i want her to be able to click 'I read it!' ... it can record how long
      // it took her to get it, or if she ever opened the app." When a note written TO the person
      // first reached their screen, when they tapped I read it, and each time they opened the
      // simple screen (never while an admin is viewing as them).
      id: "082_simple_screen_log",
      statements: [
        `ALTER TABLE recipient_notes ADD COLUMN IF NOT EXISTS seen_at TIMESTAMPTZ`,
        `ALTER TABLE recipient_notes ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ`,
        `CREATE TABLE IF NOT EXISTS simple_screen_log (
          id TEXT PRIMARY KEY,
          care_recipient_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          event TEXT NOT NULL,
          note_id TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_simple_screen_log_recipient ON simple_screen_log(care_recipient_id, created_at)`,
      ],
    },
    {
      // v1.130.2 — Pete: "I'd like to be able to make events repeating...like church being every
      // sunday." A weekly series is real rows (one per week, kept ~12 weeks ahead by the care
      // events poller) sharing series_id, so reminders, Next Up and the simple screen need no
      // second code path. repeat_rule is cleared on a series that was stopped.
      id: "083_care_event_series",
      statements: [
        `ALTER TABLE care_events ADD COLUMN IF NOT EXISTS series_id TEXT`,
        `ALTER TABLE care_events ADD COLUMN IF NOT EXISTS repeat_rule TEXT`,
        `CREATE INDEX IF NOT EXISTS idx_care_events_series ON care_events(series_id, event_date)`,
      ],
    },
    {
      // v1.131.0 — Pete, 11/18: "I want webhooks that fire that confirm things to be true before
      // we claim reports are submitted or have come back clear ... not just vibes."
      //
      // checkr_events is the evidence: one row per thing CHECKR told us — a signature-verified
      // webhook, or an answer from Checkr's own API (the invitation it created, the report we
      // read back). Nothing InPlace decides on its own goes in here. Screens that say "sent",
      // "Checkr has your form" or "clear" read their date from this table.
      //
      // checkr_status also loses its DEFAULT 'pending'. Every caregiver profile ever created
      // carried that value before a single call to Checkr, and 'pending' was read as "running" —
      // which is how a caregiver Checkr had never heard of was told her check was in progress.
      id: "084_checkr_evidence",
      statements: [
        `CREATE TABLE IF NOT EXISTS checkr_events (
          id TEXT PRIMARY KEY,
          source TEXT NOT NULL,
          event_type TEXT NOT NULL,
          checkr_event_id TEXT,
          user_id TEXT,
          candidate_id TEXT,
          invitation_id TEXT,
          report_id TEXT,
          object_status TEXT,
          result TEXT,
          received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_checkr_events_event_id ON checkr_events(checkr_event_id) WHERE checkr_event_id IS NOT NULL`,
        `CREATE INDEX IF NOT EXISTS idx_checkr_events_user ON checkr_events(user_id, received_at)`,
        `CREATE INDEX IF NOT EXISTS idx_checkr_events_candidate ON checkr_events(candidate_id)`,
        `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS checkr_invitation_url TEXT`,
        `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS checkr_invitation_sent_to TEXT`,
        `ALTER TABLE caregiver_profiles ALTER COLUMN checkr_status DROP DEFAULT`,
        `UPDATE caregiver_profiles SET checkr_status = NULL
           WHERE checkr_status = 'pending' AND checkr_invitation_id IS NULL AND checkr_report_id IS NULL`,
      ],
    },
    {
      // v1.132.0 — Pete, 11/18: no $30 up front; a caregiver's check waits for his approval, and
      // agreeing to the check in onboarding is the request (utils/bgCheckRequest). Everyone who
      // has already agreed and has not been sent to Checkr is waiting on him as of now.
      id: "085_bg_check_requests",
      statements: [
        `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS bg_check_requested_at TIMESTAMPTZ`,
        `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS bg_check_approved_at TIMESTAMPTZ`,
        `ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS bg_check_approved_by TEXT`,
        `UPDATE caregiver_profiles
            SET bg_check_requested_at = COALESCE(background_check_consent_at, updated_at, NOW())
          WHERE bg_check_requested_at IS NULL
            AND COALESCE(background_check_consent, 0) = 1
            AND COALESCE(is_background_checked, 0) = 0
            AND checkr_invitation_id IS NULL`,
      ],
    },
    {
      // v1.132.1 — Pete, 11/18: "i vouched for ryan ... vouching pushes the 'start background
      // check' to their account if they work for more people than vouched." 085's backfill
      // turned every onboarding agreement into a request, vouched caregivers included. A vouched
      // caregiver asks from Account when they want other families; until then, no request.
      id: "086_bg_requests_not_for_vouched",
      statements: [
        `UPDATE caregiver_profiles cp
            SET bg_check_requested_at = NULL
          WHERE cp.bg_check_requested_at IS NOT NULL
            AND cp.bg_check_approved_at IS NULL
            AND cp.checkr_invitation_id IS NULL
            AND EXISTS (SELECT 1 FROM bg_admin_vouches v WHERE v.caregiver_user_id = cp.user_id AND v.revoked_at IS NULL)`,
      ],
    },
    {
      // v1.133.0 — Pete, 11/18: a message to Betty "sits on betty's screen until she
      // acknowledges it", and the group sees "Betty saw it". Everything sent before today counts
      // as already seen (acknowledged_at set, acknowledged_by left NULL so no label is drawn) —
      // otherwise yesterday's whole thread would reappear on her screen as waiting.
      id: "087_message_acknowledged",
      statements: [
        `ALTER TABLE messages ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMPTZ`,
        `ALTER TABLE messages ADD COLUMN IF NOT EXISTS acknowledged_by TEXT`,
        `UPDATE messages SET acknowledged_at = COALESCE(created_at, NOW()) WHERE acknowledged_at IS NULL`,
      ],
    },
    {
      // v1.135.3 — Pete, 11/19: block a number on the outreach line ("block option?"), and file
      // machine-sent texts (sign-in codes, marketing) from unknown numbers as blocked instead of as
      // a contact who "replied" and is OK to text. Existing contacts that only ever sent a
      // verification code are moved there now, and lose the OK their code text gave them.
      id: "088_outreach_blocked",
      statements: [
        `ALTER TABLE outreach_contacts ADD COLUMN IF NOT EXISTS blocked_at TIMESTAMPTZ`,
        `ALTER TABLE outreach_contacts ADD COLUMN IF NOT EXISTS blocked_reason TEXT`,
        `ALTER TABLE outreach_contacts ADD COLUMN IF NOT EXISTS blocked_by TEXT`,
        `UPDATE outreach_contacts c
            SET blocked_at = NOW(), blocked_reason = 'automated', unread = 0,
                texts_ok_at = NULL, texts_ok_source = NULL, texts_ok_by = NULL, texts_ok_evidence = NULL, texts_ok_message_id = NULL
          WHERE c.source = 'inbound' AND c.blocked_at IS NULL
            AND EXISTS (SELECT 1 FROM outreach_messages m WHERE m.contact_id = c.id AND m.direction = 'in'
                         AND m.body ~* '(verification|security|confirmation|login|sign[- ]?in|one[- ]time|access) (code|pin|passcode)|your (code|pin|passcode) is')
            AND NOT EXISTS (SELECT 1 FROM outreach_messages m WHERE m.contact_id = c.id AND m.direction = 'out')`,
      ],
    },
    {
      // v1.137.0 — Pete, 11/20: a photo sent in Messages can be saved to Betty's care photos,
      // with a visit or on its own. photo_url holds the same stored reference the message has
      // (an "r2:" marker or legacy base64) — the bytes are not copied. Family only; a caregiver
      // sees one only when it is on her own visit. deleted_at hides it from the album.
      id: "089_care_photos",
      statements: [
        `CREATE TABLE IF NOT EXISTS care_photos (
           id TEXT PRIMARY KEY,
           care_recipient_id TEXT NOT NULL REFERENCES care_recipients(id),
           session_id TEXT REFERENCES care_sessions(id),
           source_message_id TEXT,
           photo_url TEXT NOT NULL,
           caption TEXT,
           added_by TEXT REFERENCES users(id),
           created_at TIMESTAMPTZ DEFAULT NOW(),
           deleted_at TIMESTAMPTZ,
           deleted_by TEXT
         )`,
        `CREATE INDEX IF NOT EXISTS idx_care_photos_recipient ON care_photos(care_recipient_id, created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_care_photos_session ON care_photos(session_id)`,
      ],
    },
    {
      // v1.139.0 — Pete, 11/18 (feedback 316aeee2): change a whole series — time, length, pay,
      // instructions — including visits a caregiver has already accepted. Those are a request
      // to her (one per caregiver); she accepts or keeps them as they are, at the old rate.
      // `changes` is JSON {time, durationHours, rate, instructions}; `session_ids` the visits
      // it covers, frozen when it was asked.
      id: "090_series_change_requests",
      statements: [
        `CREATE TABLE IF NOT EXISTS series_change_requests (
           id TEXT PRIMARY KEY,
           recurrence_group_id TEXT NOT NULL,
           care_recipient_id TEXT REFERENCES care_recipients(id),
           caregiver_id TEXT REFERENCES caregiver_profiles(id),
           caregiver_user_id TEXT REFERENCES users(id),
           proposed_by_user_id TEXT REFERENCES users(id),
           changes TEXT NOT NULL,
           session_ids TEXT NOT NULL,
           status TEXT NOT NULL DEFAULT 'pending',
           created_at TIMESTAMPTZ DEFAULT NOW(),
           responded_at TIMESTAMPTZ
         )`,
        `CREATE INDEX IF NOT EXISTS idx_series_change_cg ON series_change_requests(caregiver_user_id, status)`,
        `CREATE INDEX IF NOT EXISTS idx_series_change_group ON series_change_requests(recurrence_group_id, status)`,
      ],
    },
    {
      // v1.143.0 — Pete, 11/21: a friend's family whose dad went into hospice. "They don't pay
      // anything. I want buttons in admin that I can fast track any of that."
      //   care_recipients.comped_at          — InPlace pays: everyone on this loved one's team
      //                                         gets the care tools, and caregivers on it are not
      //                                         held to the paid-visit rule (utils/careTools.js)
      //   care_recipients.ids_fast_tracked_at — the ID gate is waived for everyone on this
      //                                         loved one's team AND anyone with a pending invite
      //                                         to it (utils/careAccess.js)
      //   users.id_gate_waived_at            — the same waiver for one person, so a leader can
      //                                         create the profile before there is one to fast-track
      // Recorded as WAIVED, never as verified: nobody looked at an ID.
      id: "091_family_comp_and_id_waivers",
      statements: [
        `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS comped_at TIMESTAMPTZ`,
        `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS comped_by TEXT`,
        `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS ids_fast_tracked_at TIMESTAMPTZ`,
        `ALTER TABLE care_recipients ADD COLUMN IF NOT EXISTS ids_fast_tracked_by TEXT`,
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS id_gate_waived_at TIMESTAMPTZ`,
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS id_gate_waived_by TEXT`,
      ],
    },
    {
      // v1.146.0 — Pete, 11/22: "a messaging option for all caregivers. An update. Tips.
      // Newsletter of sorts." One row per update; one receipt per caregiver it went to.
      // kind: tip | news | thanks. A receipt records delivery, first open, "Got it" and a reply
      // (the reply itself is an ordinary direct message to the sender, not stored here).
      id: "092_caregiver_updates",
      statements: [
        `CREATE TABLE IF NOT EXISTS caregiver_updates (
           id TEXT PRIMARY KEY,
           kind TEXT NOT NULL DEFAULT 'tip',
           title TEXT NOT NULL,
           body TEXT NOT NULL,
           created_by TEXT REFERENCES users(id),
           created_at TIMESTAMPTZ DEFAULT NOW(),
           edited_at TIMESTAMPTZ,
           withdrawn_at TIMESTAMPTZ
         )`,
        `CREATE TABLE IF NOT EXISTS caregiver_update_receipts (
           update_id TEXT NOT NULL REFERENCES caregiver_updates(id),
           user_id TEXT NOT NULL REFERENCES users(id),
           delivered_at TIMESTAMPTZ DEFAULT NOW(),
           seen_at TIMESTAMPTZ,
           got_it_at TIMESTAMPTZ,
           replied_at TIMESTAMPTZ,
           PRIMARY KEY (update_id, user_id)
         )`,
        `CREATE INDEX IF NOT EXISTS idx_cg_update_receipts_user ON caregiver_update_receipts(user_id)`,
      ],
    },
    {
      // v1.147.0 — Pete, 11/22: "somebody accidentally accepted the job that they can't do."
      // When she accepted it, so a cancel soon after is an undo, not a late cancellation
      // (utils/acceptMistake.js). Set by the caregiver's own claim paths only.
      id: "093_caregiver_accepted_at",
      statements: [
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS caregiver_accepted_at TIMESTAMPTZ`,
      ],
    },
    {
      // v1.148.0 — Pete, 11/22: "I have no way of knowing whether or not my sis and bro are
      // reading anything." One row per person who tapped "Got it" on a note or a visit report
      // (utils/readReceipts.js). target_id is not an FK: it points at different tables.
      id: "094_read_receipts",
      statements: [
        `CREATE TABLE IF NOT EXISTS read_receipts (
           id TEXT PRIMARY KEY,
           target_type TEXT NOT NULL,
           target_id TEXT NOT NULL,
           user_id TEXT NOT NULL REFERENCES users(id),
           read_at TIMESTAMPTZ DEFAULT NOW()
         )`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_read_receipts_one
           ON read_receipts(target_type, target_id, user_id)`,
      ],
    },
    {
      // v1.150.0 — Pete, 11/22: "If I pick a start time of eight and go for six hours and
      // someone proposes that they need to end at 1330, then it's a 5 1/2 hour visit." A
      // caregiver's proposal can now move the end as well as the start. NULL = the visit's own
      // length (every proposal made before this).
      id: "095_time_proposal_duration",
      statements: [
        `ALTER TABLE time_proposals ADD COLUMN IF NOT EXISTS proposed_duration REAL`,
      ],
    },
    {
      // v1.150.2 — repair what the broken admin approve left behind. Until this release the
      // tier-3 attestation update used UPDATE ... ORDER BY ... LIMIT, which Postgres rejects,
      // so a hand approval verified the recipient but left the attestation "pending" and the
      // outreach link open. Only rows an admin actually approved.
      id: "096_admin_approved_consent_repair",
      statements: [
        `UPDATE attestations a SET admin_status = 'approved',
            admin_reviewed_by = cr.consent_reviewed_by,
            admin_reviewed_at = COALESCE(cr.consent_verified_at, NOW())
           FROM care_recipients cr
          WHERE cr.id = a.care_recipient_id
            AND cr.consent_status = 'verified' AND cr.consent_method = 'admin_approved'
            AND COALESCE(a.admin_status, 'pending') = 'pending'
            AND a.id = (SELECT a2.id FROM attestations a2 WHERE a2.care_recipient_id = cr.id
                         ORDER BY a2.created_at DESC LIMIT 1)`,
        `UPDATE consent_outreach co SET expires_at = NOW()
           FROM care_recipients cr
          WHERE cr.id = co.care_recipient_id
            AND cr.consent_status = 'verified' AND cr.consent_method = 'admin_approved'
            AND co.recipient_response IS NULL
            AND (co.expires_at IS NULL OR co.expires_at > NOW())`,
      ],
    },
    {
      // v1.154.0 — the hand-off note. Pete, 11/23, the first day one caregiver handed over to
      // another: "have the caretaker who's leaving fill out notes before the other caretaker
      // shows up or checks in... prompt for notes and handoff situation 15 minutes prior."
      // One row per outgoing visit. `skipped` = she chose Skip (the family sees that too).
      id: "097_visit_handoffs",
      statements: [
        `CREATE TABLE IF NOT EXISTS visit_handoffs (
           id TEXT PRIMARY KEY,
           from_session_id TEXT NOT NULL REFERENCES care_sessions(id),
           to_session_id TEXT REFERENCES care_sessions(id),
           care_recipient_id TEXT NOT NULL REFERENCES care_recipients(id),
           from_user_id TEXT NOT NULL REFERENCES users(id),
           to_user_id TEXT REFERENCES users(id),
           condition TEXT,
           note TEXT,
           snapshot TEXT,
           skipped INTEGER NOT NULL DEFAULT 0,
           created_at TIMESTAMPTZ DEFAULT NOW(),
           updated_at TIMESTAMPTZ DEFAULT NOW(),
           read_at TIMESTAMPTZ
         )`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_visit_handoffs_from ON visit_handoffs(from_session_id)`,
        `CREATE INDEX IF NOT EXISTS idx_visit_handoffs_to ON visit_handoffs(to_session_id)`,
        `ALTER TABLE visit_logs ADD COLUMN IF NOT EXISTS handoff_prompt_sent_at TIMESTAMPTZ`,
      ],
    },
    {
      // v1.155.0 — photos on the InPlace Hub (11/23): anyone on the care team can add one, and
      // a caregiver's photo shows only if she chooses "Show on <name>'s screen". A flag on the
      // two photo tables that already exist, not a third copy of the bytes: care_photos
      // (family: saved from Messages, or now added directly) and visit_photos (caregivers, at
      // check-out). care_photos.source_message_id was already nullable.
      id: "098_hub_photos",
      statements: [
        `ALTER TABLE care_photos ADD COLUMN IF NOT EXISTS show_on_hub INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE visit_photos ADD COLUMN IF NOT EXISTS show_on_hub INTEGER NOT NULL DEFAULT 0`,
        `CREATE INDEX IF NOT EXISTS idx_care_photos_hub ON care_photos(care_recipient_id, created_at DESC) WHERE show_on_hub = 1 AND deleted_at IS NULL`,
        `CREATE INDEX IF NOT EXISTS idx_visit_photos_hub ON visit_photos(created_at DESC) WHERE show_on_hub = 1`,
      ],
    },
    {
      // v1.156.0 — drop-in and awake noticing on the InPlace Hub. Pete, 11/24: "we just need an
      // acknowledgment that someone with a durable POA or that person has signed up for drop-ins
      // that might include microphone and camera usage without their active consent at the
      // time...We just wanna make sure it is recorded as purposeful."
      //
      // drop_in_consents: one row per signature, never edited; revoking stamps revoked_at.
      // The wording signed is stored whole (wording_text), not just a version number, so the
      // record shows exactly what was agreed even after the wording changes.
      // hub_awake: periods when the Hub noticed she was up (movement, ~10 s of talking, or a
      // touch). Only times and which signals — no images, no audio, ever.
      id: "099_drop_in_consent_awake",
      statements: [
        `CREATE TABLE IF NOT EXISTS drop_in_consents (
          id TEXT PRIMARY KEY,
          care_recipient_id TEXT NOT NULL,
          signed_by TEXT NOT NULL,
          signer_capacity TEXT NOT NULL,
          signer_name TEXT NOT NULL,
          wording_version TEXT NOT NULL,
          wording_text TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          revoked_at TIMESTAMPTZ,
          revoked_by TEXT
        )`,
        `CREATE INDEX IF NOT EXISTS idx_drop_in_consents_cr ON drop_in_consents(care_recipient_id, created_at DESC)`,
        `CREATE TABLE IF NOT EXISTS hub_awake (
          id TEXT PRIMARY KEY,
          care_recipient_id TEXT NOT NULL,
          started_at TIMESTAMPTZ NOT NULL,
          ended_at TIMESTAMPTZ NOT NULL,
          motion_minutes INTEGER NOT NULL DEFAULT 0,
          voice_minutes INTEGER NOT NULL DEFAULT 0,
          touches INTEGER NOT NULL DEFAULT 0
        )`,
        `CREATE INDEX IF NOT EXISTS idx_hub_awake_cr ON hub_awake(care_recipient_id, ended_at DESC)`,
      ],
    },
    {
      // calls-native (1.3) — devices that can ring like a phone: the PushKit VoIP token on iOS,
      // the FCM token of a 1.3 Android app. Its own table so nothing that reads
      // push_subscriptions can see it (utils/callDevices.js). Was 075, then 078 on the
      // calls-native branch; 100 when the branch was brought up to main on 11/24 (main had
      // used 078 for mileage start points meanwhile).
      id: "100_call_devices",
      statements: [
        `CREATE TABLE IF NOT EXISTS call_devices (
           id TEXT PRIMARY KEY,
           user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
           platform TEXT NOT NULL,
           token TEXT NOT NULL,
           push_token TEXT,
           created_at TIMESTAMPTZ DEFAULT NOW(),
           updated_at TIMESTAMPTZ DEFAULT NOW()
         )`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_call_devices_platform_token ON call_devices (platform, token)`,
        `CREATE INDEX IF NOT EXISTS idx_call_devices_user ON call_devices (user_id)`,
      ],
    },
    {
      // v1.156.1 — Pete: "my sister is POA...I would prefer we have a feature that someone can
      // sign up / setup and she gets a 'needs you' card to click approve." The leader asks the
      // agent; the agent's Needs-you card opens the consent to read and sign. One row per ask;
      // answered_at is stamped when she signs or declines (or the ask is withdrawn).
      // Numbered 101: 100 is call_devices on the native-1.3 branch.
      id: "101_drop_in_requests",
      statements: [
        `CREATE TABLE IF NOT EXISTS drop_in_requests (
          id TEXT PRIMARY KEY,
          care_recipient_id TEXT NOT NULL,
          requested_by TEXT NOT NULL,
          requested_of TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          answered_at TIMESTAMPTZ,
          answer TEXT
        )`,
        `CREATE INDEX IF NOT EXISTS idx_drop_in_requests_of ON drop_in_requests(requested_of) WHERE answered_at IS NULL`,
      ],
    },
    {
      // v1.159.0 — Pete, 11/25: "I need a better way of knowing when it stopped detecting her,
      // like when she went to sleep and when it started detecting her again." hub_awake only
      // has the minutes she was noticed; a quiet gap could be sleep OR a Hub that wasn't
      // watching (a call, a reload, Wi-Fi down). These spans are when it WAS watching, joined
      // from its 2-minute reports, so the timeline can tell the two apart.
      id: "102_hub_watch",
      statements: [
        `CREATE TABLE IF NOT EXISTS hub_watch (
          id TEXT PRIMARY KEY,
          care_recipient_id TEXT NOT NULL,
          started_at TIMESTAMPTZ NOT NULL,
          ended_at TIMESTAMPTZ NOT NULL
        )`,
        `CREATE INDEX IF NOT EXISTS idx_hub_watch_cr ON hub_watch(care_recipient_id, ended_at DESC)`,
      ],
    },
    {
      // v1.160.0 — Pete, 11/25: the TV kept Betty "up" all night. The Hub now checks for a
      // person on the tablet (public/js/hubPersonCheck.js); the minutes a person was seen are
      // counted so a stretch can say why it counted ("person seen").
      id: "103_hub_awake_person",
      statements: [
        `ALTER TABLE hub_awake ADD COLUMN IF NOT EXISTS person_minutes INTEGER NOT NULL DEFAULT 0`,
      ],
    },
    {
      // v1.164.0 — Pete, 11/26: "I don't believe this report... I want to record the photos of
      // every 'up' and get the sound that together the app is counting as 'up'... Delete it after
      // every review, until I'm sure it's accurate."
      //
      // hub_awake.last_person_at: when a person was last actually SEEN in this stretch. "Movement
      // or talking count only within 5 minutes of a person" used the stretch's end time, which
      // the TV's sound itself kept pushing forward, so one sighting at 6 PM kept her up all night.
      //
      // hub_review_consents: a separate signature for checking the noticing. The drop-in consent
      // says no pictures or sound are saved; this one says they are, for a limited time, and for
      // what. One row per signature, never edited; ends_at is fixed when signed.
      //
      // hub_review_clips: one row per reported minute while checking is on. The picture and the
      // sound live in R2 (photo_ref/audio_ref are "r2:" markers, never base64 here). Deleted
      // when reviewed, and always by expires_at.
      id: "104_hub_review",
      statements: [
        `ALTER TABLE hub_awake ADD COLUMN IF NOT EXISTS last_person_at TIMESTAMPTZ`,
        `CREATE TABLE IF NOT EXISTS hub_review_consents (
          id TEXT PRIMARY KEY,
          care_recipient_id TEXT NOT NULL,
          signed_by TEXT NOT NULL,
          signer_capacity TEXT NOT NULL,
          signer_name TEXT NOT NULL,
          wording_version TEXT NOT NULL,
          wording_text TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          ends_at TIMESTAMPTZ NOT NULL,
          revoked_at TIMESTAMPTZ,
          revoked_by TEXT
        )`,
        `CREATE INDEX IF NOT EXISTS idx_hub_review_consents_cr ON hub_review_consents(care_recipient_id, created_at DESC)`,
        `CREATE TABLE IF NOT EXISTS hub_review_clips (
          id TEXT PRIMARY KEY,
          care_recipient_id TEXT NOT NULL,
          taken_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          counted BOOLEAN NOT NULL DEFAULT FALSE,
          signals TEXT,
          photo_ref TEXT,
          audio_ref TEXT,
          expires_at TIMESTAMPTZ NOT NULL
        )`,
        `CREATE INDEX IF NOT EXISTS idx_hub_review_clips_cr ON hub_review_clips(care_recipient_id, taken_at)`,
      ],
    },
    {
      // v1.167.0 — Pete, 11/27: "I want to be able to train the system." A mark on a saved
      // minute: right / not_up / missed, with what the Hub noticed and whether it counted. No
      // picture, no sound: a mark outlives its clip (clip_id is kept only to show the mark
      // while the clip exists). utils/hubTuning.js reads them to suggest changes.
      id: "105_hub_review_marks",
      statements: [
        `CREATE TABLE IF NOT EXISTS hub_review_marks (
          id TEXT PRIMARY KEY,
          care_recipient_id TEXT NOT NULL,
          clip_id TEXT,
          marked_by TEXT NOT NULL,
          verdict TEXT NOT NULL,
          counted BOOLEAN NOT NULL,
          signals TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_hub_review_marks_clip ON hub_review_marks(clip_id) WHERE clip_id IS NOT NULL`,
        `CREATE INDEX IF NOT EXISTS idx_hub_review_marks_cr ON hub_review_marks(care_recipient_id, created_at)`,
      ],
    },
    {
      // v1.170.0 — Pete, 11/29: a tiered "awake". Seen on camera = certain; talking that isn't
      // the TV = likely; household sounds (dishes, a door) = possible. A stretch keeps how many
      // of its minutes counted on each, so the nights report can say how sure it was.
      id: "106_hub_awake_tiers",
      statements: [
        `ALTER TABLE hub_awake ADD COLUMN IF NOT EXISTS talk_minutes INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE hub_awake ADD COLUMN IF NOT EXISTS activity_minutes INTEGER NOT NULL DEFAULT 0`,
      ],
    },
    {
      // v1.171.0 — two changes, one release.
      // hub_review_marks.inferred: Pete, 12/1: "I see a picture of my mom where she's definitely
      // awake and then there's a bunch of noise and then a few minutes later there's another
      // picture of my mom." Unmarked minutes between two "up" marks (30 minutes apart at most)
      // are filled in as up, so the noises in between teach the Hub. An inferred mark is never
      // typed by a person; any real mark on that minute replaces it.
      // time_change_proposals.coverage_*: a change the family sent to the NEXT (or previous)
      // caregiver so a back-to-back pair stays continuous (43f7c9a6). It can only be accepted
      // or declined, never "cancel the visit", and a decline leaves a gap card for the family.
      id: "107_hub_fill_between_coverage",
      statements: [
        `ALTER TABLE hub_review_marks ADD COLUMN IF NOT EXISTS inferred BOOLEAN NOT NULL DEFAULT FALSE`,
        `ALTER TABLE time_change_proposals ADD COLUMN IF NOT EXISTS coverage_for_session_id TEXT`,
        `ALTER TABLE time_change_proposals ADD COLUMN IF NOT EXISTS coverage_gap_start TEXT`,
        `ALTER TABLE time_change_proposals ADD COLUMN IF NOT EXISTS coverage_gap_end TEXT`,
        `ALTER TABLE time_change_proposals ADD COLUMN IF NOT EXISTS coverage_gap_closed_at TIMESTAMPTZ`,
        `ALTER TABLE time_change_proposals ADD COLUMN IF NOT EXISTS coverage_gap_closed_by TEXT`,
      ],
    },
    {
      // v1.172.0 — Pete, 12/3: "When I review and delete the uptimes, need to update immediately.
      // Otherwise, it's going to tell the caregiver bad information when she shows up."
      // A mark now corrects hub_awake (utils/hubRecord.js): "TV / Nothing / Someone else" on a
      // minute it counted takes that minute out; "Betty up" on one it missed puts it in.
      // hub_awake.from_clip_id: a row a mark put in (so a changed mark can take it back out).
      // hub_review_marks.taken_at: the minute's time, kept after the clip is deleted (the clip
      // row held the only copy, so marks reviewed and deleted before this can't be placed).
      id: "108_hub_marks_correct_record",
      statements: [
        `ALTER TABLE hub_awake ADD COLUMN IF NOT EXISTS from_clip_id TEXT`,
        `CREATE INDEX IF NOT EXISTS idx_hub_awake_from_clip ON hub_awake(from_clip_id) WHERE from_clip_id IS NOT NULL`,
        `ALTER TABLE hub_review_marks ADD COLUMN IF NOT EXISTS taken_at TIMESTAMPTZ`,
      ],
    },
    {
      // v1.174.0 — Pete, 12/3: "bank payments as the default ... require a credit card for
      // authorization that holds in case the bank account bounces. Stays per visit."
      // When a visit is paid from the bank, stripe_payment_intent_id moves to the bank charge
      // (so the Pay trail, tips and refunds follow the money) and the card hold is kept here
      // until the bank payment clears (then cancelled) or bounces (then captured instead).
      // bank_payment_status: processing | succeeded | failed.
      // bank_settlement: the capture inputs, so a bounce can replay them on the card.
      id: "109_bank_first_visit_pay",
      statements: [
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS card_hold_payment_intent_id TEXT`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS bank_payment_status TEXT`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS bank_payment_failed_at TIMESTAMPTZ`,
        `ALTER TABLE care_sessions ADD COLUMN IF NOT EXISTS bank_settlement TEXT`,
        // Pete, 12/3: "as soon as there's a bank account linked, it's default payment without
        // permission unless specifically authorized by that person." NULL = the default (bank
        // when one is linked); 'card' only when the payer themself chose card, with the time.
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS visit_pay_preference TEXT`,
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS visit_pay_preference_set_at TIMESTAMPTZ`,
      ],
    },
  ];
  for (const m of MIGRATIONS_V2) {
    if (applied.has(m.id)) continue;
    await db.transaction(async (tx) => {
      // The pool sets a 20s statement_timeout on every connection (see getPool). A migration
      // is the one thing here that may legitimately exceed it — an index build or a backfill
      // over a table that has grown. SET LOCAL lifts it for this transaction only; it reverts
      // when the transaction ends, so the client goes back into the pool with the deadline on.
      await tx.exec("SET LOCAL statement_timeout = 0");
      for (const sql of m.statements) await tx.exec(sql);
      await tx.prepare("INSERT INTO schema_migrations (id) VALUES (?) ON CONFLICT (id) DO NOTHING").run(m.id);
    });
    console.log(`  Applied migration ${m.id}`);
  }

  // ─── v1.57.15 — Restore private-only sessions + clear stale exclusive_until ───
  // First: clear exclusive_until on ALL private-only sessions (they should never have a timer)
  try {
    await db.prepare(`
      UPDATE care_sessions
      SET exclusive_until = NULL
      WHERE COALESCE(private_only, 0) = 1
        AND exclusive_until IS NOT NULL
    `).run();
  } catch (e) { /* ignore */ }
  // Then: restore private-only sessions that were wrongly auto-cancelled
  try {
    const restored = await db.prepare(`
      UPDATE care_sessions
      SET status = 'pending', cancelled_at = NULL, cancel_reason = NULL
      WHERE COALESCE(private_only, 0) = 1
        AND status = 'cancelled'
        AND cancel_reason LIKE '%Private request expired%'
        AND scheduled_date::date >= CURRENT_DATE
    `).run();
    if (restored.changes > 0) console.log(`[migration] Restored ${restored.changes} private-only sessions that were wrongly cancelled`);
  } catch (e) { /* ignore */ }

  // ─── H1 guard (v1.69.0): everything until the marker-insert below is a one-time
  // fixup that ran in production long ago (hardcoded IDs / March-2026 test sessions).
  // The marker stops the replay every boot — and, more importantly, stops boot from
  // RE-CREATING the test sessions if they're ever deleted: test-autopay-20260329 is
  // seeded with payment_due_at, so a re-created copy would get picked up and charged
  // by the auto-pay cron.
  const oneTimeFixupsA = await db.prepare("SELECT 1 FROM platform_settings WHERE key = ?").get('migr_one_time_fixups_a_v1');
  if (!oneTimeFixupsA) {

  // ─── v1.56.3 — One-time: clear old test sessions stuck in pending review/payment ───
  try {
    const cleared = await db.prepare(`
      UPDATE care_sessions
      SET payment_status = 'waived', review_required = CASE WHEN review_completed = 0 THEN 0 ELSE review_required END
      WHERE id IN (
        '794cc55d-3ff5-46d9-bea4-b336cb3be817',
        '70c832e1-1dad-4417-aeb1-1cc192095224',
        '95f6638f-81ec-47b9-bd3a-9f8500e4e602',
        '0e124ae6-da52-4897-988f-67b4aed10b6b',
        'be7f31c6-0ea0-4b7f-95d4-218c335a5621',
        '9ec4a286-2071-4213-9a90-e9d46a80ee07',
        'e5aa7dd0-5076-40f1-a3de-d07c35c897be',
        'c987b517-543a-4e09-8e0c-2bff108f0f71',
        '657794ce-8bc9-48fd-97c7-fc85824f7d84'
      )
      AND (payment_status IS NULL OR payment_status = 'pending')
    `).run();
    if (cleared.changes > 0) console.log(`  ✅ Cleared ${cleared.changes} old test sessions from pending review/payment`);
  } catch (e) { /* already cleared */ }

  // ─── v1.56.4 — One-time: kill bogus $15.60 payment record (wrong rate, never completed) ───
  try {
    const killed = await db.prepare(`
      UPDATE payments SET status = 'failed'
      WHERE id = '2331cb34-2d6c-42a7-97cc-8a5fb5f99516'
        AND status = 'processing'
        AND amount = 15.6
    `).run();
    if (killed.changes > 0) console.log(`  ✅ Killed bogus $15.60 payment record for Cary session`);
  } catch (e) { /* already killed */ }

  // ─── v1.56.6/9 — REMOVED v1.105.65 ───
  // A one-time boot repair for a single hardcoded March session that never completed. The
  // payments table has no updated_at column (that was the whole point of the v1.56.21 webhook
  // fix), so the second UPDATE threw on every boot — but the FIRST one had already set
  // care_sessions.payment_status = 'paid'. It half-ran, marking the session paid while leaving
  // its payments row un-completed, then reported nothing because the catch says "already done".
  // Deleting rather than repairing: fixing the column name would execute, on prod, at boot, a
  // data mutation that has never once run. That is Pete's call to make deliberately, not a
  // side effect of a linter fix.

  // ─── v1.56.13 — One-time: create a test session for today (March 29) to verify webhook payment flow ───
  try {
    const testId = 'test-webhook-today-20260329';
    const exists = await db.prepare("SELECT id FROM care_sessions WHERE id = ?").get(testId);
    if (!exists) {
      // Look up Pete (family), Cary (caregiver), Betty (care recipient)
      const pete = await db.prepare("SELECT id FROM users WHERE email = 'peterjslee@gmail.com'").get();
      const cary = await db.prepare("SELECT cp.id FROM caregiver_profiles cp JOIN users u ON cp.user_id = u.id WHERE u.first_name = 'Cary'").get();
      const betty = await db.prepare("SELECT id FROM care_recipients WHERE first_name = 'Betty' LIMIT 1").get();
      if (pete && cary && betty) {
        await db.prepare(`
          INSERT INTO care_sessions (id, care_recipient_id, family_user_id, caregiver_id, service_type,
            status, scheduled_date, scheduled_time, duration_hours, estimated_cost,
            proposed_rate, review_required, review_completed, payment_status)
          VALUES (?, ?, ?, ?, 'Companionship', 'completed', '2026-03-29', '14:00', 0.5, 0.50, 1.00, 1, 0, 'pending')
        `).run(testId, betty.id, pete.id, cary.id);
        console.log(`  ✅ Created test session ${testId} — $1/hr × 30min = $0.50, needs review & payment`);
      }
    }
  } catch (e) { console.error("  Test session create error:", e.message); }

  // ─── v1.56.18 — Kill ALL test/old sessions except today's fresh one ───
  try {
    // Nuke by known IDs
    for (const oldId of ['test-webhook-1774827695917', 'test-webhook-1774829244377', 'test-webhook-today-20260329']) {
      await db.prepare("UPDATE care_sessions SET payment_status = 'waived', review_required = 0 WHERE id = ?").run(oldId);
      await db.prepare("UPDATE payments SET status = 'failed' WHERE session_id = ? AND status IN ('processing','pending')").run(oldId);
    }
    // Also kill ANY session on March 30 that looks like a test (catch strays)
    const strays = await db.prepare(`
      SELECT id FROM care_sessions
      WHERE scheduled_date = '2026-03-30'
        AND review_required = 1 AND review_completed = 0
        AND id != 'test-webhook-fresh-20260329'
    `).all();
    for (const s of (strays || [])) {
      await db.prepare("UPDATE care_sessions SET payment_status = 'waived', review_required = 0 WHERE id = ?").run(s.id);
      await db.prepare("UPDATE payments SET status = 'failed' WHERE session_id = ? AND status IN ('processing','pending')").run(s.id);
      console.log(`  ✅ Killed stray March 30 session: ${s.id}`);
    }
  } catch (e) { console.error("  Kill stray error:", e.message); }

  // Create fresh test session for webhook testing
  try {
    const freshId = 'test-webhook-fresh-20260329';
    const exists = await db.prepare("SELECT id FROM care_sessions WHERE id = ?").get(freshId);
    if (!exists) {
      const pete = await db.prepare("SELECT id FROM users WHERE email = 'peterjslee@gmail.com'").get();
      const cary = await db.prepare("SELECT cp.id FROM caregiver_profiles cp JOIN users u ON cp.user_id = u.id WHERE u.first_name = 'Cary'").get();
      const betty = await db.prepare("SELECT id FROM care_recipients WHERE first_name = 'Betty' LIMIT 1").get();
      if (pete && cary && betty) {
        await db.prepare(`
          INSERT INTO care_sessions (id, care_recipient_id, family_user_id, caregiver_id, service_type,
            status, scheduled_date, scheduled_time, duration_hours, estimated_cost,
            proposed_rate, review_required, review_completed, payment_status)
          VALUES (?, ?, ?, ?, 'Companionship', 'completed', '2026-03-29', '16:00', 0.5, 0.50, 1.00, 1, 0, 'pending')
        `).run(freshId, betty.id, pete.id, cary.id);
        console.log(`  ✅ Created fresh test session ${freshId} — $1/hr × 30min, needs review & payment`);
      }
    }
  } catch (e) { console.error("  Fresh test session error:", e.message); }

  // ─── v1.57.3 — Auto-pay test session: completed, payment_due_at ~6 min from now ───
  try {
    const autoPayTestId = 'test-autopay-20260329';
    const exists = await db.prepare("SELECT id FROM care_sessions WHERE id = ?").get(autoPayTestId);
    if (!exists) {
      const pete = await db.prepare("SELECT id FROM users WHERE email = 'peterjslee@gmail.com'").get();
      const cary = await db.prepare("SELECT cp.id FROM caregiver_profiles cp JOIN users u ON cp.user_id = u.id WHERE u.first_name = 'Cary'").get();
      const betty = await db.prepare("SELECT id FROM care_recipients WHERE first_name = 'Betty' LIMIT 1").get();
      if (pete && cary && betty) {
        await db.prepare(`
          INSERT INTO care_sessions (id, care_recipient_id, family_user_id, caregiver_id, service_type,
            status, scheduled_date, scheduled_time, duration_hours, estimated_cost,
            proposed_rate, review_required, review_completed, payment_due_at)
          VALUES (?, ?, ?, ?, 'Companionship', 'completed', '2026-03-29', '18:00', 0.25, 0.25, 1.00, 0, 0, NOW() + INTERVAL '6 minutes')
        `).run(autoPayTestId, betty.id, pete.id, cary.id);
        console.log(`  ✅ Auto-pay test session ${autoPayTestId} — $1/hr × 15min = $0.25, payment_due_at = NOW()+6min`);
      }
    }
  } catch (e) { console.error("  Auto-pay test session error:", e.message); }

  await db.prepare("INSERT INTO platform_settings (key, value) VALUES ('migr_one_time_fixups_a_v1', 'done') ON CONFLICT (key) DO NOTHING").run();
  } // end H1 guard A

  // ─── v1.50.55 — Rewrite FAQ articles with accurate content ───
  try {
    const faqVersion = await db.prepare("SELECT answer FROM help_articles WHERE question = 'Does InPlace cost anything?' AND is_published = 1").get();
    if (!faqVersion) {
      console.log("  Refreshing FAQ articles...");
      const { v4: uuid } = require("uuid");
      // Remove old inaccurate articles
      await db.prepare("DELETE FROM help_articles").run();
      const faqArticles = [
        { category: 'getting-started', question: 'How do I install InPlace on my iPhone or iPad?', answer: 'Open Safari and navigate to yourinplace.com. Tap the Share button (the square with an arrow pointing up) at the bottom of the screen, then scroll down and tap "Add to Home Screen." Name it "InPlace" and tap Add. The app icon will appear on your home screen and works just like a native app — with push notifications, offline access, and full-screen mode.', sort_order: 1 },
        { category: 'getting-started', question: 'How do I install InPlace on my Android phone?', answer: 'Open Chrome and go to yourinplace.com. You should see a banner at the bottom saying "Add InPlace to Home screen" — tap it and confirm. If the banner doesn\'t appear, tap the three-dot menu in the top right corner, then tap "Install app" or "Add to Home screen." The app will install and appear in your app drawer.', sort_order: 2 },
        { category: 'getting-started', question: 'How do I install InPlace on my computer?', answer: 'Open Chrome, Edge, or Brave and go to yourinplace.com. Look for the install icon in the address bar (a small monitor with a down arrow) and click it. Or click the three-dot menu and select "Install InPlace." The app will open in its own window and you can pin it to your taskbar or dock.', sort_order: 3 },
        { category: 'getting-started', question: 'What are the different account types?', answer: 'InPlace has three account types:\\n\\n**Family Member** — For people coordinating care for a loved one. You can search for caregivers, schedule sessions, manage your care team, and track care activity.\\n\\n**Caregiver** — For people providing care services. You can set your availability, accept care requests, track your earnings, and manage your schedule.\\n\\n**Care Recipient** — For the person receiving care. You can view your calendar, make care requests, and keep personal notes.\\n\\nYou can add a second role to your account anytime from My Account.', sort_order: 4 },
        { category: 'getting-started', question: 'How do I create an account?', answer: 'Go to yourinplace.com and tap "Get Started." Choose your account type — finding care for a loved one, providing care, or getting help for yourself. Fill in your details and follow the setup steps. Your account will be reviewed and approved before you can access the full platform. Once approved, you\'ll receive an email to verify your address and finish sign-up.', sort_order: 5 },
        { category: 'families', question: 'How do I find caregivers near me?', answer: 'Go to the Caregivers page from the sidebar. You\'ll see a map and a list of available caregivers in your area. You can filter by distance, availability, specialties, and rates. Tap on any caregiver to see their full profile, reviews, and schedule.', link_page: 'caregivers', link_label: 'Find Caregivers', role_visibility: '["family"]', sort_order: 1 },
        { category: 'families', question: 'How do I request care for my loved one?', answer: 'Tap "Request Care" on your dashboard. The care request wizard will walk you through selecting your loved one, choosing a date and time, picking services needed, selecting a caregiver (or posting an open request), and reviewing the details before submitting.', role_visibility: '["family"]', sort_order: 2 },
        { category: 'families', question: 'How do I invite family members to help manage care?', answer: 'Go to the Care Team page and tap "Invite Member." Enter their email address and select their role. They\'ll receive an email invitation to join your care team. Once they accept, they can help manage scheduling, communicate with caregivers, and view care activity.', link_page: 'care-team', link_label: 'Go to Care Team', role_visibility: '["family"]', sort_order: 3 },
        { category: 'families', question: 'How do payments work for families?', answer: 'Payments are handled through Stripe. After a care session is completed, payment is processed automatically based on the session duration and the caregiver\'s rates. You can manage your payment methods from My Account.', role_visibility: '["family"]', sort_order: 4 },
        { category: 'caregivers', question: 'How do I get started as a caregiver?', answer: 'After your account is approved, you\'ll see a First Steps checklist on your home screen. Complete each step in order: connect your bank account through Stripe, start your background check, set up account security, choose your care preferences, set your availability and rates, and add a profile photo. Once all steps are done, you can start finding work.', role_visibility: '["caregiver"]', sort_order: 1 },
        { category: 'caregivers', question: 'How do I get paid?', answer: 'Payments are processed through Stripe. During your First Steps setup, you\'ll connect your bank account via Stripe. After each completed care session, payment is deposited directly into your bank account. You can view your earnings from your dashboard.', role_visibility: '["caregiver"]', sort_order: 2 },
        { category: 'caregivers', question: 'What is the background check and how does it work?', answer: 'A background check is required to participate on InPlace. There is a one-time $30 fee that is refunded after you complete 10 care sessions. Your report is reviewed fairly — you\'ll be given a chance to provide context on anything that comes up, and a real person is always in the loop when making decisions about platform access.', role_visibility: '["caregiver"]', sort_order: 3 },
        { category: 'caregivers', question: 'How do I set my availability and rates?', answer: 'From your dashboard, tap on the availability and rates sections. You can set different rates for daytime, nighttime, and overnight hours. Set your weekly availability so families can see when you\'re open for sessions.', role_visibility: '["caregiver"]', sort_order: 4 },
        { category: 'caregivers', question: 'How do I find families who need care?', answer: 'Once your First Steps are complete, go to Find Work to browse available care opportunities in your area. You\'ll see open care requests from families. When you see a request that fits your schedule, you can accept it or make an offer.', link_page: 'find-work', link_label: 'Find Work', role_visibility: '["caregiver"]', sort_order: 5 },
        { category: 'technical', question: 'Why am I not receiving notifications?', answer: 'Make sure you\'ve enabled push notifications for InPlace. On iPhone, go to Settings > Notifications > InPlace and ensure notifications are allowed. On Android, long-press the InPlace app icon, tap App Info > Notifications, and enable them. Also check that you have notifications turned on within the app under My Account.', link_page: 'account', link_label: 'Notification Settings', sort_order: 1 },
        { category: 'technical', question: 'The app looks outdated or broken — what do I do?', answer: 'This usually means your browser is showing a cached version of InPlace. Try these steps:\\n\\n1. Hard refresh: Press Ctrl+Shift+R (Windows) or Cmd+Shift+R (Mac)\\n2. Clear site data: In Chrome, tap the lock icon in the address bar > Site settings > Clear data\\n3. Reinstall: If you installed InPlace to your home screen, remove it and add it again from yourinplace.com\\n\\nIf the problem persists, use the feedback button to let us know what you\'re seeing.', sort_order: 2 },
        { category: 'technical', question: 'How do I reset my password?', answer: 'On the login page, tap "Forgot password?" and enter the email address associated with your account. You\'ll receive an email with a link to create a new password. The link expires after 1 hour. If you don\'t see the email, check your spam folder.', sort_order: 3 },
        { category: 'technical', question: 'Which browsers work best with InPlace?', answer: 'InPlace works on all modern browsers. For the best experience we recommend Safari on iPhone/iPad (required for the home screen app feature), Chrome on Android, and Chrome, Edge, or Brave on desktop. Firefox works for browsing but doesn\'t support installing InPlace as a standalone app.', sort_order: 4 },
        { category: 'billing', question: 'Does InPlace cost anything?', answer: 'There are no subscription fees or platform fees to use InPlace. Families pay caregivers directly for care sessions based on the caregiver\'s posted rates. Payments are processed securely through Stripe.', sort_order: 1 },
        { category: 'billing', question: 'How do payments work?', answer: 'All payments are handled through Stripe. Families are charged after a care session is completed, based on the session duration and the caregiver\'s rates. Caregivers receive payouts directly to their connected bank account. Both families and caregivers can view payment history from their dashboard.', sort_order: 2 },
        { category: 'billing', question: 'What about the caregiver background check fee?', answer: 'Caregivers pay a one-time $30 fee for their background check when getting set up on InPlace. This fee is refunded after the caregiver completes 10 care sessions on the platform.', sort_order: 3 },
      ];
      for (const a of faqArticles) {
        await db.prepare(`INSERT INTO help_articles (id, category, question, answer, link_page, link_label, role_visibility, sort_order, is_published) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`)
          .run(uuid(), a.category, a.question, a.answer, a.link_page || null, a.link_label || null, a.role_visibility || null, a.sort_order || 0);
      }
      console.log(`  ✅ ${faqArticles.length} FAQ articles refreshed`);
    }
  } catch (faqErr) { console.error("  FAQ refresh error:", faqErr.message); }

  // ─── H1 guard (v1.69.0): second one-time-fixup region (the FAQ refresh above
  // stays per-boot by design — it no-ops unless the sentinel article is missing) ───
  const oneTimeFixupsB = await db.prepare("SELECT 1 FROM platform_settings WHERE key = ?").get('migr_one_time_fixups_b_v1');
  if (!oneTimeFixupsB) {

  // ─── v1.56.19 — Force-complete the test session Pete just paid ───
  try {
    const freshId = 'test-webhook-fresh-20260329';
    const row = await db.prepare("SELECT payment_status FROM care_sessions WHERE id = ?").get(freshId);
    if (row && row.payment_status !== 'paid') {
      await db.prepare("UPDATE care_sessions SET payment_status = 'paid', updated_at = NOW() WHERE id = ?").run(freshId);
      // v1.105.65 — the payments UPDATE that used to sit here referenced a nonexistent
      // updated_at column and threw on every boot. Same half-run shape as the block above.
      console.log(`  ✅ Force-completed payment for ${freshId} (webhook was failing due to duplicate destinations)`);
    }
  } catch (e) { console.error("  Force-complete error:", e.message); }

  // ─── v1.56.22 — Waive old e2e test, create fresh one ───
  try {
    await db.prepare("UPDATE care_sessions SET payment_status = 'waived', review_required = 0 WHERE id = 'test-webhook-e2e-20260329'").run();
    await db.prepare("UPDATE payments SET status = 'failed' WHERE session_id = 'test-webhook-e2e-20260329' AND status IN ('processing','pending')").run();
  } catch (e) { /* ignore */ }
  try {
    const testId = 'test-webhook-e2e2-20260329';
    const exists = await db.prepare("SELECT id FROM care_sessions WHERE id = ?").get(testId);
    if (!exists) {
      const pete = await db.prepare("SELECT id FROM users WHERE email = 'peterjslee@gmail.com'").get();
      const cary = await db.prepare("SELECT cp.id FROM caregiver_profiles cp JOIN users u ON cp.user_id = u.id WHERE u.first_name = 'Cary'").get();
      const betty = await db.prepare("SELECT id FROM care_recipients WHERE first_name = 'Betty' LIMIT 1").get();
      if (pete && cary && betty) {
        await db.prepare(`
          INSERT INTO care_sessions (id, care_recipient_id, family_user_id, caregiver_id, service_type,
            status, scheduled_date, scheduled_time, duration_hours, estimated_cost,
            proposed_rate, review_required, review_completed, payment_status)
          VALUES (?, ?, ?, ?, 'Companionship', 'completed', '2026-03-29', '19:00', 0.25, 0.25, 1.00, 1, 0, 'pending')
        `).run(testId, betty.id, pete.id, cary.id);
        console.log(`  ✅ Created e2e test session ${testId} — $1/hr × 15min = $0.25, needs review & payment`);
      }
    }
  } catch (e) { console.error("  e2e test session error:", e.message); }

  // ─── v1.57.47 — (REVERTED in v1.57.72) Cary is a real caregiver, not demo ───
  // Original migration marked Cary as is_demo=1 to exclude from financials,
  // but that also hid her from caregiver search/availability. Reverted below.

  // ─── v1.57.72 — Restore Cary Taker as normal user (undo is_demo flag) ───
  try {
    const updated = await db.prepare(
      "UPDATE users SET is_demo = 0 WHERE email = 'peter@yourinplace.com' AND COALESCE(is_demo, 0) = 1"
    ).run();
    if (updated.changes > 0) console.log("  ✅ Restored Cary Taker (peter@yourinplace.com) — is_demo=0, visible again");
  } catch (e) { /* already done */ }

  // ─── v1.57.49 — Clear phantom unread from old Kindred self-echo ───
  try {
    await db.prepare(`
      UPDATE conversation_members SET last_read_at = NOW()
      WHERE user_id IN (SELECT id FROM users WHERE email = 'peterjslee@gmail.com')
        AND last_read_at < NOW() - INTERVAL '1 second'
        AND conversation_id IN (
          SELECT DISTINCT m.conversation_id FROM messages m
          JOIN users ku ON m.sender_id = ku.id
          WHERE ku.email = 'kindred@yourinplace.com'
        )
    `).run();
  } catch (e) { /* already done */ }

  await db.prepare("INSERT INTO platform_settings (key, value) VALUES ('migr_one_time_fixups_b_v1', 'done') ON CONFLICT (key) DO NOTHING").run();
  } // end H1 guard B

  console.log("  Database initialized successfully");
  return db;
}

/**
 * v1.82.0 (review H5) — run a poller tick under a Postgres advisory lock so a
 * second app instance never double-fires it (double auto-pay, double reminders).
 * Uses pg_try_advisory_xact_lock inside a transaction: auto-released at commit,
 * survives crashes, no-op cost at a single instance. Returns false if another
 * instance holds the lock.
 */
// v1.105.50 — the lock is no longer held by an open transaction.
//
// This used to be pg_try_advisory_xact_lock inside db.transaction, with the ENTIRE poller
// body running inside it. Every poller does unbounded network I/O — APNs, web push, Stripe,
// Twilio — so a single hung outbound call left a pool client stuck `idle in transaction`
// forever (pool max is 10) AND never released the advisory lock, which meant that poller
// never ran again until someone restarted the process. No error, no log, no alert: the
// reminders simply stopped. Exactly the failure mode we have spent this week removing.
//
// Now: a session-level lock on a dedicated client, the work outside any transaction, an
// explicit deadline, and release in `finally` so it comes back even if the body throws or
// times out.
const POLLER_DEADLINE_MS = 120000;

/** Release the advisory lock on the connection that took it, then return that connection. */
async function releasePollerLock(client, lockKey) {
  try {
    await client.query("SELECT pg_advisory_unlock($1)", [lockKey]);
  } catch { /* released on disconnect */ }
  try { client.release(); } catch { /* already returned */ }
}

async function withPollerLock(lockKey, fn) {
  const client = await getPool().connect();
  let held = false;
  let releaseDeferred = false;
  try {
    const res = await client.query("SELECT pg_try_advisory_lock($1) AS got", [lockKey]);
    if (res.rows[0]?.got !== true) return false; // another instance (or a still-running tick)
    held = true;

    // v1.105.66 — the deadline used to release the lock while the work was still running.
    //
    // Promise.race does not cancel the loser. On timeout this function returned, the `finally`
    // released the advisory lock, and the abandoned tick carried on mid-flight. Overlap
    // protection was therefore void in precisely the case it exists for — a slow tick — and the
    // next scheduled run would start against the same rows.
    //
    // For poller 105 (auto-pay) that means a family charged twice: processOverduePayments
    // creates and CONFIRMS a Stripe PaymentIntent before inserting the `payments` row that
    // would stop a second attempt. Stripe idempotency keys now backstop that
    // (routes/payments.js), but the lock has to hold as well — belt and braces, because the
    // failure being guarded against is taking money from someone twice.
    //
    // Now: still bound how long the CALLER waits, still report the overrun — but hold the lock
    // until the work genuinely settles. The connection stays out of the pool for as long as the
    // tick runs. That is the honest cost, and it is much cheaper than the alternative.
    const work = (async () => fn())();
    let settled = false;
    work.then(() => { settled = true; }, () => { settled = true; });

    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`poller ${lockKey} exceeded ${POLLER_DEADLINE_MS}ms`)),
        POLLER_DEADLINE_MS
      );
    });

    try {
      await Promise.race([work, deadline]);
      return true;
    } catch (err) {
      if (settled) throw err; // the work itself failed — that belongs to the caller

      // Overran. This used to be entirely invisible.
      console.error(`[poller ${lockKey}] ${err.message} — still running; lock held until it finishes`);
      try {
        require("../utils/sentry").captureException(err, { where: `withPollerLock:${lockKey}` });
      } catch { /* sentry is optional here */ }

      releaseDeferred = true;
      work.catch(() => {}).finally(() => { releasePollerLock(client, lockKey); });
      return true;
    } finally {
      clearTimeout(timer);
    }
  } finally {
    // When the release is deferred, the detached handler above owns both the lock and the
    // connection. Touching either here is what caused the original bug.
    if (!releaseDeferred) {
      if (held) {
        try { await client.query("SELECT pg_advisory_unlock($1)", [lockKey]); } catch { /* released on disconnect */ }
      }
      client.release();
    }
  }
}

function resetDb() {
  // No-op for PostgreSQL — pool always queries live database
}

// Close the connection pool — used by the integration-test harness so jest
// can tear down the embedded PostgreSQL without stray idle-client errors.
async function closeDb() {
  if (pool) { const p = pool; pool = null; db = null; await p.end(); }
}

module.exports = { getDb, initializeDatabase, resetDb, closeDb, withPollerLock };

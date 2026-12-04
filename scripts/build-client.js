#!/usr/bin/env node
/**
 * Build script: compiles JSX source files into a single browser-ready bundle.
 * Replaces in-browser Babel compilation for better performance and security.
 *
 * Usage: node scripts/build-client.js
 */
const fs = require("fs");
const path = require("path");
const babel = require("@babel/core");
const { minify } = require("terser");

// v1.90.0 (tier-2 #1): bundles are minified with terser + external sourcemaps.
// Set MINIFY=0 to skip minification for local debugging (readable output).
const MINIFY = process.env.MINIFY !== "0";

const PUBLIC = path.join(__dirname, "..", "public");
const OUT_DIR = path.join(PUBLIC, "js-compiled");
const MAP_DIR = path.join(__dirname, "..", "build", "maps"); // outside public/ — never served

// Source files in dependency order.
// v1.85 (infra #5): split into CORE (everyone) and ADMIN (lazy-loaded via
// script-tag injection the first time an admin opens the Admin page).
// AdminPanel alone was ~40% of the old single bundle. Admin components are
// window-globals, so the second script file works without a module system.
const scripts = [
  "js/offlineQueue.js",
  "js/utils.js",
  // calls-native (1.3) — window.NativeCalls; inert unless the native call plugin exists.
  "js/nativeCalls.js",
  // v1.123.0 — window.TimeChange: what a time change changes, in words. Isomorphic — the
  // server requires the same file for the push and the Needs-you title.
  "js/timeChange.js",
  // v1.151.0 — window.BookingRank: who to offer a visit to first. Isomorphic — the server
  // requires it for the already-booked overlap check.
  "js/bookingRank.js",
  // v1.117.0 — journey tracking (window.InPlaceJourney). Own file: it runs at load and listens
  // to the document, and utils.js is sliced into Node-side tests that have no document.
  "js/journey.js",
  // v1.105.171 — reads window.__uiPrefs and useStickySection; every collapsible section
  // depends on it, so it loads before any component.
  "js/uiPrefs.js",
  // v1.105.114 — the onboarding route. Pure data + resolvers, no React, no fetches;
  // both CaregiverOnboarding and CaretakerHub read it, so it loads before either.
  "js/onboardingRoute.js",
  "js/components/ErrorBoundary.js",
  "js/components/TimezoneHelper.js",
  "js/components/InPlaceIcon.js",
  "js/components/VettedBadge.js", // v1.174.2 — the blue Vetted check; profiles, lists, the picker
  "js/components/CareStoryWalkthrough.js",
  "js/components/CaregiverTour.js", // v1.105.194 — the caregiver's first-visit tour; CaretakerHub and app.js use it
  "js/components/SplashPage.js",
  "js/components/GetTheAppFirst.js", // v1.134.0 — Android: install the app, then tap the link again
  "js/components/InviteLandingPage.js",
  "js/components/LoginPage.js",
  "js/components/DateOfBirthInput.js", // v1.127.3 — Month/Day/Year; RegisterPage + CaregiverOnboarding
  "js/components/RegisterPage.js",
  "js/components/ForgotPasswordPage.js",
  "js/components/ResetPasswordPage.js",
  "js/components/SwipeableRow.js",
  "js/components/AttachmentViewer.js",
  "js/components/FamilyVisitLog.js",
  "js/careTaskSync.js",
  "js/components/AttentionCard.js",
  "js/components/VisitPay.js", // v1.174.0 — how visits are paid; CareRecipients + FamilyPayments use it
  "js/components/LovedOneGuide.js", // v1.121.0 — Betty's page sections + the guide bar; CareProfile uses it
  "js/components/QuietSummary.js", // v1.119.1 — the held list inside a "While you were away" Activity row; Dashboard and CaretakerHub use it
  "js/components/CancelFeeSheet.js", // v1.109.9 — mounted once in app.js; push taps and Needs-you open it
  "js/components/CheckinOverdueSheet.js", // v1.128.0 — mounted once in app.js; "hasn't checked in": more time / message / cancel
  "js/components/HoldDeclinedSheet.js", // v1.117.0 — mounted once in app.js; a declined card hold, with "Try the card again"
  "js/components/CareToolsSheet.js", // v1.114.0 — mounted once in app.js; opens on a 403 CARE_TOOLS_LOCKED
  "js/components/CareTodos.js", // v1.109.9 — one-time to-dos; CareTasks, Dashboard and CaretakerHub draw it
  "js/components/CareTasks.js",
  // v1.106.31 — before CareEvents, which renders it. The `typeof` guard would hold
  // either way (render runs after the whole bundle), but ordering it correctly means
  // there is no guard to reason about.
  "js/components/AddressAutocomplete.js",
  "js/components/Mileage.js", // v1.126.1 — visit mileage; CaretakerHub, VisitDetailModal and CareTeamManage draw it
  "js/components/CareEvents.js",
  "js/components/QuickAdd.js", // v1.133.0 — the bottom-bar + and its fan; mounted once in app.js
  "js/components/ComingUpSpine.js", // v1.126.0 — the Coming Up card on the family dashboard; uses CareEvents' careEventIcon
  "js/components/CancelSessionModal.js",
  "js/components/TimeRange.js", // v1.150.0 — start + end pickers (length is derived); request, change visit, series, proposals
  "js/components/ChangeVisitSheet.js", // v1.124.0 — change a booked visit (day, start, length); Dashboard, CaretakerHub and VisitDetailModal open it
  "js/components/TimeChangeSummary.js", // v1.123.0 — the time-change review sheet's top half; Dashboard and CaretakerHub use it
  "js/components/CoverageAsk.js", // v1.171.0 — "Also ask Kay to start at 3:00 PM": the family's back-to-back box; Dashboard and VisitDetailModal use it
  "js/components/Dashboard.js",
  "js/components/LegalReadinessCard.js", // v1.110 — family legal & money readiness; CareProfile and the Documents Center render it
  "js/components/CareProfile.js",
  "js/components/TeamNotes.js",
  "js/components/CollapsibleCard.js", // v1.105.171 — used by CareProfile and CareTeamManage
  "js/components/ReactionBar.js",
  "js/components/ReadReceipts.js", // v1.148.0 — "Got it" on notes and visit reports; CareProfile, TeamNotes, VisitDetailModal
  "js/components/DayBar.js", // v1.135.0 — the 24-hour day bar; Schedule uses it
  "js/components/Schedule.js",
  "js/components/ActivityFeed.js",
  "js/components/CaregiverScheduleModal.js",
  "js/components/Caregivers.js",
  "js/components/CaregiverProfilePage.js", // v1.106.29 — tap a caregiver, see who she is
  "js/components/CareRecipients.js",
  "js/components/ConsentVerification.js",
  "js/components/ConsentResponsePage.js",
  "js/components/Documents.js",
  "js/components/DocumentsCenter.js", // Documents Center Phase 1 — medical + legal records per loved one
  "js/components/VideoCallOverlay.js",
  "js/components/Messages.js",
  "js/components/RequestCareModal.js",
  "js/components/VisitReport.js", // v1.108.0 — before VisitDetailModal and CaretakerHub, which render it
  // v1.154.0 — HandoffSheet / HandoffIncoming / HandoffReport (before both users)
  "js/components/Handoff.js",
  "js/components/VisitDetailModal.js",
  "js/components/TwoFactorSetup.js",
  "js/components/CheckrEmailStart.js", // v1.131.0 — the background check by email; MyAccount and CaretakerHub use it
  "js/components/PayTrail.js", // v1.173.0 — where each visit's money is; MyAccount (caregiver) and AdminPanel (People drawer) draw it
  "js/components/MyAccount.js",
  "js/components/Reimbursements.js",
  "js/components/MoneyView.js",
  // v1.166.2 — window.HubPersonCheck, the Hub's on-tablet person check. Added in v1.160.0 but
  // never listed here, so it never reached a browser: every Hub ran with no person check, and
  // the TV counted (Pete, 11/25-27). tests/buildIncludesEveryClientFile.test.js now fails if a
  // file under public/js is left out.
  "js/hubPersonCheck.js",
  "js/hubSoundCheck.js",
  "js/components/RecipientPhone.js", // v1.129.4 — a care recipient's own sign-in + simple phone screen; CareTeamManage and CaredForView render it
  "js/components/CareTeamManage.js",
  "js/components/CareTeamPage.js",
  "js/components/CaredForView.js",
  "js/components/SelfOnboardingWizard.js",
  "js/components/AvailabilityTab.js",
  "js/components/OfferNegotiationPanel.js",
  "js/components/CaregiverCalendar.js",
  "js/components/HourReports.js",
  "js/components/CaregiverUpdates.js", // v1.146.0 — the pinned update on her Home + its history in My Account
  "js/components/CaretakerHub.js",
  // v1.105.93 — after FamilyVisitLog.js, which defines LogVisitSheet, used below.
  "js/components/HelperHub.js",
  "js/components/AreaMap.js",
  "js/components/FindWork.js",
  "js/components/Analytics.js",
  "js/components/EmailVerificationBanner.js",
  "js/components/DisclaimerModal.js",
  "js/components/DemoOrientation.js",
  "js/components/FeedbackButton.js",
  "js/components/NotificationPrompt.js",
  "js/components/DemoPickerPage.js",
  "js/components/StripePaymentForm.js",
  "js/components/CaregiverOnboarding.js",
  "js/components/CheckrEmbed.js",
  "js/components/FamilyPayments.js",
  "js/components/HelpPage.js",
  "js/components/IPAiBadge.js",
  "js/components/IPAiInsightsCard.js",
  "js/components/IdGateScreen.js", // v1.112.0 — the identity gate's full-page screen; app.js renders it
  "js/components/WhatsNew.js", // v1.112.4 — the What's New splash; app.js mounts WhatsNewHost, HelpPage re-opens it
  "js/app.js",
];

// Admin-only components — dependency order (AdminPanel renders the other two)
const ADMIN_SCRIPTS = [
  "js/components/VouchPicker.js",
  "js/components/AdminFinancials.js",
  "js/components/AdminLegalReadiness.js", // v1.110 — Local Help tab + the share button SafetyFlagsTab renders
  "js/components/AdminOutreach.js", // v1.113.0 — caregiver outreach by text; AdminPanel renders it
  "js/components/SafetyFlagsTab.js",
  "js/components/ContentReportsTab.js",
  "js/components/AdminCaregiverUpdates.js", // v1.146.0 — compose + read counts; AdminPanel renders it
  "js/components/AdminIdentityCheck.js", // v1.128.3 — one Identity card per person; AdminPanel renders it
  "js/components/AdminPanel.js",
];

console.log("  Building client bundles...");

const crypto = require("crypto");

async function buildBundle(fileList, label) {
  const sources = fileList.map((relPath) => {
    const fullPath = path.join(PUBLIC, relPath);
    if (!fs.existsSync(fullPath)) {
      console.error(`  ERROR: Missing source file: ${relPath}`);
      process.exit(1);
    }
    return fs.readFileSync(fullPath, "utf-8");
  });

  const combined = sources.join("\n;\n");

  // Babel transform — same presets as babel-standalone used in-browser
  const result = babel.transformSync(combined, {
    presets: [
      ["@babel/preset-react"],
      [
        "@babel/preset-env",
        {
          targets: "> 1%, not dead",
          modules: false, // keep ES modules for browser
        },
      ],
    ],
    plugins: ["@babel/plugin-transform-optional-chaining"],
    compact: false,
    sourceMaps: MINIFY, // feed babel's map into terser so the final map points at the JSX source
    sourceFileName: `${label}.src.jsx`,
    filename: `${label}.jsx`, // helps Babel with source context
  });

  if (!MINIFY) {
    return { code: result.code, map: null };
  }

  // Terser: mangle/compress with DEFAULT toplevel:false — the core and admin
  // bundles are separate classic scripts that share top-level lexical bindings
  // (const/function declarations in the core bundle are referenced by the admin
  // bundle), so top-level names must never be renamed or dropped.
  const min = await minify(result.code, {
    compress: { passes: 2 },
    mangle: true, // toplevel stays false (default) — see note above
    format: { comments: false },
    // v1.106.6 — no `url:` on purpose. The map is still produced (it is what makes a Sentry
    // stack readable), but the shipped bundle must not advertise where to find it, and the
    // map itself no longer lands in public/. bundle.js.map is 4.2 MB of full `sourcesContent`
    // — the entire client source with every comment, including the ones that name real users
    // while explaining a bug they hit. That was being served to anyone who asked.
    sourceMap: {
      content: result.map,
      filename: `${label}.js`,
    },
  });
  if (!min.code) {
    console.error(`  ERROR: terser produced no output for ${label}`);
    process.exit(1);
  }
  return { code: min.code, map: min.map };
}

async function main() {
if (!fs.existsSync(OUT_DIR)) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
}

const core = await buildBundle(scripts, "bundle");
const admin = await buildBundle(ADMIN_SCRIPTS, "bundle-admin");
const coreCode = core.code;
const adminCode = admin.code;

fs.writeFileSync(path.join(OUT_DIR, "bundle.js"), coreCode, "utf-8");
fs.writeFileSync(path.join(OUT_DIR, "bundle-admin.js"), adminCode, "utf-8");
// Maps go to build/maps/, which is gitignored and outside the static root. Keep any map an
// older build left in public/js-compiled from lingering there.
if (!fs.existsSync(MAP_DIR)) fs.mkdirSync(MAP_DIR, { recursive: true });
if (core.map) fs.writeFileSync(path.join(MAP_DIR, "bundle.js.map"), core.map, "utf-8");
if (admin.map) fs.writeFileSync(path.join(MAP_DIR, "bundle-admin.js.map"), admin.map, "utf-8");
for (const stale of ["bundle.js.map", "bundle-admin.js.map"]) {
  const p = path.join(OUT_DIR, stale);
  if (fs.existsSync(p)) { fs.unlinkSync(p); console.log(`  removed stale ${stale} from public/`); }
}
console.log(`  bundle.js:       ${(Buffer.byteLength(coreCode, "utf-8") / 1024).toFixed(1)} KB${MINIFY ? " (minified)" : ""}`);
console.log(`  bundle-admin.js: ${(Buffer.byteLength(adminCode, "utf-8") / 1024).toFixed(1)} KB${MINIFY ? " (minified)" : ""}`);

// ─── Auto-bump cache-buster in sw.js and index.html ───
// Uses content hash + timestamp so SW always updates on every deploy.
// Hash covers BOTH bundles so an admin-only change still busts caches.
// v1.106.6 — content hash ONLY. This used to append Date.now(), which meant every container
// restart — a crash-loop restart included — invented a new cache key for byte-identical files.
// Each restart cost every device three fresh downloads and a spurious "App updated" reload,
// for a build that had not changed. The hash covers BOTH bundles, so an admin-only change
// still busts the cache; if the hash is the same, nothing changed and nothing should refetch.
const bundleHash = crypto.createHash("md5").update(coreCode).update(adminCode).digest("hex").slice(0, 8);
const buildVersion = `build-${bundleHash}`;

// Update sw.js CACHE_NAME and SW_VERSION
const swPath = path.join(PUBLIC, "sw.js");
if (fs.existsSync(swPath)) {
  let sw = fs.readFileSync(swPath, "utf-8");
  sw = sw.replace(/const CACHE_NAME = '[^']+';/, `const CACHE_NAME = 'inplace-${buildVersion}';`);
  sw = sw.replace(/const SW_VERSION = '[^']+';/, `const SW_VERSION = '${buildVersion}';`);
  fs.writeFileSync(swPath, sw, "utf-8");
  console.log(`  SW cache version: ${buildVersion}`);
}

// Update index.html bundle cache busters + sync APP_VERSION from server.js
const indexPath = path.join(PUBLIC, "index.html");
if (fs.existsSync(indexPath)) {
  let html = fs.readFileSync(indexPath, "utf-8");
  html = html.replace(/bundle\.js\?v=[^"']+/, `bundle.js?v=${buildVersion}`);
  html = html.replace(/bundle-admin\.js\?v=[^"']+/, `bundle-admin.js?v=${buildVersion}`);
  html = html.replace(/styles\.css\?v=[^"]+/, `styles.css?v=${buildVersion}`);

  // Auto-sync APP_VERSION from server.js so it never goes stale
  const serverPath = path.join(__dirname, "..", "src", "server.js");
  if (fs.existsSync(serverPath)) {
    const serverSrc = fs.readFileSync(serverPath, "utf-8");
    const vMatch = serverSrc.match(/const APP_VERSION\s*=\s*"([^"]+)"/);
    if (vMatch) {
      // v1.106.39 — this pattern only matched SINGLE quotes while index.html carries double,
      // so the sync had quietly stopped working and said "synced" anyway: the log sat inside
      // `if (vMatch)`, which only asks whether server.js has a version, not whether anything
      // was replaced. window.APP_VERSION is what a phone reports into user_client_info, and
      // it is how Pete checks whether a fix has actually reached Tina's handset — a stale
      // one there is a wrong answer to the question he asks it.
      //
      // The check is whether the PATTERN matched, not whether the text changed: rebuilding
      // without a version bump is a no-op and must not read as a failure. (It did, for one
      // build — the same mistake in miniature as the one above.)
      const pattern = /window\.APP_VERSION\s*=\s*['"][^'"]*['"]/;
      if (!pattern.test(html)) {
        console.error(`  ✗ APP_VERSION sync FAILED — no window.APP_VERSION assignment in index.html`);
        process.exitCode = 1;
      } else {
        html = html.replace(pattern, `window.APP_VERSION = "${vMatch[1]}"`);
        console.log(`  APP_VERSION synced: ${vMatch[1]}`);
      }
    }
  }

  fs.writeFileSync(indexPath, html, "utf-8");
  console.log(`  HTML cache busters updated`);
}

console.log("  Build complete.");
}

main().catch((err) => {
  console.error("  Build failed:", err);
  process.exit(1);
});

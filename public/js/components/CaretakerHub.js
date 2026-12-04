// ─── Check-out draft persistence (prevents feedback loss on refresh/interruption) ───
// Keyed by sessionId — each session is globally unique and assigned to one caregiver.
// Cleared only on successful submit or offline-queue hand-off (see onClick below).
const CHECKOUT_DRAFT_KEY_PREFIX = 'ip_checkout_draft:';
const loadCheckOutDraft = (sessionId) => {
  try {
    if (!sessionId) return null;
    const raw = localStorage.getItem(CHECKOUT_DRAFT_KEY_PREFIX + sessionId);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
};
const saveCheckOutDraft = (sessionId, draft) => {
  try {
    if (!sessionId) return;
    localStorage.setItem(CHECKOUT_DRAFT_KEY_PREFIX + sessionId, JSON.stringify({ ...draft, savedAt: Date.now() }));
  } catch {}
};
const clearCheckOutDraft = (sessionId) => {
  try {
    if (!sessionId) return;
    localStorage.removeItem(CHECKOUT_DRAFT_KEY_PREFIX + sessionId);
  } catch {}
};

// ─── v1.106.24 — one card for a recurring offer, with the dates on it ───
//
// Pete: "Appointments grouped on recurring basis should not require individual acceptance."
// He chose per-date selection over all-or-nothing, and he is right: a standing Tuesday is an
// arrangement, but two of the twelve may clash with something, and making her refuse the
// whole series over one conflict costs the family the other eleven.
//
// Everything is ticked to start. The common case is "yes, all of them", and that has to be
// one tap. Unticking is the exception and the dates only unfold when she asks for them.
//
// What she unticks is RELEASED to the open pool by the server in the same transaction, not
// left sitting under her name until the exclusive window lapses. She has effectively declined
// those days and the family's clock to find someone else should start immediately.
const ExclusiveSeriesCard = window.ExclusiveSeriesCard = ({
  entry, exclusiveNow, profile, claiming, onAccept, onPropose, onDecline,
}) => {
  const jobs = entry.jobs;
  const [openDates, setOpenDates] = React.useState(false);
  const [picked, setPicked] = React.useState(() => new Set(jobs.map((j) => j.id)));

  // Jobs can vanish under her (someone else takes one, the family cancels it). Keep the
  // selection to ids that still exist rather than sending the server a stale list it will
  // 409 — she should not be punished for a card she has had open for ten minutes.
  React.useEffect(() => {
    const live = new Set(jobs.map((j) => j.id));
    setPicked((prev) => {
      const next = new Set([...prev].filter((id) => live.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [jobs.map((j) => j.id).join(',')]);

  const toggle = (id) => setPicked((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const first = jobs[0];
  const tz = first.timezone || TimezoneHelper.DEFAULT_TZ;
  const pickedJobs = jobs.filter((j) => picked.has(j.id));
  const total = pickedJobs.reduce((sum, j) => sum + (jobPay(j).total || 0), 0);
  const anyBonus = pickedJobs.some((j) => jobPay(j).hasBonus);

  const timeLabel = TimezoneHelper.formatTime(first.time || first.scheduled_time) || '';
  const cadence = (() => {
    const rule = first.recurrenceRule;
    // v1.106.33 — derived from the DATES, not from a stored label. A day-set ("days") can
    // be Mon/Wed/Fri or all five, and the first visit's weekday says nothing about the rest;
    // "Every Thursday" on a Monday-to-Friday month would be confidently wrong. Reading the
    // rows means the card cannot disagree with what she is actually being offered.
    const names = [];
    for (const j of jobs) {
      const n = TimezoneHelper.getWeekdayName((j.date || '').split('T')[0], j.timezone || tz);
      if (n && names.indexOf(n) === -1) names.push(n);
    }
    const ORDER = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    names.sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));

    if (rule === 'biweekly') return names[0] ? `Every other ${names[0]}` : 'Every other week';
    if (names.length === 0) return 'Repeating';
    if (names.length === 1) return `Every ${names[0]}`;
    const weekdays = ORDER.slice(0, 5);
    if (names.length === 5 && weekdays.every((d) => names.indexOf(d) !== -1)) return 'Weekdays';
    if (names.length === 7) return 'Every day';
    return names.map((n) => n.slice(0, 3)).join(', ');
  })();
  const span = (() => {
    const a = TimezoneHelper.getDateLabel((jobs[0].date || '').split('T')[0], tz);
    const b = TimezoneHelper.getDateLabel((jobs[jobs.length - 1].date || '').split('T')[0], tz);
    return a && b ? `${a} \u2013 ${b}` : '';
  })();

  const remaining = exclusiveMinutesLeft(first, exclusiveNow);
  const urgent = remaining !== null && remaining <= 10;

  const canAccept = profile.caregiverCleared && !profile.accountPaused && picked.size > 0;
  const acceptLabel = claiming
    ? 'Accepting\u2026'
    : profile.accountPaused ? '\u274C Account Paused'
    : picked.size === 0 ? 'Pick at least one date'
    : picked.size === jobs.length ? `Accept all ${jobs.length} visits`
    : `Accept ${picked.size} of ${jobs.length}`;

  return (
    <div className="card" style={{
      marginBottom: 10, padding: '16px 18px',
      border: '2px solid #7c3aed', borderRadius: 12,
      background: 'var(--bg-exclusive-card)',
      boxShadow: '0 2px 8px rgba(124,58,237,0.15)',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6, flexWrap: 'wrap' }}>
        <span className={urgent ? 'exclusive-urgent' : ''} style={{
          background: urgent ? 'var(--accent-color)' : 'var(--color-purple-light)', color: 'var(--text-on-primary)',
          padding: '3px 10px', borderRadius: 12, fontSize: 12, fontWeight: 700,
        }}>
          {remaining !== null ? (urgent ? `\u23F1 ${remaining} min left!` : `\u2728 JUST FOR YOU \u00B7 ${remaining} min left`) : '\u2728 JUST FOR YOU'}
        </span>
        <span style={{ background: 'var(--role-color)', color: 'var(--text-on-primary)', padding: '2px 8px', borderRadius: 12, fontSize: 11, fontWeight: 700 }}>
          {'\uD83D\uDD01'} {jobs.length} VISITS
        </span>
        {anyBonus && (
          <span style={{ background: 'var(--accent-color)', color: 'var(--text-on-primary)', padding: '2px 8px', borderRadius: 12, fontSize: 11, fontWeight: 700 }}>BONUS PAY</span>
        )}
      </div>

      <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>{formatServiceType(first.serviceType)}</div>
      <div style={{ fontSize: 14, color: 'var(--text-secondary)', marginTop: 3 }}>
        {cadence}{timeLabel ? ` at ${timeLabel}` : ''}{first.durationHours ? ` \u2022 ${first.durationHours}hr each` : ''}
      </div>
      {span && <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 2 }}>{span}</div>}
      {first.recipientCity && <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 2 }}>{'\uD83D\uDCCD'} {first.recipientCity}</div>}
      {first.familyName && <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 1 }}>Requested by {first.familyName}</div>}

      {total > 0 && (
        <div style={{ marginTop: 8 }}>
          <span style={{ fontWeight: 800, color: 'var(--role-color)', fontSize: 24 }}>{formatMoney(total)}</span>
          <span style={{ fontSize: 12, color: 'var(--text-secondary)', fontWeight: 600 }}>
            {' '}total for {picked.size} visit{picked.size === 1 ? '' : 's'}
          </span>
        </div>
      )}

      <button onClick={() => setOpenDates(!openDates)} style={{
        display: 'block', marginTop: 10, background: 'none', border: 'none', padding: 0, font: 'inherit',
        fontSize: 12, fontWeight: 700, color: 'var(--color-purple-light)', cursor: 'pointer',
      }}>
        {openDates ? 'Hide dates' : `Choose dates (${picked.size} of ${jobs.length} selected)`}
      </button>

      {openDates && (
        <div style={{ marginTop: 8, borderTop: '1px solid var(--border-light)', paddingTop: 8 }}>
          {jobs.map((j) => {
            const d = (j.date || '').split('T')[0];
            const on = picked.has(j.id);
            return (
              <label key={j.id} style={{
                display: 'flex', alignItems: 'center', gap: 10, padding: '7px 2px', cursor: 'pointer',
                fontSize: 13, color: on ? 'var(--text-primary)' : 'var(--text-muted)',
              }}>
                <input type="checkbox" checked={on} onChange={() => toggle(j.id)}
                  style={{ width: 18, height: 18, accentColor: '#7c3aed', cursor: 'pointer', flexShrink: 0 }} />
                <span style={{ flex: 1, textDecoration: on ? 'none' : 'line-through' }}>
                  {TimezoneHelper.getDateLabel(d, j.timezone || tz)}
                </span>
                <span style={{ fontSize: 12, fontWeight: 700, color: on ? 'var(--role-color)' : 'var(--text-muted)' }}>
                  {formatMoney(jobPay(j).total || 0)}
                </span>
              </label>
            );
          })}
          <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 6, lineHeight: 1.4 }}>
            Anything you untick goes back to the open pool so the family can find someone else for that day.
          </div>
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        {first.isOwnRequest ? (
          <div style={{ padding: '10px 14px', background: 'var(--bg-primary)', border: '1px solid var(--border-light)', borderRadius: 10, fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
            <strong style={{ display: 'block', color: 'var(--text-primary)', marginBottom: 2 }}>You posted this</strong>
            It{'\u2019'}s live and others can accept it {'\u2014'} you just can{'\u2019'}t accept your own request.
          </div>
        ) : profile.caregiverCleared ? (
          <button onClick={(e) => {
            if (!canAccept || claiming) return;
            const declined = jobs.map((j) => j.id).filter((id) => !picked.has(id));
            onAccept([...picked], declined, e, total);
          }}
            disabled={!canAccept || claiming}
            title={profile.accountPaused ? 'Your account is paused. Contact support for assistance.' : ''}
            style={{
              padding: '12px 24px', background: (!canAccept || claiming) ? 'var(--border-light)' : 'var(--color-purple-light)',
              color: 'var(--text-on-primary)', border: 'none', borderRadius: 12, fontSize: 15, fontWeight: 700,
              cursor: (!canAccept || claiming) ? 'not-allowed' : 'pointer',
              boxShadow: (!canAccept || claiming) ? 'none' : '0 2px 8px rgba(124,58,237,0.3)',
            }}>{acceptLabel}</button>
        ) : (
          <div style={{ padding: '8px 14px', background: 'var(--bg-primary)', borderRadius: 10, fontSize: 11, color: 'var(--text-tertiary)', textAlign: 'center', maxWidth: 140 }}>Complete setup to accept</div>
        )}

        {/* A time change is per-visit by nature — proposing a new time for twelve visits at
            once is a different request than the family made. So it opens on the first one. */}
        {!first.isOwnRequest && (
          <button onClick={(e) => { e.stopPropagation(); onPropose(first); }} style={{
            padding: '7px 14px', background: 'var(--bg-surface)', color: 'var(--color-purple-light)',
            border: '2px solid #7c3aed', borderRadius: 10, fontSize: 12, fontWeight: 600, cursor: 'pointer',
          }}>Propose Different Time</button>
        )}
        {!first.isOwnRequest && first.isDirectedAtMe && (
          <button onClick={(e) => { e.stopPropagation(); onDecline(first); }} style={{
            padding: '7px 14px', background: 'none', color: 'var(--text-tertiary)', border: 'none',
            fontSize: 12, fontWeight: 600, cursor: 'pointer', textDecoration: 'underline',
          }}>Can't make it</button>
        )}
      </div>
    </div>
  );
};

const CaretakerHub = window.CaretakerHub = ({ onNeedsOnboarding, initialTab }) => {
  const { showToast } = useToast();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [noProfile, setNoProfile] = useState(false);
  const [activeTab, setActiveTab] = useState(initialTab || 'schedule');
  const [visitLogSession, setVisitLogSession] = useState(null);
  const [logSummary, setLogSummary] = useState('');
  const [logMood, setLogMood] = useState('good');
  const [logNotes, setLogNotes] = useState('');
  const [logPhotos, setLogPhotos] = useState([]);
  const [photoPreviewUrls, setPhotoPreviewUrls] = useState([]);
  const [submittingLog, setSubmittingLog] = useState(false);
  const photoInputRef = useRef(null);
  // Check-in/check-out state
  const [checkInSession, setCheckInSession] = useState(null);
  // v1.106.48 — the same eight faces, asked fifteen minutes in instead of at the door. Keyed
  // by session id because two visits can overlap on a busy day.
  const [conditionMood, setConditionMood] = useState([]);
  const [conditionFor, setConditionFor] = useState(null);
  const [savingCondition, setSavingCondition] = useState(false);
  // v1.153.3 — asleep at check-in: "does she know you're here?" once she wakes. "Still asleep"
  // hides the card for 30 minutes on this phone; the server keeps the question open.
  // v1.154.0 — the hand-off note. { s, then } — `then` is the check-out to continue with.
  const [handoffFor, setHandoffFor] = useState(null);
  // Check Out asks for the hand-off first when someone else is coming right after and none is
  // written yet. Any failure to ask goes straight on to check-out: the note never blocks pay.
  const beginCheckOut = async (s, go) => {
    if (!s || s.handoffWritten) { go(); return; }
    try {
      const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = setTimeout(() => ctl && ctl.abort(), 4000);
      const r = await apiFetch(`/api/handoffs/session/${s.id}`, ctl ? { signal: ctl.signal } : undefined);
      clearTimeout(timer);
      if (r?.ok) {
        const d = await r.json();
        // v1.175.0 — `next` now reaches a day ahead, so Check Out asks whenever anyone is booked
        // after her that day or the next morning (it was only within the hour). Skip is one tap.
        if (d.next && !d.outgoing) { setHandoffFor({ s, then: go }); return; }
      }
    } catch (e) { /* go on to check-out */ }
    go();
  };
  const [awarenessSnooze, setAwarenessSnooze] = useState({});
  const [savingAwareness, setSavingAwareness] = useState(false);
  const answerAwareness = async (sessionId, answer) => {
    if (savingAwareness) return;
    if (answer === 'asleep') {
      setAwarenessSnooze((prev) => ({ ...prev, [sessionId]: Date.now() + 30 * 60000 }));
      return;
    }
    setSavingAwareness(true);
    try {
      const r = await apiFetch('/api/sessions/' + sessionId + '/awareness-followup', {
        method: 'POST', body: JSON.stringify({ confirmation: answer }),
      });
      if (r?.ok) {
        showToast(answer === 'yes' ? 'Thanks — noted' : 'Thanks — the family has been told', 'success');
        try { const dr = await apiFetch('/api/dashboard'); if (dr?.ok) setData(await dr.json()); } catch {}
      } else {
        const d = await r?.json?.().catch(() => null);
        showToast(d?.error || 'Could not save that', 'error');
      }
    } catch { showToast('Could not reach the server — check your connection', 'error'); }
    setSavingAwareness(false);
  };

  const CONDITION_FACES = [
    { key: 'happy', emoji: '\uD83D\uDE0A', label: 'Happy' },
    { key: 'surprised', emoji: '\uD83D\uDE2E', label: 'Surprised' },
    { key: 'sleepy', emoji: '\uD83D\uDE34', label: 'Sleepy' },
    { key: 'busy', emoji: '\uD83E\uDD17', label: 'Busy' },
    { key: 'neutral', emoji: '\uD83D\uDE10', label: 'Neutral' },
    { key: 'sad', emoji: '\uD83D\uDE22', label: 'Sad' },
    { key: 'upset', emoji: '\uD83D\uDE20', label: 'Upset' },
    { key: 'warm', emoji: '\uD83E\uDD70', label: 'Warm' },
  ];

  const saveCondition = async (sessionId) => {
    if (savingCondition || conditionMood.length === 0) return;
    setSavingCondition(true);
    try {
      const res = await apiFetch(`/api/sessions/${sessionId}/arrival-condition`, {
        method: 'POST', body: JSON.stringify({ mood: conditionMood }),
      });
      const d = await res?.json().catch(() => ({}));
      if (res?.ok) {
        showToast('Thanks — noted', 'success');
        setConditionFor(null);
        setConditionMood([]);
        try { const dr = await apiFetch('/api/dashboard'); if (dr?.ok) setData(await dr.json()); } catch {}
      } else {
        showToast(d?.error || 'Could not save that', 'error');
      }
    } catch { showToast('Could not reach the server — check your connection', 'error'); }
    setSavingCondition(false);
  };
  const [checkInNotes, setCheckInNotes] = useState(null);
  const [checkOutSession, setCheckOutSession] = useState(null);
  // v1.106.41 — which session's Step out / I'm back is mid-request. A ref would not re-render
  // the button, and two taps on a slow connection is how a break gets started twice.
  const [breakBusy, setBreakBusy] = useState(null);
  const [checkOutMood, setCheckOutMood] = useState([]);
  // v1.108.0 — the visit report: the form the server built for this visit, and her answers.
  const [reportForm, setReportForm] = useState(null);
  const [reportAnswers, setReportAnswers] = useState({});
  const [reportState, setReportState] = useState('idle'); // idle | loading | ready | unavailable
  const [reportShowMissing, setReportShowMissing] = useState(false);
  const [checkOutTags, setCheckOutTags] = useState([]);
  const [checkOutCareFeedback, setCheckOutCareFeedback] = useState('');
  const [checkOutServiceFeedback, setCheckOutServiceFeedback] = useState('');
  const [checkOutSummary, setCheckOutSummary] = useState('');
  const [checkOutPhotos, setCheckOutPhotos] = useState([]);
  const [checkOutPhotoUrls, setCheckOutPhotoUrls] = useState([]);
  // v1.155.0 — "Show on <name>'s screen" (the InPlace Hub): offered only while that person's Hub
  // is on, and off unless the caregiver ticks it.
  const [checkOutHubOption, setCheckOutHubOption] = useState(null);
  const [checkOutShowOnHub, setCheckOutShowOnHub] = useState(false);
  const checkOutPhotoRef = useRef(null);
  const [checkSubmitting, setCheckSubmitting] = useState(false);
  const [earlyDepartureReason, setEarlyDepartureReason] = useState('');
  const [earlyDepartureAcked, setEarlyDepartureAcked] = useState(false);
  // Draft-persistence bookkeeping — shows a "Draft restored" badge when we rehydrate,
  // and gates the auto-save effect so it doesn't overwrite a stored draft with empty
  // state before rehydrate runs on the fresh session.
  const [draftRestored, setDraftRestored] = useState(false);
  const rehydratedSessionIdRef = useRef(null);
  const [checkInLocation, setCheckInLocation] = useState(null);
  const [locationError, setLocationError] = useState(null);
  const [checkOutLocation, setCheckOutLocation] = useState(null);
  const [onMyWaySent, setOnMyWaySent] = useState({}); // { [sessionId]: true }
  const [onMyWaySending, setOnMyWaySending] = useState(null);
  // Live countdown tick state — interval set up later after sessions are derived
  const [countdownTick, setCountdownTick] = useState(0);

  // Care briefing state (pre-check-in review)
  const [briefingData, setBriefingData] = useState(null);
  const [briefingLoading, setBriefingLoading] = useState(false);
  const [briefingAcked, setBriefingAcked] = useState(false);
  // v1.109.6 — the family's instructions get their own acknowledgement, apart from the briefing
  const [instructionsAcked, setInstructionsAcked] = useState(false);
  const [ackingInstructionsId, setAckingInstructionsId] = useState(null);
  const [checkInStep, setCheckInStep] = useState('briefing'); // 'briefing' | 'first-visit' | 'checkin'
  // First-visit confirmation state
  const [firstVisitNeeded, setFirstVisitNeeded] = useState(false);
  const [firstVisitName, setFirstVisitName] = useState('');
  const [firstVisitChoice, setFirstVisitChoice] = useState(''); // 'yes' | 'no' | 'unable'
  const [firstVisitNotes, setFirstVisitNotes] = useState('');
  const [firstVisitSubmitting, setFirstVisitSubmitting] = useState(false);
  // Check-in UX improvement state
  const [exitWarningOpen, setExitWarningOpen] = useState(false);
  const [continueHintVisible, setContinueHintVisible] = useState(false);
  const [continueShaking, setContinueShaking] = useState(false);
  const [incompleteCheckIn, setIncompleteCheckIn] = useState(null); // { sessionId, session, startedAt }
  const incompleteTimerRef = useRef(null);
  // Expandable care profile state (Up Next cards)
  const [expandedProfileId, setExpandedProfileId] = useState(null);
  const [profileBriefings, setProfileBriefings] = useState({}); // sessionId -> briefing data
  const [profileLoading, setProfileLoading] = useState(null);
  const avatarInputRef = useRef(null);
  const tabContentRef = useRef(null);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  // Time change proposal state
  const [timeChangeModal, setTimeChangeModal] = useState(null); // { sessionId, session }
  const [timeChangeProposal, setTimeChangeProposal] = useState(null); // fetched pending proposal for acknowledge
  const [tcRespondLoading, setTcRespondLoading] = useState(false);
  const [highlightTab, setHighlightTab] = useState(false);
  const [jobSort, setJobSort] = useState('best_match');
  // v1.105.106 — a TIMESTAMP, not a tick counter.
  //
  // `exclusiveTick` was incremented every 30s purely to force a re-render, and never read.
  // Every place that needed "is this offer still exclusive?" then called `new Date()` DURING
  // RENDER — twice, in two filters that must agree, plus once more per card for the countdown.
  //
  // That makes list membership depend on the wall clock at the instant React happens to
  // render. Tap "Read more" on a job whose window has just lapsed and the split is recomputed:
  // the "Just for You" section returns null, the card reappears further down in Find Work, and
  // from the outside "the Accept Job button disappears and reappears" — Julia, dc5e86b5 —
  // while the description she was trying to read is unchanged, because that was never what
  // moved.
  //
  // One `now`, changed only by the ticker. The boundary can now only move on a tick, never on
  // an unrelated re-render, and the two filters cannot disagree with each other or with the
  // "N min left" printed on the card.
  const [exclusiveNow, setExclusiveNow] = useState(() => Date.now());
  const calendarRef = useRef(null);
  const [claimingJobId, setClaimingJobId] = useState(null);
  const [cancellingJobId, setCancellingJobId] = useState(null);
  // Propose different time (for conflict jobs on dashboard)
  const [proposingFor, setProposingFor] = useState(null);
  const [proposalDate, setProposalDate] = useState('');
  const [proposalTime, setProposalTime] = useState('');
  // v1.150.0 — she can move the END too; start and end are what she sets, length follows.
  const [proposalEnd, setProposalEnd] = useState('');
  const [proposalMsg, setProposalMsg] = useState('');
  const [proposalLoading, setProposalLoading] = useState(false);
  // Inline profile editing state (for onboarding)
  const [profileForm, setProfileForm] = useState({ bio: '', hourlyRate: '', rateDaytime: '', rateNighttime: '', rateOvernight: '', foodAllergies: '', medicalConditions: '' });
  const [profileSaving, setProfileSaving] = useState(false);
  // Work location editing state
  const [editingLocation, setEditingLocation] = useState(false);
  const [locCity, setLocCity] = useState('');
  const [locState, setLocState] = useState('');
  const [locZip, setLocZip] = useState('');
  const [locSaving, setLocSaving] = useState(false);
  // Earnings state
  const [completedSessions, setCompletedSessions] = useState([]);
  const [earningsLoading, setEarningsLoading] = useState(false);
  // Manual payments received
  const [manualPaymentsReceived, setManualPaymentsReceived] = useState([]);
  const [completedPaymentCount, setCompletedPaymentCount] = useState(null);
  // In-app notifications (v1.56.0)
  const [notifications, setNotifications] = useState([]);
  const [unreadNotifCount, setUnreadNotifCount] = useState(0);
  // Tips state
  const [tipsData, setTipsData] = useState(null);
  const [showTipsSection, setShowTipsSection] = useState(false);

  // Tiered rates state
  const [ratesDaytime, setRatesDaytime] = useState('');
  const [ratesNighttime, setRatesNighttime] = useState('');
  const [ratesOvernight, setRatesOvernight] = useState('');
  const [ratesSaving, setRatesSaving] = useState(false);
  const [ratesMsg, setRatesMsg] = useState('');

  // Stripe Connect state
  const [stripeStatus, setStripeStatus] = useState(null);
  // v1.134.0 — the Get Ready card's optional sections can be put away, and stay away (on the
  // account, so the app and the website agree). Pete, 11/18, on Tina's home screen: "Those
  // should not stay there. You should be able to cancel them." Shown = true until she closes it.
  const [listedShown, setListedShown] = useStickySection('caregiverHome.getListed', true);
  const [securityShown, setSecurityShown] = useStickySection('caregiverHome.keepSafe', true);
  const [stripeLoading, setStripeLoading] = useState(false);
  const [stripeError, setStripeError] = useState(null);

  // Stripe Identity Verification state
  // v1.105.75 — `loaded` matters: before it is true we have not ASKED yet, and "we haven't
  // asked" must not render as "you haven't submitted". That conflation is the same shape as the
  // selfie's 0% in v1.105.73 — an absent value rendered as a verdict.
  const [idVerification, setIdVerification] = useState({ verified: false, status: 'unknown', loaded: false });
  // v1.105.84 — the third answer to a care request. Accept and "propose a different time" were
  // the only two, so a request she could not take had no exit and the family got no signal.
  //
  // v1.105.87 — these three lived below `if (loading) return <LoadingSpinner/>`. On the loading
  // render they never ran; on the next render they did, so React saw more hooks than the
  // previous render and threw. That is the white screen Julia hit. Hooks must be unconditional
  // and above every early return — mine were neither.
  // v1.105.88 — Julia's first feedback: "When a job comes up, I should be able to click on
  // the description and expand it. I can't as is." It was truncated at 150 characters with no
  // way to see the rest — which is the part that tells her whether she wants the job.
  const [expandedSummaryJobId, setExpandedSummaryJobId] = useState(null);
  // v1.106.34 — the offers block shows two and collapses the rest; this opens it.
  const [offersExpanded, setOffersExpanded] = useState(false);

  // Publish how many visits are on offer so the bottom bar can badge Find Work. An event
  // rather than a prop: app.js owns the nav and the hub owns the data, and threading a
  // count up through the page switch would put hub state in the router.
  const offerVisitCount = (data?.openJobs || []).filter(
    (j) => j.offeredToCaregiverId && !isExclusiveExpired(j, Date.now())
  ).length;
  useEffect(() => {
    try { window.dispatchEvent(new CustomEvent('inplace:offerCount', { detail: offerVisitCount })); } catch { /* no CustomEvent, no badge */ }
  }, [offerVisitCount]);

  // v1.105.100 — "Not for me" on an OPEN job. It is not a decline: nobody offered it to her,
  // so there is no family waiting on an answer and nothing to send. It just stops cluttering
  // her list. Kept on the device deliberately — a local preference about a public listing does
  // not belong in anyone's care record, and a family should not be told that a caregiver they
  // never approached passed on their job.
  const [hiddenJobIds, setHiddenJobIds] = useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem('inplace.hiddenOpenJobs') || '[]')); }
    catch { return new Set(); }   // storage throws in private mode / locked-down webviews (v1.105.35)
  });
  const hideOpenJob = (jobId) => {
    setHiddenJobIds((prev) => {
      const next = new Set(prev); next.add(jobId);
      try { localStorage.setItem('inplace.hiddenOpenJobs', JSON.stringify([...next])); } catch {}
      return next;
    });
    showToast('Hidden from your list', 'info');
  };

  const [decliningJob, setDecliningJob] = useState(null);
  const [declineReason, setDeclineReason] = useState('');
  const [decliningBusy, setDecliningBusy] = useState(false);
  // v1.105.82 — a care-team invite waiting on this caregiver. The banner for these has existed
  // since care teams shipped, on Dashboard — the FAMILY home screen. A caregiver lands on this
  // component and never sees Dashboard, so Julia clicked her invite email, opened the app, and
  // there was nothing there. Pete: "it's gone. can't find it."
  const [pendingInvites, setPendingInvites] = useState([]);
  const [acceptingInviteId, setAcceptingInviteId] = useState(null);
  const [idVerLoading, setIdVerLoading] = useState(false);
  const [idVerError, setIdVerError] = useState(null);

  // Platform config (which services are configured)

  // Payout speed managed by Stripe directly — no surcharge from InPlace
  const [bgCheckPaid, setBgCheckPaid] = useState(false);

  // Referral & milestone state
  const [referralData, setReferralData] = useState(null);
  const [showReferralQr, setShowReferralQr] = useState(false); // v1.105.26
  const [referralList, setReferralList] = useState([]);
  const [refName, setRefName] = useState('');
  const [refEmail, setRefEmail] = useState('');
  const [refPhone, setRefPhone] = useState('');
  const [refSending, setRefSending] = useState(false);
  const [refMsg, setRefMsg] = useState('');
  const [showReferralSection, setShowReferralSection] = useState(false);
  const [milestones, setMilestones] = useState([]);
  const [unackedMilestones, setUnackedMilestones] = useState([]);

  // Documents state
  const [documents, setDocuments] = useState([]);
  const [docsLoading, setDocsLoading] = useState(false);
  const [docUploading, setDocUploading] = useState(null); // which doc type is uploading
  const docInputRef = useRef(null);
  const [pendingDocType, setPendingDocType] = useState(null);

  const [visitDetailSessionId, setVisitDetailSessionId] = useState(null);

  // ─── Deep-link focus: open the exact visit (v1.105.105) ───
  //
  // `window.__pendingFocus` has been SET in four places in app.js since v1.97 — a `?focus=`
  // URL param, a push tap, and two `session:<id>` paths — and until now it was READ in exactly
  // one: Reimbursements.js. Every `session:` focus was written and discarded. So tapping a
  // schedule-change push, or "1 schedule change waiting on your answer" in the Needs-you card,
  // landed you on the dashboard with nothing open. Pete: "it doesn't do anything. It is a dead
  // end." (917f3787.)
  //
  // Cleared as soon as it is claimed, so a later remount does not reopen a modal the person
  // has closed. Left in place when the id is not ours to handle, so another consumer can.
  useEffect(() => {
    const claim = () => {
      const f = window.__pendingFocus;
      if (!f || typeof f !== 'string' || !f.startsWith('session:')) return;
      const id = f.slice('session:'.length);
      if (!id) return;
      window.__pendingFocus = null;
      setVisitDetailSessionId(id);
    };
    claim();
    // A push tap or a ?focus= param arrives before this mounts, so claim() on mount covers
    // those. The Needs-you card is rendered INSIDE this component and navigates with
    // setCurrentPage, which does not bump pageNavCount and therefore does not remount us —
    // so it also announces itself, and we claim again.
    window.addEventListener('inplace:focus', claim);
    return () => window.removeEventListener('inplace:focus', claim);
  }, []);

  const [expandedScheduledId, setExpandedScheduledId] = useState(null);
  const [showAllScheduled, setShowAllScheduled] = useState(false); // v1.169.0
  const [scheduledCollapsed, setScheduledCollapsed] = useState(false); // v1.169.0

  // Availability state
  const [availRules, setAvailRules] = useState([]);
  const [availLoading, setAvailLoading] = useState(false);
  const [availVisited, setAvailVisited] = useState(false);
  const [showAddRule, setShowAddRule] = useState(false);
  const [editingRule, setEditingRule] = useState(null);
  const [ruleForm, setRuleForm] = useState({
    type: 'available', dayOfWeek: 1, startTime: '08:00', endTime: '17:00',
    isRecurring: true, specificDate: '', note: '', selectedDays: [],
  });

  // Stoplight chart state (must be before early returns — React hook order rules)
  const [stoplightData, setStoplightData] = useState(null);
  const [editingStoplight, setEditingStoplight] = useState(false);
  const [stoplightForm, setStoplightForm] = useState({});

  // Reviews modal state
  const [showReviews, setShowReviews] = useState(false);
  const [reviews, setReviews] = useState([]);

  // Earnings summary state
  const [earningsThisMonth, setEarningsThisMonth] = useState(0);
  const [sessionsThisMonth, setSessionsThisMonth] = useState(0);

  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const dayAbbr = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  const fetchAvailability = async () => {
    setAvailLoading(true);
    try {
      const res = await apiFetch('/api/availability');
      if (res?.ok) {
        const d = await res.json();
        setAvailRules(d.rules || []);
      }
    } catch (err) { console.error('Availability fetch error:', err); }
    setAvailLoading(false);
  };

  const fetchDocuments = async () => {
    setDocsLoading(true);
    try {
      const res = await apiFetch('/api/caregiver-onboarding/documents');
      if (res?.ok) {
        const d = await res.json();
        setDocuments(d.documents || []);
      }
    } catch (err) { console.error('Documents fetch error:', err); }
    setDocsLoading(false);
  };

  const fetchReviews = async () => {
    try {
      const res = await apiFetch('/api/caregivers/me/reviews');
      if (res?.ok) {
        const d = await res.json();
        setReviews(d.reviews || []);
      }
    } catch (err) { console.error('Reviews fetch error:', err); }
  };

  // ─── Check-out draft: rehydrate when the modal opens for a session ───
  // Runs when the session id changes. If a draft exists for that session,
  // populate mood/tags/text fields and show the "Draft restored" badge.
  // Sets rehydratedSessionIdRef BEFORE the auto-save effect runs, so the
  // save effect won't wipe the stored draft with empty reset values.
  useEffect(() => {
    if (!checkOutSession?.id) {
      rehydratedSessionIdRef.current = null;
      setDraftRestored(false);
      return;
    }
    const draft = loadCheckOutDraft(checkOutSession.id);
    if (draft) {
      if (Array.isArray(draft.mood)) setCheckOutMood(draft.mood);
      if (Array.isArray(draft.tags)) setCheckOutTags(draft.tags);
      if (typeof draft.summary === 'string') setCheckOutSummary(draft.summary);
      if (typeof draft.serviceFeedback === 'string') setCheckOutServiceFeedback(draft.serviceFeedback);
      if (typeof draft.earlyDepartureReason === 'string') {
        setEarlyDepartureReason(draft.earlyDepartureReason);
        if (draft.earlyDepartureReason.trim()) setEarlyDepartureAcked(true);
      }
      setDraftRestored(true);
    } else {
      setDraftRestored(false);
    }
    rehydratedSessionIdRef.current = checkOutSession.id;
  }, [checkOutSession?.id]);

  // ─── v1.108.0 — load the visit report for the visit being closed ───
  // If it cannot load (offline, older server), check-out still works without it.
  useEffect(() => {
    setReportShowMissing(false);
    if (!checkOutSession?.id) { setReportForm(null); setReportAnswers({}); setReportState('idle'); return; }
    let cancelled = false;
    setReportState('loading');
    (async () => {
      try {
        const res = await apiFetch(`/api/sessions/${checkOutSession.id}/visit-report/form`);
        if (cancelled) return;
        if (!res || !res.ok) { setReportForm(null); setReportState('unavailable'); return; }
        const { form } = await res.json();
        if (cancelled) return;
        const draft = loadCheckOutDraft(checkOutSession.id);
        setReportForm(form);
        setReportAnswers({ ...visitReportInitial(form), ...((draft && draft.report) || {}) });
        setReportState('ready');
      } catch {
        if (!cancelled) { setReportForm(null); setReportState('unavailable'); }
      }
    })();
    return () => { cancelled = true; };
  }, [checkOutSession?.id]);

  // ─── Check-out draft: auto-save on every change ───
  // Only saves once rehydrate has run for the current session (guarded by ref),
  // and only if there's something worth saving — avoids stomping a stored
  // draft with the empty reset that happens when "Check Out" is first tapped.
  useEffect(() => {
    if (!checkOutSession?.id) return;
    if (rehydratedSessionIdRef.current !== checkOutSession.id) return;
    const hasContent = (
      (checkOutMood && checkOutMood.length > 0) ||
      (checkOutTags && checkOutTags.length > 0) ||
      (checkOutSummary && checkOutSummary.trim()) ||
      (checkOutServiceFeedback && checkOutServiceFeedback.trim()) ||
      (earlyDepartureReason && earlyDepartureReason.trim()) ||
      Object.keys(reportAnswers || {}).length > 0
    );
    if (!hasContent) return;
    saveCheckOutDraft(checkOutSession.id, {
      mood: checkOutMood,
      tags: checkOutTags,
      summary: checkOutSummary,
      serviceFeedback: checkOutServiceFeedback,
      earlyDepartureReason,
      report: reportAnswers,
    });
  }, [checkOutSession?.id, checkOutMood, checkOutTags, checkOutSummary, checkOutServiceFeedback, earlyDepartureReason, reportAnswers]);

  useEffect(() => {
    const fetchData = async () => {
      // ─── v1.106.7 — six of these were waiting on /api/dashboard for no reason ───
      //
      // They all sat inside `if (res?.ok)` after the await, so opening the caregiver hub was
      // one slow request followed by six more, serially gated on it. Not one of them reads
      // anything from the dashboard response. Fire them alongside it instead: the hub's
      // time-to-usable becomes the slowest single call rather than the sum of two rounds.
      //
      // Each still swallows its own failure — a missing referral code must not cost you the
      // hub — and each sets its own state, so they paint as they land.
      fetchAvailability();
      apiFetch('/api/referrals/my-code').then(r => r?.ok && r.json().then(d => setReferralData(d))).catch(() => {});
      apiFetch('/api/referrals/list').then(r => r?.ok && r.json().then(d => setReferralList(d.referrals || []))).catch(() => {});
      apiFetch('/api/referrals/milestones').then(r => r?.ok && r.json().then(d => { setMilestones(d.milestones || []); setUnackedMilestones(d.unacknowledged || []); })).catch(() => {});
      apiFetch('/api/push/notifications?limit=10').then(r => r?.ok && r.json().then(d => { setNotifications(d.notifications || []); setUnreadNotifCount(d.unreadCount || 0); })).catch(() => {});
      // Stripe status is NOT requested here: the mount effect below already asks for it, and
      // asking twice meant two live Stripe API calls every time the hub opened.
      try {
        const res = await apiFetch('/api/dashboard');
        if (res?.ok) {
          setData(await res.json());
        } else if (res?.status === 404) {
          setNoProfile(true);
        }
      } catch (err) {
        console.error('CaretakerHub fetch error:', err);
      }
      setLoading(false);
    };
    fetchData();

    // Detect Stripe Connect return — refresh status and switch to financials tab
    const hash = window.location.hash;
    if (hash.includes('payments-complete') || hash.includes('payments-refresh')) {
      setActiveTab('financials');
      (async () => {
        try {
          // ?fresh=1 — they have just come back from Stripe; a cached answer is the wrong one.
          const sRes = await apiFetch('/api/payments/connect/status?fresh=1');
          if (sRes?.ok) setStripeStatus(await sRes.json());
        } catch {}
      })();
      // Clean up hash
      window.location.hash = '';
    }
  }, []);

  // Tick timer for exclusive offer countdowns (every 30s)
  useEffect(() => {
    const hasExclusive = data?.openJobs?.some(j => j.exclusiveUntil || j.exclusive_until);
    if (!hasExclusive) return;
    const iv = setInterval(() => setExclusiveNow(Date.now()), 30000);
    return () => clearInterval(iv);
  }, [data?.openJobs]);

  // Listen for new_job WebSocket events — refresh dashboard
  useEffect(() => {
    if (typeof onSocketEvent === 'function') {
      const cleanup = onSocketEvent('new_job', () => {
        // Re-fetch dashboard data to show new available jobs
        apiFetch('/api/dashboard').then(res => res?.ok && res.json().then(d => setData(d))).catch(() => {});
      });
      return cleanup;
    }
  }, []);

  // Listen for time change WebSocket events — refresh dashboard
  useEffect(() => {
    if (typeof onSocketEvent !== 'function') return;
    // v1.106.13 — was three byte-identical handlers, and adding a fourth event meant a fourth
    // copy. One reload function, one list of the events that should trigger it.
    const reload = () => {
      apiFetch('/api/dashboard').then(res => res?.ok && res.json().then(d => setData(d))).catch(() => {});
    };
    const offs = [
      'time_change_proposed',
      'time_change_accepted',
      'time_change_rejected',
      // A change nobody answered now expires on its own (poller 112). Without this the stale
      // "asked to move a visit" card stays on screen until the next manual refresh.
      'time_change_expired',
      // v1.109.6 — the family changed the instructions mid-visit; her card must ask her to read them
      'instructions_updated',
    ].map(ev => onSocketEvent(ev, reload));
    return () => { offs.forEach(off => { if (off) off(); }); };
  }, []);

  // Mark availability as visited when the tab is opened
  useEffect(() => {
    if (activeTab === 'availability') setAvailVisited(true);
  }, [activeTab]);

  // Fetch completed sessions when earnings tab is active
  // ─── Account status the WHOLE hub depends on (v1.105.75) ───
  //
  // These two fetches used to live inside the effect below, behind
  // `if (activeTab !== 'earnings') return;`. The hub opens on 'schedule'. So on the screen a
  // caregiver actually lands on, neither had ever run, and both states sat at their initial
  // values — which read as "no" everywhere:
  //
  //   idVerification  → First Steps told an APPROVED caregiver "Take a selfie and photo of
  //                     your ID". That is what Julia saw, and what Pete saw impersonating her,
  //                     while the admin panel (which asks the server directly) said verified.
  //   stripeStatus    → First Steps said "Connect Stripe to continue" to someone already
  //                     connected AND, worse, it is one of the six terms in _autoStepCount
  //                     below. That count never reached 6, so the auto-complete effect never
  //                     fired and onboarding stayed false forever. v1.105.68 fixed the VOUCH
  //                     term of that same count for exactly this reason and did not notice
  //                     that another term was only fetched on a tab most caregivers never open.
  //
  // Because the checklist could never complete, `showFirstSteps` never went false either — so
  // the whole "complete your profile" panel stayed on screen permanently. Pete: "it still has
  // lots of complete your profile verify your identity. Crap she has to deal with."
  //
  // Runs on mount, tab-independent. Nothing about identity or payouts is an earnings concern.
  useEffect(() => {
    let cancelled = false;

    // v1.105.64 — this asks the endpoint the GATE reads. It used to ask
    // /api/payments/identity/status, which is Stripe Identity: a third system nothing gates on.
    const checkIdentity = async () => {
      try {
        const res = await apiFetch('/api/caregiver-onboarding/identity-status');
        if (cancelled) return;
        if (res?.ok) {
          const d = await res.json();
          if (!cancelled) setIdVerification({ submitted: !!d.submitted, status: d.status, verified: d.status === 'approved', loaded: true });
        } else if (!cancelled) {
          setIdVerification({ submitted: false, status: null, verified: false, loaded: true, loadFailed: true });
        }
      } catch (err) {
        if (!cancelled) setIdVerification({ submitted: false, status: null, verified: false, loaded: true, loadFailed: true });
      }
    };

    const checkStripe = async () => {
      try {
        const sRes = await apiFetch('/api/payments/connect/status');
        if (sRes?.ok && !cancelled) {
          const sData = await sRes.json();
          if (!cancelled) setStripeStatus(sData);
        }
      } catch (err) { /* Stripe not configured yet — that's ok */ }
    };

    const checkInvites = async () => {
      try {
        const res = await apiFetch('/api/care-teams/my-pending-invites');
        if (!cancelled && res?.ok) { const d = await res.json(); setPendingInvites(d.invites || []); }
      } catch { /* the hub still works without it */ }
    };

    checkIdentity();
    checkStripe();
    checkInvites();
    return () => { cancelled = true; };
  }, []);

  const acceptInvite = async (invite) => {
    setAcceptingInviteId(invite.id);
    try {
      const res = await apiFetch('/api/care-teams/accept-invite', {
        method: 'POST',
        body: JSON.stringify({ token: invite.token }),
      });
      const d = await res?.json().catch(() => ({}));
      if (res?.ok) {
        showToast(`You're on ${invite.recipient_first_name || 'the'} care team`, 'success');
        setPendingInvites((prev) => prev.filter((i) => i.id !== invite.id));
      } else if (res?.status === 409 && d?.needsLegalAcceptance) {
        // v1.105.78 gates joining on the privacy statement. Say which document, rather than
        // failing with something generic.
        showToast(d.error || 'Please accept the privacy statement first', 'error');
      } else {
        showToast(d?.error || 'Could not accept that invite', 'error');
      }
    } catch {
      showToast('Could not accept that invite — check your connection', 'error');
    }
    setAcceptingInviteId(null);
  };

  useEffect(() => {
    if (activeTab !== 'earnings') return;
    const fetchCompleted = async () => {
      setEarningsLoading(true);
      try {
        const now = new Date();
        const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
        const res = await apiFetch(`/api/sessions?status=completed&from=${monthStart}&limit=100`);
        if (res?.ok) {
          const d = await res.json();
          setCompletedSessions(d.sessions || []);
        }
      } catch (err) { console.error('Earnings fetch error:', err); }
      setEarningsLoading(false);
    };
    fetchCompleted();

    // Fetch tips
    const fetchTips = async () => {
      try {
        const tRes = await apiFetch('/api/sessions/tips/caregiver');
        if (tRes?.ok) {
          const td = await tRes.json();
          setTipsData(td);
        }
      } catch (err) { /* tips not available yet */ }
    };
    fetchTips();

    // Fetch manual payments received (bonuses, direct sends from families)
    const fetchManualPayments = async () => {
      try {
        const res = await apiFetch('/api/payments/earnings');
        if (res?.ok) {
          const d = await res.json();
          setManualPaymentsReceived(d.manualPayments || []);
          setCompletedPaymentCount((d.totalSessions || 0) + (d.manualPayments || []).length);
        }
      } catch (err) { /* earnings endpoint not available yet */ }
    };
    fetchManualPayments();

  }, [activeTab]);

  // Stripe Connect embedded onboarding state
  const [showStripeOnboarding, setShowStripeOnboarding] = useState(false);
  const stripeOnboardingRef = useRef(null);
  const stripeConnectInstanceRef = useRef(null);

  // Load care preferences from profile (try care_preferences first, fall back to care_stoplight)
  useEffect(() => {
    const raw = data?.profile?.care_preferences || data?.profile?.care_stoplight;
    if (!raw) return;
    try {
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      setStoplightData(parsed);
      setStoplightForm(parsed);
    } catch { /* ignore */ }
  }, [data?.profile?.care_preferences, data?.profile?.care_stoplight]);

  // Fetch documents when documents tab is active
  useEffect(() => {
    if (activeTab === 'documents') fetchDocuments();
  }, [activeTab]);

  // Fetch payout preference when financials tab is active
  // Set bgCheckPaid from profile data on load
  useEffect(() => {
    if (data?.profile) {
      setBgCheckPaid(!!data.profile.background_check_paid || !!data.profile.isBackgroundChecked);
    }
  }, [data?.profile?.background_check_paid, data?.profile?.isBackgroundChecked]);

  // Init tiered rates from profile (must be before early returns — React hook order rules)
  useEffect(() => {
    if (data?.profile?.rateDaytime && !ratesDaytime) setRatesDaytime(data.profile.rateDaytime);
    if (data?.profile?.rateNighttime && !ratesNighttime) setRatesNighttime(data.profile.rateNighttime);
    if (data?.profile?.rateOvernight && !ratesOvernight) setRatesOvernight(data.profile.rateOvernight);
  }, [data?.profile?.rateDaytime, data?.profile?.rateNighttime, data?.profile?.rateOvernight]);

  // Auto-complete onboarding — fires when all 6 steps are done (must be before early returns)
  const _autoP = data?.profile || {};
  const _autoStepCount = [
    !!(_autoP.bio && (_autoP.rateDaytime || _autoP.hourlyRate)),
    availRules.length > 0,
    !!stoplightData,
    !!_autoP.hasPhoto,
    stripeStatus?.status === 'active',
    // v1.105.68 — an active admin vouch counts here, because it counts on the SERVER. The gate
    // in routes/caregivers.js has accepted a vouch in place of a background check since
    // v1.64.0; this counter never did. So a vouched caregiver — the friend-of-the-family case
    // the vouch exists for — could satisfy every requirement, watch their checklist read
    // complete, and never reach 6 here, so this effect never fired and
    // mark-onboarding-complete was never called. Onboarding stayed false forever, with no
    // screen anywhere explaining why.
    !!_autoP.background_check_paid || !!_autoP.isBackgroundChecked || (_autoP.adminVouches || []).length > 0,
  ].filter(Boolean).length;

  useEffect(() => {
    if (!data?.profile || data.profile.onboardingComplete) return;
    if (_autoStepCount < 6) return;
    apiFetch('/api/caregivers/mark-onboarding-complete', { method: 'PUT' })
      .then(r => r?.ok ? r.json() : null)
      .then(res => {
        if (res && res.onboarding_complete) {
          showToast('Onboarding complete! Your dashboard is now unlocked.', 'success');
          apiFetch('/api/dashboard').then(r2 => r2?.ok && r2.json().then(d => setData(d))).catch(() => {});
        }
      })
      .catch(() => {});
  }, [_autoStepCount]);

  // Compute earnings and sessions this month
  useEffect(() => {
    if (!completedSessions || completedSessions.length === 0) {
      setEarningsThisMonth(0);
      setSessionsThisMonth(0);
      return;
    }
    const now = new Date();
    const thisMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const monthSessions = completedSessions.filter(s => {
      const sessionDate = s.session_date ? new Date(s.session_date) : null;
      return sessionDate && sessionDate >= thisMonthStart;
    });
    const earnings = monthSessions.reduce((sum, s) => sum + (s.actual_cost || s.estimated_cost || 0), 0);
    setEarningsThisMonth(earnings);
    setSessionsThisMonth(monthSessions.length);
  }, [completedSessions]);

  const handlePhotoSelect = async (e) => {
    // v1.104.0 — auto-downscale at selection so visit photos never trip the 5MB cap
    const raw = Array.from(e.target.files || []).slice(0, 5);
    const files = await Promise.all(raw.map(f => window.downscaleImageFile(f)));
    setLogPhotos(prev => [...prev, ...files].slice(0, 5));
    // Generate preview URLs
    const newUrls = files.map(f => URL.createObjectURL(f));
    setPhotoPreviewUrls(prev => [...prev, ...newUrls].slice(0, 5));
  };

  const removePhoto = (idx) => {
    setLogPhotos(prev => prev.filter((_, i) => i !== idx));
    setPhotoPreviewUrls(prev => {
      URL.revokeObjectURL(prev[idx]);
      return prev.filter((_, i) => i !== idx);
    });
  };

  useEffect(() => {
    setCheckOutShowOnHub(false);
    setCheckOutHubOption(null);
    if (!checkOutSession || !checkOutSession.id) return undefined;
    let live = true;
    apiFetch(`/api/photos/hub-option/session/${checkOutSession.id}`)
      .then((r) => (r && r.ok ? r.json() : null))
      .then((d) => { if (live && d && d.available) setCheckOutHubOption(d); })
      .catch(() => {});
    return () => { live = false; };
  }, [checkOutSession && checkOutSession.id]);

  const handleCheckOutPhotoSelect = async (e) => {
    // v1.104.0 — auto-downscale at selection so check-out photos never trip the 5MB cap
    const raw = Array.from(e.target.files || []).slice(0, 5);
    const files = await Promise.all(raw.map(f => window.downscaleImageFile(f)));
    setCheckOutPhotos(prev => [...prev, ...files].slice(0, 5));
    const newUrls = files.map(f => URL.createObjectURL(f));
    setCheckOutPhotoUrls(prev => [...prev, ...newUrls].slice(0, 5));
  };

  const removeCheckOutPhoto = (idx) => {
    setCheckOutPhotos(prev => prev.filter((_, i) => i !== idx));
    setCheckOutPhotoUrls(prev => {
      URL.revokeObjectURL(prev[idx]);
      return prev.filter((_, i) => i !== idx);
    });
  };

  const handleSubmitVisitLog = async () => {
    if (!visitLogSession || !logSummary.trim()) return;
    setSubmittingLog(true);
    try {
      const res = await apiFetch('/api/activity/visit-log', {
        method: 'POST',
        body: JSON.stringify({
          sessionId: visitLogSession.id,
          summary: logSummary,
          moodRating: logMood,
          notes: logNotes || null,
        }),
      });
      if (res?.ok) {
        const logData = await res.json();
        // Upload photos if any
        if (logPhotos.length > 0 && logData.visitLog?.id) {
          const formData = new FormData();
          for (const f of logPhotos) formData.append('photos', await uploadSafeFile(f));
          const _csrf = typeof getCsrfToken === 'function' ? getCsrfToken() : (window.getCsrfToken ? window.getCsrfToken() : null);
          const _photoHeaders = {};
          if (_csrf) _photoHeaders['X-CSRF-Token'] = _csrf;
          const _photoRes = await fetch(`${API_BASE}/api/photos/visit/${logData.visitLog.id}`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: _photoHeaders,
            body: formData,
          });
          if (!_photoRes.ok) showToast('Photos could not be saved', 'error');
        }
        setVisitLogSession(null);
        setLogSummary('');
        setLogMood('good');
        setLogNotes('');
        setLogPhotos([]);
        setPhotoPreviewUrls([]);
        // Refresh data
        const refreshRes = await apiFetch('/api/dashboard');
        if (refreshRes?.ok) setData(await refreshRes.json());
      } else {
        // v1.105.37 — the visit log is what gets a caregiver paid. Failing silently left
        // the modal open with her text still in it and no way to tell whether it saved.
        // The nested photo upload above already toasted on failure, so the OUTER failure
        // was quieter than the inner one.
        const d = await res?.json().catch(() => ({}));
        showToast((d && d.error) || 'Your visit log did not save — please try again', 'error');
      }
    } catch (err) {
      console.error('Visit log error:', err);
      showToast('Your visit log did not save — check your connection and try again', 'error');
    }
    setSubmittingLog(false);
  };

  // Live countdown tick — re-renders every 30s when there's an active in-progress session
  const _sessions = data?.upcomingSessions || [];
  useEffect(() => {
    const hasActive = _sessions.some(s => s.status === 'in_progress');
    if (!hasActive) return;
    const iv = setInterval(() => setCountdownTick(t => t + 1), 30000);
    return () => clearInterval(iv);
  }, [_sessions.map(s => s.status).join(',')]);

  if (loading) return <LoadingSpinner text="Loading your dashboard..." />;
  if (noProfile || !data) return (
    <div style={{ maxWidth: '480px', margin: '60px auto', textAlign: 'center', padding: '40px 24px' }}>
      <div style={{ fontSize: '56px', marginBottom: '16px' }}>👋</div>
      <h2 style={{ margin: '0 0 12px', color: 'var(--text-primary)', fontSize: '22px' }}>Welcome to InPlace!</h2>
      <p style={{ color: 'var(--text-secondary)', fontSize: '15px', lineHeight: '1.6', margin: '0 0 24px' }}>
        {noProfile
          ? "Grab a photo ID — driver's license, state ID, passport, EAD or green card — and any copies of certifications or insurance info you may have. We'll walk you through everything step by step."
          : "We couldn't load your dashboard. Please try refreshing the page."}
      </p>
      {noProfile && onNeedsOnboarding && (
        <button onClick={onNeedsOnboarding} style={{
          padding: '14px 32px', background: 'var(--role-color)', color: 'var(--text-on-primary)', border: 'none',
          borderRadius: '10px', fontSize: '16px', fontWeight: 600, cursor: 'pointer',
        }}>Let's Get Started</button>
      )}
      {!noProfile && (
        <button onClick={() => window.location.reload()} style={{
          padding: '12px 24px', background: 'var(--role-color)', color: 'var(--text-on-primary)', border: 'none',
          borderRadius: '8px', fontSize: '14px', fontWeight: 600, cursor: 'pointer',
        }}>Refresh Page</button>
      )}
    </div>
  );

  const flyMoney = (amount, btnEl) => {
    if (!btnEl) return;
    const rect = btnEl.getBoundingClientRect();
    const el = document.createElement('div');
    el.textContent = `$${amount}`;
    Object.assign(el.style, {
      position: 'fixed',
      left: '0px',
      top: `${rect.top + rect.height / 2 - 16}px`,
      fontSize: '28px',
      fontWeight: '900',
      color: 'var(--role-color)',
      zIndex: '9999',
      pointerEvents: 'none',
      opacity: '0',
      transform: 'scale(0.5)',
      transition: 'all 0.6s cubic-bezier(0.34, 1.56, 0.64, 1)',
      textShadow: '0 2px 8px rgba(27,107,90,0.3)',
    });
    document.body.appendChild(el);
    requestAnimationFrame(() => {
      Object.assign(el.style, {
        left: `${rect.left + rect.width / 2 - 30}px`,
        opacity: '1',
        transform: 'scale(1.2)',
      });
      setTimeout(() => {
        Object.assign(el.style, {
          transform: 'scale(1) translateY(-20px)',
          opacity: '0',
        });
        setTimeout(() => el.remove(), 500);
      }, 700);
    });
  };

  // ─── v1.106.41 — pause the visit, don't end it ───
  //
  // Check Out ends the visit: it closes the log, captures the payment and asks for the
  // summary. None of that should happen because she went to pick up a prescription. This
  // pauses the clock and leaves the session in_progress, so the family's live view stays
  // honest — the visit has not ended, she is out.
  //
  // The toast on the way out is Pete's: "she should get a notice...'ok, take a break...you
  // have X minutes left to resume for your agreed pay'". The server composes that sentence,
  // because the server owns the rule; repeating it here is how the two drift.
  const toggleBreak = async (s) => {
    if (breakBusy) return;
    setBreakBusy(s.id);
    try {
      const going = !s.onBreak;
      // Best-effort, and only that: a caregiver who stepped outside with no signal must still
      // be able to pause her visit. Same plugin-first helper check-in uses (v1.105.54), and
      // the server coarsens whatever arrives.
      let coords = {};
      try {
        const { pos } = await getDeviceLocation({ timeoutMs: 6000 });
        if (pos) coords = { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
      } catch { /* a break must not depend on a location fix */ }

      const res = await apiFetch(`/api/sessions/${s.id}/break/${going ? 'start' : 'end'}`, {
        method: 'POST', body: JSON.stringify(coords),
      });
      const d = await res?.json().catch(() => ({}));
      if (res?.ok) {
        showToast(going ? (d.notice || 'Break started.') : 'Welcome back — the clock is running again.', going ? 'info' : 'success');
        try { const dr = await apiFetch('/api/dashboard'); if (dr?.ok) setData(await dr.json()); } catch {}
      } else {
        showToast(d?.error || (going ? 'Could not pause the visit' : 'Could not resume the visit'), 'error');
      }
    } catch {
      showToast('Could not reach the server — check your connection', 'error');
    }
    setBreakBusy(null);
  };

  const submitDecline = async () => {
    if (!decliningJob) return;
    setDecliningBusy(true);
    try {
      const res = await apiFetch(`/api/sessions/${decliningJob.id}/decline`, {
        method: 'PUT',
        body: JSON.stringify({ reason: declineReason.trim() || null }),
      });
      if (res?.ok) {
        showToast('Declined — the family has been told', 'info');
        setDecliningJob(null);
        setDeclineReason('');
        try { const dr = await apiFetch('/api/dashboard'); if (dr?.ok) setData(await dr.json()); } catch {}
      } else {
        const d = await res?.json().catch(() => ({}));
        showToast(d?.error || 'Could not decline that request', 'error');
      }
    } catch {
      showToast('Could not decline that request — check your connection', 'error');
    }
    setDecliningBusy(false);
  };

  const handleClaimJob = async (jobId, e, amount) => {
    const btnEl = e?.currentTarget || null;
    setClaimingJobId(jobId);
    try {
      const res = await apiFetch(`/api/sessions/${jobId}/claim`, { method: 'PUT' });
      if (res?.ok) {
        if (amount > 0 && btnEl) flyMoney(Math.round(amount), btnEl);
        // v1.147.0 — the Undo bar replaces the toast: "Accepted. Tapped by mistake? Undo"
        const refreshDash = async () => { const r = await apiFetch('/api/dashboard'); if (r?.ok) setData(await r.json()); };
        if (window.offerUndoAccept) window.offerUndoAccept([jobId], { label: 'Job accepted.', onUndone: refreshDash });
        else showToast && showToast('Job accepted!', 'success');
        // Refresh dashboard
        const dashRes = await apiFetch('/api/dashboard');
        if (dashRes?.ok) setData(await dashRes.json());
      } else {
        const err = await res.json().catch(() => ({}));
        showToast ? showToast(err.error || 'Failed to accept', 'error') : alert(err.error || 'Failed to accept');
      }
    } catch (err) {
      console.error('Claim job error:', err);
    }
    setClaimingJobId(null);
  };

  // v1.106.24 — accept a recurring series in one call. One request, not one per visit: a
  // client loop leaves her half-booked when call seven fails, and half-booked across a
  // series is worse than not booked, because the family believes the month is covered.
  // v1.106.34 — claim-batch, not the group route. A card can now be an INFERRED group
  // (offers that match on shape but carry no recurrence_group_id — Pete's twenty one-off
  // days), and those have no groupId to claim by. Both kinds send the ids they showed.
  const handleClaimSeries = async (key, sessionIds, declineIds, e, amount) => {
    const btnEl = e?.currentTarget || null;
    setClaimingJobId(key);
    try {
      const res = await apiFetch('/api/sessions/claim-batch', {
        method: 'PUT', body: JSON.stringify({ accept: sessionIds, decline: declineIds || [] }),
      });
      if (res?.ok) {
        const d = await res.json().catch(() => ({}));
        if (amount > 0 && btnEl) flyMoney(Math.round(amount), btnEl);
        const n = d.claimed || sessionIds.length;
        // v1.147.0 — "N visits accepted. Tapped by mistake? Undo"
        const refreshDash = async () => { const r = await apiFetch('/api/dashboard'); if (r?.ok) setData(await r.json()); };
        if (window.offerUndoAccept) window.offerUndoAccept(sessionIds, { label: `${n} visit${n === 1 ? '' : 's'} accepted.`, onUndone: refreshDash });
        if (!window.offerUndoAccept || d.released) showToast && showToast(
          d.released ? `${n} visit${n === 1 ? '' : 's'} accepted — the other ${d.released} went back to the pool.`
                     : `${n} visit${n === 1 ? '' : 's'} accepted!`,
          'success'
        );
        const dashRes = await apiFetch('/api/dashboard');
        if (dashRes?.ok) setData(await dashRes.json());
      } else {
        const err = await res.json().catch(() => ({}));
        showToast && showToast(err.error || 'Could not accept those visits', 'error');
        // A 409 means her list is stale — reload so she is choosing from what is real.
        if (res?.status === 409) {
          const dashRes = await apiFetch('/api/dashboard');
          if (dashRes?.ok) setData(await dashRes.json());
        }
      }
    } catch (err) {
      console.error('Claim series error:', err);
      showToast && showToast('Could not accept those visits', 'error');
    }
    setClaimingJobId(null);
  };

  const openProposalModal = (job) => {
    setProposalEnd(TimeRange.endOf(job.time || job.scheduled_time || '', job.durationHours ?? job.duration_hours ?? job.duration));
    setProposingFor(job);
    setProposalDate(job.date || job.scheduled_date || '');
    // Suggest a start time AFTER the conflict ends (includes travel buffer)
    if (job.conflictEndTime) {
      // conflictEndTime is already in 24h format (e.g. "14:30") and accounts for travel buffer
      setProposalTime(job.conflictEndTime);
      // Prefill message: "I have an appointment until 2:00 PM but can be there after."
      const [eh, em] = job.conflictEndTime.split(':').map(Number);
      const ampm = eh >= 12 ? 'PM' : 'AM';
      const dh = eh > 12 ? eh - 12 : eh === 0 ? 12 : eh;
      const freeAt = `${dh}:${String(em).padStart(2, '0')} ${ampm}`;
      setProposalMsg(`I have an appointment until ${freeAt} but can be there after.`);
    } else {
      // Fallback: shift original time +2 hours
      const origTime = job.time || job.scheduled_time || '';
      if (origTime) {
        const [h, m] = origTime.split(':').map(Number);
        const newH = Math.min(h + 2, 20);
        setProposalTime(`${String(newH).padStart(2, '0')}:${String(m || 0).padStart(2, '0')}`);
      } else {
        setProposalTime('');
      }
      setProposalMsg('');
    }
  };

  const handlePropose = async () => {
    if (!proposingFor || !proposalDate || !proposalTime) return;
    if (proposalEnd && TimeRange.hoursBetween(proposalTime, proposalEnd) == null) { showToast('Set an end after the start', 'error'); return; }
    setProposalLoading(true);
    try {
      const res = await apiFetch(`/api/sessions/${proposingFor.id}/propose-time`, {
        method: 'POST',
        body: JSON.stringify({ proposedDate: proposalDate, proposedTime: proposalTime, proposedEndTime: proposalEnd || null, message: proposalMsg || null }),
      });
      if (res?.ok) {
        showToast && showToast('Time proposal sent to family!', 'success');
        setProposingFor(null);
        const dashRes = await apiFetch('/api/dashboard');
        if (dashRes?.ok) setData(await dashRes.json());
      } else {
        const err = await res.json().catch(() => ({}));
        showToast ? showToast(err.error || 'Failed to send proposal', 'error') : alert(err.error || 'Failed to send proposal');
      }
    } catch (err) {
      console.error('Propose time error:', err);
    }
    setProposalLoading(false);
  };

  const profile = data.profile || {};
  const assignments = data.assignments || [];
  const sessions = data.upcomingSessions || [];
  // v1.105.100 — jobs she has said "not for me" to drop out of the list. A job DIRECTED at her
  // is never hidden this way: that one needs an answer, and quietly removing it would turn a
  // request from a family into silence.
  const openJobs = (data.openJobs || []).filter((j) => j.isDirectedAtMe || !hiddenJobIds.has(j.id));
  const dataReviews = data.reviews || [];
  const stats = data.stats || {};

  // Find sessions ready for check-in (confirmed, today, within 15 min of start or past start)
  // All times are care-location times — use TimezoneHelper
  const readyToCheckIn = sessions.filter(s => {
    if (s.status !== 'confirmed') return false;
    const tz = s.timezone || TimezoneHelper.DEFAULT_TZ;
    const etDate = TimezoneHelper.getToday(tz);
    const sessionDate = (s.date || s.scheduled_date || '').split('T')[0];
    if (sessionDate !== etDate) return false;
    const sTime = s.time || s.scheduled_time;
    if (!sTime) return false;
    const sessionStartET = TimezoneHelper.buildDateTime(sessionDate, sTime, tz);
    const minsUntil = (sessionStartET.getTime() - TimezoneHelper.realNowMs()) / 60000;
    return minsUntil <= 15 || profile.earlyCheckInAllowed;
  });

  // Split sessions into <24hr ("up next") vs >24hr ("scheduled")
  const upNextSessions = sessions.filter(s => {
    if (s.status === 'completed') return false;
    if (s.status === 'in_progress') return true;
    const tz = s.timezone || TimezoneHelper.DEFAULT_TZ;
    const sDate = (s.date || s.scheduled_date || '').split('T')[0];
    const sessionDT = TimezoneHelper.buildDateTime(sDate, s.time || s.scheduled_time || '00:00', tz);
    const minsUntil = (sessionDT.getTime() - TimezoneHelper.realNowMs()) / 60000;
    return minsUntil < 24 * 60;
  });

  const scheduledSessions = sessions.filter(s => {
    if (s.status === 'completed' || s.status === 'in_progress') return false;
    const tz = s.timezone || TimezoneHelper.DEFAULT_TZ;
    const sDate = (s.date || s.scheduled_date || '').split('T')[0];
    const sessionDT = TimezoneHelper.buildDateTime(sDate, s.time || s.scheduled_time || '00:00', tz);
    const minsUntil = (sessionDT.getTime() - TimezoneHelper.realNowMs()) / 60000;
    return minsUntil >= 24 * 60;
  });

  const CARE_TASKS = [
    'Bathing / Showering', 'Toileting', 'Dressing', 'Feeding / Meal Assistance',
    'Medication Reminders', 'Mobility / Transfer', 'Light Housekeeping', 'Laundry',
    'Meal Preparation', 'Grocery Shopping', 'Transportation / Errands',
    'Companionship', 'Exercise / Physical Therapy', 'Wound Care',
    'Dementia / Memory Care', 'Hospice / End-of-Life',
  ];

  const handleAvatarUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingAvatar(true);
    try {
      // Resize image to max 400px and convert to JPEG
      // Use createImageBitmap first (handles HEIC, WEBP, AVIF), fall back to Image element
      let bitmap;
      try {
        bitmap = await createImageBitmap(file);
      } catch {
        bitmap = await new Promise((resolve, reject) => {
          const img = new Image();
          const url = URL.createObjectURL(file);
          img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
          img.onerror = () => {
            URL.revokeObjectURL(url);
            const name = file.name?.toLowerCase() || '';
            if (name.endsWith('.heic') || name.endsWith('.heif')) {
              reject(new Error('HEIC photos are not supported by your browser. Please convert to JPG first, or use Safari.'));
            } else {
              reject(new Error('Could not load this image. Try a JPG or PNG file.'));
            }
          };
          img.src = url;
        });
      }
      const canvas = document.createElement('canvas');
      const maxDim = 400;
      let w = bitmap.width, h = bitmap.height;
      if (w > maxDim || h > maxDim) {
        if (w > h) { h = Math.round(h * maxDim / w); w = maxDim; }
        else { w = Math.round(w * maxDim / h); h = maxDim; }
      }
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
      if (bitmap.close) bitmap.close();
      const dataUrl = canvas.toDataURL('image/jpeg', 0.85);

      const res = await apiFetch('/api/auth/me/photo', {
        method: 'PUT',
        body: JSON.stringify({ photo: dataUrl }),
      });
      if (res?.ok) {
        // v1.106.22 — this optimistically set `avatar_url`, which is the one field the
        // upload just NULLed on the server. So the checklist appeared to tick and then
        // un-ticked on the next fetch. Set what the checklist actually reads.
        setData(prev => prev ? { ...prev, profile: { ...prev.profile, hasPhoto: true, photoUrl: dataUrl } } : prev);
        showToast('Profile photo updated!', 'success');
      } else {
        showToast('Failed to upload photo', 'error');
      }
    } catch (err) { console.error('Avatar upload error:', err); showToast(err.message || 'Failed to upload photo — try a JPG or PNG', 'error'); }
    setUploadingAvatar(false);
    if (avatarInputRef.current) avatarInputRef.current.value = '';
  };

  // Save inline profile (bio, rate, allergies, medical) during onboarding
  const saveOnboardingProfile = async () => {
    setProfileSaving(true);
    try {
      // v1.105.51 — all three of these were awaited and discarded, then "Profile saved!"
      // fired unconditionally. A rejected save told the caregiver it had worked and moved
      // them on to the next step.
      const dayRate = parseFloat(profileForm.rateDaytime) || parseFloat(profileForm.hourlyRate) || 25;
      const r1 = await apiFetch('/api/caregivers/profile', {
        method: 'POST',
        body: JSON.stringify({ bio: profileForm.bio, hourlyRate: dayRate }),
      });
      if (!r1?.ok) { showToast('Failed to save profile', 'error'); setProfileSaving(false); return; }
      // Save tiered rates if any were entered
      if (profileForm.rateDaytime || profileForm.rateNighttime || profileForm.rateOvernight) {
        const r2 = await apiFetch('/api/caregivers/rates', {
          method: 'PUT',
          body: JSON.stringify({
            rateDaytime: parseFloat(profileForm.rateDaytime) || dayRate,
            rateNighttime: parseFloat(profileForm.rateNighttime) || dayRate,
            rateOvernight: parseFloat(profileForm.rateOvernight) || dayRate,
          }),
        });
        if (!r2?.ok) { showToast('Your rates didn\'t save — please try again.', 'error'); setProfileSaving(false); return; }
      }
      const r3 = await apiFetch('/api/auth/me', {
        method: 'PUT',
        body: JSON.stringify({ foodAllergies: profileForm.foodAllergies, medicalConditions: profileForm.medicalConditions }),
      });
      if (!r3?.ok) { showToast('Failed to save profile', 'error'); setProfileSaving(false); return; }
      const res = await apiFetch('/api/dashboard');
      if (res?.ok) { const d = await res.json(); setData(d); }
      showToast('Profile saved!', 'success');
      setActiveTab('schedule');
    } catch (err) { console.error('Profile save error:', err); showToast('Failed to save profile', 'error'); }
    setProfileSaving(false);
  };

  // Save work location (city/state/zip)
  const saveWorkLocation = async () => {
    if (!locCity.trim() || !locState.trim() || !locZip.trim()) {
      showToast('Please fill in city, state, and zip', 'error'); return;
    }
    setLocSaving(true);
    try {
      // v1.105.51 — result discarded, then an unconditional "Work location updated!".
      // Work location decides which jobs a caregiver is offered at all.
      const saveRes = await apiFetch('/api/caregivers/profile', {
        method: 'POST',
        body: JSON.stringify({ city: locCity.trim(), state: locState.trim(), zip: locZip.trim() }),
      });
      if (!saveRes?.ok) { showToast('Failed to update location', 'error'); setLocSaving(false); return; }
      const res = await apiFetch('/api/dashboard');
      if (res?.ok) { const d = await res.json(); setData(d); }
      showToast('Work location updated!', 'success');
      setEditingLocation(false);
    } catch (err) { console.error('Location save error:', err); showToast('Failed to update location', 'error'); }
    setLocSaving(false);
  };

  // First Steps checklist — encouraging but NEVER blocks dashboard access
  // New 5-step order per Pete's specs
  // v1.106.22 — `avatar_url` is NULLed by the upload that is supposed to satisfy this
  // step, so reading it meant the box could never tick. The server answers this now.
  const hasPhoto = !!profile.hasPhoto;
  const hasAvailability = availRules.length > 0;
  const hasRates = !!(profile.rateDaytime || profile.hourlyRate);
  // v1.128.4 — from the account (2FA or a passkey), not from this browser's localStorage.
  const securityReviewed = !!profile.accountSecured;
  const stripeConnected = stripeStatus?.status === 'active';
  // v1.134.0 — she has handed Stripe her details; Stripe has not switched payouts on yet.
  const stripeChecking = !stripeConnected && !!(stripeStatus && stripeStatus.detailsSubmitted);
  const bgPaid = !!profile.background_check_paid || !!profile.isBackgroundChecked;
  // v1.131.0 — "submitted" means CHECKR has her form, from the server's phase (which only Checkr's
  // webhooks or API can move past awaiting_caregiver). It used to be "any status but 'pending'",
  // so 'initiated' — a value we write before Checkr has sent anything — counted as submitted.
  const bgCheckSubmitted = !!profile.isBackgroundChecked
    || ['in_progress', 'under_review', 'cleared', 'blocked_pending_review'].includes(profile.checkrPhase);
  const bgFormOut = profile.checkrPhase === 'awaiting_caregiver';
  // v1.132.0 — asked, and waiting on an admin's approval (no Checkr form yet).
  // v1.132.3 — asked, but Checkr still needs her legal name or date of birth: her move, not a wait.
  const bgNeedsDetails = !!profile.bgCheckRequestedAt && !profile.bgCheckApprovedAt && !bgFormOut && !bgCheckSubmitted && (profile.bgCheckMissing || []).length > 0;
  const bgRequested = !!profile.bgCheckRequestedAt && !profile.bgCheckApprovedAt && !bgFormOut && !bgCheckSubmitted && !bgNeedsDetails;
  // v1.105.63 — an admin granted the fee rather than the caregiver paying it. Same flag on the
  // profile; only the payments table knows which. See routes/dashboard.js.
  const feeWaived = !!profile.backgroundCheckFeeWaived;
  // v1.105.64 — these drive the 'identity' First Step below. `idVerified` used to be computed
  // here and used nowhere at all.
  const idSubmitted = !!idVerification.submitted;
  const idApproved = !!idVerification.verified;
  // Check if user has set any care preferences (values are green/yellow/red, 'none' means unset)
  const hasPreferences = !!stoplightData && Object.keys(stoplightData).length > 0 &&
    Object.values(stoplightData).some(v => v === 'green' || v === 'yellow' || v === 'red');

  // Per-step admin overrides — only skip what was explicitly granted
  const stripeOverride = !!profile.stripeOnboardComplete;  // admin granted Stripe bypass
  // v1.64.0: a real check satisfies this; so does an active admin vouch (which
  // covers ONLY the vouched family — honest copy shown below).
  const adminVouches = profile.adminVouches || [];
  const bgOverride = !!profile.isBackgroundChecked || adminVouches.length > 0;
  // v1.105.186 — a family that already knew her added her. She is on the short path: four
  // things, and the rest of the route is hers to take whenever she wants other families' work.
  const familyBrought = adminVouches.filter((v) => v.familyBrought);
  const familyOnly = !profile.isBackgroundChecked && familyBrought.length > 0;

  const firstSteps = [
    { id: 'stripe-bg',
      label: 'Set up Stripe and connect your bank account',
      desc: 'Connect your bank so families can pay you. Stripe holds the account details \u2014 InPlace never sees them. About two minutes.',
      done: stripeConnected || stripeOverride,
      // v1.105.75 — stripeStatus starts null and only becomes real once /connect/status
      // answers; null means "not asked yet", not "not connected".
      missing: (stripeConnected || stripeOverride || stripeStatus === null || stripeChecking) ? null : 'Connect Stripe to continue',
      // v1.134.0 — Pete, 11/18: "I just helped [Kay] add a bank account and the landing screen says
      // the pay has to land somewhere. It doesn't register that it's already been done." Stripe
      // takes a while to verify a new account (payouts stay off until it has), and that window
      // used to read exactly like never having started.
      warning: stripeChecking ? 'Stripe has your bank details and is checking them. Nothing else for you to do \u2014 this usually clears within a day.' : undefined },
    { id: 'background-check',
      label: 'Start your background check',
      // v1.105.63 — the fee sentence is the first thing this step says, and it used to say it
      // whether or not the caregiver owed anything. Someone whose fee an admin had waived read
      // "one-time $30 fee" directly above a warning telling them to act, and reasonably
      // concluded they were being asked for money. Say which of the two is true.
      // v1.132.0 — Pete: "For now I intend to pay for the background checks ... I don't want them
      // to pay the $30 upfront." No fee sentence, and no Stripe-first step in front of it.
      desc: 'A background check is required to participate on InPlace, and InPlace pays for it. '
        + 'Your report is reviewed fairly — you\'ll be given a chance to provide context on anything that comes up, and a real person is always in the loop.',
      done: bgCheckSubmitted || bgOverride,
      missing: !(bgCheckSubmitted || bgOverride)
        ? (bgFormOut ? 'Finish the form Checkr sent you'
          : bgNeedsDetails ? ('Add your ' + profile.bgCheckMissing.join(' and ') + ' for Checkr (Account \u2192 Background Check)')
          : (bgRequested ? 'Waiting for InPlace to approve it \u2014 nothing to do yet'
            : 'Tell InPlace you\u2019re ready (Account \u2192 Background Check)'))
        : null,
      warning: (!profile.isBackgroundChecked && adminVouches.length > 0 && !bgCheckSubmitted)
        ? (familyOnly
          // Not "approved" — nobody at InPlace checked anything. The family brought her in.
          ? (familyBrought.map(v => v.familyName).join(', ') + '\'s family added you themselves, so they can book you without a background check. Before you take work from any other family, a background check is required.')
          : ('You\'re approved to work with ' + adminVouches.map(v => v.familyName).join(', ') + ' without a background check. To accept work from other families, a background check is required.'))
        : bgCheckSubmitted && profile.checkrStatus === 'consider'
        ? 'Your background check needs additional information. Please check your email for instructions from Checkr on how to complete the review process.'
        : (bgCheckSubmitted && profile.checkrStatus === 'processing'
          ? 'Your background check is being processed. This usually takes 2–5 business days.'
          : (bgCheckSubmitted && profile.checkrStatus === 'disputed'
            ? 'Your dispute is being reviewed. We\'ll notify you when there\'s an update.'
            : null)) },
    // v1.105.64 — the hardest gate in caregiver onboarding, and until now it appeared on this
    // list nowhere. mark-onboarding-complete refuses without an APPROVED identity document, so
    // a caregiver could finish every visible step, sit at 6 of 6, and stay permanently
    // incomplete with nothing telling them why or where to go. `idVerified` was already being
    // computed a few lines above and thrown away.
    { id: 'identity',
      // v1.105.112 — softer, and true. It used to read "Verify your identity" / "A person
      // reviews it." The first shouted; the second was wrong in the common case, because the
      // AI approved most of these outright and nobody was asked (that is fixed in the same
      // release — a person really does review it now).
      label: 'A photo of your ID',
      desc: 'A selfie and a photo of your government-issued ID. Families are inviting you into their home — this is the step that lets them know who you are. We\u2019ll review it and reach out if we have any questions.',
      // v1.105.112 — THREE states, not two.
      //
      // Pete: "you finish...and it says you still haven't verified your ID (but you did) and
      // it's like, when does this ever end?"
      //
      // `done: idApproved` was false while `idVerification` was still loading, so the step
      // drew UNTICKED with no explanation — v1.105.75 rightly suppresses the prompt in flight,
      // which left nothing at all. Done, not done, and NOT KNOWN YET are three different
      // things, and the third must never render as the second.
      unknown: !idVerification.loaded,
      done: idApproved,
      // v1.105.75 — while the answer is still in flight, prompt for nothing. Telling an
      // approved caregiver to photograph her ID because a fetch hasn't returned is how this
      // step read for anyone who never opened the Earnings tab.
      missing: !idVerification.loaded
        ? null
        : (idVerification.loadFailed
            ? 'Couldn’t check your verification status — tap to try again'
            : (!idSubmitted ? 'Take a selfie and photo of your ID' : null)),
      warning: !idVerification.loaded || idVerification.loadFailed
        ? null
        : (idSubmitted && !idApproved
            ? (idVerification.status === 'rejected'
                ? 'Your ID could not be verified. Tap to submit a clearer photo.'
                : 'Sent \u2014 we\u2019ll review it and reach out if we have any questions. Nothing else for you to do.')
            : null) },
    { id: 'security', label: 'Make your account more secure', desc: 'Face unlock, or a code from your phone. About a minute.', done: securityReviewed, missing: !securityReviewed ? 'Enable 2FA or biometrics in Settings' : null },
    { id: 'preferences', label: 'Select your care preferences', desc: 'The kinds of care you want to take on, and the kinds you\u2019d rather not. It helps families find the right fit \u2014 and you can change your mind later.', done: hasPreferences, missing: !hasPreferences ? 'Select all preferences and save' : null },
    { id: 'avail-rates', label: 'Set your availability and rates', desc: 'When you\u2019re free, and what you charge. You can change both whenever you like.', done: hasAvailability && hasRates, missing: (() => { const m = []; if (!hasAvailability) m.push('set at least one availability rule'); if (!hasRates) m.push('save your rates'); return m.length > 0 ? 'Still needed: ' + m.join(' and ') : null; })() },
    { id: 'photo', label: 'Review your account page and add a profile picture', desc: 'Families want to see who they\'re inviting into their home', done: hasPhoto, missing: !hasPhoto ? 'Upload a profile photo' : null },
  ];
  let firstStepsDone = firstSteps.filter(s => s.done).length;
  // Show checklist whenever steps remain — disappears when ALL done (or admin overrides all fields)
  //
  // v1.105.82 — ...but not until we KNOW. Two of the seven steps (identity, Stripe) are decided
  // by fetches that resolve after the first paint, so between mount and their arrival the
  // checklist rendered with those steps unticked and then corrected itself. Julia saw the
  // onboarding panel flash on every single page change. v1.105.75 stopped the checklist being
  // permanently wrong; this stops it being briefly wrong, which is the same bug at a different
  // timescale — a value that has not arrived is not a value of "no".
  const firstStepsResolved = idVerification.loaded && stripeStatus !== null;
  // v1.105.95 — a demo account is not a signup in progress. Maria opened her dashboard to an
  // orange onboarding panel telling the VISITOR to connect a bank account and photograph a
  // government ID, on an account that is not theirs and for a person who does not exist. Pete:
  // "this is demo data...not actual onboarding". Two of the seven steps can't be seeded away
  // even in principle — 'security' is decided by a localStorage flag on whichever browser is
  // looking, and 'identity' wants a real document these characters do not have — so the honest
  // fix is not to fake the inputs but to stop asking a demo the question. Real caregivers are
  // unaffected: isDemo comes from users.is_demo (dashboard.js).
  // ─── The path, as the dashboard draws it (v1.105.118) ───
  //
  // Same route object the wizard renders, so the list she read on her way out of signup and the
  // list she meets here cannot drift apart. `firstSteps` above still owns the copy, the click
  // targets and the per-step warnings; this owns which of them is OPEN and how loud each is.
  const hubRoute = resolveRoute({
    surface: 'hub',
    familyOnly,
    profileCreated: true,
    identity: {
      loaded: idVerification.loaded, loadFailed: idVerification.loadFailed,
      submitted: idSubmitted, approved: idApproved, status: idVerification.status,
    },
    stripe: { status: stripeStatus ? stripeStatus.status : null, connected: stripeConnected, override: stripeOverride, detailsSubmitted: stripeChecking },
    backgroundCheck: {
      override: bgOverride, passed: !!profile.isBackgroundChecked,
      submitted: bgCheckSubmitted, checkrStatus: profile.checkrStatus,
      requested: bgRequested, // v1.132.0 — asked; the wait is InPlace's
    },
    hasPreferences, hasAvailability, hasRates, hasPhoto, securityReviewed,
  });
  // The route calls it `stripe`; First Steps has called it `stripe-bg` since before the safety
  // check was split out of it. One line of translation beats renaming a live click target.
  const firstStepFor = (routeId) => firstSteps.find((f) => f.id === (routeId === 'stripe' ? 'stripe-bg' : routeId)) || null;

  // v1.105.118 — lifted out of the row that used to be its only caller, because the open step
  // is now a button rather than a list item.
  const openFirstStep = (id) => {
    if (id === 'photo') { window.__accountTab = 'profile'; window.__navigateTo && window.__navigateTo('account'); }
    if (id === 'avail-rates') { window.__findWorkTab = 'availability'; window.__navigateTo && window.__navigateTo('find-work'); }
    if (id === 'security') {
      window.__accountTab = 'settings';
      window.__navigateTo && window.__navigateTo('account');
      setTimeout(() => window.dispatchEvent(new CustomEvent('accountTabSwitch', { detail: { tab: 'settings' } })), 100);
    }
    if (id === 'stripe-bg' || id === 'stripe') { window.__accountTab = 'payments'; window.__navigateTo && window.__navigateTo('account'); }
    if (id === 'background-check') { window.__accountTab = 'payments'; window.__navigateTo && window.__navigateTo('account'); }
    if (id === 'preferences') { window.__accountTab = 'preferences'; window.__navigateTo && window.__navigateTo('account'); }
    // v1.105.64 — the selfie + ID capture lives in My Account's profile tab. It is the one
    // place a caregiver can reach it after the signup wizard, which is why the step has to
    // point there rather than at the wizard they have already left.
    if (id === 'identity') { window.__accountTab = 'profile'; window.__navigateTo && window.__navigateTo('account'); }
  };

  // v1.105.186 — on the short path the card closes when HER four are done, not when the
  // optional nine are; otherwise Find Work stays greyed out for a caregiver whose family is
  // waiting to book her. Expressed as "all first steps done" so the line below keeps the
  // shape two older tests pin.
  if (familyOnly && hubRoute.items.every((i) => i.state === 'done')) firstStepsDone = firstSteps.length;

  // v1.109.6 — ONE value for the instructions the wizard shows and the text it acknowledges, so
  // the acknowledgement is always for the words on her screen. The briefing fetch is fresher than
  // the dashboard row, so it wins once it has loaded.
  const wizardInstructions = !checkInSession ? '' :
    ((briefingData && typeof briefingData.specialInstructions === 'string')
      ? briefingData.specialInstructions
      : (checkInSession.special_instructions || checkInSession.specialInstructions || ''));
  const wizardHasInstructions = !!String(wizardInstructions).trim();
  const briefingReady = briefingAcked && (!wizardHasInstructions || instructionsAcked);

  // v1.109.6 — "I've read these" on the active-visit card (instructions changed after check-in)
  const acknowledgeInstructions = async (sess) => {
    setAckingInstructionsId(sess.id);
    try {
      const res = await apiFetch('/api/sessions/' + sess.id + '/instructions/acknowledge', {
        method: 'POST',
        body: JSON.stringify({ text: sess.specialInstructions || '' }),
      });
      if (res?.ok) {
        showToast('Thanks — the family will see you read them.', 'success');
      } else if (res?.status === 409) {
        showToast('The instructions just changed — please read the new version.', 'error');
      } else {
        const err = await res?.json().catch(() => null);
        showToast(err?.error || 'Could not save — please try again', 'error');
      }
      const dr = await apiFetch('/api/dashboard');
      if (dr?.ok) setData(await dr.json());
    } catch (e) {
      showToast('Network error — please try again', 'error');
    }
    setAckingInstructionsId(null);
  };
  const showFirstSteps = firstStepsResolved && firstStepsDone < firstSteps.length && !profile.isDemo;
  // ─── v1.134.0 — what she MUST do, apart from what she MAY do ───
  // Find Work used to stay greyed until every First Step was done, the optional ones included.
  // When v1.128.4 made "Lock down your account" mean a real passkey or two-step sign-in, every
  // working caregiver without one (Tina) was suddenly locked out of Find Work and handed a
  // card she could not close. The lock is now the "Up next" group only: her ID, what care she
  // will do, where her pay lands, and the background check unless a family vouched for her.
  // A photo, availability and account security are offered, closable, and never a lock.
  const hubVouchedOnly = !profile.isBackgroundChecked && adminVouches.some((v) => v && v.familyName);
  const routeItem = (id) => hubRoute.items.find((i) => i.id === id) || hubRoute.optional.find((i) => i.id === id) || null;
  const REQUIRED_IDS = hubVouchedOnly ? ['identity', 'preferences', 'stripe'] : ['identity', 'preferences', 'stripe', 'background-check'];
  const requiredTodo = REQUIRED_IDS.map(routeItem).filter((i) => i && i.state === 'todo');
  // Expose to parent (app.js) so bottom nav can grey out Find Work
  window.__caregiverFirstStepsRemain = showFirstSteps && requiredTodo.length > 0;
  // v1.105.193 — and WHAT is left, so a greyed-out Find Work can say why instead of doing
  // nothing. Tina (Sep 12): everything on her path done but preferences and availability;
  // the button was dead with no sentence next to it.
  window.__caregiverFirstStepsLeft = window.__caregiverFirstStepsRemain ? requiredTodo.map((i) => i.label) : [];
  // NEVER gate/blur the dashboard — checklist is motivational, not a lock
  const onboardingGated = false;
  const shouldBlur = false;

  // v1.106.45 — three lines computing an average hourly rate that nothing rendered, from a
  // list that is empty here anyway: `completedSessions` is fetched only while the Earnings tab
  // is open (see its effect above), so on this screen it is always []. Found while checking
  // why the tour card would not go away — it was fed `completedSessions.length` as its
  // "has she finished a visit yet" signal, which was therefore always 0 for everyone.


  // ─── v1.106.23 — the check-in outranks everything ───
  //
  // Tina could not check in on the morning of her first visit. Eleven "Just for You" cards
  // were stacked above the session she was standing outside the door for: the offers block
  // renders before UP NEXT, it is unbounded, and each card is full height. She never scrolled
  // far enough to find the button. Pete: "The number one thing at the top of the app every
  // time has to be the appointment that is 15 minutes away."
  //
  // So a session inside its check-in window is lifted out of Up Next and pinned above
  // everything — offers, proposals, banners, First Steps. The only thing allowed above it is
  // the incomplete-check-in banner, which is the same job already half-done and expiring.
  //
  // Split rather than duplicated: one renderer, two lists, and a session is in exactly one of
  // them. Rendering the card in both places would have given her two check-in buttons for the
  // same visit, which is worse than burying one.
  // v1.107.5 — whose Home she is standing in today: an in-progress visit, or one booked today.
  const visitRecipientIdsToday = [...new Set(sessions.filter((s) => {
    if (!s.careRecipientId) return false;
    if (s.status === 'in_progress') return true;
    if (s.status !== 'confirmed') return false;
    const day = (s.date || s.scheduled_date || '').split('T')[0];
    return day === TimezoneHelper.getToday(s.timezone || TimezoneHelper.DEFAULT_TZ);
  }).map((s) => s.careRecipientId))];

  const upNextSplit = (() => {
    const proposalSessionIds = new Set((data.myProposals || []).filter(p => p.status === 'pending' || p.status === 'expired').map(p => p.sessionId));
    const filtered = upNextSessions.filter(s => !proposalSessionIds.has(s.id));
    const ready = new Set(readyToCheckIn.map(s => s.id));
    return { ready: filtered.filter(s => ready.has(s.id)), rest: filtered.filter(s => !ready.has(s.id)) };
  })();

  const renderUpNext = (list, { pinned, tour }) => {
        if (list.length === 0) return null;


        const readySet = new Set(readyToCheckIn.map(s => s.id));
        const sorted = [...list].sort((a, b) => {
          if (a.status === 'in_progress' && b.status !== 'in_progress') return -1;
          if (b.status === 'in_progress' && a.status !== 'in_progress') return 1;
          const aKey = (a.date || a.scheduled_date || '') + (a.time || a.scheduled_time || '');
          const bKey = (b.date || b.scheduled_date || '') + (b.time || b.scheduled_time || '');
          return aKey.localeCompare(bKey);
        });

        return (
          <div data-tour={tour ? 'up-next' : undefined}
            className={pinned ? 'next-up-hero-shimmer' : undefined}
            style={pinned
              ? { marginBottom: 16, padding: '12px 12px 4px', borderRadius: 14, border: '3px solid var(--color-success)', background: 'var(--bg-surface)' }
              : { marginBottom: 16 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: pinned ? 'var(--color-success)' : 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 10 }}>{pinned ? '\u23F0 Ready to check in' : 'Up Next'}</div>
            {sorted.map(s => {
              const isReady = readySet.has(s.id);
              const isActive = s.status === 'in_progress';
              const sDate = (s.date || s.scheduled_date || '').split('T')[0];
              const tz = s.timezone || TimezoneHelper.DEFAULT_TZ;
              const sessionStartET = TimezoneHelper.buildDateTime(sDate, s.time || s.scheduled_time || '00:00', tz);
              const minsUntil = (sessionStartET.getTime() - TimezoneHelper.realNowMs()) / 60000;
              const dayLabel = TimezoneHelper.getDateLabel(sDate, tz);
              const timeLabel = TimezoneHelper.formatTime(s.time || s.scheduled_time);
              const duration = s.durationHours || s.duration_hours;
              const svcType = s.serviceType || s.service_type;
              const recipName = s.recipientName || s.recipient_name || 'Session';
              const loc = s.location || (s.location_address ? `${s.location_address}, ${s.location_city || ''}` : s.location_city || '');
              const noAddress = !s.hasAddress && s.status === 'confirmed';

              // Countdown label + upcoming check-in state (15-60 min window)
              const isUpcoming = !isReady && !isActive && s.status === 'confirmed' && minsUntil > 0 && minsUntil <= 60;
              const minsUntilCheckIn = Math.max(0, minsUntil - 15); // check-in opens 15 min before session
              const countdownLabel = (() => {
                if (isReady || isActive) return null;
                if (minsUntilCheckIn <= 0) return null;
                const hours = Math.floor(minsUntilCheckIn / 60);
                const mins = Math.round(minsUntilCheckIn % 60);
                if (hours > 0) return `${hours}h ${mins}m until check-in`;
                return `${Math.ceil(minsUntilCheckIn)} min until check-in`;
              })();

              // Styling
              const hasPendingTimeChange = !!s.pendingTimeChangeId;
              const borderColor = hasPendingTimeChange ? 'var(--color-purple)' : isActive ? 'var(--color-warning)' : isReady ? 'var(--accent-color)' : isUpcoming ? 'var(--accent-color)' : noAddress ? 'var(--color-error)' : 'var(--role-color)';
              const borderWidth = hasPendingTimeChange ? 3 : isActive || isReady ? 3 : isUpcoming ? 2 : 2;
              const bgStyle = hasPendingTimeChange ? 'linear-gradient(135deg, var(--color-purple-bg) 0%, var(--bg-card) 100%)' : isActive ? 'linear-gradient(135deg, var(--color-warning-bg) 0%, var(--bg-card) 100%)' : isReady ? 'linear-gradient(135deg, var(--color-warning-bg) 0%, var(--bg-card) 100%)' : 'var(--bg-card)'; // v1.141.2 — theme colours (was white in dark mode)
              const shadow = hasPendingTimeChange ? '0 2px 12px rgba(123, 31, 162, 0.15)' : (isReady || isActive) ? '0 2px 12px rgba(232, 114, 74, 0.15)' : '0 1px 4px rgba(0,0,0,0.06)';

              return (
                <div key={s.id} className="card" onClick={(e) => {
                  if (e.target.tagName === 'BUTTON') return;
                  if (s.id) setVisitDetailSessionId(s.id);
                }} style={{
                  marginBottom: 10, padding: '16px 18px', cursor: 'pointer',
                  border: `${borderWidth}px solid ${borderColor}`,
                  borderRadius: 12,
                  background: bgStyle,
                  boxShadow: shadow,
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                    <div style={{ flex: 1, minWidth: '180px' }}>
                      {isActive && (() => {
                        // v1.105.33 — the SCHEDULED end, not check-in + booked hours. The
                        // caregiver's own card is where this matters most: it should show
                        // the time the family is expecting them to finish, not a finish
                        // line that quietly slid because they arrived late. Pay is
                        // unaffected — that is computed server-side from real check-in and
                        // check-out, in 15-minute blocks.
                        const endMs = sessionStartET.getTime() + ((duration || 2) * 3600000);
                        const leftMs = endMs - Date.now();
                        const totalSec = Math.max(0, Math.floor(leftMs / 1000));
                        const hrs = Math.floor(totalSec / 3600);
                        const mins = Math.floor((totalSec % 3600) / 60);
                        const remainLabel = leftMs > 0 ? (hrs > 0 ? `${hrs}h ${mins}m remaining` : `${mins}m remaining`) : 'Expected end time passed';
                        const isPast = leftMs <= 0;
                        return React.createElement(React.Fragment, null,
                          React.createElement('div', { style: { fontSize: 11, fontWeight: 700, color: 'var(--color-warning)', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 2 } }, 'In Progress Now'),
                          React.createElement('span', { style: {
                            display: 'inline-block', fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 6, marginBottom: 4,
                            color: isPast ? 'var(--color-error)' : 'var(--role-color)',
                            background: isPast ? 'var(--color-error-bg)' : 'var(--color-success-bg)',
                          }}, remainLabel)
                        );
                      })()}
                      {isReady && !isActive && <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent-color)', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 3 }}>Ready to Check In</div>}
                      {countdownLabel && <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--accent-color)', marginBottom: 3 }}>{countdownLabel}</div>}
                      {hasPendingTimeChange && (
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-purple)', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 2 }}>
                          ⏰ Time Change Requested
                        </div>
                      )}
                      <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>{recipName}</div>
                      {hasPendingTimeChange && s.tcProposedTime ? (
                        <>
                          <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>
                            {dayLabel}{timeLabel ? ` at ${timeLabel}` : ''}{duration ? ` \u2022 ${duration}hr` : ''}{svcType ? ` \u2022 ${formatServiceType(svcType)}` : ''}
                          </div>
                          {/* v1.123.0 — was "at ~~9:00 AM~~ 9:00 AM": the start struck through and printed again
                              when only the length changed. Now the change in words, from the shared describer. */}
                          <div style={{ fontSize: 13, color: 'var(--color-purple)', fontWeight: 700, marginTop: 2 }}>
                            {(() => {
                              const c = TimeChange.describe({ fromTime: s.time || s.scheduled_time, fromHours: duration, toTime: s.tcProposedTime, toHours: s.tcProposedDuration || duration, fromDate: sDate, toDate: s.tcProposedDate || sDate });
                              return `${s.tcProposedBy === 'caregiver' ? 'You asked to' : 'The family asked to'} ${c.phrase || 'change the time'}`;
                            })()}
                          </div>
                        </>
                      ) : (
                        <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>
                          {dayLabel}{timeLabel ? ` at ${timeLabel}` : ''}{duration ? ` \u2022 ${duration}hr` : ''}{svcType ? ` \u2022 ${formatServiceType(svcType)}` : ''}
                        </div>
                      )}
                      {loc ? (
                        <a href={`https://maps.google.com/?q=${encodeURIComponent(loc)}`} target="_blank" rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          style={{ display: 'block', fontSize: 12, color: 'var(--role-color)', marginTop: 2, textDecoration: 'none' }}>
                          {'\uD83D\uDCCD'} {loc}
                        </a>
                      ) : noAddress ? (
                        <div style={{ fontSize: 12, color: 'var(--color-error)', marginTop: 2, fontWeight: 600 }}>{'\u26A0\uFE0F'} No care address on file</div>
                      ) : null}
                      {isActive && s.instructionsNeedAck && s.specialInstructions ? (
                        // v1.109.6 — the family changed the instructions after she checked in (or
                        // she checked in on a version that has since changed). Loud, and it stays
                        // until she says she has read them.
                        <div data-testid="active-instructions-ack" onClick={(e) => e.stopPropagation()}
                          style={{ marginTop: 10, padding: 12, borderRadius: 10, border: '2px solid var(--color-warning)', background: 'var(--bg-highlight)', cursor: 'default' }}>
                          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-warning)', textTransform: 'uppercase', letterSpacing: '0.4px', marginBottom: 6 }}>{'\u{1F4CB}'} New instructions from the family</div>
                          <div style={{ fontSize: 14, color: 'var(--text-primary)', whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>{linkify(s.specialInstructions)}</div>
                          <button disabled={ackingInstructionsId === s.id}
                            onClick={(e) => { e.stopPropagation(); acknowledgeInstructions(s); }}
                            style={{ marginTop: 10, width: '100%', minHeight: 44, borderRadius: 10, border: 'none', background: 'var(--role-color)', color: 'var(--text-on-primary)', fontWeight: 700, fontSize: 14, cursor: 'pointer', opacity: ackingInstructionsId === s.id ? 0.6 : 1 }}>
                            {ackingInstructionsId === s.id ? 'Saving…' : "I've read these"}
                          </button>
                        </div>
                      ) : s.specialInstructions ? (
                        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4, fontStyle: 'italic' }}>{linkify(s.specialInstructions)}</div>
                      ) : null}
                      {/* View Care Profile toggle */}
                      <button onClick={(e) => {
                        e.stopPropagation();
                        if (expandedProfileId === s.id) {
                          setExpandedProfileId(null);
                        } else {
                          setExpandedProfileId(s.id);
                          if (!profileBriefings[s.id]) {
                            setProfileLoading(s.id);
                            apiFetch('/api/sessions/' + s.id + '/care-briefing')
                              .then(r => r?.ok ? r.json() : null)
                              .then(d => { if (d) setProfileBriefings(prev => ({...prev, [s.id]: d})); })
                              .catch(err => console.warn('Profile fetch failed:', err))
                              .finally(() => setProfileLoading(null));
                          }
                        }
                      }} style={{
                        marginTop: 8, padding: '4px 10px', background: 'transparent', border: '1px solid #ddd',
                        borderRadius: 6, fontSize: 11, fontWeight: 600, color: 'var(--role-color)', cursor: 'pointer',
                      }}>{expandedProfileId === s.id ? 'Hide Care Profile' : 'View Care Profile'}</button>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
                      {(s.caregiverPayout > 0 || s.estimatedCost > 0) && (
                        <div style={{ fontSize: 20, fontWeight: 800, color: 'var(--role-color)' }}>
                          ${(s.caregiverPayout || parseFloat(s.estimatedCost) || 0).toFixed(2)}
                        </div>
                      )}
                      {isActive && (<>
                        {/* ─── v1.106.41 — step out, and come back ───
                            Pete: "It's possible that Tina will take a job, need to leave for
                            a couple hours, maybe come back... part of the intent here is that
                            caregivers have a little bit more flexibility in their own
                            schedule." Above Check Out, and visually quieter than it, because
                            these are different things: one pauses the visit, one ends it. */}
                        <button onClick={() => toggleBreak(s)} disabled={breakBusy === s.id} style={{
                          padding: '10px 18px',
                          background: s.onBreak ? 'var(--color-success)' : 'var(--bg-surface)',
                          color: s.onBreak ? 'var(--text-on-primary)' : 'var(--text-primary)',
                          border: s.onBreak ? 'none' : '1px solid var(--border-color)',
                          borderRadius: 10, fontSize: 14, fontWeight: 600,
                          cursor: breakBusy === s.id ? 'default' : 'pointer',
                          opacity: breakBusy === s.id ? 0.6 : 1, whiteSpace: 'nowrap',
                        }}>
                          {breakBusy === s.id ? '…' : s.onBreak ? "\u21A9 I'm back" : '\u23F8 Step out'}
                        </button>
                        {s.onBreak && (
                          <div style={{ fontSize: 11, color: 'var(--text-muted)', textAlign: 'right', maxWidth: 190 }}>
                            Paused{s.breakStartedAt ? ` since ${TimezoneHelper.formatTimestamp(s.breakStartedAt, s.timezone, { hour: 'numeric', minute: '2-digit' }) || ''}` : ''}
                          </div>
                        )}
                        <button onClick={() => beginCheckOut(s, () => {
                          setCheckOutMood([]);
                          setCheckOutTags([]);
                          setCheckOutCareFeedback('');
                          setCheckOutServiceFeedback('');
                          setCheckOutSummary('');
                          setCheckOutPhotos([]);
                          setCheckOutPhotoUrls(prev => { prev.forEach(u => URL.revokeObjectURL(u)); return []; });
                          setEarlyDepartureReason('');
                          setEarlyDepartureAcked(false);
                          setCheckOutSession(s);
                        })} style={{
                          padding: '10px 22px', background: 'var(--color-error)', color: 'var(--text-on-primary)', border: 'none',
                          borderRadius: '10px', fontSize: '14px', fontWeight: 600, cursor: 'pointer',
                          boxShadow: '0 2px 8px rgba(198,40,40,0.3)', whiteSpace: 'nowrap',
                        }}>Check Out</button>
                        {/* Nobody Home removed from post-check-in — moved to pre-check-in block below */}
                      </>)}
                      {isReady && !isActive && !s.family_no_show && (
                          <button onClick={async () => {
                            if (!confirm('Flag that nobody is home? You will need to wait 30 minutes before checking out for full pay.')) return;
                            try {
                              const r = await apiFetch(`/api/accountability/family-no-show/${s.id}`, { method: 'POST' });
                              if (r?.ok) {
                                const d = await r.json();
                                showToast(d.message || 'Family no-show flagged. Wait 30 minutes.', 'info');
                                // Refresh data
                                try { const dr = await apiFetch('/api/dashboard'); if (dr?.ok) setData(await dr.json()); } catch {}
                              } else {
                                const err = await r?.json().catch(() => ({}));
                                showToast(err?.error || 'Failed to flag no-show', 'error');
                              }
                            } catch { showToast('Network error', 'error'); }
                          }} style={{
                            padding: '8px 14px', background: 'var(--color-warning-bg)', color: 'var(--color-warning)', border: '1px solid #ffcc80',
                            borderRadius: '10px', fontSize: '12px', fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap',
                          }}>Nobody Home</button>
                      )}
                      {isReady && !isActive && (
                        <button onClick={async () => {
                          // v1.106.48 — the mood question left check-in; nothing to reset here any more.
                          setCheckInNotes(null);
                          setCheckInLocation(null);
                          setLocationError(null);
                          setBriefingData(null);
                          setBriefingAcked(false);
                          setInstructionsAcked(false);
                          setCheckInStep('briefing');
                          setBriefingLoading(true);
                          // Start geolocation early (skip in test mode)
                          if (window.getImpersonationToken && window.getImpersonationToken()) {
                            setCheckInLocation({ lat: 0, lng: 0, accuracy: 0, testMode: true });
                          } else {
                            // v1.105.54 — plugin-first; see getDeviceLocation.
                            getDeviceLocation({ timeoutMs: 8000 }).then(({ pos, reason }) => {
                              if (pos) {
                                setCheckInLocation({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy });
                              } else {
                                setLocationError(reason === 'denied'
                                  ? 'Location is off for InPlace — turn it on in Settings to record your arrival.'
                                  : "Couldn't get your location. You can still check in.");
                              }
                            });
                          }
                          setCheckInSession(s);
                          // Fetch care briefing
                          try {
                            const bRes = await apiFetch('/api/sessions/' + s.id + '/care-briefing');
                            if (bRes?.ok) {
                              setBriefingData(await bRes.json());
                            }
                          } catch (e) { console.warn('Briefing fetch failed:', e); }
                          setBriefingLoading(false);
                        }} style={{
                          padding: '10px 22px', background: 'var(--accent-color)', color: 'var(--text-on-primary)', border: 'none',
                          borderRadius: '10px', fontSize: '14px', fontWeight: 600, cursor: 'pointer',
                          boxShadow: '0 2px 8px rgba(232,114,74,0.3)', whiteSpace: 'nowrap',
                        }}>Check In Now</button>
                      )}
                      {/* On My Way button — show for upcoming confirmed sessions that haven't been signaled */}
                      {(isUpcoming || isReady) && !isActive && s.status === 'confirmed' && !onMyWaySent[s.id] && !s.on_my_way_at && (
                        <button
                          disabled={onMyWaySending === s.id}
                          onClick={async (e) => {
                            e.stopPropagation();
                            setOnMyWaySending(s.id);
                            try {
                              // Get current location for ETA calculation
                              let body = {};
                              try {
                                // v1.105.54 — plugin-first, and it always settles.
                                const { pos } = await getDeviceLocation({ timeoutMs: 5000 });
                                if (pos) body = { lat: pos.coords.latitude, lng: pos.coords.longitude };
                              } catch {} // location optional — still send on-my-way
                              const r = await apiFetch(`/api/sessions/${s.id}/on-my-way`, {
                                method: 'PUT',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify(body),
                              });
                              if (r?.ok) {
                                setOnMyWaySent(prev => ({ ...prev, [s.id]: true }));
                                showToast('Care team notified — you\'re on your way!', 'success');
                                // Open maps for directions
                                if (loc) {
                                  openExternalUrl(`https://maps.google.com/?q=${encodeURIComponent(loc)}&navigate=yes`); // v1.105.49
                                }
                              } else {
                                const err = await r?.json().catch(() => ({}));
                                showToast(err?.error || 'Failed to send', 'error');
                              }
                            } catch { showToast('Network error', 'error'); }
                            setOnMyWaySending(null);
                          }}
                          style={{
                            padding: '8px 16px', background: 'linear-gradient(135deg, #1b6b5a, #2a9d8f)', color: '#fff', border: 'none',
                            borderRadius: '10px', fontSize: '13px', fontWeight: 600, cursor: 'pointer',
                            boxShadow: '0 2px 8px rgba(27,107,90,0.3)', whiteSpace: 'nowrap',
                            display: 'flex', alignItems: 'center', gap: 6,
                            opacity: onMyWaySending === s.id ? 0.6 : 1,
                          }}>
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <polygon points="3 11 22 2 13 21 11 13 3 11"></polygon>
                          </svg>
                          {onMyWaySending === s.id ? 'Sending...' : 'On My Way'}
                        </button>
                      )}
                      {(onMyWaySent[s.id] || s.on_my_way_at) && !isActive && (
                        <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--color-success)', display: 'flex', alignItems: 'center', gap: 4 }}>
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="20 6 9 17 4 12"></polyline></svg>
                          En route
                        </span>
                      )}
                      {isUpcoming && (
                        <button disabled style={{
                          padding: '10px 22px', background: 'var(--bg-primary)', color: 'var(--text-muted)', border: '1px solid #ddd',
                          borderRadius: '10px', fontSize: '14px', fontWeight: 600, cursor: 'default',
                          whiteSpace: 'nowrap',
                        }}>Check in {Math.ceil(minsUntilCheckIn)} min</button>
                      )}
                      {s.status === 'confirmed' && !hasPendingTimeChange && !isReady && !isActive && (
                        <button onClick={(e) => { e.stopPropagation(); setTimeChangeModal({ sessionId: s.id, session: { id: s.id, date: sDate, time: s.time, durationHours: duration, recipientName: recipName, timezone: tz } }); }}
                          style={{ padding: '3px 8px', borderRadius: 6, border: '1px solid var(--color-purple)', background: 'var(--color-purple-bg)', color: 'var(--color-purple)', fontSize: 10, fontWeight: 600, cursor: 'pointer' }}>
                          Change visit
                        </button>
                      )}
                      {hasPendingTimeChange && (
                        <button onClick={async (e) => {
                          e.stopPropagation();
                          try {
                            const r = await apiFetch(`/api/sessions/${s.id}/time-change`);
                            if (r?.ok) { const d = await r.json(); setTimeChangeProposal({ ...d.proposal, session: s }); }
                          } catch {}
                        }}
                          style={{ padding: '3px 8px', borderRadius: 6, border: 'none', background: 'var(--color-purple)', color: 'var(--text-on-primary)', fontSize: 10, fontWeight: 700, cursor: 'pointer', animation: 'pulse 2s infinite' }}>
                          Review Change
                        </button>
                      )}
                      {s.status === 'payment_hold' && (
                        <span style={{
                          padding: '5px 12px', borderRadius: 10, fontSize: 11, fontWeight: 600,
                          background: '#fff3e0', color: '#e65100',
                        }}>On Hold — Payment</span>
                      )}
                      {!isReady && !isActive && !isUpcoming && s.status !== 'payment_hold' && (
                        <span style={{
                          padding: '5px 12px', borderRadius: 10, fontSize: 11, fontWeight: 600,
                          background: s.status === 'confirmed' ? 'var(--color-success-bg)' : 'var(--color-warning-bg)',
                          color: s.status === 'confirmed' ? 'var(--color-success)' : 'var(--color-warning)',
                          textTransform: 'capitalize',
                        }}>{s.status}</span>
                      )}
                    </div>
                  </div>
                  {/* v1.126.1 — mileage for this visit; draws nothing unless the family turned it on */}
                  {isActive && typeof VisitMileageCard !== 'undefined' && (
                    <VisitMileageCard sessionId={s.id} recipientId={s.careRecipientId} recipientName={(recipName || '').split(' ')[0]} />
                  )}
                  {/* Expandable Care Profile */}
                  {expandedProfileId === s.id && (
                    <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid #eee' }}>
                      {profileLoading === s.id && <div style={{ fontSize: 12, color: 'var(--text-tertiary)', padding: '8px 0' }}>Loading care profile...</div>}
                      {profileBriefings[s.id] && (() => {
                        const pb = profileBriefings[s.id];
                        return (
                          <div style={{ fontSize: 12, lineHeight: 1.5 }}>
                            {pb.isExperienced && <div style={{ fontSize: 11, color: 'var(--role-color)', fontWeight: 600, marginBottom: 6 }}>{'\u2705'} You've cared for {pb.recipientName} {pb.visitCount} time{pb.visitCount != 1 ? 's' : ''}</div>}
                            {pb.caregiverBriefing && (
                              <div style={{ padding: '8px 10px', background: 'var(--bg-elevated)', borderLeft: '3px solid #e8724a', borderRadius: 4, marginBottom: 8, color: 'var(--text-secondary)', whiteSpace: 'pre-line' }}>
                                {pb.caregiverBriefing}
                              </div>
                            )}
                            {pb.healthConditions && pb.healthConditions.length > 0 && (
                              <div style={{ marginBottom: 6 }}>
                                <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>Health: </span>
                                {pb.healthConditions.map((c, i) => (
                                  <span key={i} style={{ background: 'var(--color-warning-bg)', color: 'var(--color-warning)', padding: '1px 6px', borderRadius: 8, fontSize: 10, fontWeight: 600, marginRight: 4 }}>{c}</span>
                                ))}
                              </div>
                            )}
                            {pb.medications && pb.medications.length > 0 && (
                              <div style={{ marginBottom: 6 }}>
                                <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>Medications: </span>
                                <span style={{ color: 'var(--text-secondary)' }}>{pb.medications.join(', ')}</span>
                              </div>
                            )}
                            {pb.foodAllergies && (
                              <div style={{ marginBottom: 6 }}>
                                <span style={{ fontWeight: 600, color: 'var(--color-error)' }}>Allergies: </span>
                                <span style={{ color: 'var(--color-error)' }}>{pb.foodAllergies}</span>
                              </div>
                            )}
                            {pb.recentMoods && pb.recentMoods.length > 0 && (
                              <div style={{ marginBottom: 4 }}>
                                <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>Recent moods: </span>
                                {pb.recentMoods.slice(0, 3).map((m, i) => (
                                  <span key={i} style={{ fontSize: 11, color: 'var(--text-secondary)', marginRight: 6 }}>{m.arrivalMood}{'\u2192'}{m.departureMood}</span>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  )}

                  {/* ─── v1.154.0 — the hand-off: asked 15 minutes before the end ───
                      v1.175.0 — and offered for the WHOLE visit whenever someone is booked after
                      her within a day (handoffNextName). Tina couldn't find a way to leave one. */}
                  {isActive && (s.handoffAsked || s.handoffNextName) && !s.handoffWritten && (
                    <button data-testid="handoff-ask" onClick={(e) => { e.stopPropagation(); setHandoffFor({ s, then: null }); }}
                      style={{
                        marginTop: 10, width: '100%', minHeight: 48, padding: '10px 14px', borderRadius: 12, textAlign: 'left', cursor: 'pointer',
                        border: '1.5px solid var(--role-color)', background: 'var(--bg-teal-light)', color: 'var(--text-primary)',
                        font: 'inherit', fontSize: 14, fontWeight: 700,
                      }}>
                      {s.handoffNextName ? `Leave a hand-off note for ${s.handoffNextName}` : `Someone else is next ${'\u2014'} leave a hand-off note`} {'›'}
                    </button>
                  )}
                  {/* v1.156.0 — Pete: "if she was awake from 2 to 5 AM...Tina should know that when
                      she checks in." From the InPlace Hub, only where the family signed for it. */}
                  {data && data.nightNotes && data.nightNotes[s.careRecipientId] && (
                    <div data-testid="night-note" style={{ marginTop: 10, padding: '10px 12px', borderRadius: 12, background: 'var(--bg-surface)', border: '1px solid var(--border-color)', fontSize: 14, color: 'var(--text-primary)', lineHeight: 1.4 }}>
                      <span aria-hidden="true">{'\u{1F319}'}</span> {data.nightNotes[s.careRecipientId]}
                    </div>
                  )}
                  {/* The one left for this visit, before she checks in */}
                  {!isActive && s.incomingHandoff && !s.incomingHandoff.readAt && typeof HandoffIncoming !== 'undefined' && (
                    <div style={{ marginTop: 10 }} onClick={(e) => e.stopPropagation()}>
                      <HandoffIncoming sessionId={s.id} timezone={s.timezone} />
                    </div>
                  )}

                  {/* ─── v1.153.3 — she was asleep at check-in; ask now ─── */}
                  {isActive && s.awarenessFollowUpDue && !(awarenessSnooze[s.id] > Date.now()) && (
                    <div data-testid="awareness-followup" style={{
                      marginTop: 10, padding: '12px 14px', borderRadius: 12,
                      border: '1.5px solid var(--role-color)', background: 'var(--bg-teal-light)',
                    }}>
                      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>
                        {recipName
                          ? `${recipName.split(' ')[0]} was asleep when you arrived. Does ${recipName.split(' ')[0]} know you’re here now?`
                          : 'Asleep when you arrived. Do they know you’re here now?'}
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
                        {[
                          { key: 'yes', label: 'Yes, they know I’m here' },
                          { key: 'asleep', label: 'Still asleep — ask me again in 30 min' },
                          { key: 'no', label: 'They seem unaware of my visit' },
                        ].map((o) => (
                          <button key={o.key} disabled={savingAwareness}
                            onClick={(e) => { e.stopPropagation(); answerAwareness(s.id, o.key); }}
                            style={{
                              minHeight: 44, borderRadius: 9, cursor: 'pointer', font: 'inherit', fontSize: 13.5, fontWeight: 600, textAlign: 'left', padding: '0 12px',
                              border: o.key === 'yes' ? 'none' : '1.5px solid var(--border-color)',
                              background: o.key === 'yes' ? 'var(--role-color)' : 'var(--bg-card)',
                              color: o.key === 'yes' ? 'var(--text-on-primary)' : 'var(--text-primary)',
                            }}>
                            {o.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* ─── v1.106.48 — the settled-in question ───
                      Pete: "There needs to be a mechanism to have the caregiver leave feedback
                      on found condition 15 minutes after start." The push at fifteen minutes is
                      the nudge; this is where the answer goes, and it keeps offering until she
                      actually answers — a notification she swiped away must not take the
                      question with it. */}
                  {isActive && s.conditionReadDue && (
                    <div style={{
                      marginTop: 10, padding: '12px 14px', borderRadius: 12,
                      border: '1.5px solid var(--role-color)', background: 'var(--bg-teal-light)',
                    }}>
                      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>
                        How did you find {recipName ? recipName.split(' ')[0] : 'them'}?
                      </div>
                      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                        Now that you{'\u2019'}ve been there a bit. Pick as many as fit.
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, marginTop: 10 }}>
                        {CONDITION_FACES.map((m) => {
                          const on = conditionFor === s.id && conditionMood.includes(m.key);
                          return (
                            <button key={m.key} onClick={(e) => {
                              e.stopPropagation();
                              // Switching sessions clears the selection rather than carrying
                              // one visit's answer onto another.
                              if (conditionFor !== s.id) { setConditionFor(s.id); setConditionMood([m.key]); return; }
                              setConditionMood((prev) => prev.includes(m.key) ? prev.filter((k) => k !== m.key) : [...prev, m.key]);
                            }} style={{
                              display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4,
                              padding: '10px 4px', borderRadius: 10, cursor: 'pointer',
                              border: on ? '2px solid var(--color-success)' : '2px solid var(--border-light)',
                              background: on ? 'var(--color-success-bg)' : 'var(--bg-card)',
                            }}>
                              <span style={{ fontSize: 22 }} aria-hidden="true">{m.emoji}</span>
                              <span style={{ fontSize: 9.5, fontWeight: 500, color: on ? 'var(--color-success)' : 'var(--text-muted)' }}>{m.label}</span>
                            </button>
                          );
                        })}
                      </div>
                      <button
                        onClick={(e) => { e.stopPropagation(); saveCondition(s.id); }}
                        disabled={savingCondition || conditionFor !== s.id || conditionMood.length === 0}
                        style={{
                          width: '100%', minHeight: 44, marginTop: 10, borderRadius: 9, border: 'none',
                          font: 'inherit', fontWeight: 700, fontSize: 13.5,
                          background: (conditionFor === s.id && conditionMood.length > 0) ? 'var(--role-color)' : 'var(--border-light)',
                          color: (conditionFor === s.id && conditionMood.length > 0) ? 'var(--text-on-primary)' : 'var(--text-muted)',
                          cursor: (conditionFor === s.id && conditionMood.length > 0) ? 'pointer' : 'default',
                          opacity: savingCondition ? 0.6 : 1,
                        }}>
                        {savingCondition ? 'Saving\u2026' : 'Save'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        );
  };

  return (
    <div>
      {/* Push notification prompt — shows if not yet enabled */}
      {typeof NotificationPrompt !== 'undefined' && React.createElement(NotificationPrompt, null)}
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
        <div>
          <h1 className="greeting" style={{ marginBottom: '4px' }}>Welcome, {(profile.name || 'Caregiver').split(' ')[0]}!</h1>
          <div style={{ color: 'var(--text-secondary)', fontSize: '14px' }}>
            {editingLocation ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginTop: '4px' }}>
                <input type="text" value={locCity} onChange={(e) => setLocCity(e.target.value)} placeholder="City" style={{ width: '120px', padding: '4px 8px', border: '1px solid #ccc', borderRadius: '6px', fontSize: '13px' }} />
                <select value={locState} onChange={(e) => setLocState(e.target.value)} style={{ padding: '4px 6px', border: '1px solid #ccc', borderRadius: '6px', fontSize: '13px' }}>
                  <option value="">State</option>
                  {['AL','AK','AZ','AR','CA','CO','CT','DE','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY','DC'].map(s => <option key={s} value={s}>{s}</option>)}
                </select>
                <input type="text" value={locZip} onChange={(e) => setLocZip(e.target.value)} placeholder="Zip" maxLength={10} style={{ width: '80px', padding: '4px 8px', border: '1px solid #ccc', borderRadius: '6px', fontSize: '13px' }} />
                <button onClick={saveWorkLocation} disabled={locSaving} style={{ padding: '4px 10px', background: 'var(--role-color)', color: 'var(--text-on-primary)', border: 'none', borderRadius: '6px', fontSize: '12px', fontWeight: 600, cursor: 'pointer', opacity: locSaving ? 0.6 : 1 }}>{locSaving ? '...' : 'Save'}</button>
                <button onClick={() => setEditingLocation(false)} style={{ padding: '4px 8px', background: 'none', border: '1px solid #ccc', borderRadius: '6px', fontSize: '12px', color: 'var(--text-secondary)', cursor: 'pointer' }}>Cancel</button>
              </div>
            ) : (profile.city && profile.state) ? (
              <span>
                <span onClick={() => { setLocCity(profile.city || ''); setLocState(profile.state || ''); setLocZip(profile.zip || ''); setEditingLocation(true); }} style={{ cursor: 'pointer', borderBottom: '1px dashed #999' }} title="Click to edit work location">
                  {profile.city}, {profile.state}{profile.zip ? ` ${profile.zip}` : ''}
                </span>
                {profile.specialties?.length > 0 && <span> &bull; {profile.specialties.join(', ')}</span>}
              </span>
            ) : (
              <span>
                <span onClick={() => { setLocCity(''); setLocState(''); setLocZip(''); setEditingLocation(true); }} style={{ cursor: 'pointer', color: 'var(--accent-color)', fontWeight: 600, borderBottom: '1px dashed #e8724a' }}>
                  + Set your work location
                </span>
                {profile.specialties?.length > 0 && <span> &bull; {profile.specialties.join(', ')}</span>}
              </span>
            )}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div style={{
            padding: '6px 14px',
            background: profile.isAvailable ? 'var(--color-success-bg)' : 'var(--color-error-bg)',
            color: profile.isAvailable ? 'var(--color-success)' : 'var(--color-error)',
            borderRadius: '20px', fontSize: '13px', fontWeight: 600,
          }}>
            {profile.isAvailable ? 'Available' : 'Unavailable'}
          </div>
          <div style={{ textAlign: 'right' }}>
            <div onClick={() => { setShowReviews(true); fetchReviews(); }} style={{ fontSize: '20px', fontWeight: 700, color: 'var(--role-color)', cursor: 'pointer' }} title="View reviews">⭐ {profile.rating || '—'}</div>
            <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{profile.reviewCount || 0} reviews</div>
          </div>
        </div>
      </div>
      {/* v1.146.0 — an update from InPlace (tip / news), pinned until she says Got it */}
      {!profile.isDemo && typeof CaregiverUpdateCard !== 'undefined' && <CaregiverUpdateCard />}
      {/* ── INCOMPLETE CHECK-IN BANNER ── */}
      {incompleteCheckIn && (() => {
        const elapsed = Math.floor((Date.now() - incompleteCheckIn.startedAt) / 60000);
        const remaining = Math.max(0, 30 - elapsed);
        const sess = incompleteCheckIn.session;
        const recipName = (sess.recipientName || sess.recipient_name || 'Care Session');
        return (
          <div onClick={() => {
            // Resume the check-in flow
            setCheckInSession(incompleteCheckIn.session);
            setIncompleteCheckIn(null);
          }} style={{
            margin: '0 0 12px 0', padding: '14px 16px', borderRadius: 12, cursor: 'pointer',
            background: 'linear-gradient(135deg, rgba(239,68,68,0.08), rgba(234,179,8,0.06))',
            border: '1px solid rgba(239,68,68,0.25)',
            display: 'flex', alignItems: 'center', gap: 12,
          }}>
            <span style={{ fontSize: 24, flexShrink: 0 }}>🚨</span>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--color-error)', marginBottom: 2 }}>
                Check-in incomplete for {recipName}
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 6 }}>
                You haven't finished checking in
                <span style={{
                  display: 'inline-flex', alignItems: 'center', gap: 3, padding: '2px 6px',
                  borderRadius: 6, fontSize: 11, fontWeight: 700,
                  background: remaining <= 10 ? 'rgba(239,68,68,0.15)' : 'rgba(234,179,8,0.15)',
                  color: remaining <= 10 ? 'var(--color-error)' : 'var(--color-warning)',
                  animation: remaining <= 10 ? 'incompleteCheckInPulse 2s infinite' : 'none',
                }}>⏱ No-show in {remaining} min</span>
              </div>
            </div>
            <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--color-success)', whiteSpace: 'nowrap' }}>Finish →</span>
          </div>
        );
      })()}

      {/* ── v1.106.23 — pinned above everything: see upNextSplit ── */}
      {renderUpNext(upNextSplit.ready, { pinned: true, tour: upNextSplit.rest.length === 0 })}

      {/* ── v1.107.5 — today's appointments and tasks for the people she is with today ── */}
      {typeof CaregiverTodayAtVisit !== 'undefined' && (
        <CaregiverTodayAtVisit recipientIds={visitRecipientIdsToday} />
      )}

      {/* ── v1.109.9 — a late cancellation she is owed for. Only that kind: the rest of the
          Needs-you card is the family's home, and this screen has its own. Opening it opens
          the root fee sheet, where she can waive it. ── */}
      {typeof AttentionCard !== 'undefined' && (
        <AttentionCard only={['cancelFee', 'timeChange', 'timeChangeSent']} onNavigate={(p) => { if (window.__navigateTo) window.__navigateTo(p); }} />
      )}

      {/* ─── Needs your attention: a care-team invite (v1.105.82) ─── */}
      {/*
          Top of the feed, above everything including First Steps, and it does not go away
          until she acts on it. Pete: "needs to be a lingering TOP OF THE FEED NEEDS YOUR
          ATTENTION step". The equivalent banner has existed on Dashboard since care teams
          shipped — but Dashboard is the FAMILY home screen, and a caregiver never sees it.
      */}
      {pendingInvites.map((inv) => (
        <div key={inv.id} style={{
          marginBottom: 16, padding: '14px 16px', borderRadius: 12,
          background: 'var(--color-warning-bg)', border: '1px solid var(--color-warning)',
        }}>
          <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: 0.4, color: 'var(--text-brown)', marginBottom: 5 }}>
            NEEDS YOUR ATTENTION
          </div>
          <div style={{ fontSize: 14.5, fontWeight: 700, color: 'var(--text-primary)', lineHeight: 1.4 }}>
            {inv.inviter_first_name || 'Someone'} invited you to {inv.recipient_first_name ? `${inv.recipient_first_name}'s` : 'a'} care team
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 4, lineHeight: 1.5 }}>
            You{'\u2019'}ll be able to see what you{'\u2019'}ve been given access to, and nothing else.
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <button onClick={() => acceptInvite(inv)} disabled={acceptingInviteId === inv.id}
              style={{ flex: 1, padding: '10px', background: 'var(--role-color)', color: 'var(--text-on-primary)', border: 'none', borderRadius: 9, fontSize: 13.5, fontWeight: 700, cursor: acceptingInviteId === inv.id ? 'wait' : 'pointer' }}>
              {acceptingInviteId === inv.id ? 'Joining\u2026' : 'Accept invitation'}
            </button>
          </div>
        </div>
      ))}

      {/* v1.129.0 — the "home hub" banner is gone; the Get Ready card says what is next. */}

      {/* Milestone Celebration Banner */}
      {unackedMilestones.length > 0 && (() => {
        const ms = unackedMilestones[0];
        const milestoneLabels = { 10: 'First 10 Sessions!', 25: '25 Sessions!', 50: '50 Sessions!', 100: 'Century Club!', 250: '250 Sessions!', 500: '500 Sessions!' };
        const milestoneEmojis = { 10: '\u{1F389}', 25: '\u{1F31F}', 50: '\u{1F525}', 100: '\u{1F3C6}', 250: '\u{1F48E}', 500: '\u{1F451}' };
        const label = milestoneLabels[ms.milestone_value] || `${ms.milestone_value} Sessions!`;
        const emoji = milestoneEmojis[ms.milestone_value] || '\u{1F389}';
        const handleAck = async () => {
          try {
            await apiFetch(`/api/referrals/milestones/${ms.id}/acknowledge`, { method: 'POST' });
            setUnackedMilestones(prev => prev.filter(m => m.id !== ms.id));
          } catch (e) { console.error('Milestone ack error:', e); }
        };
        return (
          <div style={{
            marginBottom: 16, padding: '18px 20px',
            background: 'var(--color-warning-bg)',
            border: '2px solid #ffa726', borderRadius: 14,
            boxShadow: '0 2px 12px rgba(255,167,38,0.2)',
            textAlign: 'center',
          }}>
            <div style={{ fontSize: 36, marginBottom: 6 }}>{emoji}</div>
            <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--color-warning)', marginBottom: 4 }}>
              {label}
            </div>
            <div style={{ fontSize: 13, color: 'var(--color-warning)', marginBottom: 12 }}>
              Congratulations! You've completed {ms.milestone_value} care sessions on inPlace. Thank you for the incredible work you do.
            </div>
            <button onClick={handleAck} style={{
              padding: '8px 24px', background: 'var(--color-warning)', color: 'var(--text-on-primary)', border: 'none',
              borderRadius: 20, fontSize: 13, fontWeight: 600, cursor: 'pointer',
            }}>Awesome!</button>
          </div>
        );
      })()}

      {/* Status Banner — only shows when there's an actionable status (skip if admin overrode to available) */}
      {!profile.isAvailable && (() => {
        const onboardingDone = profile.onboardingComplete;
        const checkrStatus = profile.checkrStatus;
        const checkrPhase = profile.checkrPhase;
        if (!onboardingDone) return (
          <div className="card" style={{ marginBottom: 16, borderLeft: '4px solid #e8724a', display: 'flex', alignItems: 'center', gap: 12 }}>
            <span style={{ fontSize: 24 }}>⏳</span>
            <div>
              <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--text-primary)' }}>Getting Started</div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>Complete your profile to start receiving care requests.</div>
            </div>
          </div>
        );
        // v1.131.0 — this was `checkrStatus === 'pending'`: the column's default, true of every
        // caregiver before Checkr had ever been contacted, rendered as "in progress". Now only a
        // phase Checkr itself moved us into, with the date Checkr confirmed it.
        if (checkrPhase === 'in_progress') return (
          <div className="card" style={{ marginBottom: 16, borderLeft: '4px solid #f59e0b', display: 'flex', alignItems: 'center', gap: 12 }}>
            <span style={{ fontSize: 24 }}>🔄</span>
            <div>
              <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--text-primary)' }}>Background Check</div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>
                {profile.checkrEvidence && profile.checkrEvidence.submittedAt
                  ? `Checkr confirmed it received your form on ${new Date(profile.checkrEvidence.submittedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}. `
                  : 'Checkr is running your check. '}
                You'll be notified once it's done.
              </div>
            </div>
          </div>
        );
        if (checkrStatus === 'rejected') return (
          <div className="card" style={{
            marginBottom: 16, padding: '16px 18px',
            background: 'var(--bg-error-light)', border: '2px solid #ef5350', borderRadius: 12,
            boxShadow: '0 2px 12px rgba(239,83,80,0.15)',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
              <span style={{ fontSize: 24 }}>{'\u274C'}</span>
              <div>
                <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--color-error)' }}>Background Check Not Approved</div>
                <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>
                  We were unable to approve your account based on your background check results.
                </div>
              </div>
            </div>
            {profile.bgCheckRejectionReason && (
              <div style={{ fontSize: 13, color: 'var(--color-error)', fontWeight: 600, padding: '6px 10px', background: 'var(--color-error-bg)', borderRadius: 8, marginBottom: 6 }}>
                {profile.bgCheckRejectionReason}
              </div>
            )}
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
              If you believe this is an error or would like to provide additional context, please check your Messages — we've sent you details and you can reply to appeal.
            </div>
          </div>
        );
        if (checkrStatus === 'consider') return (
          <div className="card" style={{ marginBottom: 16, borderLeft: '4px solid #f59e0b', display: 'flex', alignItems: 'center', gap: 12 }}>
            <span style={{ fontSize: 24 }}>{'\u26A0\uFE0F'}</span>
            <div>
              <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--color-warning)' }}>Background Check — Action Needed</div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>
                Your background check requires additional information. Please check your email for instructions from Checkr on how to complete the review process.
              </div>
            </div>
          </div>
        );
        if (checkrStatus === 'processing') return (
          <div className="card" style={{ marginBottom: 16, borderLeft: '4px solid #3b82f6', display: 'flex', alignItems: 'center', gap: 12 }}>
            <span style={{ fontSize: 24 }}>🔄</span>
            <div>
              <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--text-primary)' }}>Background Check Processing</div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>Your background check is being processed. This usually takes 2–5 business days.</div>
            </div>
          </div>
        );
        // ─── v1.106.13 — the ten statuses this chain never handled ───
        //
        // Above this line the banner enumerates pending, rejected, consider, processing and
        // disputed, then falls to `return null`. did_not_pass, suspended, adverse_action,
        // canceled, invitation_sent, invitation_expired and the rest rendered NOTHING — a
        // caregiver whose check had failed saw an ordinary hub with no banner at all, while
        // MyAccount showed them a fresh submission form. Phase comes from the server
        // (src/constants/checkrStatus.js) so there is one mapping, not two enumerations.
        if (checkrPhase === 'blocked_pending_review') return (
          <div className="card" style={{ marginBottom: 16, borderLeft: '4px solid #f59e0b', display: 'flex', alignItems: 'center', gap: 12 }}>
            <span style={{ fontSize: 24 }}>{'\u23F8\uFE0F'}</span>
            <div>
              <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--text-primary)' }}>Background Check — Under Review</div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>
                We've paused new work while someone here reviews your check. Nothing is decided and there's nothing you need to do — we'll be in touch.
              </div>
            </div>
          </div>
        );
        if (checkrPhase === 'awaiting_caregiver') return (
          <div className="card" style={{ marginBottom: 16, borderLeft: '4px solid #f59e0b', display: 'flex', alignItems: 'center', gap: 12 }}>
            <span style={{ fontSize: 24 }}>{'\u2709\uFE0F'}</span>
            <div>
              <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--text-primary)' }}>Background Check — Check Your Email</div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>
                Checkr emailed you a link to finish your check. It can't move forward until you complete it.
              </div>
            </div>
          </div>
        );
        if (checkrPhase === 'restartable') return (
          <div className="card" style={{ marginBottom: 16, borderLeft: '4px solid #f59e0b', display: 'flex', alignItems: 'center', gap: 12 }}>
            <span style={{ fontSize: 24 }}>{'\u21BB'}</span>
            <div>
              <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--text-primary)' }}>Background Check — Needs Restarting</div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>
                Your check ended without a result. Start a new one from Account.
              </div>
            </div>
          </div>
        );
        if (checkrStatus === 'disputed') return (
          <div className="card" style={{ marginBottom: 16, borderLeft: '4px solid #8b5cf6', display: 'flex', alignItems: 'center', gap: 12 }}>
            <span style={{ fontSize: 24 }}>{'\u{1F4DD}'}</span>
            <div>
              <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--text-primary)' }}>Background Check — Dispute Under Review</div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>Your dispute is being reviewed by Checkr. We'll notify you when there's an update.</div>
            </div>
          </div>
        );
        return null;
      })()}

      {/* Account Paused Banner — shown when caregiver account is paused (e.g., after no-show) */}
      {profile.accountPaused && (
        <div className="card" style={{
          marginBottom: 16, padding: '16px 18px',
          background: 'var(--bg-error-light)', border: '2px solid #ef5350', borderRadius: 12,
          boxShadow: '0 2px 12px rgba(239,83,80,0.15)',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
            <span style={{ fontSize: 24 }}>{'\u{1F6D1}'}</span>
            <div>
              <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--color-error)' }}>Account Paused</div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>
                Your account has been temporarily paused and you won't appear in job listings.
              </div>
            </div>
          </div>
          {profile.accountPausedReason && (
            <div style={{ fontSize: 13, color: 'var(--color-error)', fontWeight: 600, padding: '6px 10px', background: 'var(--color-error-bg)', borderRadius: 8, marginBottom: 6 }}>
              Reason: {profile.accountPausedReason}
            </div>
          )}
          <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
            An admin will review your account. If you believe this is an error, please contact support.
          </div>
        </div>
      )}

      {/* v1.107.2 — "Add a note" / "Log a visit" for the people whose care team she is on. */}
      {typeof CareTeamQuickActions !== 'undefined' && <CareTeamQuickActions />}
      {/* ─── Getting ready (v1.129.0) ───
          Pete, 11/16, on Ryan's dashboard: "this landing page is a mess. I'm not even sure where
          he's supposed to go other than go to stripe. But his schedule availability, his profile
          fill-out, 2FA and passkey options...I thought we were walking them through this?"
          Approved mockup: claude.ai/artifact/9Y5vtgqQFuSAGUTdMXjgo3

          The v1.105.118 card showed ONE open step and folded the rest into a grey line of names,
          so everything after "Where your pay lands" read as decoration. Now: lead with what the
          steps UNLOCK ("2 steps until you can work for the Ellis family"), give every remaining
          step its own row and button, group the rest by what it is for, and collapse what is
          finished to a line of ticks. Same route (onboardingRoute.js), same four states: an
          unknown step is never drawn as done or as to-do, and work sitting with us is its own
          note, never counted as hers. */}
      {showFirstSteps && (() => {
        const open = hubRoute.current;
        const byId = (id) => hubRoute.items.find((i) => i.id === id) || hubRoute.optional.find((i) => i.id === id) || null;
        const isTodo = (id) => { const it = byId(id); return !!it && it.state === 'todo'; };
        const doneItems = hubRoute.items.filter((i) => i.state === 'done');
        const waitingItems = hubRoute.items.filter((i) => i.state === 'waiting');
        const vouchNames = adminVouches.map((v) => v.familyName).filter(Boolean);
        const vouchedOnly = !profile.isBackgroundChecked && vouchNames.length > 0;
        const workFor = vouchedOnly
          ? (vouchNames.length === 1 ? 'the ' + vouchNames[0] + ' family' : vouchNames.join(' and '))
          : null;

        // What each step is for, in her words. Copy lives here; state lives in the route.
        const COPY = {
          identity: { title: 'A photo of your ID', why: 'Families are inviting you into their home. A selfie and your ID tell them who you are.', time: 'About 2 minutes', cta: 'Start' },
          preferences: { title: 'What care you’re happy to do', why: 'Needed before you can accept a job. Pick what you’ll take on and what you’d rather not.', time: 'About 2 minutes', cta: 'Start' },
          stripe: { title: 'Where your pay lands', why: 'Needed before your first visit. The day before, we hold the family’s card, and that needs somewhere to pay you. Stripe keeps your bank details; InPlace never sees them.', time: 'About 2 minutes', cta: 'Connect bank' },
          'background-check': { title: 'Background check', why: 'Lets any family book you. InPlace pays; it takes 2–5 days once you finish Checkr’s form.', time: null, cta: 'Start' }, // v1.132.0
          'avail-rates': { title: 'When you’re free, and your rate', why: 'Fills your calendar so families know when to ask.', time: 'About 3 minutes', cta: 'Set' },
          photo: { title: 'A photo and a few words about you', why: 'Families want to see who’s coming to their home.', time: 'About 2 minutes', cta: 'Add' },
        };

        // ── Up next: what stands between her and work ──
        // Vouched (or family-brought): her vouching family's jobs need preferences (the claim
        // gate, utils/claimGates.js) and Stripe (the card hold, accountability.js) — not the
        // background check. Otherwise the background check is part of getting booked at all.
        const nextIds = (vouchedOnly ? ['identity', 'preferences', 'stripe'] : ['identity', 'preferences', 'stripe', 'background-check'])
          .filter((id) => isTodo(id));
        const listedIds = ['avail-rates', 'photo'].filter((id) => isTodo(id));
        // Vouched: the real check is still worth doing — it is what opens everyone else's jobs.
        const showBgListed = vouchedOnly && !profile.isBackgroundChecked;
        const securityTodo = isTodo('security');
        // The highlighted step is the route's open one when it is in this group (exactly one open
        // step, property 3), else the first startable step here.
        const firstOpenId = (open && nextIds.includes(open.id)) ? open.id
          : (nextIds.find((id) => { const it = byId(id); return it && !it.blocked; }) || null);
        const doneCount = doneItems.length;

        const rowBtn = (primary) => ({
          minHeight: 44, padding: '0 20px', borderRadius: 10, fontSize: 15, fontWeight: primary ? 700 : 600, cursor: 'pointer',
          border: primary ? 'none' : '1px solid var(--border-color)',
          background: primary ? 'var(--role-color)' : 'transparent',
          color: primary ? 'var(--text-on-primary)' : 'var(--text-primary)', flexShrink: 0,
        });
        const smallRow = (id, title, sub, cta, onClick, disabledLabel) => (
          <div key={id} style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '12px 0', borderTop: '1px solid var(--border-color)' }}>
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>{title}</span>
              <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{sub}</span>
            </div>
            {disabledLabel
              ? <span style={{ fontSize: 13, color: 'var(--text-muted)', padding: '0 4px' }}>{disabledLabel}</span>
              : <button type="button" onClick={onClick} style={{ ...rowBtn(false), minHeight: 40, padding: '0 16px', fontSize: 14 }}>{cta}</button>}
          </div>
        );
        const bgWaiting = bgCheckSubmitted && !profile.isBackgroundChecked;
        // v1.134.0 — what is on the card. Up next is hers until it is done; the rest she may close.
        const mustDo = nextIds.length > 0 || waitingItems.length > 0;
        const showListed = (listedIds.length > 0 || showBgListed) && listedShown;
        const showSecurity = securityTodo && securityShown;
        if (!mustDo && !showListed && !showSecurity) return null;
        const closeBtn = (label, onClose) => (
          <button type="button" aria-label={label} title={label} onClick={onClose} style={{
            background: 'none', border: 'none', padding: 6, margin: '-6px -6px 0 0', cursor: 'pointer',
            color: 'var(--text-muted)', fontSize: 16, lineHeight: 1, minWidth: 32, minHeight: 32, flexShrink: 0,
          }}>{'\u2715'}</button>
        );

        return (
        <div className="ip-get-ready" style={{ display: 'flex', flexDirection: 'column', gap: 16, marginBottom: 20 }}>
          <input type="file" ref={avatarInputRef} accept="image/*" style={{ display: 'none' }} onChange={handleAvatarUpload} />

          {/* Up next */}
          {(nextIds.length > 0 || waitingItems.length > 0) && (
            <section aria-label="Up next" style={{ background: 'var(--bg-surface)', borderRadius: 14, border: '1px solid var(--border-color)', padding: '20px', display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, flex: '1 1 300px' }}>
                  <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.6, textTransform: 'uppercase', color: 'var(--accent-color)' }}>Up next</span>
                  <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--text-primary)', lineHeight: 1.25 }}>
                    {nextIds.length === 0
                      ? 'Nothing else for you to do here — it’s with us'
                      : (nextIds.length === 1 ? '1 step' : nextIds.length + ' steps') + ' until ' + (workFor ? 'you can work for ' + workFor : 'families can book you')}
                  </div>
                  {workFor && (
                    <div style={{ fontSize: 14, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                      {vouchNames.length === 1 ? 'The ' + vouchNames[0] + ' family' : vouchNames.join(' and ')} vouched for you, so you don{'’'}t need a background check to work for them.
                    </div>
                  )}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 5 }}>
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    {doneCount} of {hubRoute.total} done{waitingItems.length > 0 ? '  ·  ' + waitingItems.length + ' with us' : ''}
                  </span>
                  <div style={{ width: 160, height: 6, borderRadius: 3, background: 'var(--border-color)', overflow: 'hidden' }}>
                    <div style={{ width: Math.round(100 * doneCount / Math.max(1, hubRoute.total)) + '%', height: '100%', background: 'var(--color-success)' }} />
                  </div>
                </div>
              </div>

              {nextIds.map((id, n) => {
                const c = COPY[id];
                const it = byId(id);
                const step = firstStepFor(id);
                const isFirst = id === firstOpenId;
                const blocked = it && it.blocked;
                return (
                  <div key={id} className="ip-path-step" style={{
                    display: 'flex', alignItems: 'center', gap: 14, padding: '14px 16px', borderRadius: 12, flexWrap: 'wrap',
                    background: 'var(--bg-secondary)', border: '1px solid ' + (isFirst ? 'var(--role-color)' : 'var(--border-color)'),
                  }}>
                    <span style={{ width: 32, height: 32, borderRadius: 16, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700,
                      background: isFirst ? 'var(--role-color)' : 'var(--border-color)', color: isFirst ? 'var(--text-on-primary)' : 'var(--text-primary)' }}>{n + 1}</span>
                    <div style={{ flex: '1 1 260px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <span style={{ fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>{c.title}</span>
                      <span style={{ fontSize: 13.5, color: 'var(--text-secondary)', lineHeight: 1.45 }}>{c.why}{c.time ? ' ' + c.time + '.' : ''}</span>
                      {step && step.warning && <span style={{ fontSize: 12.5, color: 'var(--color-warning)', lineHeight: 1.45 }}>{step.warning}</span>}
                    </div>
                    {blocked
                      ? <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>After {(it.blockedBy || []).map((d) => (COPY[d] ? COPY[d].title.toLowerCase() : d)).join(', ')}</span>
                      : <button type="button" onClick={() => openFirstStep(id)} style={rowBtn(isFirst)}>{c.cta}</button>}
                  </div>
                );
              })}

              {/* Waiting on US — not hers, never counted (v1.105.112). */}
              {waitingItems.map((item) => {
                const step = firstStepFor(item.id);
                return (
                  <div key={item.id} style={{ padding: '11px 14px', background: 'var(--bg-highlight)', border: '1px solid var(--border-color)', borderRadius: 10 }}>
                    <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--role-color)', marginBottom: 2 }}>{item.label}</div>
                    <div style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                      {(step && step.warning) || 'Sent — we’ll review it and reach out if we have any questions. Nothing else for you to do.'}
                    </div>
                  </div>
                );
              })}
            </section>
          )}

          {(showListed || showSecurity) && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
            {showListed && (
              <section aria-label="Get listed for other families" style={{ background: 'var(--bg-surface)', borderRadius: 14, border: '1px solid var(--border-color)', padding: '18px 20px 8px' }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                  <div style={{ flex: 1, fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>Get listed for other families</div>
                  {closeBtn('Hide this — you can do these anytime from Account', () => setListedShown(false))}
                </div>
                <div style={{ fontSize: 13, color: 'var(--text-secondary)', margin: '2px 0 8px' }}>So families nearby can find and book you.</div>
                {listedIds.map((id) => smallRow(id, COPY[id].title, COPY[id].why + (COPY[id].time ? ' ' + COPY[id].time + '.' : ''), COPY[id].cta, () => openFirstStep(id)))}
                {showBgListed && smallRow('background-check', COPY['background-check'].title,
                  bgWaiting ? ((firstStepFor('background-check') || {}).warning || 'Checkr has your form — it usually takes 2–5 business days.')
                    : (bgRequested ? 'You asked for it. InPlace will approve it and you’ll get a notification.' : COPY['background-check'].why),
                  bgFormOut ? 'Finish' : 'Start', () => openFirstStep('background-check'),
                  // v1.132.0 — no longer waits on the bank: InPlace pays, so Stripe is not in front of it.
                  bgWaiting ? 'With us' : (bgRequested ? 'Waiting on InPlace' : null))}
              </section>
            )}
            {showSecurity && (
              <section aria-label="Keep your account safe" style={{ background: 'var(--bg-surface)', borderRadius: 14, border: '1px solid var(--border-color)', padding: '18px 20px 8px' }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                  <div style={{ flex: 1, fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>Keep your account safe</div>
                  {closeBtn('Hide this — you can set it up anytime in Account → Settings', () => setSecurityShown(false))}
                </div>
                <div style={{ fontSize: 13, color: 'var(--text-secondary)', margin: '2px 0 8px' }}>Your account holds families{'’'} addresses and your pay. One of these is enough.</div>
                {smallRow('passkey', 'Sign in with Face ID or your fingerprint', 'A passkey · about 1 minute · recommended', 'Turn on', () => openFirstStep('security'))}
                {smallRow('2fa', 'Or a code from an authenticator app', 'Two-step sign-in · about 2 minutes', 'Set up', () => openFirstStep('security'))}
              </section>
            )}
          </div>}

          {/* Done — a line of ticks, not strikethrough (v1.129.0). Built from 'done' and nothing else. */}
          {/* v1.134.0 — only while something is still Up next. Once she is set up, the ticks and
              the certifications link are clutter (Pete, 11/18: "It's in the way"). */}
          {mustDo && doneItems.length > 0 && (
            <section aria-label="Already done" className="ip-path-done" style={{ background: 'var(--bg-surface)', borderRadius: 14, border: '1px solid var(--border-color)', padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--color-success)' }}>Done: {doneItems.length}</span>
                <button type="button" onClick={() => { window.__accountTab = 'documents'; window.__navigateTo && window.__navigateTo('account'); }}
                  style={{ background: 'none', border: 'none', padding: 0, color: 'var(--role-color)', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                  Add certifications or training anytime
                </button>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {doneItems.map((i) => (
                  <span key={i.id} style={{ padding: '5px 11px', borderRadius: 14, background: 'var(--color-success-bg)', color: 'var(--color-success)', fontSize: 12.5, fontWeight: 600 }}>
                    {'✓ '}{i.id === 'background-check' && vouchedOnly ? 'Vouched by ' + (workFor || 'a family') : (i.id === 'identity' ? 'ID approved' : i.label)}
                  </span>
                ))}
              </div>
            </section>
          )}

          {familyOnly && hubRoute.optional.length > 0 && (
            <div style={{ fontSize: 12, lineHeight: 1.55, color: 'var(--text-muted)' }}>
              Whenever you like: {hubRoute.optional.filter((i) => i.state !== 'done').map((i) => i.id === 'background-check' ? 'the safety check (to work with other families)' : i.label.toLowerCase()).join('  ·  ')}
            </div>
          )}
        </div>
        );
      })()}

      {/* ─── v1.105.194 — the First Steps card's last state ───
          The list is empty. Offer the tour once, right here where the list was; "Later" folds
          it; done → the five-cell map until her first real check-out. Never for demo accounts. */}
      {firstStepsResolved && !showFirstSteps && !profile.isDemo && typeof CaregiverTourCard !== 'undefined' && (
        <CaregiverTourCard firstName={(profile.name || '').split(' ')[0]} />
      )}

      {/* Calendar Placeholder — shown when no availability set yet */}
      {showFirstSteps && !hasAvailability && (
        <div style={{ background: 'var(--bg-surface)', borderRadius: '14px', border: '1px solid var(--border-color)', padding: '28px 22px', textAlign: 'center', marginBottom: '20px' }}>
          <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></svg>
          <div style={{ fontSize: '16px', fontWeight: 700, color: 'var(--text-primary)', marginTop: '6px' }}>Your calendar</div>
          {/* v1.129.0 — was "Complete step 2 to set your availability": there is no step 2 (Pete, 11/16). */}
          <div style={{ fontSize: '14px', color: 'var(--text-secondary)', marginTop: '4px' }}>It fills in once you say when you{'\u2019'}re free. Jobs you accept show up here too.</div>
          <button type="button" onClick={() => openFirstStep('avail-rates')} style={{ marginTop: '12px', minHeight: 44, padding: '0 18px', borderRadius: 10, border: '1px solid var(--border-color)', background: 'transparent', color: 'var(--text-primary)', fontSize: 14, fontWeight: 600, cursor: 'pointer' }}>Set when you{'\u2019'}re free</button>
        </div>
      )}

      {/* NO-SHOW ALERTS — prominent banner when caregiver missed appointments */}
      {(data.noShowAlerts || []).length > 0 && (
        <div style={{ marginBottom: 16 }}>
          {data.noShowAlerts.map(alert => {
            const dateLabel = TimezoneHelper.getDateLabel((alert.scheduledDate || '').split('T')[0], TimezoneHelper.DEFAULT_TZ);
            const timeLabel = TimezoneHelper.formatTime(alert.scheduledTime);
            return (
              <div key={alert.id} style={{
                padding: '14px 16px', marginBottom: 8, position: 'relative',
                background: 'var(--bg-error-light)', border: '2px solid #ef5350', borderRadius: 12,
                boxShadow: '0 2px 8px rgba(239,83,80,0.15)',
              }}>
                <button onClick={async (e) => {
                  e.stopPropagation();
                  try {
                    await apiFetch(`/api/accountability/no-show/${alert.id}/acknowledge`, { method: 'POST' });
                    setData(prev => ({ ...prev, noShowAlerts: (prev.noShowAlerts || []).filter(a => a.id !== alert.id) }));
                  } catch (err) { console.error('Dismiss no-show error:', err); }
                }} style={{
                  position: 'absolute', top: 8, right: 8,
                  background: 'rgba(0,0,0,0.2)', border: 'none', borderRadius: '50%',
                  width: 24, height: 24, display: 'flex', alignItems: 'center', justifyContent: 'center',
                  cursor: 'pointer', color: 'var(--text-secondary)', fontSize: 14, lineHeight: 1,
                }} title="Dismiss">{'\u2715'}</button>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                  <span style={{ fontSize: 20 }}>{'\u{1F6A8}'}</span>
                  <span style={{ fontWeight: 700, fontSize: 14, color: 'var(--color-error)' }}>Missed Session</span>
                </div>
                <div style={{ fontSize: 13, color: 'var(--text-primary)', marginBottom: 4 }}>
                  You did not check in for <strong>{alert.recipientName || 'a care visit'}</strong> on <strong>{dateLabel}</strong> at <strong>{timeLabel}</strong>.
                </div>
                <div style={{ fontSize: 12, color: 'var(--color-error)', fontWeight: 600 }}>
                  This session was automatically cancelled and no payment was processed. {alert.reviewRequired && !alert.reviewCompleted ? 'A review from the family is pending.' : ''}
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 4 }}>
                  If this was an error, please contact the family or reach out to support.
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* EXCLUSIVE "Just for You" offers — extracted from Find Work, shown prominently */}
      {bgCheckPaid && (() => {
        const pendingProposalSessionIds = new Set((data.myProposals || []).filter(p => p.status === 'pending').map(p => p.sessionId));
        const exclusiveOffers = openJobs.filter(job => {
          if (pendingProposalSessionIds.has(job.id)) return false; // already proposed
          if (!job.offeredToCaregiverId) return false;
          return !isExclusiveExpired(job, exclusiveNow); // only non-expired exclusive offers
        });
        if (exclusiveOffers.length === 0) return null;

        return (
          <div style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-purple-light)', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 10 }}>
              {'\u2728'} Just for You
            </div>
            {(() => {
              // ─── v1.106.34 — two cards, then a line ───
              //
              // Pete: "when you send someone 20 days worth, it buries everything... this
              // morning it caused her to miss where check-in was." The check-in itself pins
              // above all of this now (v1.106.23), but a wall of full-height tiles still
              // pushes Find Work, Up Next, Scheduled and the rest off the end of the screen,
              // and she has to scroll past every one of them to reach any of it.
              //
              // The two soonest keep their cards — an offer for tomorrow is worth seeing at
              // a glance. The rest collapse into one line saying how many and what they are
              // worth, opening in place. Nothing is hidden; it just stops being the screen.
              const OFFER_PREVIEW = 2;
              const entries = groupExclusiveOffers(exclusiveOffers);
              const shownEntries = offersExpanded ? entries : entries.slice(0, OFFER_PREVIEW);
              const hiddenEntries = entries.slice(shownEntries.length);
              const visitsIn = (e) => (e.kind === 'series' ? e.jobs.length : 1);
              const payIn = (e) => (e.kind === 'series'
                ? e.jobs.reduce((t, j) => t + (jobPay(j).total || 0), 0)
                : (jobPay(e.job).total || 0));
              const hiddenVisits = hiddenEntries.reduce((n, e) => n + visitsIn(e), 0);
              const hiddenTotal = hiddenEntries.reduce((t, e) => t + payIn(e), 0);
              return (
                <React.Fragment>
            {shownEntries.map(entry => {
              // v1.106.24 — a recurring offer is ONE card with the dates on it. See
              // groupExclusiveOffers in utils.js for why, and whose morning it cost.
              if (entry.kind === 'series') {
                return (
                  <ExclusiveSeriesCard
                    key={entry.key}
                    entry={entry}
                    exclusiveNow={exclusiveNow}
                    profile={profile}
                    claiming={claimingJobId === entry.key}
                    onAccept={(ids, declined, e, total) => handleClaimSeries(entry.key, ids, declined, e, total)}
                    onPropose={openProposalModal}
                    onDecline={setDecliningJob}
                  />
                );
              }
              const job = entry.job;
              const sDate = (job.date || '').split('T')[0];
              const jobTz = job.timezone || TimezoneHelper.DEFAULT_TZ;
              const dayDiff = sDate ? TimezoneHelper.getDaysUntil(sDate, jobTz) : null;
              const dayLabel = sDate ? TimezoneHelper.getDateLabel(sDate, jobTz) : '';
              const tParts = (job.time || '').split(':').map(Number);
              const timeLabel = tParts.length >= 2 ? `${tParts[0] > 12 ? tParts[0] - 12 : tParts[0] || 12}:${String(tParts[1]).padStart(2, '0')} ${tParts[0] >= 12 ? 'PM' : 'AM'}` : '';

              // v1.105.106 — one computation, in utils.js, shared with the open-jobs card
              // below. These two cards each did the arithmetic inline and rounded the rate
              // and the total independently, which is why Julia saw "$24 and then $29 listed
              // on same job (doesn't match up)" — dc5e86b5.
              const { total: effectiveTotal, perHour: effectivePerHour, basePerHour, hasBonus } = jobPay(job);

              const exclusiveRemaining = exclusiveMinutesLeft(job, exclusiveNow);
              const exclusiveUrgent = exclusiveRemaining !== null && exclusiveRemaining <= 10;

              return (
                <div key={job.id} className="card" style={{
                  marginBottom: 10, padding: '16px 18px',
                  border: '2px solid #7c3aed', borderRadius: 12,
                  background: 'var(--bg-exclusive-card)',
                  boxShadow: '0 2px 8px rgba(124,58,237,0.15)',
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                    <div style={{ flex: 1, minWidth: '180px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6, flexWrap: 'wrap' }}>
                        <span className={exclusiveUrgent ? 'exclusive-urgent' : ''} style={{
                          background: exclusiveUrgent ? 'var(--accent-color)' : 'var(--color-purple-light)', color: 'var(--text-on-primary)',
                          padding: '3px 10px', borderRadius: 12, fontSize: 12, fontWeight: 700,
                        }}>
                          {exclusiveRemaining !== null ? (exclusiveUrgent ? `\u23F1 ${exclusiveRemaining} min left!` : `\u2728 JUST FOR YOU \u00B7 ${exclusiveRemaining} min left`) : '\u2728 JUST FOR YOU'}
                        </span>
                        {hasBonus && (
                          <span style={{ background: 'var(--accent-color)', color: 'var(--text-on-primary)', padding: '2px 8px', borderRadius: 12, fontSize: 11, fontWeight: 700 }}>BONUS PAY</span>
                        )}
                      </div>
                      <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>{formatServiceType(job.serviceType)}</div>
                      <div style={{ fontSize: 14, color: 'var(--text-secondary)', marginTop: 3 }}>
                        {dayLabel}{timeLabel ? ` at ${timeLabel}` : ''}{job.durationHours ? ` \u2022 ${job.durationHours}hr` : ''}
                        {effectiveTotal > 0 && <React.Fragment><span> {'\u2022'} </span><span style={{ fontWeight: 800, color: 'var(--role-color)', fontSize: 22 }}>{formatMoney(effectiveTotal)}</span><span style={{ fontSize: 12, color: 'var(--text-secondary)', fontWeight: 600 }}> total</span></React.Fragment>}
                      </div>
                      {job.recipientCity && <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 2 }}>{'\uD83D\uDCCD'} {job.recipientCity}</div>}
                      {job.familyName && <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 1 }}>Requested by {job.familyName}</div>}
                      {hasBonus && basePerHour > 0 && (
                        <div style={{ fontSize: 13, display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}>
                          <span style={{ textDecoration: 'line-through', color: 'var(--text-muted)', fontSize: 12 }}>{formatMoney(basePerHour)}/hr</span>
                          <span style={{ color: 'var(--role-color)', fontWeight: 700, fontSize: 14 }}>{formatMoney(effectivePerHour)}/hr</span>
                        </div>
                      )}
                      {job.healthTags && job.healthTags.length > 0 && (
                        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 6 }}>
                          {job.healthTags.map((tag, idx) => (
                            <span key={idx} style={{ fontSize: 10, background: 'var(--color-warning-bg)', color: 'var(--color-warning)', padding: '2px 7px', borderRadius: 10, fontWeight: 600 }}>{tag}</span>
                          ))}
                        </div>
                      )}
                      {job.careSummary && (
                        <div style={{ marginTop: 6, padding: '6px 8px', background: 'var(--bg-accent-light)', borderLeft: '3px solid #7c3aed', borderRadius: 4, fontSize: 11, color: 'var(--text-primary)', lineHeight: 1.4 }}>
                          {'\uD83D\uDCCB'} {expandedSummaryJobId === job.id || job.careSummary.length <= 150
                            ? job.careSummary
                            : job.careSummary.substring(0, 150) + '\u2026'}
                          {job.careSummary.length > 150 && (
                            <button onClick={(e) => { e.stopPropagation(); setExpandedSummaryJobId(expandedSummaryJobId === job.id ? null : job.id); }}
                              style={{ display: 'block', marginTop: 4, background: 'none', border: 'none', padding: 0, font: 'inherit', fontSize: 11, fontWeight: 700, color: 'var(--accent-color)', cursor: 'pointer' }}>
                              {expandedSummaryJobId === job.id ? 'Show less' : 'Read more'}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-end' }}>
                      {/* v1.105.89 — your own family's request. Visible so you can see it went
                          out, never acceptable: family paying family for the same visit is not
                          something to reach by accident. */}
                      {job.isOwnRequest ? (
                        <div style={{ padding: '10px 14px', background: 'var(--bg-primary)', border: '1px solid var(--border-light)', borderRadius: 10, fontSize: 11.5, color: 'var(--text-secondary)', textAlign: 'center', maxWidth: 170, lineHeight: 1.45 }}>
                          <strong style={{ display: 'block', color: 'var(--text-primary)', marginBottom: 2 }}>You posted this</strong>
                          It{'\u2019'}s live and others can accept it {'\u2014'} you just can{'\u2019'}t accept your own request.
                        </div>
                      ) : profile.caregiverCleared ? (
                      <button onClick={(e) => { if (!profile.accountPaused) handleClaimJob(job.id, e, effectiveTotal); }} disabled={claimingJobId === job.id || profile.accountPaused}
                        title={profile.accountPaused ? 'Your account is paused. Contact support for assistance.' : ''}
                        style={{
                          padding: '12px 24px', background: claimingJobId === job.id || profile.accountPaused ? 'var(--border-light)' : 'var(--color-purple-light)', color: 'var(--text-on-primary)', border: 'none',
                          borderRadius: '12px', fontSize: '15px', fontWeight: 700, cursor: claimingJobId === job.id || profile.accountPaused ? 'not-allowed' : 'pointer',
                          boxShadow: '0 2px 8px rgba(124,58,237,0.3)', whiteSpace: 'nowrap',
                        }}>{profile.accountPaused ? '❌ Account Paused' : claimingJobId === job.id ? 'Accepting...' : 'Accept Job'}</button>
                      ) : (
                        <div style={{ padding: '8px 14px', background: 'var(--bg-primary)', borderRadius: 10, fontSize: 11, color: 'var(--text-tertiary)', textAlign: 'center', maxWidth: 140 }}>Complete setup to accept</div>
                      )}
                      {!job.isOwnRequest && <button onClick={(e) => { e.stopPropagation(); openProposalModal(job); }}
                        style={{
                          padding: '7px 14px', background: 'var(--bg-surface)', color: 'var(--color-purple-light)', border: '2px solid #7c3aed',
                          borderRadius: '10px', fontSize: '12px', fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap',
                        }}>Propose Different Time</button>}
                      {/* v1.105.100 — only a job actually offered to her can be DECLINED; an
                          open job is refused by simply not taking it, and the server rightly
                          404s that. Julia hit "Care request not found" twice on this button. */}
                      {!job.isOwnRequest && job.isDirectedAtMe && <button onClick={(e) => { e.stopPropagation(); setDecliningJob(job); setDeclineReason(''); }}
                        style={{
                          padding: '7px 14px', background: 'none', color: 'var(--text-tertiary)', border: 'none',
                          fontSize: '12px', fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap', textDecoration: 'underline',
                        }}>Can't make it</button>}
                      {!job.isOwnRequest && !job.isDirectedAtMe && <button onClick={(e) => { e.stopPropagation(); hideOpenJob(job.id); }}
                        style={{
                          padding: '7px 14px', background: 'none', color: 'var(--text-tertiary)', border: 'none',
                          fontSize: '12px', fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap', textDecoration: 'underline',
                        }}>Not for me</button>}
                    </div>
                  </div>
                </div>
              );
            })}
                  {hiddenEntries.length > 0 && (
                    <button onClick={() => setOffersExpanded(true)} style={{
                      display: 'flex', alignItems: 'center', gap: 10, width: '100%', minHeight: 48,
                      padding: '12px 16px', marginBottom: 10, borderRadius: 12,
                      border: '2px dashed #7c3aed', background: 'var(--bg-exclusive-card)',
                      color: 'var(--text-primary)', font: 'inherit', cursor: 'pointer', textAlign: 'left',
                    }}>
                      <span style={{ fontSize: 18 }} aria-hidden="true">{'\u2728'}</span>
                      <span style={{ flex: 1 }}>
                        <span style={{ display: 'block', fontWeight: 700, fontSize: 14 }}>
                          {hiddenVisits} more visit{hiddenVisits === 1 ? '' : 's'} just for you
                        </span>
                        {hiddenTotal > 0 && (
                          <span style={{ display: 'block', fontSize: 12, color: 'var(--text-secondary)' }}>
                            {formatMoney(hiddenTotal)} in total
                          </span>
                        )}
                      </span>
                      <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--color-purple-light)', whiteSpace: 'nowrap' }}>
                        See all {'\u2192'}
                      </span>
                    </button>
                  )}
                  {offersExpanded && entries.length > OFFER_PREVIEW && (
                    <button onClick={() => setOffersExpanded(false)} style={{
                      background: 'none', border: 'none', padding: '0 0 10px', font: 'inherit',
                      fontSize: 13, fontWeight: 700, color: 'var(--color-purple-light)', cursor: 'pointer',
                    }}>Show fewer</button>
                  )}
                </React.Fragment>
              );
            })()}
          </div>
        );
      })()}

      {/* My Proposals — caregiver's sent time proposals, ABOVE sessions */}
      {(() => {
        const proposals = data.myProposals || [];
        if (proposals.length === 0) return null;
        const pendingProps = proposals.filter(p => p.status === 'pending');
        const expiredProps = proposals.filter(p => p.status === 'expired');
        if (pendingProps.length === 0 && expiredProps.length === 0) return null;
        const formatT = (t) => {
          if (!t) return '';
          const [h, min] = t.split(':').map(Number);
          const ap = h >= 12 ? 'PM' : 'AM';
          const dh = h > 12 ? h - 12 : h === 0 ? 12 : h;
          return `${dh}:${String(min || 0).padStart(2, '0')} ${ap}`;
        };
        return (
          <div style={{ marginBottom: 16 }}>
            {(pendingProps.length > 0 || expiredProps.length > 0) && (
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-violet)', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 10 }}>
                {'\u{1F4E8}'} My Proposals ({pendingProps.length + expiredProps.length})
              </div>
            )}
            {/* Expired proposals — family never responded */}
            {expiredProps.map(p => {
              const tz = TimezoneHelper.DEFAULT_TZ;
              const propDay = TimezoneHelper.getDateLabel((p.proposedDate || '').split('T')[0], tz);
              const origDay = TimezoneHelper.getDateLabel((p.originalDate || '').split('T')[0], tz);
              return (
                <div key={p.id} className="card" style={{
                  marginBottom: 10, padding: '14px 16px', border: '2px solid #e0a030', borderRadius: 12, background: 'var(--color-warning-bg)',
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 4 }}>
                    <div>
                      <span style={{ fontWeight: 600, fontSize: 14, color: 'var(--text-primary)' }}>
                        {p.recipientName || 'Care Visit'}
                      </span>
                      <span style={{ fontWeight: 400, fontSize: 12, color: 'var(--text-tertiary)', marginLeft: 6 }}>
                        {p.familyName ? `(${p.familyName})` : ''}
                      </span>
                    </div>
                    <span style={{
                      fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 10, whiteSpace: 'nowrap',
                      background: '#e0a030', color: 'var(--text-on-primary)',
                    }}>
                      {'\u23F0'} Expired
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginBottom: 4 }}>
                    <div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600, textTransform: 'uppercase' }}>Original</div>
                      <div style={{ fontSize: 13, color: 'var(--text-tertiary)', textDecoration: 'line-through' }}>{origDay} at {formatT(p.originalTime)}</div>
                    </div>
                    <div>
                      <div style={{ fontSize: 11, color: 'var(--color-warning)', fontWeight: 600, textTransform: 'uppercase' }}>You Proposed</div>
                      <div style={{ fontSize: 14, color: 'var(--color-warning)', fontWeight: 600 }}>{propDay} at {formatT(p.proposedTime)}</div>
                    </div>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--color-warning)', fontWeight: 600, marginTop: 6 }}>
                    {'\u{26A0}\u{FE0F}'} Family didn't respond in time. This session is on hold — contact the family or wait for them to rebook.
                  </div>
                </div>
              );
            })}
            {/* Pending proposals — still waiting */}
            {pendingProps.map(p => {
              const tz = TimezoneHelper.DEFAULT_TZ;
              const propDay = TimezoneHelper.getDateLabel((p.proposedDate || '').split('T')[0], tz);
              const origDay = TimezoneHelper.getDateLabel((p.originalDate || '').split('T')[0], tz);
              // Countdown for 2-hour response window
              const expiresAt = p.expiresAt ? new Date(p.expiresAt) : null;
              const minsLeft = expiresAt ? Math.max(0, Math.floor((expiresAt - new Date()) / 60000)) : null;
              const hrsLeft = minsLeft !== null ? Math.floor(minsLeft / 60) : null;
              const minsRemainder = minsLeft !== null ? minsLeft % 60 : null;
              const isUrgent = minsLeft !== null && minsLeft <= 30;
              const timeLeftLabel = minsLeft !== null ? (hrsLeft > 0 ? `${hrsLeft}h ${minsRemainder}m` : `${minsLeft}m`) : null;
              return (
                <div key={p.id} className="card" style={{
                  marginBottom: 10, padding: '14px 16px', border: '2px solid #7b61ff', borderRadius: 12, background: 'var(--color-purple-bg)',
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 4 }}>
                    <div>
                      <span style={{ fontWeight: 600, fontSize: 14, color: 'var(--text-primary)' }}>
                        {p.recipientName || 'Care Visit'}
                      </span>
                      <span style={{ fontWeight: 400, fontSize: 12, color: 'var(--text-tertiary)', marginLeft: 6 }}>
                        {p.familyName ? `(${p.familyName})` : ''}
                      </span>
                    </div>
                    {timeLeftLabel && (
                      <span style={{
                        fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 10, whiteSpace: 'nowrap',
                        background: isUrgent ? 'var(--accent-color)' : 'var(--color-violet)', color: 'var(--text-on-primary)',
                      }}>
                        {isUrgent ? '\u23F1' : '\u23F3'} {timeLeftLabel}
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginBottom: 4 }}>
                    <div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600, textTransform: 'uppercase' }}>Original</div>
                      <div style={{ fontSize: 13, color: 'var(--text-tertiary)', textDecoration: 'line-through' }}>{origDay} at {formatT(p.originalTime)}</div>
                    </div>
                    <div>
                      <div style={{ fontSize: 11, color: 'var(--color-violet)', fontWeight: 600, textTransform: 'uppercase' }}>You Proposed</div>
                      <div style={{ fontSize: 14, color: 'var(--color-violet)', fontWeight: 600 }}>{propDay} at {formatT(p.proposedTime)}</div>
                    </div>
                  </div>
                  {p.message && (
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', fontStyle: 'italic', background: 'var(--color-purple-bg)', padding: '4px 8px', borderRadius: 6 }}>
                      "{p.message}"
                    </div>
                  )}
                  <div style={{ fontSize: 12, color: isUrgent ? 'var(--accent-color)' : 'var(--color-violet)', fontWeight: 600, marginTop: 6 }}>
                    {minsLeft !== null
                      ? (isUrgent ? `\u23F1 Family has ${timeLeftLabel} to respond` : `\u23F3 Waiting for family \u2022 ${timeLeftLabel} left`)
                      : '\u23F3 Waiting for family to respond'}
                  </div>
                </div>
              );
            })}
          </div>
        );
      })()}

      {/* UP NEXT — sessions <24h away and in-progress. The ones inside their check-in
          window are NOT here; they are pinned at the top (v1.106.23). */}
      {renderUpNext(upNextSplit.rest, { pinned: false, tour: upNextSplit.rest.length > 0 })}

      {/* v1.169.0 — the calendar sits right under Up next (Pete, 11/29: "below the next 24 hours
          of appointments and visits ... obvious where their calendar is"). It was at the very bottom,
          under Refer a Caregiver and Tips, and Faith could not find her Dec 10 visit. */}
      <div ref={calendarRef} style={{ marginBottom: 16 }}>
        <div data-tour="calendar" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 18, fontWeight: 800, color: 'var(--text-primary)', marginBottom: 10 }}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--role-color)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></svg>
          Your calendar
        </div>
        <CaregiverCalendar
          caregiverId={profile.id}
          sessions={sessions}
          availRules={availRules}
          fetchAvailability={fetchAvailability}
          earlyCheckInAllowed={profile.earlyCheckInAllowed}
          onOpenVisit={(id) => setVisitDetailSessionId(id)}
          onLogVisit={(s) => {
            if (s.action === 'check-in') {
              // v1.106.48 — the mood question left check-in; nothing to reset here any more.
              setCheckInNotes(null);
              setCheckInLocation(null);
              setLocationError(null);
              // Request geolocation when check-in modal opens
              // Skip GPS when admin is impersonating (test mode)
              if (window.getImpersonationToken && window.getImpersonationToken()) {
                setCheckInLocation({ lat: 0, lng: 0, accuracy: 0, testMode: true });
              } else {
                // v1.105.54 — was navigator.geolocation directly, whose callbacks NEVER
                // fire in this webview (see getDeviceLocation): check-in location — the
                // evidence that a caregiver was actually at the home — has never been
                // captured on an iPhone. It sat at null with no error, which is exactly
                // why nobody noticed. Now plugin-first, and it always answers.
                getDeviceLocation({ timeoutMs: 8000 }).then(({ pos, reason, tried }) => {
                  if (pos) {
                    setCheckInLocation({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy });
                  } else {
                    console.warn('Geolocation failed:', reason, tried);
                    setLocationError(reason === 'denied'
                      ? 'Location is off for InPlace — turn it on in Settings to record your arrival.'
                      : "Couldn't get your location. You can still check in.");
                  }
                });
              }
              setCheckInSession(s);
            } else if (s.action === 'check-out') {
              beginCheckOut(s, () => {
              setCheckOutMood([]);
              setCheckOutTags([]);
              setCheckOutCareFeedback('');
              setCheckOutServiceFeedback('');
              setCheckOutSummary('');
              setCheckOutPhotos([]);
              setCheckOutPhotoUrls(prev => { prev.forEach(u => URL.revokeObjectURL(u)); return []; });
              setEarlyDepartureReason('');
              setEarlyDepartureAcked(false);
              setCheckOutLocation(null);
              // Capture GPS at check-out (skip in test mode)
              if (window.getImpersonationToken && window.getImpersonationToken()) {
                setCheckOutLocation({ lat: 0, lng: 0, accuracy: 0, testMode: true });
              } else {
                // v1.105.54 — same fix as check-in above.
                getDeviceLocation({ timeoutMs: 8000 }).then(({ pos }) => {
                  if (pos) setCheckOutLocation({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy });
                });
              }
              setCheckOutSession(s);
              });
            } else {
              setVisitLogSession(s);
            }
          }}
        />
      </div>

      {/* Find Work — shows available jobs */}
      {bgCheckPaid && (() => {
        // Filter out jobs caregiver already has a pending proposal on (shown in My Proposals)
        const pendingProposalSessionIds = new Set((data.myProposals || []).filter(p => p.status === 'pending').map(p => p.sessionId));
        // Filter out exclusive (non-expired) direct offers — they're shown in the "Just for You" section above
        const nonExclusiveJobs = openJobs.filter(job => {
          if (pendingProposalSessionIds.has(job.id)) return false; // already proposed on this job
          if (!job.offeredToCaregiverId) return true; // regular jobs stay
          return isExclusiveExpired(job, exclusiveNow); // expired ones fall back to Find Work
        });
        const sortedJobs = [...nonExclusiveJobs].sort((a, b) => {
          // Direct offers (expired exclusive) on top
          const aOffer = a.offeredToCaregiverId ? 1 : 0;
          const bOffer = b.offeredToCaregiverId ? 1 : 0;
          if (aOffer !== bOffer) return bOffer - aOffer;
          if (jobSort === 'highest_pay') {
            const aRate = parseFloat(a.proposedRate) || 0;
            const bRate = parseFloat(b.proposedRate) || 0;
            return bRate - aRate;
          }
          if (jobSort === 'best_match') {
            const aScore = a.matchScore || 0;
            const bScore = b.matchScore || 0;
            if (aScore !== bScore) return bScore - aScore;
          }
          const aKey = (a.date || '') + (a.time || '');
          const bKey = (b.date || '') + (b.time || '');
          return aKey.localeCompare(bKey);
        });

        return (
          <div style={{ borderRadius: 14, overflow: 'hidden', marginBottom: 20, border: '1px solid #d4edda', background: 'var(--bg-surface)' }}>
            {/* Green header */}
            <div style={{ background: 'linear-gradient(135deg, #1b6b5a 0%, #24897a 100%)', color: 'var(--text-on-primary)', padding: '16px 20px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}
              onClick={() => window.__navigateTo && window.__navigateTo('find-work')}>
              <div>
                <div style={{ fontWeight: 700, fontSize: 17 }}>🔍 Find Work</div>
                <div style={{ fontSize: 12, opacity: 0.9, marginTop: 2 }}>{nonExclusiveJobs.length} open job{nonExclusiveJobs.length !== 1 ? 's' : ''} near you</div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <select value={jobSort} onChange={(e) => { e.stopPropagation(); setJobSort(e.target.value); }}
                  onClick={(e) => e.stopPropagation()}
                  style={{ fontSize: 11, padding: '3px 6px', borderRadius: 6, border: '1px solid rgba(255,255,255,0.4)', background: 'rgba(255,255,255,0.15)', color: 'var(--text-on-primary)', cursor: 'pointer' }}>
                  <option value="best_match" style={{ color: 'var(--text-primary)' }}>Best Match</option>
                  <option value="soonest" style={{ color: 'var(--text-primary)' }}>Soonest</option>
                  <option value="highest_pay" style={{ color: 'var(--text-primary)' }}>Highest Pay</option>
                </select>
                <span style={{ fontSize: 22, opacity: 0.7 }}>→</span>
              </div>
            </div>
            {/* Job list */}
            {sortedJobs.length > 0 && (
              <div style={{ padding: '4px 0' }}>
                {sortedJobs.map(job => {
                  const sDate = (job.date || '').split('T')[0];
                  const jobTz = job.timezone || TimezoneHelper.DEFAULT_TZ;
                  const dayDiff = sDate ? TimezoneHelper.getDaysUntil(sDate, jobTz) : null;
                  const dayLabel = sDate ? TimezoneHelper.getDateLabel(sDate, jobTz) : '';
                  const tParts = (job.time || '').split(':').map(Number);
                  const timeLabel = tParts.length >= 2 ? `${tParts[0] > 12 ? tParts[0] - 12 : tParts[0] || 12}:${String(tParts[1]).padStart(2, '0')} ${tParts[0] >= 12 ? 'PM' : 'AM'}` : '';

                  // v1.105.106 — see the exclusive card above: one shared computation.
                  const { total: effectiveTotal, perHour: effectivePerHour, basePerHour, hasBonus } = jobPay(job);

                  const isDirectOffer = !!job.offeredToCaregiverId;
                  // Exclusive timer countdown
                  const exclusiveRemaining = exclusiveMinutesLeft(job, exclusiveNow);
                  const exclusiveExpired = isExclusiveExpired(job, exclusiveNow);
                  const exclusiveUrgent = exclusiveRemaining !== null && exclusiveRemaining <= 10 && !exclusiveExpired;

                  return (
                    <div key={job.id} style={{
                      marginBottom: 8, padding: '14px 16px',
                      background: (isDirectOffer && !exclusiveExpired) ? 'linear-gradient(135deg, var(--color-purple-bg) 0%, var(--bg-card) 100%)' : job.hasConflict ? 'var(--color-warning-bg)' : 'var(--bg-card)',
                      borderRadius: 0,
                      border: (isDirectOffer && !exclusiveExpired) ? '2px solid #7c3aed' : job.hasConflict ? '1px solid #ffd89b' : (!job.hasConflict && job.matchQuality === 'great') ? '2px solid #1b6b5a' : hasBonus ? '1px solid #e8724a' : '1px solid #f0f0f0',
                      borderTop: (isDirectOffer && !exclusiveExpired) ? '2px solid #7c3aed' : job.hasConflict ? '1px solid #ffd89b' : '1px solid #f0f0f0',
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap',
                    }}>
                      <div style={{ flex: 1, minWidth: '180px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4, flexWrap: 'wrap' }}>
                          {isDirectOffer && !exclusiveExpired && (
                            <span className={exclusiveUrgent ? 'exclusive-urgent' : ''} style={{ background: exclusiveUrgent ? 'var(--accent-color)' : 'var(--color-purple-light)', color: 'var(--text-on-primary)', padding: '2px 8px', borderRadius: 12, fontSize: 11, fontWeight: 700 }}>
                              {exclusiveRemaining !== null ? (exclusiveUrgent ? `\u23F1 ${exclusiveRemaining} min left!` : `\u2728 JUST FOR YOU \u00B7 ${exclusiveRemaining} min left`) : '\u2728 JUST FOR YOU'}
                            </span>
                          )}
                          {hasBonus && (
                            <span style={{ background: 'var(--accent-color)', color: 'var(--text-on-primary)', padding: '2px 8px', borderRadius: 12, fontSize: 11, fontWeight: 700 }}>BONUS PAY</span>
                          )}
                          {job.matchQuality === 'great' && !job.hasConflict && !isDirectOffer && (
                            React.createElement(window.IPAiBadge, { size: 'sm' })
                          )}
                          {job.hasConflict ? (
                            <span style={{ background: '#ffd89b', color: '#c86b1f', padding: '2px 8px', borderRadius: 12, fontSize: 11, fontWeight: 600 }}>{'\u26A0'} Overlaps {job.conflictWith}</span>
                          ) : (
                            <span onClick={(e) => { e.stopPropagation(); if (calendarRef.current) calendarRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}
                              style={{ background: 'var(--color-success-bg)', color: 'var(--color-success)', padding: '2px 8px', borderRadius: 12, fontSize: 11, fontWeight: 600, cursor: 'pointer' }}>{'\u2713'} No Conflicts</span>
                          )}
                          {job.distanceMiles !== null && job.distanceMiles !== undefined && (
                            <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{job.distanceMiles} mi</span>
                          )}
                          {hasBonus && basePerHour > 0 ? (
                            <span style={{ fontSize: 13, display: 'flex', alignItems: 'center', gap: 4 }}>
                              <span style={{ textDecoration: 'line-through', color: 'var(--text-muted)', fontSize: 12 }}>{formatMoney(basePerHour)}/hr</span>
                              <span style={{ color: 'var(--role-color)', fontWeight: 700, fontSize: 14 }}>{formatMoney(effectivePerHour)}/hr</span>
                            </span>
                          ) : basePerHour > 0 ? (
                            <span style={{ background: 'var(--color-success-bg)', color: 'var(--role-color)', padding: '2px 8px', borderRadius: 12, fontSize: 12, fontWeight: 700 }}>{formatMoney(basePerHour)}/hr</span>
                          ) : null}
                        </div>
                        <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>{formatServiceType(job.serviceType)}</div>
                        <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>
                          {dayLabel}{timeLabel ? ` at ${timeLabel}` : ''}{job.durationHours ? ` \u2022 ${job.durationHours}hr` : ''}
                          {effectiveTotal > 0 && <React.Fragment><span> {'\u2022'} </span><span style={{ fontWeight: 800, color: 'var(--role-color)', fontSize: 20 }}>{formatMoney(effectiveTotal)}</span><span style={{ fontSize: 12, color: 'var(--text-secondary)', fontWeight: 600 }}> total</span></React.Fragment>}
                        </div>
                        {job.recipientCity && <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 2 }}>{'\uD83D\uDCCD'} {job.recipientCity}</div>}
                        {job.familyName && <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 1 }}>Requested by {job.familyName}</div>}
                        {/* Health tags + care summary */}
                        {job.healthTags && job.healthTags.length > 0 && (
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 6 }}>
                            {job.healthTags.map((tag, idx) => (
                              <span key={idx} style={{ fontSize: 10, background: 'var(--color-warning-bg)', color: 'var(--color-warning)', padding: '2px 7px', borderRadius: 10, fontWeight: 600 }}>{tag}</span>
                            ))}
                          </div>
                        )}
                        {job.careSummary && (
                          <div style={{ marginTop: 6, padding: '6px 8px', background: 'var(--bg-elevated)', borderLeft: '3px solid #e8724a', borderRadius: 4, fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                            {'\uD83D\uDCCB'} {expandedSummaryJobId === job.id || job.careSummary.length <= 150
                            ? job.careSummary
                            : job.careSummary.substring(0, 150) + '\u2026'}
                          {job.careSummary.length > 150 && (
                            <button onClick={(e) => { e.stopPropagation(); setExpandedSummaryJobId(expandedSummaryJobId === job.id ? null : job.id); }}
                              style={{ display: 'block', marginTop: 4, background: 'none', border: 'none', padding: 0, font: 'inherit', fontSize: 11, fontWeight: 700, color: 'var(--accent-color)', cursor: 'pointer' }}>
                              {expandedSummaryJobId === job.id ? 'Show less' : 'Read more'}
                            </button>
                          )}
                          </div>
                        )}
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-end' }}>
                        {/* v1.105.89 — see the other job card: shown, never acceptable. */}
                        {job.isOwnRequest ? (
                          <div style={{ padding: '10px 14px', background: 'var(--bg-primary)', border: '1px solid var(--border-light)', borderRadius: 10, fontSize: 11.5, color: 'var(--text-secondary)', textAlign: 'center', maxWidth: 170, lineHeight: 1.45 }}>
                            <strong style={{ display: 'block', color: 'var(--text-primary)', marginBottom: 2 }}>You posted this</strong>
                            It{'\u2019'}s live and others can accept it {'\u2014'} you just can{'\u2019'}t accept your own request.
                          </div>
                        ) : profile.caregiverCleared ? (
                        <button onClick={(e) => { if (!profile.accountPaused) handleClaimJob(job.id, e, effectiveTotal); }} disabled={claimingJobId === job.id || profile.accountPaused}
                          title={profile.accountPaused ? 'Your account is paused. Contact support for assistance.' : ''}
                          style={{
                            padding: '10px 20px', background: claimingJobId === job.id || profile.accountPaused ? 'var(--border-light)' : 'var(--accent-color)', color: 'var(--text-on-primary)', border: 'none',
                            borderRadius: '10px', fontSize: '14px', fontWeight: 700, cursor: claimingJobId === job.id || profile.accountPaused ? 'not-allowed' : 'pointer',
                            boxShadow: '0 2px 6px rgba(232,114,74,0.3)', whiteSpace: 'nowrap',
                          }}>{profile.accountPaused ? '❌ Account Paused' : claimingJobId === job.id ? 'Accepting...' : 'Accept Job'}</button>
                        ) : (
                          <div style={{ padding: '8px 14px', background: 'var(--bg-primary)', borderRadius: 10, fontSize: 11, color: 'var(--text-tertiary)', textAlign: 'center', maxWidth: 140 }}>Complete setup to accept</div>
                        )}
                        {!job.isOwnRequest && <button onClick={(e) => { e.stopPropagation(); openProposalModal(job); }}
                          style={{
                            padding: '7px 14px', background: 'var(--bg-surface)', color: 'var(--role-color)', border: '2px solid #1b6b5a',
                            borderRadius: '10px', fontSize: '12px', fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap',
                          }}>Propose Different Time</button>}
                      {/* v1.105.100 — only a job actually offered to her can be DECLINED; an
                          open job is refused by simply not taking it, and the server rightly
                          404s that. Julia hit "Care request not found" twice on this button. */}
                      {!job.isOwnRequest && job.isDirectedAtMe && <button onClick={(e) => { e.stopPropagation(); setDecliningJob(job); setDeclineReason(''); }}
                        style={{
                          padding: '7px 14px', background: 'none', color: 'var(--text-tertiary)', border: 'none',
                          fontSize: '12px', fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap', textDecoration: 'underline',
                        }}>Can't make it</button>}
                      {!job.isOwnRequest && !job.isDirectedAtMe && <button onClick={(e) => { e.stopPropagation(); hideOpenJob(job.id); }}
                        style={{
                          padding: '7px 14px', background: 'none', color: 'var(--text-tertiary)', border: 'none',
                          fontSize: '12px', fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap', textDecoration: 'underline',
                        }}>Not for me</button>}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            {/* Footer */}
            <div style={{ textAlign: 'center', padding: '10px', borderTop: '1px solid #f0f0f0' }}>
              <span onClick={() => window.__navigateTo && window.__navigateTo('find-work')} style={{ fontSize: 13, color: 'var(--role-color)', fontWeight: 600, cursor: 'pointer' }}>
                View all jobs, map & availability →
              </span>
            </div>
          </div>
        );
      })()}

      {/* Scheduled — sessions >24hr away, after Find Work */}
      {(() => {
        const pendingProposalSessionIds = new Set((data.myProposals || []).filter(p => p.status === 'pending').map(p => p.sessionId));
        const sorted = [...scheduledSessions].filter(s => !pendingProposalSessionIds.has(s.id)).sort((a, b) => {
          const aKey = (a.date || a.scheduled_date || '') + (a.time || a.scheduled_time || '');
          const bKey = (b.date || b.scheduled_date || '') + (b.time || b.scheduled_time || '');
          return aKey.localeCompare(bKey);
        });

        const filteredUpNext = upNextSessions.filter(s => !pendingProposalSessionIds.has(s.id));
        if (sorted.length === 0 && filteredUpNext.length === 0) return (
          <div className="card" style={{ marginBottom: 16, padding: '24px', textAlign: 'center', borderLeft: '4px solid #1b6b5a' }}>
            <div style={{ fontSize: 20, marginBottom: 8 }}>{'\uD83D\uDCCB'}</div>
            <div style={{ fontWeight: 600, fontSize: 15, color: 'var(--text-primary)', marginBottom: 4 }}>No upcoming sessions</div>
            <div style={{ fontSize: 13, color: 'var(--text-tertiary)' }}>Check the <span style={{ color: 'var(--role-color)', fontWeight: 600, cursor: 'pointer' }} onClick={() => setActiveTab('schedule')}>Calendar</span> for available care requests in your area.</div>
          </div>
        );

        if (sorted.length === 0) return null;

        return (
          <div style={{ marginBottom: 16 }}>
            {/* v1.169.0 — Pete, 11/29: "add a collapse button on the list of appointments". */}
            <button type="button" aria-expanded={!scheduledCollapsed} onClick={() => setScheduledCollapsed(v => !v)}
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', minHeight: 44, padding: 0, marginBottom: 6, background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit' }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                Scheduled {'\u00B7'} {sorted.length}
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13, fontWeight: 700, color: 'var(--role-color)' }}>
                {scheduledCollapsed ? 'Expand' : 'Collapse'}
                <span aria-hidden="true" style={{ display: 'inline-block', transform: scheduledCollapsed ? 'none' : 'rotate(180deg)', transition: 'transform 0.2s' }}>{'\u25BC'}</span>
              </span>
            </button>
            {!scheduledCollapsed && (showAllScheduled ? sorted : sorted.slice(0, 5)).map(s => {
              const sDate = (s.date || s.scheduled_date || '').split('T')[0];
              const tz = s.timezone || TimezoneHelper.DEFAULT_TZ;
              const now = TimezoneHelper.getNow(tz);
              const dayLabel = TimezoneHelper.getDateLabel(sDate, tz);
              const timeLabel = TimezoneHelper.formatTime(s.time || s.scheduled_time);
              const duration = s.durationHours || s.duration_hours;
              const svcType = s.serviceType || s.service_type;
              const recipName = s.recipientName || s.recipient_name || 'Session';
              const loc = s.location || (s.location_address ? `${s.location_address}, ${s.location_city || ''}` : s.location_city || '');
              const noAddress = !s.hasAddress && s.status === 'confirmed';

              const calendarDays = TimezoneHelper.getDaysUntil(sDate, tz);
              const dayCountLabel = calendarDays === 0 ? 'today' : calendarDays === 1 ? 'tomorrow' : `in ${calendarDays} days`;

              const isSchedExpanded = expandedScheduledId === s.id;
              return (
                <div key={s.id} className="card" onClick={(e) => {
                  if (e.target.tagName === 'BUTTON') return;
                  setExpandedScheduledId(isSchedExpanded ? null : s.id);
                }} style={{
                  marginBottom: 10, padding: '16px 18px', cursor: 'pointer',
                  border: `2px solid ${noAddress ? 'var(--color-error)' : 'var(--role-color)'}`,
                  borderRadius: 12,
                  background: 'var(--bg-surface)',
                  boxShadow: '0 1px 4px rgba(0,0,0,0.06)',
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                    <div style={{ flex: 1, minWidth: '180px' }}>
                      <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-tertiary)', marginBottom: 3 }}>{dayCountLabel}</div>
                      <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>
                        {recipName}
                        {s.interviewStatus && (
                          <span style={{ marginLeft: 6, fontSize: 10, color: s.interviewStatus === 'accepted' ? 'var(--color-success)' : 'var(--color-purple)' }}>{'\uD83C\uDFA5'}</span>
                        )}
                      </div>
                      <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>
                        {dayLabel}{timeLabel ? ` at ${timeLabel}` : ''}{duration ? ` \u2022 ${duration}hr` : ''}
                        {svcType ? ` \u2022 ${formatServiceType(svcType)}` : ''}
                      </div>
                      {/* v1.124.1 — a pending change on a visit more than a day out. Tina's Nov 7 sat
                          here with Pete's request on it and nothing said so. */}
                      {s.pendingTimeChangeId && (
                        <button onClick={(e) => { e.stopPropagation(); setVisitDetailSessionId(s.id); }}
                          style={{ display: 'block', marginTop: 6, padding: '6px 10px', borderRadius: 8, border: '1.5px solid var(--color-purple)', background: 'var(--color-purple-bg)', color: 'var(--color-purple)', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', textAlign: 'left' }}>
                          {'\u23F0'} {s.tcProposedTime ? (() => {
                            const c = TimeChange.describe({ fromTime: s.time, fromHours: duration, toTime: s.tcProposedTime, toHours: s.tcProposedDuration || duration, fromDate: sDate, toDate: s.tcProposedDate || sDate });
                            return `${s.tcProposedBy === 'caregiver' ? 'You asked to' : 'The family asked to'} ${c.phrase || 'change the time'}`;
                          })() : 'Change requested'} {'\u203A'}
                        </button>
                      )}
                      {loc ? (
                        <a href={`https://maps.google.com/?q=${encodeURIComponent(loc)}`} target="_blank" rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          style={{ display: 'block', fontSize: 12, color: 'var(--role-color)', marginTop: 2, textDecoration: 'none' }}>
                          {'\uD83D\uDCCD'} {loc}
                        </a>
                      ) : noAddress ? (
                        <div style={{ fontSize: 12, color: 'var(--color-error)', marginTop: 2, fontWeight: 600 }}>{'\u26A0\uFE0F'} No care address on file</div>
                      ) : null}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
                      {(s.caregiverPayout > 0 || s.estimatedCost > 0) && (
                        <div style={{ fontSize: 20, fontWeight: 800, color: 'var(--role-color)' }}>
                          ${(s.caregiverPayout || parseFloat(s.estimatedCost) || 0).toFixed(2)}
                        </div>
                      )}
                      <span style={{
                        padding: '5px 12px', borderRadius: 10, fontSize: 11, fontWeight: 600,
                        background: s.status === 'payment_hold' ? '#fff3e0' : s.status === 'confirmed' ? 'var(--color-success-bg)' : 'var(--color-warning-bg)',
                        color: s.status === 'payment_hold' ? '#e65100' : s.status === 'confirmed' ? 'var(--color-success)' : 'var(--color-warning)',
                        textTransform: 'capitalize',
                      }}>{s.status === 'payment_hold' ? 'On Hold — Payment' : s.status}</span>
                    </div>
                  </div>
                  {/* Expanded details */}
                  {isSchedExpanded && (
                    <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid #f0f0f0', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                      <button onClick={(e) => { e.stopPropagation(); setVisitDetailSessionId(s.id); }}
                        style={{ padding: '6px 12px', background: 'var(--bg-primary)', color: 'var(--text-secondary)', border: '1px solid #e0e0e0', borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                        View Details
                      </button>
                      {s.status === 'confirmed' && !s.interviewStatus && (
                        <button onClick={async (e) => {
                          e.stopPropagation();
                          try {
                            const res = await apiFetch('/api/interviews', { method: 'POST', body: JSON.stringify({ sessionId: s.id, interviewType: 'video' }) });
                            if (res?.ok) {
                              showToast && showToast('Interview request sent! Check Messages.', 'success');
                              apiFetch('/api/dashboard').then(r2 => r2?.ok && r2.json().then(d => setData(d))).catch(() => {});
                            } else {
                              const err = await res.json().catch(() => ({}));
                              showToast && showToast(err.error || 'Could not request interview', 'error');
                            }
                          } catch (err) { console.error('Interview request error:', err); }
                        }} style={{ padding: '6px 12px', background: 'var(--color-purple-bg)', color: 'var(--color-purple)', border: '1px solid var(--color-purple)', borderRadius: 8, fontSize: 12, fontWeight: 500, cursor: 'pointer' }}>
                          {'\uD83C\uDFA5'} Request Interview
                        </button>
                      )}
                      {s.interviewStatus === 'pending' && (
                        <span style={{ padding: '6px 12px', background: 'var(--color-purple-bg)', color: 'var(--color-purple)', borderRadius: 8, fontSize: 12, fontWeight: 500 }}>{'\uD83C\uDFA5'} Interview pending</span>
                      )}
                      {s.interviewStatus === 'accepted' && (
                        <span style={{ padding: '6px 12px', background: 'var(--color-success-bg)', color: 'var(--color-success)', borderRadius: 8, fontSize: 12, fontWeight: 500 }}>{'\u2713'} Interview set</span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            {!scheduledCollapsed && sorted.length > 5 && (
              <div style={{ textAlign: 'center', padding: '8px' }}>
                {/* v1.169.0 — this called setActiveTab('schedule'), the tab Home already is, so
                    it did nothing. Faith had 18 visits and could only ever reach the first 5. */}
                <button type="button" onClick={() => setShowAllScheduled(v => !v)} style={{ minHeight: 44, padding: '0 16px', background: 'none', border: '1px solid var(--role-color)', borderRadius: 10, fontSize: 14, color: 'var(--role-color)', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
                  {showAllScheduled ? 'Show fewer' : `Show all ${sorted.length} visits`}
                </button>
              </div>
            )}
          </div>
        );
      })()}

      {/* Completed — last 2 only, with fade rule */}
      {(() => {
        const completed = data.recentlyCompleted || [];
        if (completed.length === 0) return null;
        return (
          <div style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 10 }}>Completed</div>
            {completed.slice(0, 2).map((s, i) => {
              const sDate = (s.date || '').split('T')[0];
              const tz = s.timezone || TimezoneHelper.DEFAULT_TZ;
              const dayLabel = TimezoneHelper.getDateLabel(sDate, tz);
              const timeLabel = TimezoneHelper.formatTime(s.time);
              const recipName = s.recipientName || 'Session';
              return (
                <div key={s.id} style={{ padding: '14px 18px', borderRadius: 12, marginBottom: 8, background: 'var(--bg-primary)', border: '1px solid #e5e7eb', opacity: i === 0 ? 1 : 0.7 }}>
                  <div onClick={() => {
                    if (s.id) setVisitDetailSessionId(s.id);
                  }} style={{ cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>{recipName}</div>
                      <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 2 }}>
                        {dayLabel}{timeLabel ? ` at ${timeLabel}` : ''}{s.durationHours ? ` \u2022 ${s.durationHours}hr` : ''}
                        {s.serviceType ? ` \u2022 ${formatServiceType(s.serviceType)}` : ''}
                      </div>
                      {s.visitSummary && <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 3, fontStyle: 'italic' }}>{s.visitSummary.length > 80 ? s.visitSummary.substring(0, 80) + '...' : s.visitSummary}</div>}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
                      <span style={{ padding: '3px 10px', borderRadius: 10, fontSize: 11, fontWeight: 600, background: 'var(--color-success-bg)', color: 'var(--color-success)' }}>{'\u2713'} Done</span>
                      {s.caregiverPayout > 0 && <span style={{ fontSize: 22, fontWeight: 800, color: 'var(--role-color)', background: 'var(--color-success-bg)', padding: '4px 10px', borderRadius: 8 }}>${s.caregiverPayout.toFixed(2)}</span>}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        );
      })()}

      {/* Dashboard content — blurred when onboarding incomplete, lifts when working on a step */}
      <div className={shouldBlur ? 'onboarding-content-lock' : ''}>
        {shouldBlur && (
          <div className="lock-overlay">
            <div className="lock-icon">🔒</div>
            <div className="lock-msg">Complete your setup above to unlock your dashboard</div>
          </div>
        )}
        <div className={shouldBlur ? 'lock-content' : ''}>

      {/* Earnings Summary — moved to main dashboard flow above */}

      {/* Recent Activity — in-app notifications (v1.56.0) */}
      {(() => {
        const unread = notifications.filter(n => !n.read);
        if (unread.length === 0) return null;
        const typeIcons = { care_request_accepted: '\u2705', message: '\u{1F4AC}', payment: '\u{1F4B3}', manual_payment: '\u{1F4B5}', time_proposal: '\u{1F552}', general: '\u{1F514}' };
        const getIcon = (type) => typeIcons[type] || '\u{1F514}';
        const timeAgo = (dateStr) => { const d = Date.now() - new Date(dateStr).getTime(), m = Math.floor(d/60000); return m < 1 ? 'Just now' : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.floor(m/60)}h ago` : `${Math.floor(m/1440)}d ago`; };
        const markRead = async (ids) => {
          try { await apiFetch('/api/push/notifications/mark-read', { method: 'POST', body: JSON.stringify({ ids: ids || [] }) }); setNotifications(prev => prev.map(n => ids ? (ids.includes(n.id) ? { ...n, read: 1 } : n) : { ...n, read: 1 })); setUnreadNotifCount(prev => ids ? Math.max(0, prev - ids.length) : 0); } catch {}
        };
        return (
          <div className="card" style={{ marginBottom: 16, padding: '16px 18px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <h3 style={{ margin: 0, fontSize: 15, display: 'flex', alignItems: 'center', gap: 8 }}>
                {'\u{1F514}'} Recent Activity ({unread.length})
              </h3>
              {/* ─── v1.105.184 — one is exactly when you need it ───
                  Julia: "my 'clear notifications' button has disappeared. Annoying, because I
                  can't clear notifications that I click on but can't access."
                  It was `> 1`. With a single stuck notification — the commonest case, and the
                  one where you most want it gone — the only way to clear it vanished. */}
              {unread.length > 0 && <button onClick={() => markRead(unread.map(n => n.id))} style={{ padding: '4px 10px', background: 'transparent', color: 'var(--text-muted)', border: '1px solid var(--border-color)', borderRadius: 6, fontSize: 11, fontWeight: 600, cursor: 'pointer' }}>Mark all read</button>}
            </div>
            {unread.slice(0, 5).map(n => quietSummaryItems(n) && quietSummaryItems(n).length > 0 ? (
              // v1.119.1 — "While you were away" lists what it held; see QuietSummary.js.
              <div key={n.id} style={{ padding: '10px 12px', marginBottom: 6, borderRadius: 8, border: '1.5px solid #4a90d9', background: 'rgba(74, 144, 217, 0.04)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ fontWeight: 600, fontSize: 14 }}>{'\u{1F319}'} {n.title}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0 }}>{timeAgo(n.created_at)}</div>
                </div>
                <QuietSummaryItems items={quietSummaryItems(n)}
                  onOpenItem={(item) => {
                    markRead([n.id, item.id]);
                    const d = item.data || { type: item.type };
                    if (window.__handlePushNavigate) window.__handlePushNavigate(d);
                  }}
                  onDone={() => markRead([n.id])} />
              </div>
            ) : (
              <div key={n.id} className="activity-new-shimmer" onClick={() => {
                markRead([n.id]);
                // v1.97.0 — tap goes to the item itself via the central deep-link router
                try { const d = n.data ? (typeof n.data === 'string' ? JSON.parse(n.data) : n.data) : null; if (d && window.__handlePushNavigate) window.__handlePushNavigate(d); } catch {}
              }} style={{
                padding: '10px 12px', marginBottom: 6, borderRadius: 8, cursor: 'pointer',
                border: '1.5px solid #4a90d9', background: 'rgba(74, 144, 217, 0.04)', position: 'relative', overflow: 'hidden',
              }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                  <span style={{ fontSize: 16, flexShrink: 0 }}>{getIcon(n.type)}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 14 }}>{n.title}</div>
                    {n.body && <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{n.body}</div>}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0 }}>{timeAgo(n.created_at)}</div>
                </div>
              </div>
            ))}
          </div>
        );
      })()}

      {/* Payments Received — manual payments from families */}
      {manualPaymentsReceived.length > 0 && (
        <div className="card" style={{ marginBottom: 16, padding: '16px 18px' }}>
          <h3 style={{ margin: '0 0 12px', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '8px' }}>
            {'\uD83D\uDCB0'} Payments Received
          </h3>
          {completedPaymentCount !== null && completedPaymentCount <= 1 && (
            <div style={{ padding: '10px 14px', background: '#FEF9E7', border: '1px solid #F9E79F', borderRadius: 10, marginBottom: 14, fontSize: 12, color: '#7D6608', lineHeight: 1.5 }}>
              {'\u23F3'} <strong>First payout:</strong> Your first bank deposit from Stripe typically takes 7–14 business days. After that, payouts arrive in 2–3 business days.
            </div>
          )}
          {manualPaymentsReceived.map(p => {
            const payoutDate = p.payoutExpectedDate ? new Date(p.payoutExpectedDate + 'T00:00:00') : null;
            const now = new Date();
            const isPaidOut = payoutDate && payoutDate <= now;
            const payoutLabel = isPaidOut ? 'Deposited' : payoutDate ? `Bank deposit by ${payoutDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : 'Processing';
            return (
              <div key={p.id} style={{ padding: '12px 0', borderBottom: '1px solid #f0f0f0' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>
                      ${p.amount.toFixed(2)} from {p.fromName || 'Family'}
                    </div>
                    {p.note && <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2, fontStyle: 'italic' }}>"{p.note}"</div>}
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3 }}>
                      Received {new Date(p.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                    </div>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
                    <span style={{ padding: '3px 10px', borderRadius: 10, fontSize: 11, fontWeight: 600, background: 'var(--color-success-bg)', color: 'var(--color-success)' }}>
                      {p.status === 'completed' ? '\u2713 Paid' : p.status}
                    </span>
                    <span style={{ fontSize: 11, color: isPaidOut ? 'var(--color-success)' : '#e8724a', fontWeight: 500 }}>
                      {isPaidOut ? '\uD83C\uDFE6' : '\u23F3'} {payoutLabel}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 10, padding: '8px 0 0', borderTop: '1px solid #f0f0f0' }}>
            Payments are deposited to your bank account automatically. First payout takes 7–14 days; after that, 2–3 business days.
          </div>
        </div>
      )}

      {/* Tab Content */}
      <div ref={tabContentRef} style={{
        borderRadius: highlightTab ? '12px' : undefined,
        boxShadow: highlightTab ? '0 0 0 3px #e8724a, 0 0 20px rgba(232,114,74,0.3)' : undefined,
        transition: 'box-shadow 0.3s ease',
      }}>

      {/* Inline Profile Editor (during onboarding) */}
      {activeTab === 'profile' && (
        <div className="card" style={{ padding: '24px' }}>
          <h3 style={{ margin: '0 0 4px', fontSize: '18px', color: 'var(--role-color)' }}>Complete Your Profile</h3>
          <p style={{ fontSize: '13px', color: 'var(--text-secondary)', margin: '0 0 20px' }}>This is what families see when deciding who to hire. Make a great first impression!</p>
          <div style={{ display: 'grid', gap: '16px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '4px' }}>Bio / About You</label>
              <textarea value={profileForm.bio} onChange={(e) => setProfileForm(p => ({ ...p, bio: e.target.value }))}
                placeholder="Tell families about yourself — your experience, personality, and why you love caregiving..."
                rows={4} style={{ width: '100%', padding: '10px 12px', border: '1px solid #ddd', borderRadius: '8px', fontSize: '14px', fontFamily: 'inherit', resize: 'vertical', boxSizing: 'border-box' }} />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '8px' }}>Your Rates ($/hr)</label>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '12px' }}>
                <div>
                  <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', marginBottom: '4px' }}>Daytime (6a–6p)</div>
                  <div style={{ position: 'relative' }}>
                    <span style={{ position: 'absolute', left: '10px', top: '10px', color: 'var(--text-tertiary)', fontSize: '14px' }}>$</span>
                    <input type="number" value={profileForm.rateDaytime} onChange={(e) => setProfileForm(p => ({ ...p, rateDaytime: e.target.value }))}
                      placeholder="25" min="15" max="200" style={{ width: '100%', padding: '10px 10px 10px 24px', border: '1px solid #ddd', borderRadius: '8px', fontSize: '14px', boxSizing: 'border-box' }} />
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', marginBottom: '4px' }}>Evening (6p–12a)</div>
                  <div style={{ position: 'relative' }}>
                    <span style={{ position: 'absolute', left: '10px', top: '10px', color: 'var(--text-tertiary)', fontSize: '14px' }}>$</span>
                    <input type="number" value={profileForm.rateNighttime} onChange={(e) => setProfileForm(p => ({ ...p, rateNighttime: e.target.value }))}
                      placeholder="30" min="15" max="200" style={{ width: '100%', padding: '10px 10px 10px 24px', border: '1px solid #ddd', borderRadius: '8px', fontSize: '14px', boxSizing: 'border-box' }} />
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', marginBottom: '4px' }}>Overnight (12a–6a)</div>
                  <div style={{ position: 'relative' }}>
                    <span style={{ position: 'absolute', left: '10px', top: '10px', color: 'var(--text-tertiary)', fontSize: '14px' }}>$</span>
                    <input type="number" value={profileForm.rateOvernight} onChange={(e) => setProfileForm(p => ({ ...p, rateOvernight: e.target.value }))}
                      placeholder="35" min="15" max="200" style={{ width: '100%', padding: '10px 10px 10px 24px', border: '1px solid #ddd', borderRadius: '8px', fontSize: '14px', boxSizing: 'border-box' }} />
                  </div>
                </div>
              </div>
              <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', marginTop: '6px' }}>6-hour minimum per booking. Typical range: $20–$35/hr.</div>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '4px' }}>Food Allergies <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(optional — so families know)</span></label>
              <input type="text" value={profileForm.foodAllergies} onChange={(e) => setProfileForm(p => ({ ...p, foodAllergies: e.target.value }))}
                placeholder="e.g. peanuts, shellfish, none" style={{ width: '100%', padding: '10px 12px', border: '1px solid #ddd', borderRadius: '8px', fontSize: '14px', boxSizing: 'border-box' }} />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '4px' }}>Medical Conditions <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(optional — anything families should know)</span></label>
              <input type="text" value={profileForm.medicalConditions} onChange={(e) => setProfileForm(p => ({ ...p, medicalConditions: e.target.value }))}
                placeholder="e.g. asthma, none" style={{ width: '100%', padding: '10px 12px', border: '1px solid #ddd', borderRadius: '8px', fontSize: '14px', boxSizing: 'border-box' }} />
            </div>
          </div>
          <div style={{ display: 'flex', gap: '10px', marginTop: '20px' }}>
            <button onClick={() => setActiveTab('schedule')} style={{
              padding: '10px 24px', background: 'var(--badge-muted-bg)', color: 'var(--text-secondary)', border: 'none', borderRadius: '8px', fontSize: '14px', fontWeight: 600, cursor: 'pointer',
            }}>Back</button>
            <button onClick={saveOnboardingProfile} disabled={profileSaving || !profileForm.bio || !profileForm.rateDaytime} style={{
              padding: '10px 24px', background: profileForm.bio && profileForm.rateDaytime ? 'var(--role-color)' : 'var(--border-light)',
              color: 'var(--text-on-primary)', border: 'none', borderRadius: '8px', fontSize: '14px', fontWeight: 600,
              cursor: profileForm.bio && profileForm.rateDaytime ? 'pointer' : 'not-allowed', opacity: profileSaving ? 0.6 : 1,
            }}>{profileSaving ? 'Saving...' : 'Save Profile'}</button>
          </div>
        </div>
      )}

      {/* ─── Refer a Caregiver ─── */}
      <div style={{ marginBottom: 16 }}>
        <div onClick={() => setShowReferralSection(!showReferralSection)} style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          cursor: 'pointer', padding: '14px 18px',
          background: showReferralSection ? 'linear-gradient(135deg, #e8f5e9 0%, #f1f8e9 100%)' : 'var(--bg-card)',
          border: '1px solid #c8e6c9', borderRadius: 12,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 22 }}>{'\u{1F91D}'}</span>
            <div>
              <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--role-color)' }}>Refer a Caregiver</div>
              <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                {referralData ? `${referralData.totalClaimed || 0} joined` : 'Invite friends to join inPlace'}
              </div>
            </div>
          </div>
          <span style={{ fontSize: 18, color: 'var(--text-muted)', transform: showReferralSection ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s' }}>{'\u25BC'}</span>
        </div>
        {showReferralSection && (
          <div style={{ background: 'var(--bg-surface)', border: '1px solid #e0e0e0', borderTop: 'none', borderRadius: '0 0 12px 12px', padding: '18px' }}>
            {/* Referral link */}
            {referralData && (
              <div style={{ marginBottom: 16, padding: '12px 14px', background: 'var(--color-success-bg)', border: '1px solid var(--color-success)', borderRadius: 10 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--role-color)', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 6 }}>Your Referral Link</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input type="text" readOnly value={referralData.referralLink || ''} style={{
                    flex: 1, padding: '8px 10px', border: '1px solid #ddd', borderRadius: 6, fontSize: 12, color: 'var(--text-secondary)', background: 'var(--bg-surface)',
                  }} />
                  {/* v1.105.69 — the write was discarded and the toast fired unconditionally.
                      A caregiver pasted nothing, sent nothing, and lost the referral credit. */}
                  <button onClick={async () => {
                    const ok = await copyText(referralData.referralLink || '');
                    showToast(ok ? 'Link copied!' : 'Could not copy — press and hold the link to copy it', ok ? 'success' : 'error');
                  }} style={{
                    padding: '8px 14px', background: 'var(--role-color)', color: 'var(--text-on-primary)', border: 'none', borderRadius: 6, fontSize: 12, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap',
                  }}>Copy</button>
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>Share this link — anyone who signs up through it is automatically credited to you.</div>

                {/* v1.105.26 — the same link, scannable.
                    Copy-paste works when the other person is somewhere else. In person it
                    does not: you end up reading a URL aloud or spelling out a code. This is
                    for the conversation that happens standing in a kitchen or a break room,
                    which at this stage is how most caregivers will actually hear about it.
                    Encodes the SAME referral link, so credit still lands. */}
                <button onClick={() => setShowReferralQr(v => !v)} style={{
                  marginTop: 10, padding: '6px 12px', background: 'var(--bg-surface)',
                  border: '1px solid var(--border-color)', borderRadius: 6, fontSize: 12,
                  fontWeight: 600, color: 'var(--role-color)', cursor: 'pointer',
                }}>
                  {showReferralQr ? 'Hide QR code' : 'Show QR code'}
                </button>
                {showReferralQr && (
                  <div style={{ marginTop: 12, textAlign: 'center' }}>
                    <img src="/api/referrals/qr" alt="QR code for your referral link"
                      width="200" height="200"
                      style={{ background: '#fff', padding: 10, borderRadius: 10, border: '1px solid var(--border-color)' }} />
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 6 }}>
                      Hold this up — they scan it with their camera and land on sign-up with your
                      referral already applied.
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Send referral form */}
            <div style={{ marginBottom: 16 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', marginBottom: 8 }}>Send a Referral Invite</div>
              <div style={{ display: 'grid', gap: 8 }}>
                <input type="text" value={refName} onChange={(e) => setRefName(e.target.value)}
                  placeholder="Friend's name" style={{ padding: '10px 12px', border: '1px solid #ddd', borderRadius: 8, fontSize: 13, boxSizing: 'border-box' }} />
                <input type="email" value={refEmail} onChange={(e) => setRefEmail(e.target.value)}
                  placeholder="Email address" style={{ padding: '10px 12px', border: '1px solid #ddd', borderRadius: 8, fontSize: 13, boxSizing: 'border-box' }} />
                <input type="tel" value={refPhone} onChange={(e) => setRefPhone(e.target.value)}
                  placeholder="Phone (optional)" style={{ padding: '10px 12px', border: '1px solid #ddd', borderRadius: 8, fontSize: 13, boxSizing: 'border-box' }} />
              </div>
              {refMsg && <div style={{ fontSize: 12, color: refMsg.includes('error') || refMsg.includes('already') ? 'var(--color-error)' : 'var(--color-success)', marginTop: 6 }}>{refMsg}</div>}
              <button onClick={async () => {
                if (!refEmail.trim()) { setRefMsg('Email is required'); return; }
                setRefSending(true); setRefMsg('');
                try {
                  const res = await apiFetch('/api/referrals/send', {
                    method: 'POST',
                    body: JSON.stringify({ email: refEmail.trim(), phone: refPhone.trim() || null, name: refName.trim() || null }),
                  });
                  if (res?.ok) {
                    setRefMsg('Referral sent!');
                    setRefName(''); setRefEmail(''); setRefPhone('');
                    // Refresh referral list
                    apiFetch('/api/referrals/list').then(r => r?.ok && r.json().then(d => setReferralList(d.referrals || []))).catch(() => {});
                    apiFetch('/api/referrals/my-code').then(r => r?.ok && r.json().then(d => setReferralData(d))).catch(() => {});
                  } else {
                    const d = await res.json().catch(() => ({}));
                    setRefMsg(d.error || 'Failed to send referral');
                  }
                } catch (err) { setRefMsg('Failed to send referral'); }
                setRefSending(false);
              }} disabled={refSending} style={{
                marginTop: 10, padding: '10px 20px', background: refSending ? 'var(--border-light)' : 'var(--role-color)', color: 'var(--text-on-primary)',
                border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: refSending ? 'wait' : 'pointer',
              }}>{refSending ? 'Sending...' : 'Send Invite'}</button>
            </div>

            {/* Sent referrals list */}
            {referralList.length > 0 && (
              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 8 }}>
                  Sent Referrals ({referralList.length})
                </div>
                {referralList.slice(0, 10).map(r => (
                  <div key={r.id} style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                    padding: '8px 10px', borderBottom: '1px solid #f0f0f0', fontSize: 13,
                  }}>
                    <div>
                      <span style={{ color: 'var(--text-primary)' }}>{r.referred_email || r.referred_phone || '—'}</span>
                      {r.claimed_first_name && <span style={{ color: 'var(--role-color)', fontWeight: 600, marginLeft: 6 }}>{r.claimed_first_name} {r.claimed_last_name}</span>}
                    </div>
                    <span style={{
                      fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 10,
                      background: r.status === 'claimed' ? 'var(--color-success-bg)' : 'var(--color-warning-bg)',
                      color: r.status === 'claimed' ? 'var(--color-success)' : '#f57c00',
                    }}>{r.status === 'claimed' ? '\u2713 Joined' : 'Pending'}</span>
                  </div>
                ))}
              </div>
            )}

            {/* Milestones summary */}
            {milestones.length > 0 && (
              <div style={{ marginTop: 16, padding: '12px 14px', background: 'var(--color-warning-bg)', borderRadius: 10, border: '1px solid #ffe082' }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: '#f57c00', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 6 }}>Your Milestones</div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {[10, 25, 50, 100, 250, 500].map(v => {
                    const achieved = milestones.find(m => m.milestone_value === v);
                    return (
                      <div key={v} style={{
                        padding: '6px 12px', borderRadius: 16, fontSize: 12, fontWeight: 600,
                        background: achieved ? 'var(--color-success)' : 'var(--bg-primary)',
                        color: achieved ? 'var(--text-on-primary)' : 'var(--text-muted)',
                        border: achieved ? 'none' : '1px solid #e0e0e0',
                      }}>{v} sessions</div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ─── Tips & Thanks ─── */}
      {tipsData && tipsData.tips && tipsData.tips.length > 0 && (
        <div style={{ marginBottom: 16 }}>
          <div onClick={() => setShowTipsSection(!showTipsSection)} style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            cursor: 'pointer', padding: '14px 18px',
            background: showTipsSection ? 'var(--color-warning-bg)' : 'var(--bg-card)',
            border: '1px solid var(--border-color)', borderRadius: 12,
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ fontSize: 22 }}>{'\uD83D\uDC9B'}</span>
              <div>
                <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--color-warning)' }}>Tips & Thanks</div>
                <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                  ${(tipsData.totalCents / 100).toFixed(2)} from {tipsData.tips.length} {tipsData.tips.length === 1 ? 'tip' : 'tips'}
                </div>
              </div>
            </div>
            <span style={{ fontSize: 18, color: 'var(--text-muted)', transform: showTipsSection ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s' }}>{'\u25BC'}</span>
          </div>
          {showTipsSection && (
            <div style={{ background: 'var(--bg-surface)', border: '1px solid #e0e0e0', borderTop: 'none', borderRadius: '0 0 12px 12px', padding: '14px 18px' }}>
              {tipsData.tips.slice(0, 20).map(tip => (
                <div key={tip.id} style={{ padding: '10px 0', borderBottom: '1px solid #f5f5f5', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, color: 'var(--text-primary)' }}>
                      <span style={{ fontWeight: 600 }}>{tip.family_name || 'A family'}</span>
                      {tip.scheduled_date && <span style={{ color: 'var(--text-muted)' }}> — {tip.scheduled_date}</span>}
                    </div>
                    {tip.reason_text && (
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)', fontStyle: 'italic', marginTop: 3, lineHeight: 1.4 }}>
                        "{tip.reason_text}"
                      </div>
                    )}
                  </div>
                  <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--color-warning)', whiteSpace: 'nowrap' }}>
                    ${(tip.amount_cents / 100).toFixed(2)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}


      </div>{/* end tabContentRef wrapper */}

        </div>{/* end lock-content */}
      </div>{/* end onboarding-content-lock */}

      {/* v1.154.0 — the hand-off note, before check-out or from the visit card */}
      {handoffFor && typeof HandoffSheet !== 'undefined' && (
        <HandoffSheet
          sessionId={handoffFor.s.id}
          timezone={handoffFor.s.timezone}
          checkingOut={!!handoffFor.then}
          onClose={() => setHandoffFor(null)}
          onDone={async () => {
            const then = handoffFor.then;
            setHandoffFor(null);
            try { const dr = await apiFetch('/api/dashboard'); if (dr?.ok) setData(await dr.json()); } catch {}
            if (then) then();
          }}
        />
      )}

      {/* Visit Log Modal */}
      {visitLogSession && (
        <div style={{
          position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex',
          alignItems: 'center', justifyContent: 'center', zIndex: 1000,
        }}>
          <div style={{
            background: 'var(--bg-surface)', borderRadius: '12px', padding: '24px', width: '480px', maxWidth: '90vw',
            maxHeight: '90vh', overflow: 'auto',
          }}>
            <h3 style={{ marginTop: 0 }}>Log Visit — {visitLogSession.recipientName}</h3>
            <p style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>
              {visitLogSession.date} at {visitLogSession.time} &bull; {formatServiceType(visitLogSession.serviceType)}
            </p>

            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, marginBottom: '6px' }}>Visit Summary *</label>
              <textarea value={logSummary} onChange={e => setLogSummary(e.target.value)}
                placeholder="How did the visit go? What activities did you do together?"
                style={{ width: '100%', minHeight: '80px', padding: '10px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '13px', resize: 'vertical' }}
              />
            </div>

            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, marginBottom: '6px' }}>Mood / Condition</label>
              <div style={{ display: 'flex', gap: '8px' }}>
                {['great', 'good', 'fair', 'difficult'].map(m => (
                  <button key={m} onClick={() => setLogMood(m)} style={{
                    padding: '6px 14px', borderRadius: '16px', border: logMood === m ? '2px solid #1b6b5a' : '2px solid #ddd',
                    background: logMood === m ? 'var(--bg-teal-light)' : 'var(--bg-card)', cursor: 'pointer', fontSize: '12px',
                    fontWeight: logMood === m ? 600 : 400, textTransform: 'capitalize',
                  }}>{m === 'great' ? '😊' : m === 'good' ? '🙂' : m === 'fair' ? '😐' : '😟'} {m}</button>
                ))}
              </div>
            </div>

            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, marginBottom: '6px' }}>Additional Notes</label>
              <textarea value={logNotes} onChange={e => setLogNotes(e.target.value)}
                placeholder="Any concerns, observations, or things the family should know?"
                style={{ width: '100%', minHeight: '60px', padding: '10px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '13px', resize: 'vertical' }}
              />
            </div>

            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, marginBottom: '6px' }}>📸 Visit Photos (up to 5)</label>
              <p style={{ fontSize: '12px', color: 'var(--text-tertiary)', margin: '0 0 8px' }}>
                Share photos from the visit with the family — activities, meals, smiles!
              </p>
              <input type="file" ref={photoInputRef} accept="image/*" multiple onChange={handlePhotoSelect}
                style={{ display: 'none' }} />
              <button onClick={() => photoInputRef.current?.click()} style={{
                padding: '16px', background: logPhotos.length > 0 ? 'var(--color-success-bg)' : 'var(--bg-primary)',
                border: logPhotos.length > 0 ? '2px solid #1b6b5a' : '2px dashed #ccc', borderRadius: '10px',
                cursor: 'pointer', fontSize: '14px', color: logPhotos.length > 0 ? 'var(--role-color)' : 'var(--text-secondary)',
                width: '100%', fontWeight: logPhotos.length > 0 ? 600 : 400,
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
              }}>
                <span style={{ fontSize: '20px' }}>{logPhotos.length > 0 ? '✅' : '📷'}</span>
                {logPhotos.length > 0 ? `${logPhotos.length} photo${logPhotos.length > 1 ? 's' : ''} selected — tap to add more` : 'Tap to add visit photos'}
              </button>
              {photoPreviewUrls.length > 0 && (
                <div style={{ display: 'flex', gap: '8px', marginTop: '8px', flexWrap: 'wrap' }}>
                  {photoPreviewUrls.map((url, idx) => (
                    <div key={idx} style={{ position: 'relative', width: '72px', height: '72px' }}>
                      <img src={url} alt={`Photo ${idx + 1}`} style={{
                        width: '72px', height: '72px', objectFit: 'cover', borderRadius: '8px', border: '1px solid #ddd',
                      }} />
                      <button onClick={() => removePhoto(idx)} style={{
                        position: 'absolute', top: '-6px', right: '-6px', width: '20px', height: '20px',
                        background: 'var(--color-error)', color: 'var(--text-on-primary)', border: 'none', borderRadius: '50%',
                        fontSize: '12px', cursor: 'pointer', lineHeight: '20px', padding: 0,
                      }}>×</button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button onClick={() => setVisitLogSession(null)} style={{
                padding: '10px 20px', border: '1px solid #ddd', background: 'var(--bg-surface)', borderRadius: '8px',
                cursor: 'pointer', fontSize: '13px',
              }}>Cancel</button>
              <button onClick={handleSubmitVisitLog} disabled={!logSummary.trim() || submittingLog} style={{
                padding: '10px 20px', background: 'var(--role-color)', color: 'var(--text-on-primary)', border: 'none',
                borderRadius: '8px', cursor: 'pointer', fontSize: '13px', fontWeight: 600,
                opacity: (!logSummary.trim() || submittingLog) ? 0.5 : 1,
              }}>{submittingLog ? 'Submitting...' : 'Submit Visit Log'}</button>
            </div>
          </div>
        </div>
      )}

      {/* ─── CHECK-IN FULL-SCREEN FLOW (stepper: Briefing → Check In) ─── */}
      {checkInSession && (
        <div style={{
          position: 'fixed', inset: 0, background: 'var(--bg-surface)', zIndex: 1200,
          display: 'flex', flexDirection: 'column',
        }}>
          {/* ── STEPPER BAR ── */}
          <div style={{
            display: 'flex', alignItems: 'center', padding: '14px 20px',
            background: 'var(--bg-primary)', borderBottom: '1px solid var(--border-light)',
          }}>
            {[
              { key: 'briefing', label: 'Briefing', num: 1 },
              ...(firstVisitNeeded ? [{ key: 'first-visit', label: 'Confirm', num: 2 }] : []),
              { key: 'checkin', label: 'Check In', num: firstVisitNeeded ? 3 : 2 },
            ].map((step, i, arr) => {
              const steps = ['briefing', ...(firstVisitNeeded ? ['first-visit'] : []), 'checkin'];
              const currentIdx = steps.indexOf(checkInStep);
              const stepIdx = steps.indexOf(step.key);
              const isDone = stepIdx < currentIdx;
              const isActive = stepIdx === currentIdx;
              return React.createElement(React.Fragment, { key: step.key },
                React.createElement('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center' } },
                  React.createElement('div', { style: {
                    width: 32, height: 32, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontSize: 13, fontWeight: 700, transition: 'all 0.3s',
                    background: isDone ? 'var(--color-success)' : isActive ? 'var(--role-color)' : 'var(--bg-primary)',
                    color: isDone || isActive ? 'var(--text-on-primary)' : 'var(--text-muted)',
                    border: isDone ? 'none' : isActive ? 'none' : '2px solid var(--border-light)',
                    boxShadow: isActive ? '0 0 10px rgba(27,107,90,0.3)' : 'none',
                  }}, isDone ? '✓' : step.num),
                  React.createElement('div', { style: {
                    fontSize: 9, marginTop: 3, fontWeight: isActive ? 700 : 500,
                    color: isDone ? 'var(--color-success)' : isActive ? 'var(--role-color)' : 'var(--text-muted)',
                  }}, step.label)
                ),
                i < arr.length - 1 ? React.createElement('div', { style: {
                  flex: 1, height: 2, margin: '0 8px', marginBottom: 14,
                  background: isDone ? 'var(--color-success)' : 'var(--border-light)',
                }}) : null
              );
            })}
            <div style={{ flex: 1 }}></div>
            <button onClick={() => setExitWarningOpen(true)} style={{
              background: 'var(--bg-primary)', border: '1px solid var(--border-light)', borderRadius: '50%',
              width: 32, height: 32, display: 'flex', alignItems: 'center', justifyContent: 'center',
              cursor: 'pointer', color: 'var(--text-muted)', fontSize: 16, marginBottom: 14,
            }}>✕</button>
          </div>

          {/* ── Step content area ── */}
          <div style={{ flex: 1, overflowY: 'auto', padding: '20px 16px', maxWidth: 520, width: '100%', margin: '0 auto' }}>

            {/* ── STEP 1: Care Briefing ── */}
            {checkInStep === 'briefing' && (() => {
              const recipName = (checkInSession.recipientName || checkInSession.recipient_name || '').split(' ')[0] || 'the care recipient';
              const bd = briefingData;
              return React.createElement('div', null,
                React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 } },
                  React.createElement('div', { style: {
                    background: 'linear-gradient(135deg, #1b6b5a, #2a9d8f)', borderRadius: 10, padding: '8px 12px',
                    display: 'flex', alignItems: 'center', gap: 6,
                  }},
                    React.createElement('span', { style: { fontSize: 16 }, dangerouslySetInnerHTML: { __html: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--bg-surface)" stroke-width="2"><path d="M12 2a4 4 0 0 1 4 4v2a4 4 0 0 1-8 0V6a4 4 0 0 1 4-4z"/><path d="M4.5 16.5c0-3 2.5-4.5 7.5-4.5s7.5 1.5 7.5 4.5"/><circle cx="12" cy="17" r="4"/><path d="M12 15v4m-2-2h4"/></svg>' } }),
                    React.createElement('span', { style: { color: 'var(--text-on-primary)', fontSize: 13, fontWeight: 700, letterSpacing: 0.5 } }, 'AI Care Briefing')
                  ),
                  React.createElement('div', { style: { flex: 1 } }),
                  React.createElement('button', {
                    onClick: () => setExitWarningOpen(true),
                    style: { background: 'none', border: 'none', fontSize: 22, cursor: 'pointer', color: 'var(--text-muted)', padding: 4 }
                  }, '×')
                ),

                React.createElement('h3', { style: { margin: '0 0 4px 0', fontSize: 20 } },
                  bd?.recipientName || recipName
                ),
                React.createElement('p', { style: { fontSize: 13, color: 'var(--text-tertiary)', margin: '0 0 16px 0' } },
                  (() => {
                    // scheduled_date/scheduled_time are naive care-location values — format
                    // them directly ("Jul 12 at 9:59 PM"), never re-parse through device time.
                    const rawD = ((checkInSession.date || checkInSession.scheduled_date || '') + '').split('T')[0];
                    const rawT = (checkInSession.time || checkInSession.scheduled_time || '') + '';
                    const dObj = rawD ? TimezoneHelper.parseDate(rawD) : null;
                    const dLabel = dObj && !isNaN(dObj.getTime()) ? dObj.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : rawD;
                    const tLabel = rawT ? (/[AaPp][Mm]/.test(rawT) ? rawT : TimezoneHelper.formatTime(rawT)) : '';
                    const when = dLabel + (tLabel ? ' at ' + tLabel : '');
                    return [bd?.sessionServiceType, when].filter(Boolean).join(' · ');
                  })()
                ),

                // v1.156.1 — overnight from the InPlace Hub goes first of all. Pete: "if there's
                // something to add from the overnight, I would want that at the top."
                (bd && bd.nightNote)
                  ? React.createElement('div', { 'data-testid': 'briefing-night-note', style: {
                      padding: '12px 14px', borderRadius: 10, marginBottom: 14, background: 'var(--bg-highlight)',
                      border: '2px solid var(--role-color)', fontSize: 14, lineHeight: 1.5, color: 'var(--text-primary)',
                    } },
                      React.createElement('div', { style: { fontSize: 12, fontWeight: 700, color: 'var(--role-color)', marginBottom: 4, textTransform: 'uppercase', letterSpacing: 0.5 } }, '\u{1F319} Overnight'),
                      bd.nightNote)
                  : null,

                // v1.154.0 — the hand-off from the caregiver before her comes first of all.
                (typeof HandoffIncoming !== 'undefined')
                  ? React.createElement(HandoffIncoming, { sessionId: checkInSession.id, timezone: checkInSession.timezone })
                  : null,

                // v1.109.9 — the to-dos the family left for whoever came next (e4cd314a). Read here,
                // before she starts, so the stove gets locked on THIS visit, not the next one.
                (typeof CareTodoList !== 'undefined' && checkInSession.careRecipientId)
                  ? React.createElement(CareTodoList, {
                      recipientIds: [checkInSession.careRecipientId],
                      heading: 'To-dos for this visit', hideWhenNothingOpen: true, framed: true,
                    })
                  : null,

                briefingLoading
                  ? React.createElement('div', { style: { textAlign: 'center', padding: '30px 0', color: 'var(--text-tertiary)' } },
                      React.createElement('div', { style: { fontSize: 14 } }, 'Loading care briefing...'))
                  : React.createElement('div', null,
                      // ── Experience-aware narrative ──
                      bd?.isExperienced
                        ? React.createElement('div', { style: {
                            padding: 14, background: 'var(--bg-highlight)', borderRadius: 10, border: '1px solid #d4edda', marginBottom: 14,
                          }},
                            React.createElement('div', { style: { fontSize: 13, color: 'var(--role-color)', fontWeight: 600, marginBottom: 6 } },
                              'You\'ve visited ' + (bd?.recipientName || recipName) + ' ' + (bd?.visitCount || 'several') + ' times'),
                            bd?.caregiverBriefing
                              ? React.createElement('div', { style: { fontSize: 13, color: 'var(--text-primary)', lineHeight: 1.55, whiteSpace: 'pre-line' } }, bd.caregiverBriefing)
                              : React.createElement('div', { style: { fontSize: 13, color: 'var(--text-secondary)', fontStyle: 'italic' } }, 'No care briefing has been set by the care team yet.')
                          )
                        : React.createElement('div', null,
                            // New caregiver — full briefing
                            React.createElement('div', { style: {
                              padding: 14, background: 'var(--bg-warm)', borderRadius: 10, border: '1px solid #ffe0c0', marginBottom: 14,
                            }},
                              React.createElement('div', { style: { fontSize: 12, fontWeight: 700, color: 'var(--accent-color)', marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.5 } },
                                'First visit — please review carefully'),
                              bd?.caregiverBriefing
                                ? React.createElement('div', { style: { fontSize: 13, color: 'var(--text-primary)', lineHeight: 1.55, whiteSpace: 'pre-line' } }, bd.caregiverBriefing)
                                : React.createElement('div', { style: { fontSize: 13, color: 'var(--text-secondary)', fontStyle: 'italic' } }, 'No care briefing has been set by the care team yet.'),
                              bd?.healthConditions && bd.healthConditions.length > 0
                                ? React.createElement('div', { style: { marginTop: 10 } },
                                    React.createElement('div', { style: { fontSize: 12, fontWeight: 600, color: 'var(--color-error)', marginBottom: 4 } }, 'Health conditions:'),
                                    bd.healthConditions.map((c, i) =>
                                      React.createElement('div', { key: i, style: { fontSize: 12, color: 'var(--text-secondary)', paddingLeft: 10, marginBottom: 2 } }, '• ' + c)
                                    )
                                  )
                                : null,
                              bd?.medications && bd.medications.length > 0
                                ? React.createElement('div', { style: { marginTop: 8 } },
                                    React.createElement('div', { style: { fontSize: 12, fontWeight: 600, color: 'var(--color-info)', marginBottom: 4 } }, 'Current medications:'),
                                    bd.medications.map((m, i) =>
                                      React.createElement('div', { key: i, style: { fontSize: 12, color: 'var(--text-secondary)', paddingLeft: 10, marginBottom: 2 } }, '• ' + m)
                                    )
                                  )
                                : null,
                              bd?.foodAllergies
                                ? React.createElement('div', { style: { marginTop: 8, fontSize: 12 } },
                                    React.createElement('span', { style: { fontWeight: 600, color: 'var(--color-warning)' } }, 'Food allergies: '),
                                    React.createElement('span', { style: { color: 'var(--text-secondary)' } }, bd.foodAllergies)
                                  )
                                : null
                            )
                          ),

                      // ── Special instructions for this session ──
                      // v1.109.6 — first, above the AI summary, with its own checkbox: these are the
                      // family's words for today, and "reviewed the briefing" does not cover them.
                      wizardHasInstructions
                        ? React.createElement('div', { 'data-testid': 'wizard-instructions', style: {
                            padding: 12, background: 'var(--bg-highlight)', borderRadius: 8,
                            border: instructionsAcked ? '2px solid #4caf50' : '2px solid var(--color-warning)', marginBottom: 14,
                          }},
                            React.createElement('div', { style: { fontSize: 12, fontWeight: 700, color: 'var(--role-color)', marginBottom: 4, textTransform: 'uppercase', letterSpacing: '0.4px' } }, '\u{1F4CB} Today\'s instructions from the family'),
                            React.createElement('div', { style: { fontSize: 14, color: 'var(--text-primary)', whiteSpace: 'pre-wrap', lineHeight: 1.5 } }, wizardInstructions),
                            React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, cursor: 'pointer' } },
                              React.createElement('input', {
                                type: 'checkbox', checked: instructionsAcked,
                                onChange: (e) => setInstructionsAcked(e.target.checked),
                                style: { width: 18, height: 18, accentColor: 'var(--role-color)' },
                              }),
                              React.createElement('span', { style: { fontSize: 13, fontWeight: 600, color: instructionsAcked ? 'var(--color-success)' : 'var(--text-primary)' } },
                                'I\'ve read today\'s instructions')
                            )
                          )
                        : null,

                      // ── iPAi synthesis (or fallback to raw notes) ──
                      // v1.141.2 — theme colours only. This box was a hard-coded pale green with
                      // var(--text-primary) text: in dark mode that's near-white on near-white, and
                      // Kay's Samsung (dark mode) showed a blank grey panel at her first check-in.
                      bd?.notesSynthesis
                        ? React.createElement('div', { style: {
                            padding: 14, background: 'var(--bg-highlight)', borderRadius: 10,
                            border: '1px solid var(--border-color)', marginBottom: 14,
                          }},
                            React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 } },
                              React.createElement('span', { style: { fontSize: 14 } }, '\u{1F9E0}'),
                              React.createElement('span', { style: { fontSize: 12, fontWeight: 700, color: 'var(--role-color)', textTransform: 'uppercase', letterSpacing: 0.5 } }, 'What to know today')
                            ),
                            React.createElement('div', { style: { fontSize: 14, color: 'var(--text-primary)', lineHeight: 1.6 } }, bd.notesSynthesis)
                          )
                        : (bd?.recentNotes && bd.recentNotes.length > 0)
                          ? React.createElement('div', { style: {
                              padding: 12, background: 'var(--color-purple-bg)', borderRadius: 8, border: '1px solid var(--border-color)', marginBottom: 14,
                            }},
                              React.createElement('div', { style: { fontSize: 12, fontWeight: 600, color: 'var(--color-purple)', marginBottom: 8 } }, 'Recent Care Notes'),
                              bd.recentNotes.map((n, i) =>
                                React.createElement('div', { key: i, style: {
                                  fontSize: 12, color: 'var(--text-primary)', lineHeight: 1.5,
                                  padding: '8px 0', borderBottom: i < bd.recentNotes.length - 1 ? '1px solid var(--border-light)' : 'none',
                                }},
                                  React.createElement('div', { style: { fontSize: 10, color: 'var(--text-muted)', marginBottom: 3, fontWeight: 600 } },
                                    n.createdAt ? TimezoneHelper.formatTimestamp(n.createdAt, checkInSession.timezone, { month: 'short', day: 'numeric' }) : ''
                                  ),
                                  n.content
                                )
                              )
                            )
                          : null,

                    )
              );
            })()}

            {/* ── STEP 1.5: First-Visit Confirmation (conditional) ── */}
            {checkInStep === 'first-visit' && React.createElement('div', null,
              React.createElement('div', { style: { textAlign: 'center', marginBottom: 20 } },
                React.createElement('div', { style: { fontSize: 40, marginBottom: 8 } }, '\u{1F44B}'),
                React.createElement('h3', { style: { marginTop: 0, marginBottom: 4, fontSize: 20 } }, 'First Visit Confirmation'),
                React.createElement('p', { style: { fontSize: 13, color: 'var(--text-secondary)', margin: 0 } },
                  'This is your first session with ' + firstVisitName + '. Please confirm their awareness.')
              ),

              React.createElement('div', { style: { padding: 16, background: 'var(--color-warning-bg)', borderRadius: 10, border: '2px solid #e8724a', marginBottom: 16 } },
                React.createElement('div', { style: { fontSize: 14, fontWeight: 700, marginBottom: 12, color: 'var(--color-warning)' } },
                  'Is ' + firstVisitName.split(' ')[0] + ' aware that you\'re here to provide care today?'),
                [
                  { key: 'yes', label: 'Yes, they acknowledged me', emoji: '\u2705' },
                  // v1.153.3 \u2014 Pete, 11/23: "we need an option besides whether or not Betty is
                  // aware. Because she was asleep." Asleep is not a concern: nothing is paused
                  // and nobody is alerted; the question comes back at the fifteen-minute check.
                  { key: 'asleep', label: firstVisitName.split(' ')[0] + ' is asleep \u2014 I\u2019ll ask when they wake', emoji: '\uD83D\uDE34' },
                  { key: 'no', label: 'They seem unaware of my visit', emoji: '\u26A0\uFE0F' },
                  { key: 'unable', label: 'Unable to assess their awareness', emoji: '\u2753' },
                ].map(opt =>
                  React.createElement('label', {
                    key: opt.key,
                    style: {
                      display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', marginBottom: 6,
                      borderRadius: 8, cursor: 'pointer',
                      background: firstVisitChoice === opt.key ? 'var(--color-warning-bg)' : 'var(--bg-card)',
                      border: firstVisitChoice === opt.key ? '2px solid #e8724a' : '2px solid #eee',
                    }
                  },
                    React.createElement('input', {
                      type: 'radio', name: 'firstVisitChoice', value: opt.key,
                      checked: firstVisitChoice === opt.key,
                      onChange: () => setFirstVisitChoice(opt.key),
                      style: { accentColor: 'var(--accent-color)' }
                    }),
                    React.createElement('span', { style: { fontSize: 16 } }, opt.emoji),
                    React.createElement('span', { style: { fontSize: 13, fontWeight: firstVisitChoice === opt.key ? 700 : 400 } }, opt.label)
                  )
                ),

                (firstVisitChoice === 'no' || firstVisitChoice === 'unable') && React.createElement('div', { style: { marginTop: 12 } },
                  React.createElement('label', { style: { display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4, color: 'var(--text-secondary)' } }, 'Notes (optional — will be shared with the family):'),
                  React.createElement('textarea', {
                    value: firstVisitNotes, onChange: e => setFirstVisitNotes(e.target.value),
                    placeholder: 'Describe what you observed...',
                    style: { width: '100%', minHeight: 70, padding: 10, borderRadius: 8, border: '1px solid #ddd', fontSize: 13, resize: 'vertical', boxSizing: 'border-box' }
                  })
                )
              ),

              React.createElement('div', { style: { display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 20 } },
                React.createElement('button', {
                  onClick: () => setCheckInStep('briefing'),
                  style: { padding: '10px 20px', border: '1px solid #ddd', background: 'var(--bg-surface)', borderRadius: 8, cursor: 'pointer', fontSize: 13 }
                }, '\u2190 Back'),
                React.createElement('button', {
                  onClick: async () => {
                    if (!firstVisitChoice) return;
                    setFirstVisitSubmitting(true);
                    try {
                      await apiFetch('/api/sessions/' + checkInSession.id + '/first-visit-confirm', {
                        method: 'POST',
                        body: JSON.stringify({ confirmation: firstVisitChoice, notes: firstVisitNotes || null }),
                      });
                    } catch (e) { console.error('First-visit confirm error:', e); }
                    setFirstVisitSubmitting(false);
                    setCheckInStep('checkin');
                  },
                  disabled: !firstVisitChoice || firstVisitSubmitting,
                  style: {
                    padding: '10px 24px', background: firstVisitChoice ? 'var(--role-color)' : 'var(--border-light)', color: 'var(--text-on-primary)', border: 'none',
                    borderRadius: 8, cursor: firstVisitChoice ? 'pointer' : 'not-allowed', fontSize: 14, fontWeight: 700,
                  }
                }, firstVisitSubmitting ? 'Submitting...' : 'Continue to Check In \u2192')
              )
            )}

            {/* ── STEP 2: Check In (mood, location, confirm) ── */}
            {/* ─── v1.106.48 — check-in stops asking a question she cannot answer yet ───
                Pete: "We're asking them to declare how the patient is doing before they've had
                a chance to interact when they start their day." She is at the door with her
                coat on. Whatever she picks is a guess, and a guess recorded as an observation
                is worse than none, because the family reads it as one. The eight faces now
                appear fifteen minutes in — see the settled-in card on the active visit. */}
            {checkInStep === 'checkin' && React.createElement('div', null,
              React.createElement('div', { style: { textAlign: 'center', marginBottom: 20 } },
                React.createElement('h3', { style: { marginTop: 0, marginBottom: 4, fontSize: 22 } }, 'Almost there!'),
                React.createElement('p', { style: { fontSize: 13, color: 'var(--text-secondary)', margin: 0 } },
                  ((first) => first ? `We\u2019ll ask how ${first} is doing in a little while, once you\u2019ve settled in.` : 'We\u2019ll ask how the visit is going in a little while, once you\u2019ve settled in.')((checkInSession.recipientName || checkInSession.recipient_name || '').split(' ')[0])
                )
              ),

              checkInLocation
                ? React.createElement('div', { style: { marginBottom: 16, padding: 12, background: 'var(--color-success-bg)', borderRadius: 10, border: '1px solid var(--color-success)', fontSize: 13, color: 'var(--color-success)', display: 'flex', alignItems: 'center', gap: 8 } },
                    React.createElement('span', { style: { fontSize: 16 } }, '📍'), 'Location captured · ' + Math.round(checkInLocation.accuracy || 0) + 'm accuracy')
                : null,
              locationError && !checkInLocation
                ? React.createElement('div', { style: { marginBottom: 16, padding: 12, background: 'var(--color-warning-bg)', borderRadius: 10, border: '1px solid var(--color-warning)', fontSize: 13, color: 'var(--color-warning)', display: 'flex', alignItems: 'center', gap: 8 } },
                    React.createElement('span', { style: { fontSize: 16 } }, '⚠️'), 'Location unavailable — you can still check in')
                : null,

              // Back link
              React.createElement('button', {
                onClick: () => setCheckInStep(firstVisitNeeded ? 'first-visit' : 'briefing'),
                style: { background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, color: 'var(--text-muted)', padding: '8px 0', marginBottom: 8 }
              }, '\u2190 Back to briefing'),
            )}

          </div>{/* end step content area */}

          {/* ── PINNED BRIEFING FOOTER (acknowledge + continue) ── */}
          {checkInStep === 'briefing' && React.createElement('div', {
            style: {
              flexShrink: 0,
              padding: '12px 16px', paddingBottom: 'max(12px, env(safe-area-inset-bottom))',
              background: 'var(--bg-surface)',
              borderTop: '1px solid var(--border-light)',
              maxWidth: 520, width: '100%', margin: '0 auto',
              boxSizing: 'border-box',
            }
          },
            React.createElement('label', {
              style: {
                display: 'flex', alignItems: 'flex-start', gap: 10, padding: 12,
                background: briefingAcked ? 'var(--color-success-bg)' : 'var(--bg-primary)', borderRadius: 10,
                border: briefingAcked ? '2px solid #4caf50' : '2px solid #ddd', cursor: 'pointer',
                transition: 'all 0.2s', marginBottom: 12,
              }
            },
              React.createElement('input', {
                type: 'checkbox', checked: briefingAcked,
                onChange: (e) => setBriefingAcked(e.target.checked),
                style: { marginTop: 2, width: 18, height: 18, accentColor: 'var(--role-color)' }
              }),
              React.createElement('span', { style: { fontSize: 13, fontWeight: 600, color: briefingAcked ? 'var(--color-success)' : 'var(--text-secondary)' } },
                'I\'ve reviewed this care briefing')
            ),
            React.createElement('button', {
              onClick: async () => {
                if (!briefingReady) {
                  setContinueShaking(true);
                  setContinueHintVisible(true);
                  setTimeout(() => setContinueShaking(false), 400);
                  return;
                }
                setContinueHintVisible(false);
                try {
                  const fvRes = await apiFetch('/api/sessions/' + checkInSession.id + '/first-visit-check');
                  if (fvRes?.ok) {
                    const fvData = await fvRes.json();
                    if (fvData.needsConfirmation) {
                      setFirstVisitNeeded(true);
                      setFirstVisitName(fvData.recipientName || 'the care recipient');
                      setFirstVisitChoice('');
                      setFirstVisitNotes('');
                      setCheckInStep('first-visit');
                      return;
                    }
                  }
                } catch (e) { console.error('First-visit check failed:', e); }
                setCheckInStep('checkin');
              },
              style: {
                width: '100%', padding: '16px', borderRadius: 14,
                fontSize: 16, fontWeight: 700, cursor: 'pointer',
                background: briefingReady
                  ? 'linear-gradient(135deg, var(--role-color), var(--color-success))'
                  : 'var(--bg-primary)',
                color: briefingReady ? 'var(--text-on-primary)' : 'var(--text-muted)',
                transition: 'all 0.2s',
                animation: continueShaking ? 'checkInShake 0.4s ease-in-out' : 'none',
                border: briefingReady ? 'none' : '1px solid var(--border-light)',
              }
            }, 'Continue to Check In →'),
            continueHintVisible && !briefingReady
              ? React.createElement('div', { style: {
                  textAlign: 'center', fontSize: 13, color: 'var(--color-warning)', marginTop: 8,
                  fontWeight: 500, animation: 'fadeIn 0.3s ease',
                }}, (wizardHasInstructions && !instructionsAcked)
                  ? '☝️ Please read and check off today\'s instructions first'
                  : '☝️ Please acknowledge the care briefing first')
              : null
          )}

          {/* ── PINNED CHECK-IN BUTTON (always visible at bottom) ── */}
          {checkInStep === 'checkin' && React.createElement('div', {
            style: {
              flexShrink: 0,
              padding: '16px 16px', paddingBottom: 'max(16px, env(safe-area-inset-bottom))',
              background: 'var(--bg-surface)',
              borderTop: '1px solid var(--border-light)',
              maxWidth: 520, width: '100%', margin: '0 auto',
              boxSizing: 'border-box',
            }
          },
            React.createElement('button', {
              onClick: async () => {
                setCheckSubmitting(true);
                setIncompleteCheckIn(null);
                const checkInData = {
                  checkInLatitude: checkInLocation?.lat || null,
                  checkInLongitude: checkInLocation?.lng || null,
                  briefingAcknowledged: true,
                  // v1.109.6 — the exact words she checked off; the server stamps only on a match
                  ...(wizardHasInstructions && instructionsAcked ? { acknowledgedInstructions: wizardInstructions } : {}),
                };
                try {
                  const res = await apiFetch('/api/sessions/' + checkInSession.id + '/check-in', {
                    method: 'POST',
                    body: JSON.stringify(checkInData),
                  });
                  if (res?.ok) {
                    await res.json();
                    showToast('Checked in! Session started.', 'success');
                    setCheckInSession(null);
                    setIncompleteCheckIn(null);
                    if (incompleteTimerRef.current) { clearTimeout(incompleteTimerRef.current); incompleteTimerRef.current = null; }
                    try {
                      const refreshRes = await apiFetch('/api/dashboard');
                      if (refreshRes?.ok) setData(await refreshRes.json());
                    } catch (e) { /* refresh is best-effort */ }
                  } else if (res?.status === 503 || !navigator.onLine) {
                    if (window.OfflineQueue) {
                      await window.OfflineQueue.queueCheckIn(checkInSession.id, checkInData);
                      showToast('Saved offline — will sync when you reconnect', 'success');
                      setCheckInSession(null);
                      setIncompleteCheckIn(null);
                    } else {
                      showToast('You\'re offline — please try again when connected', 'error');
                    }
                  } else if (res?.status === 402) {
                    const err = await res?.json().catch(() => null);
                    showToast(err?.code === 'FAMILY_UNPAID'
                      ? 'Check-in blocked — the family has an unpaid balance. They\'ve been notified.'
                      : (err?.message || 'Check-in blocked — payment issue'), 'error');
                    setCheckInSession(null);
                  } else {
                    const err = await res?.json().catch(() => null);
                    showToast(err?.message || err?.error || 'Check-in failed', 'error');
                  }
                } catch (e) {
                  if (window.OfflineQueue) {
                    try {
                      await window.OfflineQueue.queueCheckIn(checkInSession.id, checkInData);
                      showToast('Saved offline — will sync when you reconnect', 'success');
                      setCheckInSession(null);
                      setIncompleteCheckIn(null);
                    } catch { showToast('Check-in failed — could not save offline', 'error'); }
                  } else {
                    showToast('Check-in failed — no connection', 'error');
                  }
                }
                setCheckSubmitting(false);
              },
              disabled: checkSubmitting,
              style: {
                width: '100%', padding: 22, border: 'none', borderRadius: 16,
                fontSize: 20, fontWeight: 800, cursor: 'pointer', letterSpacing: 0.5,
                background: 'linear-gradient(135deg, var(--color-success), #16a34a)',
                color: '#fff', boxShadow: '0 6px 24px rgba(34, 197, 94, 0.4)',
                transition: 'all 0.15s',
                opacity: checkSubmitting ? 0.6 : 1,
              }
            }, checkSubmitting ? 'Checking in...' : "I'm Here \u2713"),
            React.createElement('p', { style: { textAlign: 'center', fontSize: 11, color: 'var(--text-muted)', marginTop: 8 } },
              'This will start your session timer')
          )}

          {/* ── EXIT WARNING OVERLAY ── */}
          {exitWarningOpen && React.createElement('div', {
            style: {
              position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.6)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              zIndex: 10, padding: 24,
            }
          },
            React.createElement('div', {
              style: {
                background: 'var(--bg-surface)', borderRadius: 20, padding: '28px 24px',
                textAlign: 'center', maxWidth: 360, width: '100%',
                border: '1px solid var(--border-light)', boxShadow: '0 8px 30px rgba(0,0,0,0.3)',
              }
            },
              React.createElement('div', { style: { fontSize: 48, marginBottom: 12 } }, '⚠️'),
              React.createElement('h3', { style: { fontSize: 18, fontWeight: 700, marginBottom: 8 } }, "You Haven't Checked In Yet"),
              React.createElement('p', { style: { fontSize: 14, color: 'var(--text-secondary)', lineHeight: 1.5, marginBottom: 20 } },
                'If you leave now, you won\'t be checked in and may be flagged as a no-show after 30 minutes.'),
              React.createElement('div', { style: { display: 'flex', gap: 10 } },
                React.createElement('button', {
                  onClick: () => {
                    setExitWarningOpen(false);
                    // Track incomplete check-in so banner shows on dashboard
                    setIncompleteCheckIn({
                      sessionId: checkInSession.id,
                      session: checkInSession,
                      startedAt: Date.now(),
                    });
                    setCheckInSession(null);
                  },
                  style: {
                    flex: 1, padding: 14, borderRadius: 12, fontSize: 14, fontWeight: 700,
                    cursor: 'pointer', border: '1px solid var(--border-light)',
                    background: 'var(--bg-primary)', color: 'var(--text-muted)',
                  }
                }, 'Leave Anyway'),
                React.createElement('button', {
                  onClick: () => setExitWarningOpen(false),
                  style: {
                    flex: 1, padding: 14, borderRadius: 12, fontSize: 14, fontWeight: 700,
                    cursor: 'pointer', border: 'none',
                    background: 'var(--color-success-fill)', color: 'var(--text-on-primary)',
                  }
                }, 'Finish Check-In')
              )
            )
          )}
        </div>
      )}

      {/* ─── CHECK-OUT MODAL ─── */}
      {checkOutSession && (
        <div style={{
          position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex',
          alignItems: 'center', justifyContent: 'center', zIndex: 1000,
        }}>
          <div style={{
            background: 'var(--bg-surface)', borderRadius: '16px', padding: '28px', width: '500px', maxWidth: '92vw',
            maxHeight: '85vh', overflow: 'auto',
          }}>
            <div style={{ textAlign: 'center', marginBottom: 20 }}>
              <div style={{ fontSize: 40, marginBottom: 8 }}>👋</div>
              <h3 style={{ marginTop: 0, marginBottom: 4, fontSize: 20 }}>Check Out</h3>
              <p style={{ fontSize: 13, color: 'var(--text-secondary)', margin: 0 }}>
                {checkOutSession.recipientName || checkOutSession.recipient_name || 'Care Session'} &bull; {checkOutSession.date || checkOutSession.scheduled_date}
              </p>
            </div>

            {draftRestored && (
              <div style={{
                background: 'var(--color-success-bg)', border: '1px solid var(--color-success)',
                borderRadius: 8, padding: '8px 12px', marginBottom: 16, fontSize: 12,
                color: 'var(--color-success)', display: 'flex', alignItems: 'center', gap: 8,
              }}>
                <span style={{ fontSize: 14 }}>💾</span>
                <span>Draft restored — picking up where you left off. Your notes were saved automatically.</span>
              </div>
            )}

            {reportState === 'loading' && (
              <div style={{ fontSize: 13, color: 'var(--text-tertiary)', marginBottom: 16 }}>Loading the visit report{'\u2026'}</div>
            )}
            {reportState === 'ready' && typeof VisitReportForm !== 'undefined' && (
              <VisitReportForm form={reportForm} answers={reportAnswers} onChange={setReportAnswers} showMissing={reportShowMissing} />
            )}

            <div style={{ marginBottom: 20 }}>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
                How is {(checkOutSession.recipientName || checkOutSession.recipient_name || '').split(' ')[0] || 'the care recipient'} now? (tap all that apply)
              </label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {[
                  { key: 'happy', emoji: '😊', label: 'Happy' },
                  { key: 'calm', emoji: '😌', label: 'Calm' },
                  { key: 'sleepy', emoji: '😴', label: 'Sleepy' },
                  { key: 'neutral', emoji: '😐', label: 'Neutral' },
                  { key: 'anxious', emoji: '😰', label: 'Anxious' },
                  { key: 'sad', emoji: '😢', label: 'Sad' },
                  { key: 'upset', emoji: '😠', label: 'Upset' },
                ].map(m => (
                  <button key={m.key} onClick={() => setCheckOutMood(prev => prev.includes(m.key) ? prev.filter(k => k !== m.key) : [...prev, m.key])} style={{
                    padding: '8px 14px', borderRadius: 20, border: checkOutMood.includes(m.key) ? '2px solid #c62828' : '2px solid #eee',
                    background: checkOutMood.includes(m.key) ? 'var(--color-error-bg)' : 'var(--bg-primary)', cursor: 'pointer', fontSize: 13,
                    fontWeight: checkOutMood.includes(m.key) ? 700 : 400, display: 'flex', alignItems: 'center', gap: 6,
                  }}>
                    <span style={{ fontSize: 18 }}>{m.emoji}</span> {m.label}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ marginBottom: 20 }}>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
                Anything else you noticed? (optional)
              </label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {[
                  'Good spirits', 'Cooperative', 'Engaged in activity', 'Good appetite', 'Good mobility',
                  'Medication taken', 'Confused', 'Anxious', 'Withdrawn', 'Resistant to care',
                  'No appetite', 'Toileting issues', 'Wandering', 'Pain/discomfort',
                  'Fall risk', 'Medication refused',
                ].map(tag => {
                  const isSelected = checkOutTags.includes(tag);
                  const isPositive = ['Good spirits', 'Cooperative', 'Engaged in activity', 'Good appetite', 'Good mobility', 'Medication taken'].includes(tag);
                  return (
                    <button key={tag} onClick={() => setCheckOutTags(prev =>
                      prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag]
                    )} style={{
                      padding: '5px 12px', borderRadius: 16, fontSize: 12,
                      border: isSelected ? `2px solid ${isPositive ? 'var(--color-success)' : 'var(--color-error)'}` : '1px solid #ddd',
                      background: isSelected ? (isPositive ? 'var(--color-success-bg)' : 'var(--color-error-bg)') : 'var(--bg-card)',
                      color: isSelected ? (isPositive ? 'var(--color-success)' : 'var(--color-error)') : 'var(--text-secondary)',
                      cursor: 'pointer', fontWeight: isSelected ? 600 : 400,
                    }}>{tag}</button>
                  );
                })}
              </div>
            </div>

            <div style={{ marginBottom: 16 }}>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
                {'\u{1F4DD}'} Care Notes
              </label>
              <p style={{ fontSize: 12, color: 'var(--text-tertiary)', margin: '0 0 8px' }}>
                How was the visit? This will be saved as a care note for the family to see.
              </p>
              <textarea value={checkOutSummary} onChange={e => setCheckOutSummary(e.target.value)}
                placeholder="e.g. Betty was in good spirits today. We did a puzzle together and she ate a full lunch. She mentioned some hip pain when standing."
                style={{ width: '100%', minHeight: 80, padding: 10, borderRadius: 8, border: '1px solid #ddd', fontSize: 13, resize: 'vertical', boxSizing: 'border-box' }}
              />
            </div>

            <div style={{ marginBottom: 16 }}>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
                Service or logistics notes (optional)
              </label>
              <textarea value={checkOutServiceFeedback} onChange={e => setCheckOutServiceFeedback(e.target.value)}
                placeholder="Issues with the location, supplies, instructions, or our service? e.g. 'Door code was wrong', 'Driveway icy'"
                style={{ width: '100%', minHeight: 50, padding: 10, borderRadius: 8, border: '1px solid #ddd', fontSize: 13, resize: 'vertical', boxSizing: 'border-box' }}
              />
            </div>

            <div style={{ marginBottom: 16 }}>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
                📸 Visit Photos (optional, up to 5)
              </label>
              <p style={{ fontSize: 12, color: 'var(--text-tertiary)', margin: '0 0 8px' }}>
                Share photos from the visit — activities, meals, smiles!
              </p>
              <input type="file" ref={checkOutPhotoRef} accept="image/*" multiple onChange={handleCheckOutPhotoSelect}
                style={{ display: 'none' }} />
              <button onClick={() => checkOutPhotoRef.current?.click()} style={{
                padding: 14, background: checkOutPhotos.length > 0 ? 'var(--color-success-bg)' : 'var(--bg-primary)',
                border: checkOutPhotos.length > 0 ? '2px solid #1b6b5a' : '2px dashed #ccc', borderRadius: 10,
                cursor: 'pointer', fontSize: 13, color: checkOutPhotos.length > 0 ? 'var(--role-color)' : 'var(--text-secondary)',
                width: '100%', fontWeight: checkOutPhotos.length > 0 ? 600 : 400,
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, boxSizing: 'border-box',
              }}>
                <span style={{ fontSize: 18 }}>{checkOutPhotos.length > 0 ? '✅' : '📷'}</span>
                {checkOutPhotos.length > 0 ? `${checkOutPhotos.length} photo${checkOutPhotos.length > 1 ? 's' : ''} selected` : 'Tap to add visit photos'}
              </button>
              {checkOutPhotoUrls.length > 0 && (
                <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                  {checkOutPhotoUrls.map((url, idx) => (
                    <div key={idx} style={{ position: 'relative', width: 64, height: 64 }}>
                      <img src={url} alt={`Photo ${idx + 1}`} style={{
                        width: 64, height: 64, objectFit: 'cover', borderRadius: 8, border: '1px solid #ddd',
                      }} />
                      <button onClick={() => removeCheckOutPhoto(idx)} style={{
                        position: 'absolute', top: -6, right: -6, width: 20, height: 20,
                        background: 'var(--color-error)', color: 'var(--text-on-primary)', border: 'none', borderRadius: '50%',
                        fontSize: 12, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                      }}>×</button>
                    </div>
                  ))}
                </div>
              )}
              {checkOutHubOption && checkOutPhotos.length > 0 && (
                <label data-testid="checkout-show-on-hub" style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10, fontSize: 14, minHeight: 44, cursor: 'pointer', color: 'var(--text-primary)' }}>
                  <input type="checkbox" checked={checkOutShowOnHub} onChange={(e) => setCheckOutShowOnHub(e.target.checked)} style={{ width: 20, height: 20, accentColor: 'var(--role-color)' }} />
                  <span>Show on {checkOutHubOption.firstName || 'their'}'s screen <span style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>— the family sees every photo either way</span></span>
                </label>
              )}
            </div>

            {/* v1.126.1 — the visit's mileage, so the caregiver sees it before ending the visit */}
            {checkOutSession && typeof MileageCheckoutSummary !== 'undefined' && (
              <MileageCheckoutSummary sessionId={checkOutSession.id} />
            )}

            {/* v1.168.0 — a quiet line when she checked in late: pay counts from check-in, so the
                amount will be less than the job was booked at. Pete: "It doesn't have to be in
                your face." Same 15-minute threshold as the server (src/utils/lateArrival.js). */}
            {(() => {
              if (!checkOutSession || !checkOutSession.checkInTime) return null;
              const sDate = checkOutSession.date || checkOutSession.scheduled_date;
              const sTime = checkOutSession.time || checkOutSession.scheduled_time;
              if (!sDate || !sTime) return null;
              const careTz = checkOutSession.timezone || 'America/New_York';
              const [hh, mm] = sTime.split(':').map(Number);
              const [sy, smo, sd] = sDate.split('-').map(Number);
              // Both in the care-TZ wall-clock frame, the same trick the early warning uses.
              const inWall = new Date(new Date(checkOutSession.checkInTime).toLocaleString('en-US', { timeZone: careTz }));
              const startWall = new Date(inWall);
              startWall.setFullYear(sy, smo - 1, sd);
              startWall.setHours(hh, mm, 0, 0);
              const lateMins = Math.round((inWall - startWall) / 60000);
              if (!(lateMins > 15)) return null;
              const fmt = (d) => `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${d.getHours() >= 12 ? 'PM' : 'AM'}`;
              const h = Math.floor(lateMins / 60), r = lateMins % 60;
              const lateStr = h ? (r ? `${h} h ${r} min` : `${h} h`) : `${r} min`;
              return React.createElement('div', { 'data-testid': 'checkout-late-arrival', style: {
                fontSize: 12, color: 'var(--text-tertiary)', lineHeight: 1.45, marginBottom: 12,
              }}, `\u23F1\uFE0E You checked in at ${fmt(inWall)}, ${lateStr} after the ${fmt(startWall)} start. Pay counts from check-in, so it will be less than the job was booked at.`);
            })()}

            {/* ─── EARLY DEPARTURE WARNING ─── */}
            {(() => {
              if (!checkOutSession) return null;
              const sDate = checkOutSession.date || checkOutSession.scheduled_date;
              const sTime = checkOutSession.time || checkOutSession.scheduled_time;
              const sDur = parseFloat(checkOutSession.durationHours || checkOutSession.duration_hours || 0);
              if (!sDate || !sTime || !sDur) return null;
              const [hh, mm] = sTime.split(':').map(Number);
              // Use care recipient's timezone for comparison (not browser local TZ)
              const careTz = checkOutSession.timezone || 'America/New_York';
              const nowCare = new Date(new Date().toLocaleString('en-US', { timeZone: careTz }));
              const schedEnd = new Date(nowCare);
              const [sy, smo, sd] = sDate.split('-').map(Number);
              schedEnd.setFullYear(sy, smo - 1, sd);
              schedEnd.setHours(hh, mm, 0, 0);
              schedEnd.setMinutes(schedEnd.getMinutes() + Math.round(sDur * 60));
              const minsEarly = Math.max(0, (schedEnd - nowCare) / 60000);
              if (minsEarly <= 15) return null;
              // schedEnd's .getHours() already represents care-TZ wall clock, so format directly
              const endH = schedEnd.getHours();
              const endM = schedEnd.getMinutes();
              const endTimeStr = `${endH % 12 || 12}:${String(endM).padStart(2, '0')} ${endH >= 12 ? 'PM' : 'AM'}`;
              // Calculate pay impact
              const totalMins = sDur * 60;
              // v1.168.0 — pay counts from check-in, so a late start shrinks it too.
              let actualMins = totalMins - minsEarly;
              if (checkOutSession.checkInTime) {
                const inWall = new Date(new Date(checkOutSession.checkInTime).toLocaleString('en-US', { timeZone: careTz }));
                actualMins = Math.max(0, (nowCare - inWall) / 60000);
              }
              const roundedMins = Math.ceil(actualMins / 5) * 5;
              const payPercent = Math.round((roundedMins / totalMins) * 100);
              return React.createElement('div', { style: {
                background: 'var(--color-warning-bg)', border: '2px solid #e8724a', borderRadius: 12,
                padding: 16, marginBottom: 16,
              }},
                React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 } },
                  React.createElement('span', { style: { fontSize: 20 } }, '⚠️'),
                  React.createElement('strong', { style: { fontSize: 14, color: 'var(--color-error)' } }, 'Early Checkout')
                ),
                React.createElement('p', { style: { fontSize: 13, color: 'var(--text-primary)', margin: '0 0 8px', lineHeight: 1.5 } },
                  `This appointment is scheduled until ${endTimeStr}. You are checking out ${Math.round(minsEarly)} minutes early.`
                ),
                React.createElement('p', { style: { fontSize: 13, color: 'var(--color-error)', fontWeight: 600, margin: '0 0 12px' } },
                  `Pay is calculated in 5-minute blocks — you'll receive ${payPercent}% of the session pay.`
                ),
                React.createElement('label', { style: { display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6, color: 'var(--text-primary)' } },
                  'Please let us and the family know why you\'re leaving early: *'
                ),
                React.createElement('textarea', {
                  value: earlyDepartureReason,
                  onChange: e => { setEarlyDepartureReason(e.target.value); if (e.target.value.trim()) setEarlyDepartureAcked(true); },
                  placeholder: 'e.g., Family emergency, care recipient asked me to leave, appointment was rescheduled...',
                  style: { width: '100%', minHeight: 60, padding: 10, borderRadius: 8, border: '1px solid #e8724a', fontSize: 13, resize: 'vertical', boxSizing: 'border-box' },
                })
              );
            })()}

            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 20 }}>
              <button onClick={() => setCheckOutSession(null)} style={{
                padding: '10px 20px', border: '1px solid #ddd', background: 'var(--bg-surface)', borderRadius: 8,
                cursor: 'pointer', fontSize: 13,
              }}>Cancel</button>
              <button onClick={async () => {
                // Check if early departure requires a reason
                const sDate2 = checkOutSession.date || checkOutSession.scheduled_date;
                const sTime2 = checkOutSession.time || checkOutSession.scheduled_time;
                const sDur2 = parseFloat(checkOutSession.durationHours || checkOutSession.duration_hours || 0);
                if (sDate2 && sTime2 && sDur2) {
                  const [hh2, mm2] = sTime2.split(':').map(Number);
                  // Use care recipient's timezone (same as warning display)
                  const careTz2 = checkOutSession.timezone || 'America/New_York';
                  const nowCare2 = new Date(new Date().toLocaleString('en-US', { timeZone: careTz2 }));
                  const schedEnd2 = new Date(nowCare2);
                  const [sy2, smo2, sd2] = sDate2.split('-').map(Number);
                  schedEnd2.setFullYear(sy2, smo2 - 1, sd2);
                  schedEnd2.setHours(hh2, mm2, 0, 0);
                  schedEnd2.setMinutes(schedEnd2.getMinutes() + Math.round(sDur2 * 60));
                  const minsEarly2 = Math.max(0, (schedEnd2 - nowCare2) / 60000);
                  if (minsEarly2 > 15 && !earlyDepartureReason.trim()) {
                    showToast('Please provide a reason for leaving early', 'error');
                    return;
                  }
                }
                if (reportState === 'loading') {
                  showToast('One moment \u2014 the visit report is still loading', 'info');
                  return;
                }
                if (reportState === 'ready' && reportForm) {
                  const missingRows = visitReportMissing(reportForm, reportAnswers);
                  if (missingRows.length) {
                    setReportShowMissing(true);
                    showToast(`${missingRows.length} report ${missingRows.length === 1 ? 'row needs' : 'rows need'} a tap`, 'error');
                    try { document.querySelector(`[data-report-row="${missingRows[0].key}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch {}
                    return;
                  }
                }
                setCheckSubmitting(true);
                const checkOutPayload = {
                  visitReport: reportState === 'ready' ? visitReportPayload(reportForm, reportAnswers) : undefined,
                  departureMood: checkOutMood.length > 0 ? checkOutMood : null,
                  conditionTags: checkOutTags.length > 0 ? checkOutTags : null,
                  careFeedback: checkOutCareFeedback.trim() || null,
                  serviceFeedback: checkOutServiceFeedback.trim() || null,
                  summary: checkOutSummary.trim() || null,
                  earlyDepartureReason: earlyDepartureReason.trim() || null,
                  checkOutLatitude: checkOutLocation?.lat || null,
                  checkOutLongitude: checkOutLocation?.lng || null,
                };
                try {
                  // Add 30-second timeout to prevent infinite hang
                  const controller = new AbortController();
                  const timeout = setTimeout(() => controller.abort(), 30000);
                  const res = await apiFetch('/api/sessions/' + checkOutSession.id + '/check-out', {
                    method: 'POST',
                    signal: controller.signal,
                    body: JSON.stringify(checkOutPayload),
                  });
                  clearTimeout(timeout);
                  if (!res) {
                    showToast('Session expired — please sign in again', 'error');
                  } else if (res.ok) {
                    const checkOutData = await res.json();
                    // Upload photos if any
                    if (checkOutPhotos.length > 0 && checkOutData.visitLog?.id) {
                      try {
                        const formData = new FormData();
                        for (const f of checkOutPhotos) formData.append('photos', await uploadSafeFile(f));
                        if (checkOutHubOption && checkOutShowOnHub) formData.append('showOnHub', '1');
                        const __csrf = typeof getCsrfToken === 'function' ? getCsrfToken() : (window.getCsrfToken ? window.getCsrfToken() : null);
                        const photoHeaders = {};
                        if (__csrf) photoHeaders['X-CSRF-Token'] = __csrf;
                        const photoRes = await fetch(`${API_BASE}/api/photos/visit/${checkOutData.visitLog.id}`, {
                          method: 'POST',
                          credentials: 'same-origin',
                          headers: photoHeaders,
                          body: formData,
                        });
                        if (!photoRes.ok) {
                          console.warn('Photo upload failed:', photoRes.status);
                          showToast('Photos could not be saved — please try again', 'error');
                        }
                      } catch (photoErr) { console.warn('Photo upload failed:', photoErr); showToast('Photos could not be uploaded', 'error'); }
                    }
                    checkOutPhotoUrls.forEach(u => URL.revokeObjectURL(u));
                    setCheckOutPhotos([]);
                    setCheckOutPhotoUrls([]);
                    setCheckOutSummary('');
                    setEarlyDepartureReason('');
                    setEarlyDepartureAcked(false);
                    // Submission succeeded — drop the saved draft so it doesn't
                    // resurface on next check-out of an unrelated session.
                    clearCheckOutDraft(checkOutSession.id);
                    showToast('Checked out! Session complete.', 'success');
                    setCheckOutSession(null);
                    const refreshRes = await apiFetch('/api/dashboard');
                    if (refreshRes?.ok) setData(await refreshRes.json());
                  } else if (res?.status === 503 || !navigator.onLine) {
                    // Offline — queue for later sync
                    if (window.OfflineQueue) {
                      await window.OfflineQueue.queueCheckOut(checkOutSession.id, checkOutPayload);
                      // Payload is now safely queued for background sync — draft
                      // can be cleared; the queued payload carries the feedback.
                      clearCheckOutDraft(checkOutSession.id);
                      showToast('Saved offline — will sync when you reconnect', 'success');
                      setCheckOutSession(null);
                    } else {
                      showToast('You\'re offline — please try again when connected', 'error');
                    }
                  } else {
                    const err = await res.json().catch(() => null);
                    showToast(err?.error || 'Check-out failed', 'error');
                  }
                } catch (e) {
                  if (e.name === 'AbortError') {
                    showToast('Check-out is taking too long — please try again', 'error');
                  } else if (!navigator.onLine && window.OfflineQueue) {
                    // Network error and offline — queue it
                    try {
                      await window.OfflineQueue.queueCheckOut(checkOutSession.id, checkOutPayload);
                      // Queued successfully — feedback is safe, drop the draft.
                      clearCheckOutDraft(checkOutSession.id);
                      showToast('Saved offline — will sync when you reconnect', 'success');
                      setCheckOutSession(null);
                    } catch { showToast('Check-out failed — could not save offline', 'error'); }
                  } else {
                    showToast('Check-out failed — ' + (e.message || 'network error'), 'error');
                  }
                }
                setCheckSubmitting(false);
              }} disabled={checkSubmitting} style={{
                padding: '10px 24px', background: 'var(--color-error)', color: 'var(--text-on-primary)', border: 'none',
                borderRadius: 8, cursor: 'pointer', fontSize: 14, fontWeight: 700,
                opacity: checkSubmitting ? 0.6 : 1,
              }}>{checkSubmitting ? 'Submitting...' : 'Complete Session ✓'}</button>
            </div>
          </div>
        </div>
      )}

      {/* ─── Change a visit (caregiver asking) — v1.124.0: the shared sheet, with a Day field ─── */}
      {timeChangeModal && (
        <ChangeVisitSheet session={timeChangeModal.session} role="caregiver"
          onClose={() => setTimeChangeModal(null)}
          onDone={async () => { try { const dr = await apiFetch('/api/dashboard'); if (dr?.ok) setData(await dr.json()); } catch { /* the next poll will catch up */ } }} />
      )}

      {/* ─── Acknowledge Time Change Modal (reviewing family's proposal) ─── */}
      {timeChangeProposal && (() => {
        const p = timeChangeProposal;
        const s = p.session;
        const proposedByFamily = p.proposed_by === 'family';
        // v1.171.0 — the family asking her to close a gap next to a back-to-back visit. A question,
        // answered yes or no; never "cancel the visit" (the server refuses that too).
        const coverage = !!p.coverage_for_session_id;
        const dur = s.durationHours || s.duration_hours || 2;
        const hourlyRate = dur > 0 && s.caregiverPayout > 0 ? (s.caregiverPayout / dur) : 28;
        const feeAmount = p.cancel_fee_hours ? (p.cancel_fee_hours * hourlyRate).toFixed(2) : null;
        return (
          <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
            <div style={{ background: 'var(--bg-surface)', borderRadius: 14, padding: 24, width: 420, maxWidth: '90vw' }}>
              <h3 style={{ margin: '0 0 8px', fontSize: 17, color: 'var(--color-purple)' }}>{coverage
                ? `⏰ Can you ${TimeChange.toMin(p.proposed_time) < TimeChange.toMin(p.original_time) ? `start at ${TimeChange.clock(TimeChange.toMin(p.proposed_time))}` : 'stay later'}?`
                : '⏰ Time Change Request'}</h3>
              {/* v1.123.0 — the change in words first, then Was/New windows (TimeChangeSummary). */}
              <TimeChangeSummary proposal={p} session={s} proposerName={p.proposer_name || 'The family'} />
              {coverage && (
                <div data-testid="coverage-ask-caregiver" style={{ padding: '8px 10px', background: 'var(--color-success-bg)', borderRadius: 8, marginBottom: 12, fontSize: 12.5, color: 'var(--text-primary)', lineHeight: 1.5 }}>
                  Same rate for the extra time. It's your call: if you say no, your visit stays exactly as it is.
                </div>
              )}
              {p.reason && (
                <div style={{ padding: '8px 10px', background: 'var(--bg-neutral)', borderRadius: 8, marginBottom: 12, fontSize: 12, color: 'var(--text-primary)', fontStyle: 'italic' }}>
                  "{p.reason}"
                </div>
              )}
              {/* Policy disclosure for caregiver reviewing family's late proposal */}
              {proposedByFamily && !coverage && p.is_within_24h === 1 && (
                <div style={{ padding: '8px 10px', background: 'var(--color-purple-bg)', borderRadius: 8, marginBottom: 14, fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                  <strong style={{ color: 'var(--color-purple)' }}>Late change policy:</strong> This change was requested within 24 hours of the session. If you decline, it counts as a late cancellation by the family and you're paid in full for the visit. You'll get a notification with the option to waive it if you'd rather.
                </div>
              )}
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                <button onClick={() => setTimeChangeProposal(null)}
                  style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-surface)', color: 'var(--text-secondary)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                  Close
                </button>
                {/* Reject — keep original time */}
                <button disabled={tcRespondLoading} onClick={async () => {
                  setTcRespondLoading(true);
                  try {
                    const r = await apiFetch(`/api/sessions/${s.id}/time-change/${p.id}/respond`, {
                      method: 'PUT', body: JSON.stringify({ action: 'reject' }),
                    });
                    if (r?.ok) { try { window.dispatchEvent(new Event('inplace:attention-stale')); } catch {}  showToast('Time change declined — keeping original time', 'info'); setTimeChangeProposal(null); try { const dr = await apiFetch('/api/dashboard'); if (dr?.ok) setData(await dr.json()); } catch {} }
                  } catch {}
                  setTcRespondLoading(false);
                }}
                  style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid var(--color-error)', background: 'var(--bg-surface)', color: 'var(--color-error)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                  {coverage ? 'No, keep my time' : 'Decline'}
                </button>
                {/* Cancel + collect fee (only if family proposed within 24h) */}
                {proposedByFamily && !coverage && p.is_within_24h === 1 && p.cancel_fee_hours > 0 && (
                  <button disabled={tcRespondLoading} onClick={async () => {
                    setTcRespondLoading(true);
                    try {
                      const r = await apiFetch(`/api/sessions/${s.id}/time-change/${p.id}/respond`, {
                        method: 'PUT', body: JSON.stringify({ action: 'cancel_with_review' }),
                      });
                      if (r?.ok) { try { window.dispatchEvent(new Event('inplace:attention-stale')); } catch {} 
                        showToast("Session cancelled — you'll be paid in full for this visit", 'info');
                        setTimeChangeProposal(null);
                        try { const dr = await apiFetch('/api/dashboard'); if (dr?.ok) setData(await dr.json()); } catch {}
                      }
                    } catch {}
                    setTcRespondLoading(false);
                  }}
                    style={{ padding: '8px 14px', borderRadius: 8, border: 'none', background: 'var(--color-error)', color: 'var(--text-on-primary)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                    Decline + Cancel
                  </button>
                )}
                {/* Accept the new time */}
                <button disabled={tcRespondLoading} onClick={async () => {
                  setTcRespondLoading(true);
                  try {
                    const r = await apiFetch(`/api/sessions/${s.id}/time-change/${p.id}/respond`, {
                      method: 'PUT', body: JSON.stringify({ action: 'accept' }),
                    });
                    if (r?.ok) { try { window.dispatchEvent(new Event('inplace:attention-stale')); } catch {}  showToast('New time accepted!', 'success'); setTimeChangeProposal(null); try { const dr = await apiFetch('/api/dashboard'); if (dr?.ok) setData(await dr.json()); } catch {} }
                  } catch {}
                  setTcRespondLoading(false);
                }}
                  style={{ padding: '8px 14px', borderRadius: 8, border: 'none', background: 'var(--color-purple)', color: 'var(--text-on-primary)', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
                  {coverage ? 'Yes, I can' : 'Accept New Time'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Visit Detail Modal */}
      {visitDetailSessionId && (
        <VisitDetailModal sessionId={visitDetailSessionId} role="caregiver" onClose={() => setVisitDetailSessionId(null)} onRefresh={async () => {
          const dashRes = await apiFetch('/api/dashboard');
          if (dashRes?.ok) setData(await dashRes.json());
        }} onTimeChange={(session, isReview) => {
          if (isReview) {
            apiFetch(`/api/sessions/${session.id}/time-change`).then(r => r?.ok && r.json().then(d => {
              setTimeChangeProposal({ ...d.proposal, session: { id: session.id, recipientName: session.recipient_name, caregiverName: session.caregiver_name, durationHours: session.duration_hours, time: session.scheduled_time, date: session.scheduled_date, caregiverPayout: session.caregiver_payout || 0 } });
            })).catch(() => {});
          } else {
            const s = { id: session.id, recipientName: session.recipient_name, recipientname: session.recipient_name, durationHours: session.duration_hours, time: session.scheduled_time, scheduled_time: session.scheduled_time, date: session.scheduled_date, status: session.status };
            setTimeChangeModal({ sessionId: session.id, session: s });
          }
        }} />
      )}

      {/* Reviews Modal */}
      {showReviews && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}
          onClick={() => setShowReviews(false)}>
          <div style={{ background: 'var(--bg-surface)', borderRadius: 16, padding: 24, width: 420, maxWidth: '90vw', maxHeight: '70vh', overflowY: 'auto' }}
            onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <h3 style={{ margin: 0, fontSize: 18 }}>⭐ Your Reviews</h3>
              <button onClick={() => setShowReviews(false)} style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: 'var(--text-tertiary)' }}>×</button>
            </div>
            {reviews.length > 0 ? reviews.map((r, i) => (
              <div key={i} style={{ padding: '12px 0', borderBottom: i < reviews.length - 1 ? '1px solid #f0f0f0' : 'none' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <span style={{ fontWeight: 600, fontSize: 14, color: 'var(--text-primary)' }}>{r.reviewer_name || r.reviewerName || 'Family'}</span>
                  <span style={{ color: '#f59e0b', fontSize: 13 }}>{'⭐'.repeat(r.rating || 0)}</span>
                </div>
                {r.comment && <p style={{ fontSize: 13, color: 'var(--text-secondary)', margin: '4px 0 0', lineHeight: 1.5 }}>{r.comment}</p>}
                {r.created_at && <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>{new Date(r.created_at).toLocaleDateString()}</div>}
              </div>
            )) : (
              <p style={{ color: 'var(--text-tertiary)', fontSize: 14, textAlign: 'center', margin: '20px 0' }}>No reviews yet</p>
            )}
          </div>
        </div>
      )}

      {/* Decline a request (v1.105.84) — the reason is optional on purpose: requiring one
           would make saying no harder than saying nothing, which is how you get silence. */}
      {decliningJob && (
        <div onClick={() => !decliningBusy && setDecliningJob(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 16 }}>
          <div onClick={(e) => e.stopPropagation()}
            style={{ background: 'var(--bg-card)', borderRadius: 14, padding: 20, width: '100%', maxWidth: 400 }}>
            <h3 style={{ margin: '0 0 4px', fontSize: 18, fontWeight: 700, color: 'var(--text-primary)' }}>Can{'\u2019'}t make it?</h3>
            <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              We{'\u2019'}ll let the family know so they can find someone else. This request won{'\u2019'}t go to other caregivers unless they choose to.
            </p>
            <label style={{ display: 'block', fontSize: 12.5, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 5 }}>
              Anything you{'\u2019'}d like them to know? (optional)
            </label>
            <textarea value={declineReason} onChange={(e) => setDeclineReason(e.target.value)}
              placeholder="e.g. I'm away that week"
              style={{ width: '100%', minHeight: 64, padding: 10, border: '1px solid var(--border-light)', borderRadius: 9, fontSize: 13, resize: 'vertical', background: 'var(--bg-surface)', color: 'var(--text-primary)' }} />
            <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
              <button onClick={() => setDecliningJob(null)} disabled={decliningBusy}
                style={{ flex: 1, padding: '11px', background: 'var(--bg-surface)', color: 'var(--text-secondary)', border: '1px solid var(--border-light)', borderRadius: 9, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}>
                Never mind
              </button>
              <button onClick={submitDecline} disabled={decliningBusy}
                style={{ flex: 1, padding: '11px', background: 'var(--color-error)', color: 'var(--text-on-primary)', border: 'none', borderRadius: 9, fontSize: 14, fontWeight: 700, cursor: decliningBusy ? 'wait' : 'pointer' }}>
                {decliningBusy ? 'Sending\u2026' : 'Decline request'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Propose Different Time Modal */}
      {proposingFor && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
          onClick={() => setProposingFor(null)}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: 'var(--bg-surface)', borderRadius: 16, padding: 24, width: '100%', maxWidth: 400, maxHeight: '85vh', overflowY: 'auto' }}>
            <h3 style={{ margin: '0 0 4px', fontSize: 18, fontWeight: 700, color: 'var(--text-primary)' }}>Propose Different Time</h3>
            <p style={{ fontSize: 13, color: 'var(--text-secondary)', margin: '0 0 16px' }}>
              Suggest an alternate time for this visit. The family will be notified and can accept or decline.
            </p>
            <div style={{ marginBottom: 14 }}>
              <label style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Date</label>
              <input type="date" value={proposalDate} onChange={(e) => setProposalDate(e.target.value)}
                style={{ width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid #ddd', fontSize: 14, boxSizing: 'border-box' }} />
            </div>
            <div style={{ marginBottom: 14 }}>
              <TimeRange start={proposalTime} end={proposalEnd} quick={[]}
                onChange={({ start, end }) => { setProposalTime(start); setProposalEnd(end); }} />
            </div>
            <div style={{ marginBottom: 18 }}>
              <label style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Message (optional)</label>
              <textarea value={proposalMsg} onChange={(e) => setProposalMsg(e.target.value)}
                placeholder="e.g., I have another appointment until 1 PM but am free after that"
                style={{ width: '100%', minHeight: 70, padding: '10px 12px', borderRadius: 8, border: '1px solid #ddd', fontSize: 13, resize: 'vertical', boxSizing: 'border-box' }} />
            </div>
            <div style={{ display: 'flex', gap: 10 }}>
              <button onClick={() => setProposingFor(null)}
                style={{ flex: 1, padding: '12px 16px', borderRadius: 10, border: '1px solid #ddd', background: 'var(--bg-surface)', color: 'var(--text-secondary)', fontSize: 14, fontWeight: 600, cursor: 'pointer' }}>
                Cancel
              </button>
              <button onClick={handlePropose} disabled={proposalLoading || !proposalDate || !proposalTime || (proposalEnd && TimeRange.hoursBetween(proposalTime, proposalEnd) == null)}
                style={{
                  flex: 1, padding: '12px 16px', borderRadius: 10, border: 'none',
                  background: (proposalLoading || !proposalDate || !proposalTime) ? 'var(--border-light)' : 'var(--role-color)',
                  color: 'var(--text-on-primary)', fontSize: 14, fontWeight: 600, cursor: proposalLoading ? 'wait' : 'pointer',
                }}>
                {proposalLoading ? 'Sending...' : 'Send Proposal'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

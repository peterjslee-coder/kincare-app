// ─── "What needs you" — the list behind the number (v1.105.42) ───
//
// Pete, 8/6, screenshot of a red 78 on the app icon: "I don't know how to clear any of
// them and I don't know what they are."
//
// Two complaints, and the second one survives fixing the first. Even with a correct count,
// a badge is a number with no referent: tapping the icon opens the dashboard, and the app
// never says which four things it is talking about. A number you can't decompose is a
// number you can only ignore — which is precisely the outcome the count's definition was
// designed to avoid.
//
// So this card is the badge, itemised. Same endpoint the icon reads, so they cannot
// disagree, and every row goes to the place where you clear it. When there is nothing
// waiting, it renders nothing at all — the dashboard is crowded (his words) and a card
// saying "you're all caught up" is decoration.
//
// ─── v1.105.129 — say what it is, and let one tap end it ───
//
// Pete, 8/24: "I'm not happy with how the 'needs you' is displayed. It doesn't match the app
// appearance and is clumsy looking. You know what looks good? the pop-ups that appear when
// you're offered a job. They're up top, they have a different colour, they're noticeable, and
// I can click to approve/expand right there. If something needs me let's get it clear on WHAT
// they're needed for and make it a one-click event to clear it out or open it up for more."
//
// The old card was a count per CATEGORY — "1 reimbursement waiting for your approval" — which
// is the badge broken into three smaller badges. It still never said whose, for how much, or
// for when, and every row's only move was to navigate somewhere else and start looking.
//
// This is the exclusive-offer card from CaretakerHub, applied to the same data: an eyebrow in
// the accent colour, one bordered card per THING, the sentence that names it, and the button
// that ends it sitting on the card. Orange rather than the offers' violet — the two must not
// be mistaken for one another; a job you may take and a decision that is blocking somebody
// are different kinds of urgent.
//
// The items, and the single request that clears each one, come from the server
// (utils/attention.js) next to the query that found them — see the note there.

// ─── v1.105.142 — send on tap. The hold window was a mistake. ───
//
// Pete (ab4fb08c, dictated): "There's something wrong with the Needs you buttons on top. I
// click off that her medication was delivered and it goes away, but then it reasserts. I click
// on it again. It goes away and then I can go click completed below in the care team panel,
// but then it says it's already been checked off."
//
// v1.105.129 held every action for five seconds before sending it, so that one tap could be
// taken back. Undo for actions with no server-side undo, bought with a lie: the row vanished
// before anything had happened.
//
// The lie does not survive contact with the rest of the app. The card lives inside Dashboard
// and unmounts whenever he navigates; unmounting flushes the pending request and remounts with
// fresh state, which immediately re-reads the server — and the server has not finished the
// write yet, so the row he cleared comes straight back. He taps it again, that second request
// arrives after the first one landed, the endpoint correctly answers 409 "Already checked
// off", and my error path puts the row back a THIRD time wearing the server's error. Every
// other surface (Next Up, the care-team panel) never heard about any of it.
//
// So: send on tap. The row is gone when the server says it is gone, undo is offered only where
// the server actually has an undo, and a 409 means the task is done — which is what the person
// asked for, so it is a success, not an error to hand back to them.
const ATTENTION_DONE_LINGER_MS = 6000;

// What the confirmation row says after you tap. Spelled out rather than derived: "Accept"
// + "d" is "Acceptd", and a card whose job is to be legible cannot afford that.
const ATTENTION_PAST = {
  Approve: 'Approved.',
  Accept: 'Accepted.',
  'Mark done': 'Marked done.',
  Skip: 'Skipped for today.',
  'Try the card again': 'The card went through.',
  'Got it': 'Marked paid.',
  'Leave unassigned': 'Left unassigned \u2014 anyone on the team can take it.', // v1.138.0
  'Keep as is': 'Kept as they were.', // v1.139.0
  Remind: 'Reminder sent. This comes back in 3 days if it is still waiting.', // v1.161.1
};

const ATTENTION_KINDS = {
  reimbursement: { icon: '💵', chip: 'MONEY' },
  timeOffer:     { icon: '🕑', chip: 'SCHEDULE' },
  timeChange:    { icon: '🕑', chip: 'SCHEDULE' },
  // v1.124.1 — a change you asked for, waiting on the other person. Soft: never counted.
  timeChangeSent: { icon: '🕑', chip: 'WAITING ON THEM' },
  coverageGap:   { icon: '⏰', chip: 'GAP IN CARE' }, // v1.171.0
  careTask:      { icon: '✅', chip: 'CARE TASK' },
  approval:      { icon: '🔑', chip: 'ACCESS' },
  // v1.132.0 — a caregiver waiting for an admin to approve their background check.
  bgCheckRequest: { icon: '🔍', chip: 'BACKGROUND CHECK' },
  // v1.109.4 — the first SOFT kind. Nobody is blocked by an empty calendar, so it says
  // "a nudge" rather than "needs you" and it is not in the number above it.
  emptyWeek:     { icon: '📅', chip: 'A NUDGE' },
  cancelFee:     { icon: '💵', chip: 'CANCELLATION FEE' },
  // v1.117.0 — the bank declined the card hold; the visit can't start until it goes through.
  holdDeclined:  { icon: '💳', chip: 'CARD DECLINED' },
  checkinOverdue: { icon: '⏰', chip: 'NOT CHECKED IN' }, // v1.128.0
  // v1.119.1 — a check or cash reimbursement nobody has marked paid (bfbb79bd). Soft: asked,
  // never counted.
  paymentArrived: { icon: '💵', chip: 'DID IT ARRIVE?' },
  // v1.120.1 — an approved reimbursement the payer hasn't paid. Hard: it counts, no "Not now".
  reimbursementUnpaid: { icon: '💵', chip: 'TO PAY' },
  // v1.138.0 — a dose time no caregiver is on shift for (3ba9c4f5).
  medUncovered: { icon: '💊', chip: 'MEDS NOT COVERED' },
  // v1.139.0 — a family wants to change a series she accepted (316aeee2).
  seriesChange: { icon: '🔁', chip: 'SERIES CHANGE' },
};

// "14:30" → "2:30 PM". The server sends wall-clock times in the care recipient's zone; they
// are already the right numbers, so this formats rather than converts. Converting them here
// is the timezone-frame mistake this codebase has now made three times.
const attentionClock = (t) => {
  if (!t) return '';
  const [h, m] = String(t).split(':').map(Number);
  if (!Number.isFinite(h)) return '';
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m || 0).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
};

const attentionDay = (dateStr, tz) => {
  if (!dateStr) return '';
  // v1.105.152 — split on T *or* a space. `due_at` is a Postgres timestamptz and arrives
  // "2026-08-30 22:00:00+00", so splitting on "T" alone left the whole string and the row
  // read "Due Invalid Date" (feedback 54249195). TimezoneHelper.getDateLabel is fixed too;
  // this one keeps the bad value from reaching it in the first place.
  const d = String(dateStr).split(/[T ]/)[0];
  try {
    if (typeof TimezoneHelper !== 'undefined' && TimezoneHelper.getDateLabel) {
      return TimezoneHelper.getDateLabel(d, tz || TimezoneHelper.DEFAULT_TZ);
    }
  } catch { /* fall through to the raw date rather than losing the row */ }
  return d;
};

// One sentence under the title: the specifics that make the item recognisable without
// opening it. Never the same words as the title.
const attentionDetail = (item) => {
  if (item.kind === 'reimbursement') {
    const bits = [item.detail, item.when ? attentionDay(item.when, null) : null].filter(Boolean);
    return bits.join(' · ');
  }
  if (item.kind === 'timeChange') {
    // v1.123.0 — Pete (10/19): this read "Thu, Oct 22 · 9:00 AM → 9:00 AM" when Tina kept the
    // start and shortened the visit. Say the part that moves: "Thu, Oct 22 · End at 3:00 PM
    // instead of 5:00 PM · 6 hr instead of 8 hr".
    const day = attentionDay(item.date, item.tz);
    if (typeof TimeChange !== 'undefined') {
      const c = TimeChange.describe({
        fromTime: item.fromTime, fromHours: item.fromDuration,
        toTime: item.toTime, toHours: item.toDuration,
        fromDate: item.date, toDate: item.toDate || item.date, // v1.124.0
      });
      return [c.dateChanged ? null : day, c.headline, c.sub].filter(Boolean).join(' · ');
    }
    const from = attentionClock(item.fromTime);
    const to = attentionClock(item.toTime);
    if (from && to) return `${day}${day ? ' · ' : ''}${from} → ${to}`;
    return day;
  }
  if (item.kind === 'timeOffer') {
    // v1.150.0 — start and END, as offered, then what it replaces: "Sun, Nov 29 · 1:30 – 5:30 PM
    // · 4 hr · instead of 8:00 AM – 2:00 PM". Start and end are what people decide on.
    const day = attentionDay(item.proposedDate, item.tz);
    const span = (t, h) => {
      const end = h ? TimeRange.endOf(t, h) : '';
      return end ? `${attentionClock(t)} – ${attentionClock(end)}` : attentionClock(t);
    };
    const sameDay = !item.originalDate || String(item.originalDate).slice(0, 10) === String(item.proposedDate || '').slice(0, 10);
    const now = item.proposedTime ? span(item.proposedTime, item.durationHours) : null;
    const was = item.originalTime
      ? `instead of ${sameDay ? '' : attentionDay(item.originalDate, item.tz) + ' '}${span(item.originalTime, item.originalHours || item.durationHours)}`
      : null;
    const hrs = item.durationHours ? TimeRange.hoursLabel(item.durationHours) : null;
    const money = (n) => `$${Number(n).toFixed(Number(n) % 1 ? 2 : 0)}`;
    const price = item.totalNew != null && item.totalWas != null ? `${money(item.totalNew)} total (was ${money(item.totalWas)})` : null;
    return [day, now, hrs, was, price].filter(Boolean).join(' · ');
  }
  if (item.kind === 'careTask') {
    return item.dueAt ? `Due ${attentionDay(item.dueAt, item.tz)}` : 'Due now';
  }
  // v1.109.9 — which visit, and when the clock runs out, in her own zone.
  if (item.kind === 'cancelFee') {
    const day = item.date ? attentionDay(item.date, item.tz) : '';
    let by = '';
    try {
      if (item.deadline) {
        by = new Date(item.deadline).toLocaleString('en-US', {
          weekday: 'short', hour: 'numeric', minute: '2-digit',
          timeZone: item.tz || (typeof TimezoneHelper !== 'undefined' ? TimezoneHelper.DEFAULT_TZ : undefined),
        });
      }
    } catch { by = ''; }
    return [day ? `Visit ${day}` : null, by ? `charges ${by}` : null].filter(Boolean).join(' \u00B7 ');
  }
  if (item.kind === 'approval') {
    const since = item.when ? attentionDay(item.when, null) : null;
    return [item.detail, since ? `signed up ${since}` : null].filter(Boolean).join(' · ');
  }
  return item.detail || '';
};

// v1.109.9 — `only` narrows the card to some kinds. The caregiver's home has never drawn this
// card; it now draws it for her owed cancellation fees and nothing else, so the rest of her
// screen does not change.
const AttentionCard = window.AttentionCard = ({ onNavigate, only }) => {
  const [payload, setPayload] = React.useState(null);
  // v1.105.51 — a failed load used to render exactly nothing, which on this card means
  // "you're all caught up". That is the one lie this component cannot afford: the app icon
  // may be showing a number while the card that is supposed to itemise it isn't there.
  // (Also `res.ok` not `res?.ok` — apiFetch returns null on its 401 path, which threw
  // straight into the same silent catch.)
  const [loadFailed, setLoadFailed] = React.useState(false);
  // id → true while its request is in flight. The row stays on screen, busy, rather than
  // disappearing before anything has happened.
  const [busy, setBusy] = React.useState({});
  // id → { item, verbPast } for a few seconds after it really is done, so an undoable action
  // has somewhere to put its Undo.
  const [done, setDone] = React.useState({});
  // id → message, when the request came back non-OK. The row comes BACK on failure; a
  // request that failed has not cleared anything, and pretending otherwise is how a
  // reimbursement stays pending while everyone believes it was approved.
  const [failed, setFailed] = React.useState({});

  const load = React.useCallback(async () => {
    try {
      const res = await apiFetch('/api/push/attention/items');
      if (!res?.ok) { setLoadFailed(true); return; }
      setPayload(await res.json());
      setLoadFailed(false);
    } catch { setLoadFailed(true); }
  }, []);

  // v1.105.162 — and the other direction: check a task off in Next Up or the care-team panel
  // and this card clears itself. Before, it only ever announced; the "needs you" row could
  // outlive the task it was about until something else happened to reload it.
  React.useEffect(() => {
    if (typeof CareTaskSync === 'undefined') return;
    return CareTaskSync.onChange(() => load());
  }, [load]);

  // v1.109.8 — Pete (50f59a7b): accepted a time change from the visit details (reached from a
  // push), and this card kept the row, because nothing told it. Any surface that answers one of
  // these things now fires `inplace:attention-stale`; the card re-reads.
  React.useEffect(() => {
    const onStale = () => load();
    window.addEventListener('inplace:attention-stale', onStale);
    return () => window.removeEventListener('inplace:attention-stale', onStale);
  }, [load]);

  React.useEffect(() => {
    load();
    // Same trigger as the icon badge: whatever you just cleared, the card agrees when you
    // come back to it.
    const onVis = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [load]);

  const send = React.useCallback(async (item) => {
    setFailed((prev) => { const next = { ...prev }; delete next[item.id]; return next; });
    setBusy((prev) => ({ ...prev, [item.id]: true }));
    let ok = false;
    let message = null;
    try {
      const res = await apiFetch(item.action.path, {
        method: item.action.method || 'POST',
        body: JSON.stringify(item.action.body || {}),
      });
      ok = !!res?.ok;
      // 409 is this endpoint saying the thing is ALREADY in the state you asked for — a care
      // task already checked off, a proposal already answered. The person wanted it done; it
      // is done. Handing them "Already checked off" as a failure is how one tap turned into
      // three in Pete's report.
      //
      // v1.148.0 — unless the server says otherwise. `done: false` marks a 409 that is a real
      // refusal (a caregiver already booked at the proposed time). Read as done, it reloaded the
      // row straight back with no message — an Accept that looked like it worked and never did.
      let body = null;
      if (!ok && res) { try { body = await res.json(); } catch { body = null; } }
      if (!ok && res?.status === 409 && !(body && body.done === false)) ok = true;
      if (!ok) message = (body && body.error) || null;
    } catch (e) {
      message = null;
    }
    setBusy((prev) => { const next = { ...prev }; delete next[item.id]; return next; });
    if (ok) {
      // Only NOW is it true. Reload from the server rather than decrementing a local number,
      // and tell the rest of the app, because the same task is drawn in Next Up and in the
      // care-team panel and neither of them was listening.
      load();
      // v1.105.162 — one announcement, on the shared channel. Whoever writes a care task says
      // so once; Next Up and the care-team panel re-read. This card listens for theirs too,
      // below — the three are peers, not a hierarchy.
      try {
        if (item.kind === 'careTask' && typeof CareTaskSync !== 'undefined') {
          CareTaskSync.announce(item.id);
        }
      } catch { /* a missed announcement costs a stale card until the next visit */ }
      // v1.117.0 — a card that went through is said out loud (no undo: a hold is not taken back
      // from here). Otherwise the row just vanishing reads as "did anything happen?".
      if ((item.undoable && item.undo) || item.kind === 'holdDeclined' || item.verb === 'Remind') {
        setDone((prev) => ({ ...prev, [item.id]: { item, verbPast: ATTENTION_PAST[item.verb] || 'Done.' } }));
        setTimeout(() => {
          setDone((prev) => { const next = { ...prev }; delete next[item.id]; return next; });
        }, ATTENTION_DONE_LINGER_MS);
      }
    } else {
      setFailed((prev) => ({ ...prev, [item.id]: message || "That didn't go through. Try again." }));
      // v1.109.8 — a failure can mean the row is stale (someone else answered it). Re-read so a
      // row that is no longer waiting on anyone disappears instead of sitting there with an error.
      load();
    }
  }, [load]);

  // v1.105.161 — the same send path as `act`, pointed at the dismiss endpoint. One request,
  // one reload, no confirmation step: skipping is undoable from the dashboard row, so a second
  // tap to confirm would be ceremony over an action that can be taken back.
  const dismiss = React.useCallback((item) => {
    if (!item.dismiss || busy[item.id]) return;
    send({ ...item, action: item.dismiss, verb: ['Leave unassigned', 'Keep as is', 'Decline'].includes(item.dismiss.label) ? item.dismiss.label : 'Skip' });
  }, [send, busy]);

  const act = React.useCallback((item) => {
    if (busy[item.id]) return; // one tap is one request
    send(item);
  }, [send, busy]);

  const undo = React.useCallback(async (id) => {
    const entry = done[id];
    setDone((prev) => { const next = { ...prev }; delete next[id]; return next; });
    if (!entry?.item?.undo) return;
    if (entry.item.kind === 'careTask' && typeof CareTaskSync !== 'undefined') {
      await CareTaskSync.undo(entry.item.id);
    } else {
      try {
        await apiFetch(entry.item.undo.path, { method: entry.item.undo.method || 'POST' });
      } catch { /* the reload below will show the truth either way */ }
    }
    load();
  }, [done, load]);

  const open = React.useCallback((item) => {
    // v1.171.0 — a coverage gap: open the booking form for exactly those hours.
    if (item.requestCare && typeof window.__openRequestCareModal === 'function') {
      window.__requestCareSpan = item.requestCare;
      window.__openRequestCareModal(item.requestCare.date);
      return;
    }
    // Open the exact item, not just the page it lives on. Consumed by Dashboard /
    // CaretakerHub, which open the visit detail for `session:<id>`.
    if (item.focus) window.__pendingFocus = item.focus;
    if (onNavigate) onNavigate(typeof lovedOneRoute === 'function' ? lovedOneRoute(item.page, item.focus) : item.page);
    // This card lives inside Dashboard, and onNavigate is setCurrentPage, which does
    // not remount it — so a mount-time read of __pendingFocus would never fire when
    // the target page is the one we are already on. Announce it instead.
    if (item.focus) setTimeout(() => window.dispatchEvent(new Event('inplace:focus')), 0);
  }, [onNavigate]);

  if (loadFailed && !payload) {
    return (
      <div style={{
        background: 'var(--bg-card)', border: '1px solid var(--border-color)',
        borderRadius: 12, padding: '12px 16px', marginBottom: 16,
        display: 'flex', alignItems: 'center', gap: 10,
      }}>
        <span style={{ flex: 1, fontSize: 13, color: 'var(--text-secondary)' }}>
          Couldn't load what needs you.
        </span>
        <button onClick={load} style={{
          minHeight: 44, padding: '0 12px', background: 'none', border: 'none',
          color: 'var(--accent-color)', font: 'inherit', fontSize: 14, fontWeight: 700,
          cursor: 'pointer',
        }}>Retry</button>
      </div>
    );
  }

  const allItems = (payload && Array.isArray(payload.items)) ? payload.items : [];
  const items = Array.isArray(only) ? allItems.filter((i) => only.includes(i.kind)) : allItems;
  const doneIds = Object.keys(done);
  // Nothing is hidden optimistically any more: a row leaves this list when the SERVER stops
  // returning it. The done rows below are things that really are done, lingering only long
  // enough to offer the undo the server actually supports.
  // v1.109.4 — two lists, one card. `total` on the server leaves soft items out of the app
  // icon; this leaves them out of the number the person reads, for the same reason. A count
  // that includes something nobody is waiting on is the 78-on-the-icon problem again.
  const visible = items.filter((i) => !i.soft);
  const nudges = items.filter((i) => i.soft);
  if (!visible.length && !nudges.length && !doneIds.length) return null;

  return (
    <div style={{ marginBottom: 16 }}>
      {(visible.length > 0 || doneIds.length > 0) && (
        <div style={{
          fontSize: 12, fontWeight: 700, color: 'var(--accent-color)',
          textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 10,
          display: 'flex', alignItems: 'center', gap: 6,
        }}>
          <span aria-hidden="true">{'❗'}</span> Needs you ({visible.length})
        </div>
      )}

      {doneIds.map((id) => {
        const { verbPast } = done[id];
        return (
          <div key={`done-${id}`} style={{
            marginBottom: 10, padding: '12px 16px', borderRadius: 12,
            border: '1px dashed var(--border-color)', background: 'var(--bg-card)',
            display: 'flex', alignItems: 'center', gap: 10,
          }}>
            <span aria-hidden="true" style={{ fontSize: 16 }}>{'✓'}</span>
            <span style={{ flex: 1, fontSize: 13.5, color: 'var(--text-secondary)' }}>
              {verbPast}
            </span>
            {done[id].item && done[id].item.undo && (
            <button onClick={() => undo(id)} style={{
              minHeight: 44, padding: '0 14px', background: 'none', border: 'none',
              color: 'var(--accent-color)', font: 'inherit', fontSize: 14, fontWeight: 700,
              cursor: 'pointer',
            }}>Undo</button>
            )}
          </div>
        );
      })}

      {visible.map((item) => {
        const kind = ATTENTION_KINDS[item.kind] || { icon: '❗', chip: 'NEEDS YOU' };
        const detail = attentionDetail(item);
        return (
          <div key={item.id} className="card" style={{
            marginBottom: 10, padding: '16px 18px',
            border: '2px solid var(--accent-color)', borderRadius: 12,
            background: 'var(--bg-attention-card)',
            boxShadow: '0 2px 8px rgba(232,114,74,0.15)',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6, flexWrap: 'wrap' }}>
              <span style={{
                background: 'var(--accent-color-dark)', color: 'var(--text-on-primary)',
                padding: '3px 10px', borderRadius: 12, fontSize: 11, fontWeight: 700,
              }}>{kind.icon} {kind.chip}</span>
              {item.forWhom && (
                <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>for {item.forWhom}</span>
              )}
              {item.isWithin24h && (
                <span style={{
                  background: 'var(--color-warning-bg)', color: 'var(--color-warning)',
                  padding: '2px 8px', borderRadius: 12, fontSize: 11, fontWeight: 700,
                }}>Within 24 hours</span>
              )}
            </div>

            <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>{item.title}</div>
            {detail && (
              <div style={{ fontSize: 14, color: 'var(--text-secondary)', marginTop: 3 }}>{detail}</div>
            )}
            {item.kind !== 'reimbursement' && item.kind !== 'seriesChange' && item.kind !== 'medUncovered' && item.detail && (
              <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 4, fontStyle: 'italic' }}>
                {'“'}{item.detail}{'”'}
              </div>
            )}
            {item.note && (
              <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 6 }}>{item.note}</div>
            )}
            {failed[item.id] && (
              <div style={{
                marginTop: 8, padding: '6px 10px', borderRadius: 8,
                background: 'var(--color-error-bg)', color: 'var(--color-error)',
                fontSize: 12.5, fontWeight: 600,
              }}>{failed[item.id]}</div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
              {/* v1.105.177 — an item with no `action` cannot be settled from a card. A
                  safety flag is the first: resolving an abuse report without reading it is
                  not a thing to make one tap easy. Open is the only way in. */}
              {item.action && (
              <button onClick={() => act(item)} disabled={!!busy[item.id]}
                style={{
                  flex: '1 1 auto', minHeight: 44, padding: '12px 24px',
                  background: busy[item.id] ? 'var(--border-light)' : 'var(--accent-color-dark)',
                  color: busy[item.id] ? 'var(--text-secondary)' : 'var(--text-on-primary)',
                  border: 'none', borderRadius: 12, fontSize: 15, fontWeight: 700,
                  cursor: busy[item.id] ? 'wait' : 'pointer',
                  boxShadow: busy[item.id] ? 'none' : '0 2px 8px rgba(216,90,43,0.3)',
                }}>{busy[item.id] ? 'Working\u2026' : item.verb}</button>
              )}
              <button onClick={() => open(item)} style={{
                // When it is the only button it takes the room the action button would have.
                flex: item.action ? undefined : '1 1 auto',
                minHeight: 44, padding: '10px 18px',
                background: item.action ? 'var(--bg-surface)' : 'var(--accent-color-dark)',
                color: item.action ? 'var(--accent-color)' : 'var(--text-on-primary)',
                border: item.action ? '2px solid var(--accent-color)' : 'none',
                borderRadius: 12, fontSize: 13.5, fontWeight: 700, cursor: 'pointer',
              }}>{item.action ? 'Open' : (item.verb || 'Open')}{' '}{'\u203A'}</button>
              {/* v1.105.161 — the third answer. See `dismiss` in utils/attention.js: a row that
                  interrupts you has to be clearable without finishing the task. */}
              {item.dismiss && item.dismiss.label === 'Decline' && (
                // v1.148.0 — a time offer is answered here and nowhere else, so Decline is a
                // real answer and looks like one, not an underlined "not now".
                <button onClick={() => dismiss(item)} disabled={!!busy[item.id]} style={{
                  minHeight: 44, padding: '10px 18px', background: 'var(--bg-surface)',
                  color: 'var(--color-error)', border: '1.5px solid var(--border-color)',
                  borderRadius: 12, fontSize: 13.5, fontWeight: 700, cursor: 'pointer',
                }}>Decline</button>
              )}
              {item.dismiss && item.dismiss.label !== 'Decline' && (
                <button onClick={() => dismiss(item)} disabled={!!busy[item.id]} style={{
                  minHeight: 44, padding: '10px 14px', background: 'none',
                  color: 'var(--text-tertiary)', border: 'none',
                  font: 'inherit', fontSize: 13, fontWeight: 600, cursor: 'pointer',
                  textDecoration: 'underline',
                }}>{item.dismiss.label || 'Not now'}</button>
              )}
            </div>
          </div>
        );
      })}

      {visible.length > 0 && (
        <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 2 }}>
          This is the number on the app icon. It clears as you deal with each one.
        </div>
      )}

      {/* ─── Soft nudges (v1.109.4) ─── */}
      {/* Deliberately quiet: no orange, no shadow, no count. Pete asked for "no gate or
          anything just a nudge", and the visual weight is most of what makes something a
          gate. Everything here can be put away with one tap. */}
      {nudges.map((item) => {
        const kind = ATTENTION_KINDS[item.kind] || { icon: '💡', chip: 'A NUDGE' };
        return (
          <div key={item.id} className="card" data-nudge={item.kind} style={{
            marginTop: 10, padding: '14px 16px',
            border: '1px solid var(--border-color)', borderRadius: 12,
            background: 'var(--bg-card)',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6, flexWrap: 'wrap' }}>
              <span style={{
                background: 'var(--bg-surface)', color: 'var(--text-tertiary)',
                border: '1px solid var(--border-color)',
                padding: '2px 9px', borderRadius: 12, fontSize: 10.5, fontWeight: 700,
              }}>{kind.icon} {kind.chip}</span>
            </div>
            <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>{item.title}</div>
            {item.note && (
              <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)', marginTop: 4 }}>{item.note}</div>
            )}
            {failed[item.id] && (
              <div style={{ marginTop: 8, fontSize: 12.5, fontWeight: 600, color: 'var(--color-error)' }}>{failed[item.id]}</div>
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
              {/* v1.119.1 — a nudge with an action answers in one tap ("Got it"); one
                  without (emptyWeek) still opens where you'd act. */}
              <button onClick={() => (item.action ? act(item) : open(item))} disabled={!!busy[item.id]} style={{
                minHeight: 44, padding: '10px 18px', background: 'var(--bg-surface)',
                color: 'var(--role-color)', border: '1.5px solid var(--role-color)',
                borderRadius: 12, fontSize: 13.5, fontWeight: 700, cursor: 'pointer',
              }}>{busy[item.id] ? 'Saving…' : (item.verb || 'Open')}{item.action ? '' : ' \u203A'}</button>
              {item.action && (
                <button onClick={() => open(item)} style={{
                  minHeight: 44, padding: '10px 10px', background: 'none', color: 'var(--role-color)',
                  border: 'none', font: 'inherit', fontSize: 13, fontWeight: 600, cursor: 'pointer',
                }}>Open {'\u203A'}</button>
              )}
              {item.dismiss && (
                <button onClick={() => dismiss(item)} disabled={!!busy[item.id]} style={{
                  minHeight: 44, padding: '10px 14px', background: 'none',
                  color: 'var(--text-tertiary)', border: 'none',
                  font: 'inherit', fontSize: 13, fontWeight: 600, cursor: 'pointer', textDecoration: 'underline',
                }}>{item.dismiss.label || 'Not now'}</button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};

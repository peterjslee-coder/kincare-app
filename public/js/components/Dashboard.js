// Module-level cache: survives component remounts (nav away and back)
// Shows stale data instantly while fresh fetch runs in background
const _dashCache = { data: null, user: null, careTeams: null, careTasks: null, careEvents: null, ts: 0 };

// v1.136.0 — what care cost in the last 30 days, all in, from actual charges (ledger).
// Pete: "All in. Wages plus in place fees." Just our numbers — no outside comparisons.
const Spend30 = window.Spend30 = ({ s }) => {
  const fmt = (n) => '$' + (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const parts = [
    { label: 'Caregiver wages', val: s.wages, always: true },
    { label: 'InPlace & card fees', val: s.fees, always: true },
    { label: 'Tips', val: s.tips },
    { label: 'Mileage', val: s.mileage },
  ].filter((p) => p.always || p.val > 0);
  return (
    <div data-testid="spend-30" style={{ background: 'var(--bg-elevated)', borderRadius: 10, padding: '12px 14px', marginTop: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)' }}>Last 30 days, all in</span>
        <span style={{ fontSize: 22, fontWeight: 700, color: 'var(--role-color)' }}>{fmt(s.total)}</span>
      </div>
      <div style={{ marginTop: 6, display: 'grid', gap: 2 }}>
        {parts.map((p) => (
          <div key={p.label} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'var(--text-secondary)' }}>
            <span>{p.label}</span><span>{fmt(p.val)}</span>
          </div>
        ))}
      </div>
      <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 6 }}>
        {s.visits} {s.visits === 1 ? 'visit' : 'visits'} · what was actually charged, for everyone on the team
      </div>
    </div>
  );
};

// v1.137.0 — what you can do with a photo in the Home strip. A photo saved from Messages can
// move to a visit (or off one); any photo can be deleted. Two taps to delete, no browser dialog
// (dialogs block the native shell).
const PhotoActions = window.PhotoActions = ({ photo, onChanged, hubRecipients }) => {
  const { showToast } = useToast();
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  // v1.155.0 — "Show on <name>'s screen": offered only while that person's InPlace Hub is on.
  const hubFor = (hubRecipients || []).find((r) => r.id === photo.careRecipientId) || null;
  const [onHub, setOnHub] = React.useState(!!photo.showOnHub);
  const toggleHub = async (e) => {
    stop(e);
    const next = !onHub;
    setBusy(true);
    try {
      const r = await apiFetch(`/api/care-photos/hub/${photo.kind === 'care' ? 'care' : 'visit'}/${photo.id}`, { method: 'PATCH', body: JSON.stringify({ showOnHub: next }) });
      if (r && r.ok) {
        setOnHub(next);
        showToast(next ? `Showing on ${hubFor.firstName}'s screen` : `Taken off ${hubFor.firstName}'s screen`, 'success');
        onChanged && onChanged({ keepOpen: true });
      } else showToast("Couldn't change that photo", 'error');
    } catch { showToast("Couldn't change that photo", 'error'); }
    setBusy(false);
  };
  const [visits, setVisits] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const stop = (e) => e.stopPropagation();
  const isCare = photo.kind === 'care';
  const base = isCare ? '/api/care-photos/' : '/api/photos/';
  const del = async (e) => {
    stop(e);
    if (!confirmDelete) { setConfirmDelete(true); return; }
    setBusy(true);
    try {
      const r = await apiFetch(base + photo.id, { method: 'DELETE' });
      if (r && r.ok) { showToast('Photo deleted', 'success'); onChanged && onChanged(); }
      else showToast("Couldn't delete that photo", 'error');
    } catch { showToast("Couldn't delete that photo", 'error'); }
    setBusy(false);
  };
  const openMove = async (e) => {
    stop(e);
    try {
      const r = await apiFetch(`/api/care-photos/${photo.id}/visits`);
      const d = r && r.ok ? await r.json() : null;
      setVisits(d ? d.visits : []);
    } catch { setVisits([]); }
  };
  const move = async (sessionId) => {
    setBusy(true);
    try {
      const r = await apiFetch(`/api/care-photos/${photo.id}`, { method: 'PATCH', body: JSON.stringify({ sessionId: sessionId || null }) });
      if (r && r.ok) { showToast(sessionId ? 'Moved to that visit' : 'Kept in Care photos', 'success'); onChanged && onChanged(); }
      else showToast("Couldn't move that photo", 'error');
    } catch { showToast("Couldn't move that photo", 'error'); }
    setBusy(false);
  };
  const btn = { flex: 1, minHeight: 44, borderRadius: 10, fontSize: 14, fontWeight: 600, cursor: 'pointer', background: 'rgba(0,0,0,0.35)' };
  return (
    <div onClick={stop} style={{ marginTop: 12, width: 'min(320px, 80vw)', marginLeft: 'auto', marginRight: 'auto' }}>
      {visits ? (
        <div data-testid="photo-move-list" style={{ background: 'var(--bg-surface)', color: 'var(--text-primary)', borderRadius: 12, padding: 8, textAlign: 'left', maxHeight: '40vh', overflowY: 'auto' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', padding: '4px 6px' }}>PUT IT WITH</div>
          {visits.map((v) => (
            <button key={v.id} disabled={busy} onClick={() => move(v.id)}
              style={{ display: 'block', width: '100%', textAlign: 'left', padding: '10px 8px', minHeight: 44, border: 'none', borderTop: '1px solid var(--border-color)', background: 'none', color: 'var(--text-primary)', fontSize: 14, cursor: 'pointer' }}>
              {new Date(v.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}
              {v.caregiverName ? ` · ${v.caregiverName}` : ''}
            </button>
          ))}
          <button disabled={busy} onClick={() => move(null)}
            style={{ display: 'block', width: '100%', textAlign: 'left', padding: '10px 8px', minHeight: 44, border: 'none', borderTop: '1px solid var(--border-color)', background: 'none', color: 'var(--text-primary)', fontSize: 14, cursor: 'pointer' }}>
            Just Care photos (not tied to a visit)
          </button>
        </div>
      ) : (
        <>
        {hubFor && (
          <button type="button" data-testid="photo-hub-toggle" onClick={toggleHub} disabled={busy}
            style={{ ...btn, width: '100%', marginBottom: 8, border: onHub ? '1px solid #7fd6b9' : '1px solid rgba(255,255,255,0.4)', color: onHub ? '#7fd6b9' : 'var(--text-on-primary)' }}>
            {onHub ? `✓ On ${hubFor.firstName}'s screen · tap to remove` : `Show on ${hubFor.firstName}'s screen`}
          </button>
        )}
        <div style={{ display: 'flex', gap: 8 }}>
          {isCare && (
            <button type="button" onClick={openMove} disabled={busy}
              style={{ ...btn, border: '1px solid rgba(255,255,255,0.4)', color: 'var(--text-on-primary)' }}>Move to a visit</button>
          )}
          <button type="button" data-testid="photo-delete" onClick={del} disabled={busy}
            style={{ ...btn, border: '1px solid #ff8a8a', color: '#ff8a8a' }}>{confirmDelete ? 'Tap again to delete' : 'Delete'}</button>
        </div>
        </>
      )}
    </div>
  );
};

// v1.155.0 — family adds a photo straight to Care photos, and (by default) to the person's
// InPlace Hub. Shown only when at least one loved one has the Hub on. No `capture` attribute:
// it would force the camera and hide the photo library.
// v1.155.1 — Pete: "downsize photos to share with mom. Crop option...to fit right." The photo
// opens in a frame the shape of the Hub's photo space (16:9): drag to move it, slide to zoom, or
// pick "Whole photo". The server does the cutting and shrinking (utils/photoShrink.js), so a
// photo the phone's browser cannot decode still uploads, just without the frame.
const HUB_PHOTO_ASPECT = 16 / 9; // fallback only: v1.155.3 frames to the shape the tablet measured (hubRecipients[].photoAspect)
const PhotoCropFrame = ({ src, aspect, onCrop, onUnreadable }) => {
  const A = aspect || HUB_PHOTO_ASPECT;
  const boxRef = React.useRef(null);
  const [W, setW] = React.useState(320);
  const [nat, setNat] = React.useState(null);
  const [zoom, setZoom] = React.useState(1);
  const [off, setOff] = React.useState({ x: 0, y: 0 });
  const drag = React.useRef(null);
  const H = Math.round(W / A);
  // A tall frame (the Hub's photo space can be taller than wide) is narrowed to fit the panel.
  React.useEffect(() => {
    if (!boxRef.current) return;
    const maxH = Math.round(window.innerHeight * 0.42);
    setW(Math.max(160, Math.min(boxRef.current.clientWidth || 320, Math.round(maxH * A))));
  }, [A]);
  const scale = nat ? Math.max(W / nat.w, H / nat.h) * zoom : 1;
  const dw = nat ? nat.w * scale : W, dh = nat ? nat.h * scale : H;
  const clamp = (o) => ({ x: Math.min(0, Math.max(W - dw, o.x)), y: Math.min(0, Math.max(H - dh, o.y)) });
  // Keep the picture covering the frame, centred, whenever the size changes.
  React.useEffect(() => { if (nat) setOff({ x: (W - dw) / 2, y: (H - dh) / 2 }); }, [nat, W, A]);
  React.useEffect(() => { if (nat) setOff((o) => clamp(o)); }, [zoom]);
  React.useEffect(() => {
    if (!nat) return;
    const c = clamp(off);
    onCrop({ x: -c.x / dw, y: -c.y / dh, w: W / dw, h: H / dh });
  }, [nat, off, zoom, W]);
  const down = (e) => { drag.current = { x: e.clientX, y: e.clientY, o: off }; try { e.currentTarget.setPointerCapture(e.pointerId); } catch (_) {} };
  const move = (e) => { if (!drag.current) return; const d = drag.current; setOff(clamp({ x: d.o.x + e.clientX - d.x, y: d.o.y + e.clientY - d.y })); };
  const up = () => { drag.current = null; };
  return (
    <div ref={boxRef} style={{ width: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      <div data-testid="photo-crop-frame" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        style={{ position: 'relative', width: W, height: H, overflow: 'hidden', borderRadius: 10, background: '#000', touchAction: 'none', cursor: 'grab' }}>
        <img src={src} alt="" draggable={false}
          onLoad={(e) => setNat({ w: e.target.naturalWidth, h: e.target.naturalHeight })}
          onError={() => onUnreadable && onUnreadable()}
          style={{ position: 'absolute', left: off.x, top: off.y, width: dw, height: dh, maxWidth: 'none', userSelect: 'none', pointerEvents: 'none' }} />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 8, fontSize: 13, color: 'var(--text-secondary)' }}>
        <span>Zoom</span>
        <input type="range" min="1" max="3" step="0.05" value={zoom} onChange={(e) => setZoom(Number(e.target.value))} style={{ flex: 1 }} aria-label="Zoom" />
      </div>
      <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 2 }}>Drag the photo to choose what shows on the screen.</div>
    </div>
  );
};

const AddCarePhoto = window.AddCarePhoto = ({ hubRecipients, onAdded }) => {
  const { showToast } = useToast();
  const [file, setFile] = React.useState(null);
  const [preview, setPreview] = React.useState(null);
  const [caption, setCaption] = React.useState('');
  const [recipientId, setRecipientId] = React.useState(hubRecipients[0] && hubRecipients[0].id);
  const [onHub, setOnHub] = React.useState(true);
  const [fit, setFit] = React.useState('fill'); // 'fill' = cropped to the frame, 'whole' = as taken
  const [unreadable, setUnreadable] = React.useState(false);
  const crop = React.useRef(null);
  const [busy, setBusy] = React.useState(false);
  const inputRef = React.useRef(null);
  const who = hubRecipients.find((r) => r.id === recipientId) || hubRecipients[0];
  const reset = () => { if (preview) URL.revokeObjectURL(preview); setFile(null); setPreview(null); setCaption(''); setOnHub(true); setFit('fill'); setUnreadable(false); crop.current = null; };
  const pick = (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    if (!/^image\//.test(f.type || '') && !/\.(heic|heif)$/i.test(f.name || '')) { showToast('Choose a photo', 'error'); return; }
    setFile(f); setPreview(URL.createObjectURL(f));
  };
  const save = async () => {
    if (!file || !who) return;
    setBusy(true);
    try {
      const small = await downscaleImageFile(file, { maxDim: 2400, quality: 0.88 });
      const fd = new FormData();
      fd.append('photo', await uploadSafeFile(small, small.name || 'photo.jpg'));
      fd.append('careRecipientId', who.id);
      fd.append('caption', caption.trim());
      fd.append('showOnHub', onHub ? '1' : '0');
      if (fit === 'fill' && !unreadable && crop.current) fd.append('crop', JSON.stringify(crop.current));
      const r = await apiFetch('/api/care-photos/upload', { method: 'POST', body: fd });
      if (r && r.ok) {
        showToast(onHub ? `Added — showing on ${who.firstName}'s screen` : 'Added to Care photos', 'success');
        reset(); onAdded && onAdded();
      } else {
        let msg = "Couldn't add that photo";
        try { const d = await r.json(); if (d && d.error) msg = d.error; } catch (_) {}
        showToast(msg, 'error');
      }
    } catch { showToast("Couldn't add that photo", 'error'); }
    setBusy(false);
  };
  const seg = (active) => ({ flex: 1, minHeight: 40, borderRadius: 8, fontSize: 14, fontWeight: 600, cursor: 'pointer', border: active ? '2px solid var(--role-color)' : '1px solid var(--border-color)', background: active ? 'var(--role-color-light, transparent)' : 'none', color: active ? 'var(--role-color)' : 'var(--text-secondary)' });
  return (
    <>
      <input ref={inputRef} type="file" accept="image/*" onChange={pick} style={{ display: 'none' }} data-testid="add-care-photo-input" />
      {!file ? (
        <button type="button" data-testid="add-care-photo" onClick={() => inputRef.current && inputRef.current.click()}
          style={{ fontSize: 13, fontWeight: 600, padding: '6px 12px', minHeight: 36, borderRadius: 8, border: '1px solid var(--role-color)', background: 'none', color: 'var(--role-color)', cursor: 'pointer' }}>
          + Add photo
        </button>
      ) : (
        <div data-testid="add-care-photo-panel" style={{ position: 'fixed', inset: 0, zIndex: 2100, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ background: 'var(--bg-surface)', color: 'var(--text-primary)', borderRadius: 14, padding: 16, width: 'min(380px, 100%)', maxHeight: '90vh', overflowY: 'auto', boxSizing: 'border-box' }}>
            <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 10 }}>Add a photo</div>
            {!unreadable && (
              <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
                <button type="button" data-testid="photo-fit-fill" onClick={() => setFit('fill')} style={seg(fit === 'fill')}>Fit the screen</button>
                <button type="button" data-testid="photo-fit-whole" onClick={() => setFit('whole')} style={seg(fit === 'whole')}>Whole photo</button>
              </div>
            )}
            {fit === 'fill' && !unreadable
              ? <PhotoCropFrame src={preview} aspect={who && who.photoAspect} onCrop={(c) => { crop.current = c; }} onUnreadable={() => setUnreadable(true)} />
              : unreadable
                ? <div style={{ fontSize: 13, color: 'var(--text-secondary)', padding: '10px 0' }}>This phone can't preview that photo, but it will still upload, sized for the screen.</div>
                : <img src={preview} alt="" onError={() => setUnreadable(true)} style={{ width: '100%', maxHeight: '40vh', objectFit: 'contain', borderRadius: 10, background: '#000' }} />}
            {hubRecipients.length > 1 && (
              <select value={recipientId} onChange={(e) => setRecipientId(e.target.value)} className="form-input" style={{ marginTop: 10, width: '100%' }}>
                {hubRecipients.map((r) => <option key={r.id} value={r.id}>{r.firstName}</option>)}
              </select>
            )}
            <input className="form-input" value={caption} maxLength={200} onChange={(e) => setCaption(e.target.value)}
              placeholder="Say something (optional) — e.g. Sam's first day of school" style={{ marginTop: 10, width: '100%', boxSizing: 'border-box' }} />
            <label style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 12, fontSize: 15, minHeight: 44, cursor: 'pointer' }}>
              <input type="checkbox" checked={onHub} onChange={(e) => setOnHub(e.target.checked)} style={{ width: 22, height: 22 }} data-testid="add-care-photo-hub" />
              Show on {who ? who.firstName : 'their'}'s screen
            </label>
            <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
              <button type="button" className="btn btn-secondary" onClick={reset} disabled={busy} style={{ flex: 1, minHeight: 44 }}>Cancel</button>
              <button type="button" className="btn btn-primary" data-testid="add-care-photo-save" onClick={save} disabled={busy} style={{ flex: 1, minHeight: 44 }}>{busy ? 'Adding…' : 'Add photo'}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

// v1.108.1 — the card total for a tip, including the processing fee the family covers.
// Must match src/utils/pricing.js tipWithCardFee (tests/tipAfterPayment.test.js pins them).
const tipCardTotal = (tipCents) => {
  const tip = Math.max(0, Math.round(Number(tipCents) || 0));
  if (!tip) return { tipCents: 0, feeCents: 0, totalCents: 0 };
  const totalCents = Math.ceil((tip + 30) / (1 - 0.029));
  return { tipCents: tip, feeCents: totalCents - tip, totalCents };
};

const Dashboard = window.Dashboard = ({ onNavigate, acceptingInvite }) => {
  const { showToast } = useToast();
  const [data, setData] = useState(_dashCache.data);
  const [loading, setLoading] = useState(!_dashCache.data);
  const [user, setUser] = useState(_dashCache.user);
  const [careTeams, setCareTeams] = useState(_dashCache.careTeams || []);
  const [error, setError] = useState(false);
  const [analyticsData, setAnalyticsData] = useState(null);
  const [analyticsOpen, setAnalyticsOpen] = useState(false);
  const [activityExpanded, setActivityExpanded] = useState(false);
  const [notificationsExpanded, setNotificationsExpanded] = useState(false);
  const [showPwaGuide, setShowPwaGuide] = useState(false);
  // Cancel + review state
  const [cancellingId, setCancellingId] = useState(null);
  // v1.105.15 — what this cancellation actually costs, computed server-side by the SAME
  // rule the cancel endpoint applies. Never derived client-side: a second implementation
  // is a second answer, and the failure mode is showing $0 and charging $120.
  const [reviewSession, setReviewSession] = useState(null); // session that can be reviewed after late cancel
  const [reviewRating, setReviewRating] = useState(0);
  const [reviewComment, setReviewComment] = useState('');
  const [reviewLoading, setReviewLoading] = useState(false);
  const [tipAmount, setTipAmount] = useState(0);
  const [tipCustom, setTipCustom] = useState('');
  const [tipReason, setTipReason] = useState('');
  const [tipSent, setTipSent] = useState(false);
  const [visitDetailSessionId, setVisitDetailSessionId] = useState(null);
  const [awaitingExpanded, setAwaitingExpanded] = useState(false);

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
      if (!f || typeof f !== 'string') return;
      // ─── v1.105.139 — "Needs you" opens the THING, not the page it lives on ───
      //
      // Pete (51d4226c): "Need you alerts shouldn't open a generic page…they should open the
      // task or event. I went to log Betty's meds and like the look of the alert at the top,
      // but then I hit to open the task it just took me to the care team page… ie I gotta
      // scroll down and find the task."
      //
      // Fair, and it is my own regression: v1.105.129 gave the schedule rows a `focus` and
      // left the other two kinds with only a page name. A page name is a dead end wearing a
      // destination's clothes — the same finding as v1.105.105, one card later.
      if (f.startsWith('careTask:')) {
        const occId = f.slice('careTask:'.length);
        for (const g of (careTasksRef.current?.groups || [])) {
          const occ = (g.occurrences || []).find((o) => o.id === occId);
          if (occ) {
            window.__pendingFocus = null;
            careTaskFocusRetry.current = false;
            setTaskSheet({ occ, group: g });
            return;
          }
        }
        // ─── v1.105.161 — never silently do nothing ───
        //
        // Pete: "I can't open the task from the needs you button." This line was the reason it
        // could look like that: if today's tasks had not loaded — or had loaded before this
        // occurrence existed — the claim returned, kept the focus, and waited for a re-dispatch
        // that only happens when `careTasksToday` changes. If the cache was already warm it
        // never changed, so the tap did nothing at all, forever, with no error and no clue.
        //
        // Now it asks the server once, which triggers exactly that change. If the second pass
        // still cannot find it, the focus is dropped and the person is told — a tap that
        // achieves nothing must at least say so.
        if (!careTaskFocusRetry.current) {
          careTaskFocusRetry.current = true;
          fetchCareTasks();
          setTimeout(() => {
            if (window.__pendingFocus === f) {
              window.__pendingFocus = null;
              careTaskFocusRetry.current = false;
              showToast("That task isn't on today's list any more.", 'info');
            }
          }, 2500);
        }
        return;
      }
      // v1.156.1 — the agent's Needs-you card for the Hub consent opens it to read and sign.
      if (f.startsWith('dropIn:')) {
        window.__pendingFocus = null;
        setDropInSheet(f.slice('dropIn:'.length));
        return;
      }
      if (!f.startsWith('session:')) return;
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

  const [nextUpExpanded, setNextUpExpanded] = useState(false);
  // ─── Care Tasks (v1.99.0): today's occurrences, inline in Next Up ───
  const [careTasksToday, setCareTasksToday] = useState(_dashCache.careTasks);
  // The focus listener below is registered once, so it cannot close over this state. A focus
  // can also arrive BEFORE the tasks do (a push tap, or the Needs-you card on a cold load),
  // which is why arrival re-runs the claim.
  const careTasksRef = useRef(careTasksToday);
  // v1.105.161 — one retry per focus, so a missing occurrence cannot loop.
  const careTaskFocusRetry = useRef(false);
  useEffect(() => {
    careTasksRef.current = careTasksToday;
    if (window.__pendingFocus) window.dispatchEvent(new Event('inplace:focus'));
  }, [careTasksToday]);

  // v1.105.142 — the same care task is drawn in three places: the Needs-you card, the Next Up
  // feed, and the care-team panel. Checking it off in one of them left the other two showing
  // it as outstanding, which is how Pete ended up tapping "completed" on a task that was
  // already done and being told so. Whoever changes it says so; everyone else re-reads.
  // v1.105.162 — one subscription, replacing the one-way hookup added in .142. Whoever writes
  // a care task announces it once; every screen showing one re-reads. No screen is
  // authoritative over another — they are all views of the same occurrence row.
  useEffect(() => CareTaskSync.onChange(() => fetchCareTasks()), []);
  // v1.133.0 — something was added from the + (a visit, an event): Next Up re-reads.
  useEffect(() => {
    const onAdded = () => { try { fetchDashboard(); } catch { /* the next poll catches up */ } };
    window.addEventListener('inplace:quick-added', onAdded);
    return () => window.removeEventListener('inplace:quick-added', onAdded);
  }, []);
  const [taskSheet, setTaskSheet] = useState(null); // { occ, group } → CareTaskCheckSheet
  const [dropInSheet, setDropInSheet] = useState(null); // v1.156.1 — care recipient id
  const [showTaskCreate, setShowTaskCreate] = useState(false); // kept: CareTeamManage opens this via window.__openTaskCreate
  const [showLogVisit, setShowLogVisit] = useState(null); // v1.105.38 — { recipientId, position }
  // v1.106.44 — the ids logged in THIS session, unioned with what the server already knows
  // (data.visitLoggedToday). It used to be a boolean that started false on every load and was
  // never seeded from the server, so the nudge came back about a visit already in the record.
  const [visitsToday, setVisitsToday] = useState([]);
  // ─── Care Events (v1.100.0): upcoming events, inline in Next Up ───
  const [careEventsUpcoming, setCareEventsUpcoming] = useState(_dashCache.careEvents);
  const [eventSheet, setEventSheet] = useState(null); // ev → CareEventSheet
  const [eventEditing, setEventEditing] = useState(null); // ev → CareEventFormModal
  const [doneTodayExpanded, setDoneTodayExpanded] = useState(false); // "Done earlier today" strip
  // v1.103.0 — occurrence ids the user swiped "Clear" on: fold into the
  // Done-earlier strip right now instead of waiting out the 30-min linger.
  const [clearedNow, setClearedNow] = useState(() => new Set());
  const [finishedExpanded, setFinishedExpanded] = useState(false);
  // Tick counter for live countdown on in-progress and imminent sessions (re-renders every 30-60s)
  const [tick, setTick] = useState(0);
  const [imminentId, setImminentId] = useState(null); // track which session is the hero card
  // v1.106.17 — Pete: an appointment inside 24 hours should be promoted the same way a session
  // inside 24 hours is, "not just an upcoming task". Computed once here rather than in both the
  // hero and the Next Up filter, so the two can never disagree about what is imminent and show
  // the same appointment twice.
  const imminentEventIds = useMemo(() => {
    const ids = new Set();
    const nowMs = TimezoneHelper.realNowMs();
    for (const ev of (careEventsUpcoming?.events || [])) {
      const tz = ev.timezone || TimezoneHelper.DEFAULT_TZ;
      // All-day events have no time; anchor them at the start of their day, so one dated
      // tomorrow becomes imminent at midnight tonight — which is when "tomorrow" starts being
      // the honest word for it.
      const startMs = TimezoneHelper.buildDateTime(
        (ev.event_date || '').split('T')[0], ev.event_time || '00:00', tz,
      ).getTime();
      const msUntil = startMs - nowMs;
      // Same 24h window the session hero uses. The lower bound keeps something that began an
      // hour ago on screen (you may still be at it) and drops what is properly over.
      if (msUntil <= 24 * 3600000 && msUntil > -60 * 60000) ids.add(ev.id);
      // v1.140.0 — and anything from TODAY stays until midnight, done or not, so what was said
      // at this morning's appointment is still one tap from Home (Pete, 11/20).
      else if ((ev.event_date || '').split('T')[0] === TimezoneHelper.getToday(tz) && msUntil <= 0) ids.add(ev.id);
    }
    return ids;
  }, [careEventsUpcoming]);
  const [lightboxPhoto, setLightboxPhoto] = useState(null); // full-screen photo viewer
  const [overduePopupDismissedIds, setOverduePopupDismissedIds] = useState({}); // track dismissed overdue popups per session

  // Review gating state
  const [pendingReviews, setPendingReviews] = useState([]);
  const [paidSessionIds, setPaidSessionIds] = useState([]); // sessions just paid via Stripe — hide tile immediately
  const [lateCheckInAlert, setLateCheckInAlert] = useState(null);
  // Inline tip state for auto-pay tiles (keyed by session id)
  const [pendingTips, setPendingTips] = useState({}); // { sessionId: { cents, reason, saving, saved } }
  const [customTipInput, setCustomTipInput] = useState({}); // { sessionId: string }
  // Care team invite banner
  const [pendingInvites, setPendingInvites] = useState([]);
  const [acceptingInviteId, setAcceptingInviteId] = useState(null);
  const [invitesChecked, setInvitesChecked] = useState(false);
  // Time change proposal state
  const [timeChangeModal, setTimeChangeModal] = useState(null); // { sessionId, session } for proposing
  const [timeChangeProposal, setTimeChangeProposal] = useState(null); // fetched pending proposal for acknowledge
  const [tcRespondLoading, setTcRespondLoading] = useState(false);
  const [tcAskNeighbor, setTcAskNeighbor] = useState(null); // v1.171.0 — CoverageAsk's box

  // In-app notifications (v1.56.0)
  const [notifications, setNotifications] = useState([]);
  const [unreadNotifCount, setUnreadNotifCount] = useState(0);

  // Dismissible dashboard sections — stores timestamp per tile.
  // Tile stays hidden until the next calendar day (resets at midnight).
  const [dismissedTiles, setDismissedTiles] = useState(() => {
    try { return JSON.parse(localStorage.getItem('dash_dismissed') || '{}'); } catch { return {}; }
  });

  // Use local date (not UTC) so dismiss-until-tomorrow works correctly for the user's timezone
  const todayLocal = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  // Dismiss a tile for the rest of today (local time)
  const dismissTile = (tileId, _contentFingerprint) => {
    const updated = { ...dismissedTiles, [tileId]: todayLocal() };
    setDismissedTiles(updated);
    localStorage.setItem('dash_dismissed', JSON.stringify(updated));
  };

  // Check if a tile should show: hidden only if dismissed today (local time)
  const isTileDismissed = (tileId, _contentFingerprint) => {
    if (!dismissedTiles[tileId]) return false;
    return dismissedTiles[tileId] === todayLocal();
  };

  const restoreTiles = () => {
    setDismissedTiles({});
    localStorage.removeItem('dash_dismissed');
  };

  const fetchDashboard = async (retryCount = 0) => {
    try {
      const res = await apiFetch('/api/dashboard');
      if (res?.ok) {
        const d = await res.json();
        _dashCache.data = d;
        _dashCache.ts = Date.now();
        setData(d);
        setError(false);
      } else if (retryCount < 2) {
        // Silent retry — Android WebView often fails the first fetch after SW update
        console.warn('Dashboard fetch non-OK, retry', retryCount + 1);
        await new Promise(r => setTimeout(r, 1500));
        return fetchDashboard(retryCount + 1);
      } else {
        setError(true);
      }
    } catch (err) {
      if (retryCount < 2) {
        console.warn('Dashboard fetch error, retry', retryCount + 1, err.message);
        await new Promise(r => setTimeout(r, 1500));
        return fetchDashboard(retryCount + 1);
      }
      // v1.105.146 — say what it was. This line ran four times in one of Pete's reports and
      // told us nothing, because an Error stringifies to {} (see FeedbackButton). The name and
      // message are the entire diagnosis: a timeout on hospital wifi and a 500 from the server
      // are the same three retries and the same red screen from here.
      console.error('Dashboard fetch error:', err?.name || 'Error', err?.message || String(err));
      try { if (typeof reportClientError === 'function') reportClientError(err, { page: 'dashboard' }); } catch { /* never throw from a reporter */ }
      setError(true);
    }
    setLoading(false);
  };

  const fetchCareTasks = async () => {
    try {
      const res = await apiFetch('/api/care-tasks/today');
      if (res?.ok) {
        const d = await res.json();
        _dashCache.careTasks = d;
        setCareTasksToday(d);
      }
    } catch {}
  };

  const fetchCareEvents = async () => {
    try {
      const res = await apiFetch('/api/care-events/upcoming');
      if (res?.ok) {
        const d = await res.json();
        _dashCache.careEvents = d;
        setCareEventsUpcoming(d);
      }
    } catch {}
  };

  // One-tap on the circle = done, recorded as the tapper. The sheet handles
  // "who did it" attribution and notes; both land back here.
  // ─── v1.105.192 — say something the instant they tap ───
  // Pete: "Daniel has tried to mark done on a task and it just freezes. It eventually does mark
  // the task completed but there's no indication to the user that it will happen. So he keeps
  // hitting done." The circle did nothing until the round trip AND the re-fetch came back — on
  // a slow connection that is seconds of a button that looks broken. Now the row turns done
  // immediately (marked as saving), the write goes out once, and a failure puts it back with a
  // toast. A second tap while saving is ignored, not sent again.
  const savingOccIds = React.useRef(new Set());
  const patchOcc = (occId, patch) => setCareTasksToday((prev) => {
    if (!prev || !prev.groups) return prev;
    const next = { ...prev, groups: prev.groups.map((g) => ({
      ...g, occurrences: (g.occurrences || []).map((o) => (o.id === occId ? { ...o, ...patch } : o)),
    })) };
    _dashCache.careTasks = next;
    return next;
  });
  const quickCheckTask = async (occ) => {
    if (savingOccIds.current.has(occ.id)) return;
    savingOccIds.current.add(occ.id);
    const before = { status: occ.status, completed_by_name: occ.completed_by_name, completed_by_user_id: occ.completed_by_user_id, __saving: false };
    patchOcc(occ.id, { status: 'done', completed_by_user_id: window.__currentUserId || null, completed_by_name: null, __saving: true });
    // v1.105.162 — one writer. See js/careTaskSync.js.
    const r = await CareTaskSync.write(occ.id, { status: 'done' });
    savingOccIds.current.delete(occ.id);
    if (!r.ok) { patchOcc(occ.id, before); showToast(r.error, 'error'); }
    else patchOcc(occ.id, { __saving: false });
    fetchCareTasks();
  };
  const undoTask = async (occ) => {
    const r = await CareTaskSync.undo(occ.id);
    if (!r.ok) showToast(r.error, 'error');
    fetchCareTasks();
  };

  // v1.101.0 — swipe-to-dismiss. Semantics (Pete's call): dismiss = the existing 'skipped'
  // status, on the record and attributed — a reminder can leave the feed fast, but care state
  // never vanishes silently.
  const dismissTask = async (occ) => {
    const r = await CareTaskSync.write(occ.id, { status: 'skipped' });
    if (r.ok) showToast('Dismissed — marked skipped (undo on the row)', 'success');
    else showToast(r.error, 'error');
    fetchCareTasks();
  };
  const removeEvent = async (ev) => {
    try {
      const res = await apiFetch(`/api/care-events/${ev.id}`, { method: 'DELETE' });
      if (res?.ok) { showToast('Event removed', 'success'); fetchCareEvents(); }
      else showToast('Could not remove event', 'error');
    } catch { showToast('Could not remove event', 'error'); }
  };

  const fetchUser = async () => {
    try {
      const d = await fetchMe();
      if (d?.user) { _dashCache.user = d.user; setUser(d.user); }
    } catch {}
  };

  const fetchCareTeams = async () => {
    try {
      const res = await apiFetch('/api/care-teams');
      if (res?.ok) { const d = await res.json(); _dashCache.careTeams = d.careTeams || []; setCareTeams(d.careTeams || []); }
    } catch {}
  };

  const fetchAnalytics = async () => {
    try {
      const res = await apiFetch('/api/analytics');
      if (res?.ok) setAnalyticsData(await res.json());
    } catch {}
  };

  const fetchPendingReviews = async () => {
    try {
      const res = await apiFetch('/api/accountability/pending-reviews');
      if (res?.ok) {
        const d = await res.json();
        setPendingReviews(d.pendingReviews || []);
      }
    } catch {}
  };

  const fetchNotifications = async () => {
    try {
      const res = await apiFetch('/api/push/notifications?limit=10');
      if (res?.ok) {
        const d = await res.json();
        setNotifications(d.notifications || []);
        setUnreadNotifCount(d.unreadCount || 0);
      }
    } catch {}
  };

  const markNotificationsRead = async (ids) => {
    try {
      await apiFetch('/api/push/notifications/mark-read', {
        method: 'POST',
        body: JSON.stringify({ ids: ids || [] }),
      });
      setNotifications(prev => prev.map(n => ids ? (ids.includes(n.id) ? { ...n, read: 1 } : n) : { ...n, read: 1 }));
      setUnreadNotifCount(prev => ids ? Math.max(0, prev - ids.length) : 0);
    } catch {}
  };

  const fetchPendingInvites = async () => {
    try {
      const res = await apiFetch('/api/care-teams/my-pending-invites');
      if (res?.ok) { const d = await res.json(); setPendingInvites(d.invites || []); }
    } catch {}
    setInvitesChecked(true);
  };

  const handleAcceptInvite = async (invite) => {
    setAcceptingInviteId(invite.id);
    try {
      const res = await apiFetch('/api/care-teams/accept-invite', {
        method: 'POST',
        body: JSON.stringify({ token: invite.token }),
      });
      if (res?.ok) {
        showToast(`Joined ${invite.recipient_first_name}'s care team!`, 'success');
        setPendingInvites(prev => prev.filter(i => i.id !== invite.id));
        fetchDashboard();
        fetchCareTeams();
      } else {
        const err = await res?.json().catch(() => ({}));
        showToast(err?.error || 'Failed to accept invite', 'error');
      }
    } catch { showToast('Failed to accept invite', 'error'); }
    setAcceptingInviteId(null);
  };


  const handleReview = async () => {
    if (!reviewRating) return;
    setReviewLoading(true);
    try {
      const res = await apiFetch(`/api/sessions/${reviewSession.id}/review`, {
        method: 'POST',
        body: JSON.stringify({ rating: reviewRating, comment: reviewComment }),
      });
      if (res?.ok) {
        // v1.57.0 — Review is decoupled from payment. Auto-pay handles charges.
        // Just save the review and show a thank you.
        showToast('Review submitted! Thank you.', 'success');

        setReviewSession(null);
        setReviewRating(0);
        setReviewComment('');
        setTipAmount(0);
        setTipCustom('');
        setTipReason('');
        setTipSent(false);
        fetchDashboard();
        fetchPendingReviews();
      } else {
        const err = await res?.json().catch(() => ({}));
        alert(err?.error || 'Failed to submit review');
      }
    } catch { alert('Failed to submit review'); }
    setReviewLoading(false);
  };


  useEffect(() => {
    fetchDashboard(); fetchUser(); fetchCareTeams(); fetchAnalytics(); fetchPendingReviews(); fetchPendingInvites(); fetchNotifications(); fetchCareTasks(); fetchCareEvents();

    // ─── Handle return from Stripe checkout ───
    const hash = window.location.hash;
    if (hash.startsWith('#payment-success')) {
      const params = new URLSearchParams(hash.replace('#payment-success?', ''));
      const sessionId = params.get('session');
      if (sessionId) {
        // Immediately hide the tile so user sees feedback
        setPaidSessionIds(prev => [...prev, sessionId]);
        if (typeof showToast === 'function') showToast('Payment received — thank you!', 'success');
        // Poll for webhook to confirm, then re-fetch to clean up
        let polls = 0;
        const poller = setInterval(async () => {
          polls++;
          await fetchPendingReviews();
          if (polls >= 6) clearInterval(poller); // stop after ~18s
        }, 3000);
      }
      window.history.replaceState({}, '', window.location.pathname);
    } else if (hash.startsWith('#payment-cancel')) {
      if (typeof showToast === 'function') showToast('Payment cancelled. You can try again from the tile above.', 'warning');
      window.history.replaceState({}, '', window.location.pathname);
    }

    // Re-fetch when a new session is created (e.g. from RequestCareModal)
    const onSessionsUpdated = () => { fetchDashboard(); fetchPendingReviews(); fetchNotifications(); };
    window.addEventListener('sessions-updated', onSessionsUpdated);
    return () => window.removeEventListener('sessions-updated', onSessionsUpdated);
  }, []);

  // Real-time: refresh dashboard on activity or session updates
  useEffect(() => {
    if (typeof onSocketEvent !== 'function') return;
    const c1 = onSocketEvent('activity_update', () => fetchDashboard());
    const c2 = onSocketEvent('session_update', () => { fetchDashboard(); fetchPendingReviews(); });
    const c3 = onSocketEvent('visit_photos', () => fetchDashboard());
    const c4 = onSocketEvent('late_check_in', (data) => setLateCheckInAlert(data));
    const c5 = onSocketEvent('care_team_invite', () => fetchPendingInvites());
    const c6 = onSocketEvent('time_change_proposed', () => fetchDashboard());
    const c7 = onSocketEvent('time_change_accepted', () => fetchDashboard());
    const c8 = onSocketEvent('time_change_rejected', () => fetchDashboard());
    // v1.106.13 — poller 112 expires unanswered time changes; clear the card when it does.
    const c9 = onSocketEvent('time_change_expired', () => fetchDashboard());
    return () => { c1(); c2(); c3(); c4(); c5(); c6(); c7(); c8(); c9(); };
  }, []);

  // Refresh dashboard when tab regains focus (catches missed socket events)
  useEffect(() => {
    let lastFetch = Date.now();
    const onFocus = () => {
      // Only refetch if at least 30s since last fetch (avoid rapid-fire on tab switching)
      if (Date.now() - lastFetch > 30000) {
        lastFetch = Date.now();
        fetchDashboard();
      }
    };
    // v1.106.6 — this visibilitychange listener was added with an inline arrow and never
    // removed, so every mount of Dashboard left one behind. Navigate to Messages and back ten
    // times and ten stale listeners each fire a dashboard refetch on the next tab focus. Name
    // the handler so the cleanup can actually remove it.
    const onVisible = () => { if (document.visibilityState === 'visible') onFocus(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  // Tick every 30s so in-progress countdowns stay live
  useEffect(() => {
    const hasActive = data?.upcomingSessions?.some(s => s.status === 'in_progress');
    // Also tick for imminent sessions (within 24h) so countdown updates
    const hasImminent = !!imminentId;
    if (!hasActive && !hasImminent) return;
    const interval = hasActive ? 30000 : 60000; // 30s for active, 60s for countdown
    const iv = setInterval(() => setTick(t => t + 1), interval);
    return () => clearInterval(iv);
  }, [data?.upcomingSessions, imminentId]);

  // ─── Resume in-progress wizard or send new users into wizard ───
  // Must be before early returns to avoid breaking Rules of Hooks
  // Wait for invites check before redirecting — user with pending invites should NOT be sent to wizard
  useEffect(() => {
    if (loading || !data || !invitesChecked) return;
    // Skip wizard redirect while an invite is being accepted
    if (acceptingInvite) return;
    // If user has pending care team invites, DON'T redirect to wizard — show invites instead
    if (pendingInvites.length > 0) return;
    // Check if there's a wizard in progress (saved in sessionStorage)
    try {
      const saved = sessionStorage.getItem('inplace_wizard');
      if (saved && onNavigate) {
        onNavigate('recipients');
        return;
      }
    } catch {}
    // New user with no care recipient → start wizard
    const isNew = data?.isNewUser && !(user?.is_demo || user?.isDemo);
    const hasRec = !!(data?.parent || (data?.stats?.assignedCaregivers > 0));
    if (isNew && !hasRec && onNavigate) {
      onNavigate('recipients');
    }
  }, [loading, data, user, acceptingInvite, invitesChecked, pendingInvites]);

  if (loading) return <LoadingSpinner text="Loading dashboard..." />;

  // Error state — API actually failed
  if (error && !data) return (
    <div style={{ padding: '40px 20px', textAlign: 'center' }}>
      <div style={{ fontSize: 48, marginBottom: 16 }}>😟</div>
      <h2 style={{ margin: '0 0 8px', color: 'var(--text-primary)' }}>Something went wrong</h2>
      <p style={{ color: 'var(--text-secondary)', fontSize: 14, marginBottom: 20 }}>We couldn't load your dashboard. This might be a temporary issue.</p>
      <button onClick={() => { setError(false); setLoading(true); fetchDashboard(); }}
        style={{ padding: '10px 24px', background: 'var(--role-color)', color: 'var(--text-on-primary)', border: 'none', borderRadius: 8, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}>
        Try Again
      </button>
    </div>
  );

  const stats = data?.stats || {};
  const parent = data?.parent;
  const upcoming = data?.upcomingSessions || [];
  const activity = data?.recentActivity || [];
  const isDemo = user?.is_demo || user?.isDemo;
  const firstName = user?.first_name || user?.firstName || 'there';
  const isNewUser = data?.isNewUser && !isDemo;

  // Core status checks for new user flow
  const hasProfile = !!(user?.first_name || user?.firstName) && !!(user?.phone) && !!(user?.city || user?.zip);
  const hasRecipient = (data?.parent || stats.assignedCaregivers > 0);

  // ─── PWA Install Guide Modal ───
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
  const isAndroid = /Android/.test(navigator.userAgent);
  const pwaGuide = showPwaGuide && (
    <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.5)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
      onClick={() => setShowPwaGuide(false)}>
      <div style={{ background: 'var(--bg-surface)', borderRadius: 16, maxWidth: 420, width: '100%', padding: '28px 24px', maxHeight: '90vh', overflow: 'auto' }}
        onClick={e => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700 }}>Install InPlace</h2>
          <button onClick={() => setShowPwaGuide(false)} style={{ background: 'none', border: 'none', fontSize: 22, cursor: 'pointer', color: 'var(--text-muted)' }}>&times;</button>
        </div>
        <p style={{ fontSize: 14, color: 'var(--text-secondary)', lineHeight: 1.6, margin: '0 0 20px' }}>
          Adding InPlace to your home screen gives you push notifications, faster loading, and a full-screen app experience.
        </p>

        {isIOS ? (
          <div>
            <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--role-color)', marginBottom: 12 }}>On iPhone / iPad (Safari)</div>
            {[
              { num: '1', text: 'Tap the Share button at the bottom of Safari (the square with an arrow pointing up)' },
              { num: '2', text: 'Scroll down and tap "Add to Home Screen"' },
              { num: '3', text: 'Tap "Add" in the top right' },
              { num: '4', text: 'Open InPlace from your home screen — you\'ll get push notifications and a full-screen experience!' },
            ].map(s => (
              <div key={s.num} style={{ display: 'flex', gap: 12, marginBottom: 12, alignItems: 'flex-start' }}>
                <div style={{ width: 28, height: 28, borderRadius: '50%', background: 'var(--role-color)', color: 'var(--text-on-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 700, flexShrink: 0 }}>{s.num}</div>
                <div style={{ fontSize: 14, color: 'var(--text-primary)', lineHeight: 1.5, paddingTop: 3 }}>{s.text}</div>
              </div>
            ))}
            <div style={{ background: 'var(--color-warning-bg)', borderRadius: 8, padding: '10px 14px', fontSize: 13, color: 'var(--text-brown)', marginTop: 8 }}>
              <strong>Important:</strong> You must use Safari for this to work. Chrome on iPhone does not support home screen apps.
            </div>
          </div>
        ) : isAndroid ? (
          <div>
            <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--role-color)', marginBottom: 12 }}>On Android (Chrome)</div>
            {[
              { num: '1', text: 'Tap the three-dot menu in the top right of Chrome' },
              { num: '2', text: 'Tap "Add to Home screen" or "Install app"' },
              { num: '3', text: 'Tap "Install" to confirm' },
              { num: '4', text: 'Open InPlace from your home screen — push notifications will work automatically!' },
            ].map(s => (
              <div key={s.num} style={{ display: 'flex', gap: 12, marginBottom: 12, alignItems: 'flex-start' }}>
                <div style={{ width: 28, height: 28, borderRadius: '50%', background: 'var(--role-color)', color: 'var(--text-on-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 700, flexShrink: 0 }}>{s.num}</div>
                <div style={{ fontSize: 14, color: 'var(--text-primary)', lineHeight: 1.5, paddingTop: 3 }}>{s.text}</div>
              </div>
            ))}
          </div>
        ) : (
          <div>
            <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--role-color)', marginBottom: 12 }}>On your phone's browser</div>
            <p style={{ fontSize: 14, color: 'var(--text-primary)', lineHeight: 1.6 }}>
              Open <strong>yourinplace.com</strong> in your phone's browser, then use the browser menu to "Add to Home Screen" or "Install App". This gives you push notifications and a full-screen experience.
            </p>
          </div>
        )}

        <div style={{ display: 'flex', gap: 8, marginTop: 20 }}>
          <button onClick={() => { localStorage.setItem('pwa_setup_done', '1'); setShowPwaGuide(false); }}
            style={{ flex: 1, padding: '12px 16px', background: 'var(--role-color)', color: 'var(--text-on-primary)', border: 'none', borderRadius: 10, fontWeight: 700, fontSize: 14, cursor: 'pointer' }}>
            Done — I've installed it!
          </button>
          <button onClick={() => setShowPwaGuide(false)}
            style={{ padding: '12px 16px', background: 'var(--bg-primary)', color: 'var(--text-secondary)', border: 'none', borderRadius: 10, fontWeight: 600, fontSize: 14, cursor: 'pointer' }}>
            Later
          </button>
        </div>
      </div>
    </div>
  );

  // ─── Welcome screen for new users who haven't added a loved one yet ───
  // Once a care recipient exists, show the main dashboard with Get Started tiles instead
  if (isNewUser && !hasRecipient) {
    const hasPendingInvites = pendingInvites.length > 0;
    const exploreIdeas = [
      { icon: '👥', label: 'Invite family to help coordinate care', action: () => onNavigate && onNavigate('care-team'), actionText: 'Care Team' },
      { icon: '🔍', label: 'Browse caregivers in your area', action: () => onNavigate && onNavigate('caregivers'), actionText: 'Find Caregivers' },
      { icon: '👤', label: 'Complete your profile with phone and address', action: () => onNavigate && onNavigate('account'), actionText: 'My Profile', done: hasProfile },
      { icon: '📱', label: 'Install InPlace on your phone for notifications', action: () => setShowPwaGuide(true), actionText: 'Set Up', done: !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || !!window.Capacitor?.isNativePlatform?.() || !!localStorage.getItem('pwa_setup_done') },
      // ^ v1.105.49 — WKWebView reports display-mode: browser and exposes no
      //   navigator.standalone, so someone who installed InPlace from the App Store had
      //   "Install InPlace on your phone" pinned in First Steps forever, and tapping it
      //   showed Safari Add-to-Home-Screen instructions for an app they already had.
      //   NotificationPrompt and app.js already append the Capacitor check; this was missed.
    ].filter(s => !s.done);

    return (
      <>
        {pwaGuide}
        {/* Welcome Hero */}
        <div style={{ background: 'linear-gradient(135deg, #1b6b5a 0%, #2a9d8f 100%)', borderRadius: 16, padding: '40px 32px', color: 'var(--text-on-primary)', marginBottom: 24, textAlign: 'center' }}>
          <div style={{ fontSize: 48, marginBottom: 12 }}>{hasPendingInvites ? '\uD83E\uDD1D' : '\uD83C\uDF89'}</div>
          <h1 style={{ margin: '0 0 8px', fontSize: 28, fontWeight: 700 }}>
            {hasPendingInvites ? `Welcome, ${firstName}!` : `You're off to a great start, ${firstName}!`}
          </h1>
          <p style={{ margin: 0, fontSize: 16, opacity: 0.9, maxWidth: 480, marginLeft: 'auto', marginRight: 'auto', lineHeight: 1.5 }}>
            {hasPendingInvites
              ? `You have ${pendingInvites.length === 1 ? 'a care team invite' : pendingInvites.length + ' care team invites'} waiting for you!`
              : hasRecipient
                ? 'Your loved one has been added and we\'re verifying everything. Here are some things you can explore while you wait.'
                : 'Welcome to InPlace! Get started by adding your loved one or accepting a care team invite.'}
          </p>
        </div>

        {/* Pending care team invites — shown prominently for invited users */}
        {hasPendingInvites && pendingInvites.map(invite => (
          <div key={invite.id} style={{ background: 'var(--color-success-bg)', border: '2px solid var(--color-success)', borderRadius: 14, padding: '20px 24px', marginBottom: 16, display: 'flex', alignItems: 'center', gap: 16, boxShadow: '0 3px 12px rgba(27,107,90,0.18)' }}>
            <span style={{ fontSize: 36 }}>{'\uD83D\uDC6A'}</span>
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 700, fontSize: 16, color: 'var(--role-color)' }}>
                Join {invite.recipient_first_name} {invite.recipient_last_name}'s Care Team
              </div>
              <div style={{ fontSize: 14, color: 'var(--text-secondary)', marginTop: 4 }}>
                {invite.inviter_first_name} {invite.inviter_last_name} invited you to help coordinate care.
              </div>
            </div>
            <button onClick={() => handleAcceptInvite(invite)}
              disabled={acceptingInviteId === invite.id}
              style={{ padding: '12px 28px', background: acceptingInviteId === invite.id ? 'var(--text-muted)' : 'var(--role-color)', color: 'var(--text-on-primary)', border: 'none', borderRadius: 10, fontSize: 15, fontWeight: 700, cursor: acceptingInviteId === invite.id ? 'wait' : 'pointer', whiteSpace: 'nowrap', boxShadow: '0 3px 8px rgba(0,0,0,0.18)' }}>
              {acceptingInviteId === invite.id ? 'Joining...' : 'Accept Invite'}
            </button>
          </div>
        ))}

        {/* Hint for users expecting an invite but not seeing one */}
        {!hasPendingInvites && !hasRecipient && (
          <div style={{ background: 'var(--color-warning-bg)', border: '1px solid #FFE082', borderRadius: 12, padding: '14px 18px', marginBottom: 16, display: 'flex', alignItems: 'flex-start', gap: 12 }}>
            <span style={{ fontSize: 20, flexShrink: 0 }}>{'\uD83D\uDCE8'}</span>
            <div style={{ fontSize: 13, color: 'var(--text-brown)', lineHeight: 1.6 }}>
              <strong>Expecting an invite?</strong> If someone invited you to join a care team, your invite will appear here.
              If you don't see it, contact the person who invited you and ask them to resend the invite from their Care Team page.
            </div>
          </div>
        )}

        {/* Explore ideas — casual, not a checklist */}
        {exploreIdeas.length > 0 && (
          <div className="card" style={{ marginBottom: 24 }}>
            <div className="card-header" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 20 }}>💡</span>
              <span style={{ fontWeight: 700, fontSize: 16 }}>Things to explore</span>
              <button onClick={(e) => { e.stopPropagation(); dismissTile('onboarding', 'v2'); }} title="Dismiss" style={{
                marginLeft: 'auto', background: 'var(--badge-muted-bg)', border: 'none', cursor: 'pointer', fontSize: 13,
                color: 'var(--text-muted)', padding: '2px 8px', borderRadius: 6, fontWeight: 600,
              }}>✕</button>
            </div>
            <div style={{ marginTop: 8 }}>
              {exploreIdeas.map((idea, idx) => (
                <div key={idx} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 0',
                  borderBottom: idx < exploreIdeas.length - 1 ? '1px solid var(--border-light)' : 'none' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 14, flex: 1 }}>
                    <span style={{ fontSize: 22 }}>{idea.icon}</span>
                    <span style={{ fontSize: 14, color: 'var(--text-primary)' }}>{idea.label}</span>
                  </div>
                  <button onClick={idea.action}
                    style={{ padding: '8px 18px', background: 'var(--bg-primary)', color: 'var(--role-color)', border: '1px solid var(--border-color)', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0, marginLeft: 12 }}>
                    {idea.actionText}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </>
    );
  }

  // ─── Overdue session detection (15+ min past expected end) ───
  // (plain computation — re-runs on every render, which is fine since tick triggers re-renders every 30s)
  let overdueSession = null;
  if (data?.upcomingSessions) {
    const tz0 = data.upcomingSessions[0]?.timezone || TimezoneHelper.DEFAULT_TZ;
    for (const s of data.upcomingSessions) {
      if (s.status !== 'in_progress' || !s.durationHours) continue;
      // v1.105.33 — this one KEEPS the check-in anchor, deliberately, and it is the only
      // place that still does. The countdown labels answer "when was this meant to end"
      // (see below), but this is an alarm: it decides whether to tell a family their
      // caregiver is overdue. A caregiver who arrived 45 minutes late and is still working
      // their booked hours is not overdue, and raising the alarm on them would be a false
      // one — about the worst kind of notification this app can send. Different questions,
      // so different anchors on purpose. Do not "fix" the inconsistency without asking Pete.
      let startMs;
      if (s.checkInTime) {
        startMs = new Date(s.checkInTime).getTime();
      } else {
        const sDate = (s.date || '').split('T')[0];
        startMs = TimezoneHelper.buildDateTime(sDate, s.time || '00:00', s.timezone || tz0).getTime();
      }
      const endMs = startMs + (s.durationHours * 3600000);
      const overdueMs = Date.now() - endMs;
      if (overdueMs >= 15 * 60000) {
        overdueSession = { ...s, overdueMinutes: Math.floor(overdueMs / 60000) };
        break;
      }
    }
  }

  const showOverduePopup = overdueSession && !overduePopupDismissedIds[overdueSession.id];

  // ─── Regular dashboard for users with data ───
  return (
    <>
      {pwaGuide}
      {/* Push notification prompt — shows if not yet enabled */}
      {typeof NotificationPrompt !== 'undefined' && React.createElement(NotificationPrompt, null)}

      {/* ─── Overdue session popup — call caregiver ─── */}
      {showOverduePopup && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(0,0,0,0.5)', zIndex: 9999,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          padding: 20,
        }}>
          <div style={{
            background: 'var(--bg-surface)', borderRadius: 16, maxWidth: 380, width: '100%',
            padding: '28px 24px', boxShadow: '0 8px 32px rgba(0,0,0,0.2)',
            textAlign: 'center',
          }}>
            <div style={{ fontSize: 40, marginBottom: 12 }}>{'\u23F0'}</div>
            <h3 style={{ margin: '0 0 8px', fontSize: 18, color: 'var(--color-error)' }}>Session Running Late</h3>
            <p style={{ margin: '0 0 16px', fontSize: 14, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              {overdueSession.caregiverName
                ? `${overdueSession.caregiverName}'s session with ${overdueSession.recipientName || 'your loved one'} is ${overdueSession.overdueMinutes} min past the expected end time.`
                : `The care session is ${overdueSession.overdueMinutes} min past the expected end time.`
              }
            </p>
            {overdueSession.caregiverPhone ? (
              <a href={`tel:${overdueSession.caregiverPhone}`} style={{
                display: 'block', padding: '14px 20px', background: 'var(--role-color)', color: 'var(--text-on-primary)',
                borderRadius: 12, fontSize: 16, fontWeight: 700, textDecoration: 'none',
                marginBottom: 10,
              }}>
                {'\uD83D\uDCDE'} Call {overdueSession.caregiverName || 'Caregiver'}
              </a>
            ) : (
              <div style={{
                padding: '12px 16px', background: 'var(--bg-primary)', borderRadius: 10,
                fontSize: 13, color: 'var(--text-secondary)', marginBottom: 10,
              }}>
                No phone number on file for this caregiver
              </div>
            )}
            <button onClick={() => {
              setOverduePopupDismissedIds(prev => ({ ...prev, [overdueSession.id]: true }));
            }} style={{
              width: '100%', padding: '12px 20px', background: 'transparent',
              border: '2px solid var(--border-color)', borderRadius: 12, fontSize: 14,
              color: 'var(--text-secondary)', cursor: 'pointer', fontWeight: 600,
            }}>
              Dismiss
            </button>
          </div>
        </div>
      )}
      <div className="page-header">
        <h1 className="greeting">{isNewUser ? `Welcome, ${firstName}!` : `Welcome back, ${firstName}!`}</h1>
      </div>

      {/* v1.105.38 — the nudge, when you're already at the house. Pete: "we're nudging
          here, not nagging" — so it's a dismissible card, never a modal, and it never asks
          the OS for location. If permission isn't already granted it stays silent forever.
          Everything about it degrades to nothing; the "+ Log Visit" pill is unaffected. */}
      {typeof VisitNudgeCard !== 'undefined' && (
        <VisitNudgeCard recipients={data?.careRecipients || []}
          loggedTodayIds={[...new Set([...(data?.visitLoggedToday || []), ...visitsToday])]}
          onLog={(recipientId, position) => setShowLogVisit({ recipientId, position })} />
      )}

      {/* v1.105.42 — the app-icon badge, itemised. Pete saw 78: "I don't know how to clear
          any of them and I don't know what they are." The second half of that survives
          fixing the count — a badge with no list behind it is a number you can only
          ignore. Reads the same endpoint the icon does, so the two cannot disagree, and
          each row goes where you clear it. Renders nothing when nothing is waiting. */}
      {typeof AttentionCard !== 'undefined' && <AttentionCard onNavigate={onNavigate} />}

      {/* Payment lockout banner — only show for FAILED payments, not pending/processing */}
      {(() => {
        const overdue = pendingReviews.filter(pr => {
          // Only hold for explicitly failed payments — not NULL (awaiting auto-pay) or processing
          if (pr.payment_status !== 'failed') return false;
          if (pr.caregiver_no_show) return false;
          const cost = parseFloat(pr.estimated_cost || 0);
          if (cost <= 0) return false;
          return true;
        });
        if (overdue.length === 0) return null;
        // estimated_cost is caregiver pay; family also pays the 20% platform fee
        const totalOwed = overdue.reduce((sum, pr) => {
          const base = parseFloat(pr.estimated_cost || 0);
          return sum + base + Math.round(base * 0.20 * 100) / 100;
        }, 0);
        return (
          <div style={{ background: '#FDE8E8', border: '2px solid #ef5350', borderRadius: 12, padding: '16px 20px', marginBottom: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
              <span style={{ fontSize: 22 }}>{'\u{1F6D1}'}</span>
              <div>
                <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--color-error)' }}>Account on hold — payment overdue</div>
                <div style={{ fontSize: 13, color: 'var(--color-error)', marginTop: 2 }}>
                  You have {overdue.length} unpaid session{overdue.length > 1 ? 's' : ''} totaling ${totalOwed.toFixed(2)}.
                  New bookings and upcoming sessions are paused until payment is complete.
                </div>
              </div>
            </div>
            {overdue.map(pr => (
              <div key={pr.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', marginBottom: 4, background: 'rgba(255,255,255,0.6)', borderRadius: 8 }}>
                <span style={{ fontSize: 13, color: 'var(--color-error)' }}>{pr.caregiver_name} · {pr.scheduled_date}</span>
                <button onClick={async () => {
                  try {
                    const r = await apiFetch('/api/payments/checkout', { method: 'POST', body: JSON.stringify({ sessionId: pr.id, tipCents: parseInt(pr.pending_tip_cents) || 0 }) });
                    if (r?.ok) { const d = await r.json(); window.location.href = d.checkoutUrl; }
                    else { const e = await r?.json().catch(() => ({})); showToast(e?.error || 'Payment failed', 'error'); }
                  } catch { showToast('Payment failed', 'error'); }
                }} style={{ padding: '6px 14px', background: '#ef5350', color: 'white', border: 'none', borderRadius: 6, fontWeight: 600, fontSize: 12, cursor: 'pointer' }}>
                  Pay ${(parseFloat(pr.estimated_cost) * 1.20).toFixed(2)}
                </button>
              </div>
            ))}
          </div>
        );
      })()}

      {/* Care team invite banners — show pending invites the user can accept */}
      {pendingInvites.length > 0 && pendingInvites.map(invite => (
        <div key={invite.id} style={{ background: 'var(--color-success-bg)', border: '2px solid var(--color-success)', borderRadius: 12, padding: '16px 20px', marginBottom: 16, display: 'flex', alignItems: 'center', gap: 14, boxShadow: '0 2px 8px rgba(27,107,90,0.15)' }}>
          <span style={{ fontSize: 32 }}>{'\uD83E\uDD1D'}</span>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--role-color)' }}>
              You're invited to {invite.recipient_first_name}'s Care Team!
            </div>
            <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 3 }}>
              {invite.inviter_first_name} {invite.inviter_last_name} invited you to help coordinate care for {invite.recipient_first_name} {invite.recipient_last_name}.
            </div>
          </div>
          <button onClick={() => handleAcceptInvite(invite)}
            disabled={acceptingInviteId === invite.id}
            style={{ padding: '10px 24px', background: acceptingInviteId === invite.id ? 'var(--text-muted)' : 'var(--role-color)', color: 'var(--text-on-primary)', border: 'none', borderRadius: 8, fontSize: 14, fontWeight: 700, cursor: acceptingInviteId === invite.id ? 'wait' : 'pointer', whiteSpace: 'nowrap', boxShadow: '0 2px 6px rgba(0,0,0,0.15)' }}>
            {acceptingInviteId === invite.id ? 'Joining...' : 'Accept'}
          </button>
        </div>
      ))}

      {/* Consent warning banner — show if any care recipients have pending/rejected consent */}
      {data?.careRecipients && data.careRecipients.some(cr => cr.consent_status && cr.consent_status !== 'verified') && (
        <div style={{ background: 'var(--color-warning-bg)', border: '1px solid var(--border-color)', borderRadius: '10px', padding: '14px 18px', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '12px' }}>
          <span style={{ fontSize: '24px' }}>{'\u26A0\uFE0F'}</span>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 600, fontSize: '14px', color: 'var(--color-warning)' }}>
              {data.careRecipients.some(cr => cr.consent_status === 'attested') ? 'Verification in progress' : 'Authorization pending'}
            </div>
            <div style={{ fontSize: '13px', color: 'var(--text-brown)', marginTop: '2px' }}>
              {data.careRecipients.filter(cr => cr.consent_status && cr.consent_status !== 'verified').map(cr => {
                const name = ((cr.first_name || cr.firstName || '') + ' ' + (cr.last_name || cr.lastName || '')).trim() || 'Your loved one';
                const firstName = cr.first_name || cr.firstName || name;
                return cr.consent_status === 'attested' ? name + ' \u2014 awaiting response from ' + firstName : name + ' \u2014 complete verification to book care';
              }).join('. ')}.
            </div>
          </div>
          <button onClick={() => { if (onNavigate) { window.__accountTab = 'documents'; window.__documentsTab = 'consent'; onNavigate('account'); } }} style={{ padding: '8px 16px', background: 'var(--accent-color)', color: 'var(--text-on-primary)', border: 'none', borderRadius: '6px', fontSize: '12px', fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap' }}>View Status</button>
        </div>
      )}

      {/* Latest Status — v1.103.0 consolidation (Pete: "one place to
          acknowledge, not five"): this tile no longer counts sessions or
          notifications — Next Up owns the future, the Activity card owns the
          past. It survives only as the new-user "Get started" nudge. */}
      {!isNewUser && (() => {
        if (!(stats.assignedCaregivers === 0 && !parent)) return null;
        const statusIcon = '🔍';
        const statusText = 'Get started by adding a loved one and finding caregivers in your area.';
        const borderColor = 'var(--accent-color)';

        const latestFingerprint = `getstarted-${stats.assignedCaregivers}`;
        if (isTileDismissed('latest', latestFingerprint)) return null;

        const latestClickTarget = 'recipients';
        return (
          <div className="card" style={{ marginBottom: 16, borderLeft: `4px solid ${borderColor}`, display: 'flex', alignItems: 'center', gap: 12, position: 'relative', cursor: 'pointer' }}
            onClick={() => onNavigate && onNavigate(latestClickTarget)}>
            <span style={{ fontSize: 24 }}>{statusIcon}</span>
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--text-primary)' }}>Latest</div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>{statusText}</div>
            </div>
            <button onClick={(e) => { e.stopPropagation(); dismissTile('latest', latestFingerprint); }} title="Hide until there's something new" style={{
              background: 'var(--badge-muted-bg)', border: 'none', cursor: 'pointer', fontSize: 13,
              color: 'var(--text-muted)', padding: '4px 10px', borderRadius: 6, fontWeight: 600,
            }}>✕</button>
          </div>
        );
      })()}

      {/* Email domain verification — removed, setup is complete */}

      {/* Quick-access explore ideas for users who haven't filled out profile yet */}
      {!isDemo && user && !hasProfile && !isTileDismissed('onboarding', 'v2') && (
        <div className="card" style={{ borderLeft: '4px solid #e8724a', marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ fontSize: 18 }}>👤</span>
              <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>Complete your profile with phone and address</span>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <button onClick={() => onNavigate && onNavigate('account')}
                style={{ padding: '6px 14px', background: 'var(--role-color)', color: 'var(--text-on-primary)', border: 'none', borderRadius: 6, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                My Profile
              </button>
              <button onClick={() => dismissTile('onboarding', 'v2')} title="Dismiss" style={{
                background: 'var(--badge-muted-bg)', border: 'none', cursor: 'pointer', fontSize: 13,
                color: 'var(--text-muted)', padding: '2px 8px', borderRadius: 6, fontWeight: 600,
              }}>✕</button>
            </div>
          </div>
        </div>
      )}

      {/* Prominent "Add a Loved One" CTA for users without care recipients */}
      {!isDemo && !parent && (
        <div onClick={() => onNavigate && onNavigate('recipients')}
          style={{ background: 'linear-gradient(135deg, #1b6b5a 0%, #2a9d8f 100%)', borderRadius: 14, padding: '24px 20px', marginBottom: 20, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 16, boxShadow: '0 4px 16px rgba(27,107,90,0.2)' }}>
          <span style={{ fontSize: 36 }}>{'\uD83C\uDF37'}</span>
          <div style={{ flex: 1 }}>
            <div style={{ color: 'var(--text-on-primary)', fontWeight: 700, fontSize: 17 }}>Add your loved one</div>
            <div style={{ color: 'var(--text-on-primary)', opacity: 0.85, fontSize: 13, marginTop: 4, lineHeight: 1.4 }}>
              Set up a care profile so you can find caregivers and coordinate care.
            </div>
          </div>
          <div style={{ color: 'var(--text-on-primary)', fontSize: 24, fontWeight: 300 }}>{'\u203A'}</div>
        </div>
      )}

      {/* Guided discovery tiles — only for new users still setting up (skip if profile + recipient exist) */}
      {!isDemo && parent && !(hasProfile && hasRecipient) && (() => {
        const discoverItems = [
          { id: 'discover-preferences', icon: '⚙️', label: 'Review care preferences', desc: 'Adjust schedules, medications, and daily routines', target: 'recipients' },
          { id: 'discover-family', icon: '👨‍👩‍👧', label: 'Invite family to the care team', desc: 'Add siblings, relatives, or trusted friends', target: 'care-team' },
          { id: 'discover-caregivers', icon: '🔍', label: 'Browse caregivers in your area', desc: 'See who\'s available nearby', target: 'caregivers' },
          // The one item here whose completion we can actually see. The other three are
          // suggestions, not tasks — there is no state that says "you have browsed enough
          // caregivers" — so they stay until the whole block goes, which it does the moment
          // profile and recipient both exist (the condition above).
          { id: 'discover-profile', icon: '👤', label: 'Complete your profile', desc: 'Add your phone number and address', target: 'account', done: hasProfile },
        ];
        // ─── v1.105.123: tapping a thing is not doing it ───
        //
        // These tiles used to be removed permanently by the TAP that opened them, recorded in
        // localStorage. Open "Complete your profile", look at it, change your mind, and the only
        // thing on the dashboard that would have reminded you is gone for good — while the
        // profile is still incomplete. It is the same family as the identity step that read
        // "not done" while it was still loading (v1.105.112): a state we had not established
        // being rendered as one we had.
        //
        // "Dismiss all" already exists and is the honest way to say "stop showing me these", so
        // nothing is lost by letting a tap be a tap. It gets its own key; the old per-item one
        // is deliberately not read, which means a tile someone opened and abandoned comes back.
        const dismissed = (() => { try { return localStorage.getItem('inplace_discover_dismissed') === '1'; } catch { return false; } })();
        if (dismissed) return null;
        const remaining = discoverItems.filter(d => !d.done);
        if (remaining.length === 0) return null;

        const openItem = (item) => { onNavigate && onNavigate(item.target); };

        return (
          <div style={{ marginBottom: 20 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Get Started</div>
              <button onClick={() => {
                try { localStorage.setItem('inplace_discover_dismissed', '1'); } catch {}
                setDismissedTiles(prev => ({ ...prev, _discoverForceHide: Date.now() }));
              }} style={{ background: 'none', border: 'none', fontSize: 12, color: 'var(--text-muted)', cursor: 'pointer', padding: '2px 6px' }}>Dismiss all</button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 10 }}>
              {remaining.map(item => (
                <div key={item.id}
                  onClick={() => openItem(item)}
                  style={{
                    background: 'var(--bg-surface)', border: '1px solid var(--border-light)', borderRadius: 12,
                    padding: '16px 14px', cursor: 'pointer', transition: 'box-shadow 0.15s, border-color 0.15s',
                  }}
                  onMouseEnter={e => { e.currentTarget.style.borderColor = 'var(--role-color)'; e.currentTarget.style.boxShadow = '0 2px 8px rgba(27,107,90,0.1)'; }}
                  onMouseLeave={e => { e.currentTarget.style.borderColor = 'var(--border-light)'; e.currentTarget.style.boxShadow = 'none'; }}
                >
                  <div style={{ fontSize: 22, marginBottom: 8 }}>{item.icon}</div>
                  <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', marginBottom: 4, lineHeight: 1.3 }}>{item.label}</div>
                  <div style={{ fontSize: 12, color: 'var(--text-tertiary)', lineHeight: 1.3 }}>{item.desc}</div>
                </div>
              ))}
            </div>
          </div>
        );
      })()}

      {/* Late Check-In Alert — family needs to choose extend or truncate */}
      {lateCheckInAlert && (
        <div style={{ marginBottom: 16, padding: 16, background: 'var(--color-warning-bg)', border: '2px solid #ff9800', borderRadius: 12 }}>
          <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--color-warning)', marginBottom: 8 }}>
            {'\u26A0\uFE0F'} Late Check-In
          </div>
          <p style={{ fontSize: 14, color: 'var(--text-primary)', margin: '0 0 12px', lineHeight: 1.5 }}>
            {lateCheckInAlert.message}
          </p>
          <div style={{ display: 'flex', gap: 10 }}>
            <button onClick={async () => {
              try {
                await apiFetch(`/api/accountability/late-resolution/${lateCheckInAlert.sessionId}`, {
                  method: 'POST', body: JSON.stringify({ resolution: 'extend' })
                });
                setLateCheckInAlert(null);
              } catch {}
            }} style={{ flex: 1, padding: '10px 16px', background: 'var(--color-success)', color: 'var(--text-on-primary)', border: 'none', borderRadius: 8, fontWeight: 600, cursor: 'pointer' }}>
              Extend Session
            </button>
            <button onClick={async () => {
              try {
                await apiFetch(`/api/accountability/late-resolution/${lateCheckInAlert.sessionId}`, {
                  method: 'POST', body: JSON.stringify({ resolution: 'truncate' })
                });
                setLateCheckInAlert(null);
              } catch {}
            }} style={{ flex: 1, padding: '10px 16px', background: 'var(--bg-primary)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', borderRadius: 8, fontWeight: 600, cursor: 'pointer' }}>
              Keep Original End Time
            </button>
          </div>
        </div>
      )}

      {/* Session Complete — Auto-pay with optional tip & review */}
      {pendingReviews.filter(pr => !paidSessionIds.includes(pr.id)).length > 0 && (
        <div style={{ marginBottom: 16 }}>
          {pendingReviews.filter(pr => !paidSessionIds.includes(pr.id)).map(pr => {
            const isNoShow = !!pr.caregiver_no_show;
            const isPaid = pr.payment_status === 'paid';
            const cost = parseFloat(pr.estimated_cost || 0);
            const hasCost = cost > 0 && !isNoShow;
            const alreadyReviewed = !!pr.review_completed;
            const firstName = pr.caregiver_name?.split(' ')[0] || 'Caregiver';

            const dueAt = pr.payment_due_at ? new Date(pr.payment_due_at) : null;
            const nowMs = Date.now();
            const msLeft = dueAt ? dueAt.getTime() - nowMs : 0;
            const minsLeft = Math.max(0, Math.ceil(msLeft / 60000));
            const isOverdue = dueAt && msLeft <= 0;

            // Tip state for this session
            const tipState = pendingTips[pr.id] || {};
            const savedTipCents = parseInt(pr.pending_tip_cents) || 0;
            const activeTipCents = tipState.cents != null ? tipState.cents : savedTipCents;
            const costCents = Math.round(cost * 100);

            // Tip presets based on session cost
            const tipPresets = costCents > 0 ? [
              { label: '15%', cents: Math.round(costCents * 0.15) },
              { label: '20%', cents: Math.round(costCents * 0.20) },
              { label: '25%', cents: Math.round(costCents * 0.25) },
            ] : [];

            const saveTip = async (cents, reason) => {
              setPendingTips(prev => ({ ...prev, [pr.id]: { ...prev[pr.id], cents, reason, saving: true } }));
              try {
                await apiFetch(`/api/sessions/${pr.id}/pending-tip`, {
                  method: 'POST',
                  body: JSON.stringify({ tipCents: cents, tipReason: reason || null }),
                });
                setPendingTips(prev => ({ ...prev, [pr.id]: { cents, reason, saving: false, saved: true } }));
                showToast(cents > 0 ? `$${(cents/100).toFixed(2)} tip set for ${firstName}` : 'Tip removed', cents > 0 ? 'success' : 'info');
                // Clear "saved" indicator after 3s
                setTimeout(() => setPendingTips(prev => ({ ...prev, [pr.id]: { ...prev[pr.id], saved: false } })), 3000);
              } catch {
                setPendingTips(prev => ({ ...prev, [pr.id]: { ...prev[pr.id], saving: false } }));
                showToast('Failed to save tip', 'error');
              }
            };

            // No-show tile (unchanged behavior)
            if (isNoShow) {
              return (
                <div key={pr.id} style={{ padding: 14, marginBottom: 8, background: 'var(--bg-error-light)', border: '2px solid #ef5350', borderRadius: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                    <span style={{ fontSize: 16 }}>{'\u{1F6A8}'}</span>
                    <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--color-error)' }}>
                      No-Show — {firstName} did not check in
                    </span>
                  </div>
                  <p style={{ fontSize: 13, color: 'var(--text-secondary)', margin: '0 0 10px' }}>
                    {pr.service_type || 'Session'} with {pr.recipient_first_name} on {pr.scheduled_date}. No payment was charged.
                  </p>
                  <button onClick={() => { setReviewSession(pr); setReviewRating(0); setReviewComment(''); }} style={{ padding: '8px 20px', background: '#ef5350', color: 'white', border: 'none', borderRadius: 8, fontWeight: 600, cursor: 'pointer' }}>
                    Leave Review
                  </button>
                </div>
              );
            }

            return (
              <div key={pr.id} style={{ padding: 14, marginBottom: 8, background: isPaid ? 'rgba(76,175,80,0.06)' : 'var(--bg-card)', border: `2px solid ${isPaid ? 'var(--color-success)' : 'var(--role-color)'}`, borderRadius: 12 }}>
                {/* Header: caregiver name + cost */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>
                    {isPaid ? '\u2705 ' : '\u{1F4B3} '}{firstName} · {pr.recipient_first_name}
                  </span>
                  {hasCost && (
                    <span style={{ fontSize: 15, fontWeight: 800, color: 'var(--text-primary)' }}>
                      ${cost.toFixed(2)}
                    </span>
                  )}
                </div>

                <p style={{ fontSize: 13, color: 'var(--text-secondary)', margin: '0 0 8px' }}>
                  {pr.service_type || 'Session'} with {pr.recipient_first_name} on {pr.scheduled_date} ({pr.duration_hours || '?'}h).
                </p>

                {/* Auto-pay status */}
                {isPaid && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8, padding: '6px 10px', background: 'rgba(76,175,80,0.1)', borderRadius: 8 }}>
                    <span style={{ fontSize: 14 }}>{'\u2705'}</span>
                    <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-success)' }}>
                      Payment complete{savedTipCents > 0 ? ` — includes $${(savedTipCents/100).toFixed(2)} tip` : ''}
                    </span>
                  </div>
                )}

                {hasCost && !isPaid && dueAt && !isOverdue && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8, padding: '6px 10px', background: 'rgba(255,255,255,0.5)', borderRadius: 8 }}>
                    <span style={{ fontSize: 14 }}>{'\u23F0'}</span>
                    <span style={{ fontSize: 12, fontWeight: 600, color: minsLeft <= 15 ? '#ef5350' : 'var(--text-secondary)' }}>
                      Auto-pay {minsLeft >= 60 ? `in ${Math.floor(minsLeft / 60)}h ${minsLeft % 60}m` : `in ${minsLeft}m`}
                      {activeTipCents > 0 ? ` — $${(activeTipCents/100).toFixed(2)} tip included` : ' — add a tip?'}
                    </span>
                  </div>
                )}

                {hasCost && !isPaid && isOverdue && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8, padding: '6px 10px', background: 'rgba(255,152,0,0.1)', borderRadius: 8 }}>
                    <span style={{ fontSize: 14 }}>{'\u{1F4B3}'}</span>
                    <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-warning)' }}>
                      Processing payment...
                    </span>
                  </div>
                )}

                {/* Tip buttons — show when unpaid and not overdue */}
                {hasCost && !isPaid && !isOverdue && (
                  <div style={{ marginBottom: 10 }}>
                    <div style={{ display: 'flex', gap: 6, marginBottom: 6, flexWrap: 'wrap' }}>
                      {tipPresets.map(tp => (
                        <button key={tp.label} onClick={() => saveTip(activeTipCents === tp.cents ? 0 : tp.cents)}
                          disabled={tipState.saving}
                          style={{
                            padding: '6px 12px', borderRadius: 20, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                            border: activeTipCents === tp.cents ? '2px solid var(--role-color)' : '2px solid var(--border-color)',
                            background: activeTipCents === tp.cents ? 'var(--role-color-light)' : 'var(--bg-card)',
                            color: activeTipCents === tp.cents ? 'var(--role-color)' : 'var(--text-secondary)',
                            opacity: tipState.saving ? 0.6 : 1,
                          }}>
                          {tp.label} (${(tp.cents / 100).toFixed(2)})
                        </button>
                      ))}
                      <button onClick={() => {
                        const existing = customTipInput[pr.id];
                        if (existing != null) {
                          // Submit custom tip
                          const cents = Math.round(parseFloat(existing || '0') * 100);
                          if (cents > 0) saveTip(cents);
                          setCustomTipInput(prev => { const n = {...prev}; delete n[pr.id]; return n; });
                        } else {
                          setCustomTipInput(prev => ({ ...prev, [pr.id]: '' }));
                        }
                      }}
                        disabled={tipState.saving}
                        style={{
                          padding: '6px 12px', borderRadius: 20, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                          border: (activeTipCents > 0 && !tipPresets.some(tp => tp.cents === activeTipCents)) ? '2px solid var(--role-color)' : '2px solid var(--border-color)',
                          background: (activeTipCents > 0 && !tipPresets.some(tp => tp.cents === activeTipCents)) ? 'var(--role-color-light)' : 'var(--bg-card)',
                          color: 'var(--text-secondary)',
                        }}>
                        Custom
                      </button>
                      {activeTipCents > 0 && (
                        <button onClick={() => saveTip(0)} disabled={tipState.saving}
                          style={{ padding: '6px 10px', borderRadius: 20, fontSize: 11, fontWeight: 500, cursor: 'pointer', border: '1px solid var(--border-color)', background: 'transparent', color: 'var(--text-tertiary)' }}>
                          Remove tip
                        </button>
                      )}
                    </div>
                    {customTipInput[pr.id] != null && (
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <span style={{ fontSize: 14, color: 'var(--text-secondary)' }}>$</span>
                        <input type="number" min="1" max="500" step="0.01" placeholder="0.00"
                          value={customTipInput[pr.id]}
                          onChange={e => setCustomTipInput(prev => ({ ...prev, [pr.id]: e.target.value }))}
                          style={{ width: 80, padding: '6px 8px', borderRadius: 6, border: '1px solid var(--border-color)', fontSize: 14 }} />
                        <button onClick={() => {
                          const cents = Math.round(parseFloat(customTipInput[pr.id] || '0') * 100);
                          if (cents > 0) saveTip(cents);
                          setCustomTipInput(prev => { const n = {...prev}; delete n[pr.id]; return n; });
                        }}
                          style={{ padding: '6px 14px', borderRadius: 6, background: 'var(--role-color)', color: 'white', border: 'none', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                          Set Tip
                        </button>
                        <button onClick={() => setCustomTipInput(prev => { const n = {...prev}; delete n[pr.id]; return n; })}
                          style={{ padding: '6px 10px', borderRadius: 6, background: 'transparent', color: 'var(--text-tertiary)', border: '1px solid var(--border-color)', fontSize: 12, cursor: 'pointer' }}>
                          Cancel
                        </button>
                      </div>
                    )}
                    {tipState.saved && <span style={{ fontSize: 11, color: 'var(--color-success)', fontWeight: 600 }}>{'\u2713'} Tip saved</span>}
                  </div>
                )}

                {/* v1.108.1 — a tip after the visit is paid. Pete: offered until the review is
                    written; the caregiver gets all of it and the family also covers the card fee. */}
                {hasCost && isPaid && !alreadyReviewed && (() => {
                  const sent = tipState.sentCents || parseInt(pr.tip_sent_cents) || 0;
                  if (sent > 0) {
                    return (
                      <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-success)', marginBottom: 8 }}>
                        {'\u2713'} ${(sent / 100).toFixed(2)} tip sent to {firstName}
                      </div>
                    );
                  }
                  const draft = tipState.draftCents || 0;
                  const q = tipCardTotal(draft);
                  const pick = (c) => setPendingTips(prev => ({ ...prev, [pr.id]: { ...prev[pr.id], draftCents: prev[pr.id]?.draftCents === c ? 0 : c } }));
                  const send = async () => {
                    if (!draft || tipState.sending) return;
                    setPendingTips(prev => ({ ...prev, [pr.id]: { ...prev[pr.id], sending: true } }));
                    try {
                      const res = await apiFetch(`/api/sessions/${pr.id}/tip`, { method: 'POST', body: JSON.stringify({ amount_cents: draft }) });
                      const d = res ? await res.json().catch(() => ({})) : {};
                      if (res && res.ok) {
                        setPendingTips(prev => ({ ...prev, [pr.id]: { sentCents: draft } }));
                        showToast(`$${(draft / 100).toFixed(2)} tip sent to ${firstName}`, 'success');
                      } else {
                        setPendingTips(prev => ({ ...prev, [pr.id]: { ...prev[pr.id], sending: false } }));
                        showToast(d.error || 'The tip didn\u2019t go through', 'error');
                      }
                    } catch {
                      setPendingTips(prev => ({ ...prev, [pr.id]: { ...prev[pr.id], sending: false } }));
                      showToast('Couldn\u2019t reach InPlace', 'error');
                    }
                  };
                  return (
                    <div style={{ marginBottom: 10 }}>
                      <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>Add a tip for {firstName}?</div>
                      <div style={{ display: 'flex', gap: 6, marginBottom: 6, flexWrap: 'wrap' }}>
                        {tipPresets.map(tp => (
                          <button key={tp.label} onClick={() => pick(tp.cents)} disabled={tipState.sending} style={{
                            padding: '6px 12px', borderRadius: 20, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                            border: draft === tp.cents ? '2px solid var(--role-color)' : '2px solid var(--border-color)',
                            background: draft === tp.cents ? 'var(--role-color-light)' : 'var(--bg-card)',
                            color: draft === tp.cents ? 'var(--role-color)' : 'var(--text-secondary)',
                          }}>{tp.label} (${(tp.cents / 100).toFixed(2)})</button>
                        ))}
                        {customTipInput[pr.id] == null ? (
                          <button onClick={() => setCustomTipInput(prev => ({ ...prev, [pr.id]: '' }))} disabled={tipState.sending} style={{
                            padding: '6px 12px', borderRadius: 20, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                            border: '2px solid var(--border-color)', background: 'var(--bg-card)', color: 'var(--text-secondary)',
                          }}>Custom</button>
                        ) : (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <span style={{ fontSize: 14, color: 'var(--text-secondary)' }}>$</span>
                            <input type="number" min="1" max="500" step="0.01" placeholder="0.00" value={customTipInput[pr.id]}
                              onChange={e => {
                                const v = e.target.value;
                                setCustomTipInput(prev => ({ ...prev, [pr.id]: v }));
                                const c = Math.round(parseFloat(v || '0') * 100);
                                setPendingTips(prev => ({ ...prev, [pr.id]: { ...prev[pr.id], draftCents: c > 0 ? c : 0 } }));
                              }}
                              style={{ width: 80, padding: '6px 8px', borderRadius: 6, border: '1px solid var(--border-color)', fontSize: 14 }} />
                          </span>
                        )}
                      </div>
                      {draft > 0 && (
                        <button onClick={send} disabled={tipState.sending || draft < 100 || draft > 50000} style={{
                          width: '100%', padding: '10px 0', borderRadius: 10, border: 'none', cursor: 'pointer',
                          background: 'var(--role-color)', color: 'white', fontSize: 13, fontWeight: 700,
                          opacity: (tipState.sending || draft < 100 || draft > 50000) ? 0.6 : 1,
                        }}>
                          {tipState.sending ? 'Sending\u2026' : `Send $${(draft / 100).toFixed(2)} tip \u00B7 $${(q.totalCents / 100).toFixed(2)} with card fee`}
                        </button>
                      )}
                      {draft > 0 && (
                        <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 4 }}>
                          {firstName} gets the full ${(draft / 100).toFixed(2)}. The ${(q.feeCents / 100).toFixed(2)} covers the card processing fee. Charged to the card that paid for this visit.
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Action row: review link (always available if not reviewed) */}
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  {!alreadyReviewed && (
                    <button onClick={() => { setReviewSession(pr); setReviewRating(0); setReviewComment(''); setTipAmount(0); setTipCustom(''); setTipReason(''); }}
                      style={{ padding: '8px 20px', background: isPaid ? 'var(--role-color)' : 'transparent', color: isPaid ? 'white' : 'var(--role-color)', border: isPaid ? 'none' : '2px solid var(--role-color)', borderRadius: 8, fontWeight: 600, cursor: 'pointer', fontSize: 13 }}>
                      {'\u2B50'} Leave a Review
                    </button>
                  )}
                  {alreadyReviewed && !isPaid && hasCost && (
                    <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>{'\u2713'} Reviewed</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* v1.148.0 — the Time Proposals list is gone. A caregiver's proposed time is answered
          on the Needs-you card (Accept / Decline) and nowhere else — Pete: "there should only
          be one option to move forward." Two cards for one proposal let him press an Accept
          that could not work on one while the other still waited. */}

      {/* Coming Up spine (v1.126.0) — the visit inside 24h and every appointment inside 24h on
          one line. Replaces the separate session hero and care-event heroes; see ComingUpSpine.js. */}
      {(() => {
        const computeHero = () => {
          const tz = upcoming[0]?.timezone || TimezoneHelper.DEFAULT_TZ;
          const nowDisplay = TimezoneHelper.getNow(tz); // for display only (getHours etc.)
          const nowMs = TimezoneHelper.realNowMs(); // for countdown comparisons
          // Find soonest confirmed/in_progress session with a caregiver
          const confirmed = upcoming.filter(s => s.caregiverName && ['confirmed', 'in_progress'].includes(s.status));
          const sorted = [...confirmed].sort((a, b) => {
            const ak = ((a.date || '').split('T')[0]) + (a.time || '');
            const bk = ((b.date || '').split('T')[0]) + (b.time || '');
            return ak.localeCompare(bk);
          });
          const hero = sorted[0];
          if (!hero) { if (imminentId) setImminentId(null); return null; }
          const sDate = (hero.date || '').split('T')[0];
          const sessionDT = TimezoneHelper.buildDateTime(sDate, hero.time || '00:00', tz);
          const msUntil = sessionDT.getTime() - nowMs;
          const isActive = hero.status === 'in_progress';
          // Show hero if within 24h OR currently in progress
          if (!isActive && msUntil > 24 * 3600000) { if (imminentId) setImminentId(null); return null; }
          // (v1.141.0 — which visit Next Up hides is decided below, once we know whether the card
          // is the spine or the folded day.)

          // Build countdown string
          let countdownStr = '';
          let countdownColor = 'var(--role-color)';
          if (isActive) {
            // Show remaining time for in-progress.
            // v1.105.33 — counts down to the SCHEDULED end, not check-in + booked hours.
            // The old anchor made a late arrival silently move the finish line: check in 45
            // minutes late on a 10–12 visit and at 11:45 this read "1h 15m remaining", past
            // the noon the family was told. Pay is still computed server-side from the real
            // check-in and check-out — this number answers "when was this supposed to end",
            // which is the only question anyone is asking it.
            const endMs = sessionDT.getTime() + ((hero.durationHours || 2) * 3600000);
            const leftMs = endMs - Date.now();
            if (leftMs > 0) {
              const totalSec = Math.floor(leftMs / 1000);
              const hrs = Math.floor(totalSec / 3600);
              const mins = Math.floor((totalSec % 3600) / 60);
              countdownStr = hrs > 0 ? `${hrs}h ${mins}m remaining` : `${mins}m remaining`;
            } else {
              countdownStr = 'Expected end time passed';
              countdownColor = 'var(--color-error)';
            }
          } else if (msUntil <= 0) {
            countdownStr = 'Starting now — awaiting check-in';
            countdownColor = 'var(--accent-color)';
          } else {
            const totalSec = Math.floor(msUntil / 1000);
            const hrs = Math.floor(totalSec / 3600);
            const mins = Math.floor((totalSec % 3600) / 60);
            if (hrs > 0) {
              countdownStr = `${hrs}h ${mins}m`;
            } else {
              countdownStr = `${mins}m`;
            }
            countdownColor = hrs < 1 ? 'var(--accent-color)' : hrs < 3 ? 'var(--accent-color)' : 'var(--role-color)';
          }

          const endTime = (() => { const [hh, mm] = String(hero.time || '00:00').split(':').map(Number); const t = (hh || 0) * 60 + (mm || 0) + Math.round((hero.durationHours || 2) * 60); return { time: `${String(Math.floor(t / 60) % 24).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`, dayOffset: Math.floor(t / 1440) }; })();
          const endDate = (() => { if (!endTime.dayOffset) return sDate; const [y, m, d] = sDate.split('-').map(Number); const dt = new Date(Date.UTC(y, m - 1, d + endTime.dayOffset)); return dt.toISOString().slice(0, 10); })();
          return {
            id: hero.id, date: sDate, time: hero.time, endTime: endTime.time, endDate, tz,
            startMs: sessionDT.getTime(), endMs: sessionDT.getTime() + ((hero.durationHours || 2) * 3600000),
            msUntil, isActive, countdownStr, countdownColor,
            caregiverName: hero.caregiverName, recipientName: hero.recipientName,
            durationHours: hero.durationHours, serviceType: hero.serviceType ? formatServiceType(hero.serviceType) : '',
            onMyWay: !!hero.on_my_way_at, hasPendingTC: !!hero.pendingTimeChangeId,
            tcProposedTime: hero.tcProposedTime, tcProposedDuration: hero.tcProposedDuration,
          };
        };
        const heroInfo = computeHero();
        const nowMsEv = TimezoneHelper.realNowMs();
        const eventRows = (careEventsUpcoming?.events || [])
          .filter(ev => imminentEventIds.has(ev.id))
          .map(ev => {
            const etz = ev.timezone || TimezoneHelper.DEFAULT_TZ;
            const startMs = TimezoneHelper.buildDateTime(
              (ev.event_date || '').split('T')[0], ev.event_time || '00:00', etz,
            ).getTime();
            return { ev, startMs, msUntil: startMs - nowMsEv };
          })
          // No cap: Next Up drops every imminent event (imminentEventIds), so anything cut here
          // would vanish from the dashboard altogether — which the old three-hero slice did.
          .sort((a, b) => a.startMs - b.startMs);
        // ─── v1.141.0 — once today has nothing left, fold it (Pete chose C, 11/20) ───
        // v1.140.0 kept the finished visit as the card's visit until midnight, and that pushed
        // tomorrow's caregivers off the card entirely. Now: while today still has something
        // ahead, the spine as before (finished things one line each). When nothing is left,
        // DayFoldCard: today as one green line, and the next day's caregivers one row each.
        const ftz = heroInfo?.tz || upcoming[0]?.timezone || TimezoneHelper.DEFAULT_TZ;
        const todayStr = TimezoneHelper.getToday(ftz);
        const dOf = (x) => String(x || '').split('T')[0];
        const hm = (t) => { const [h, m] = String(t || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
        const evEnd = (r) => {
          if (r.ev.end_time) { const e = TimezoneHelper.buildDateTime(dOf(r.ev.event_date), r.ev.end_time, r.ev.timezone || ftz).getTime(); if (e > r.startMs) return e; }
          return r.startMs + 3600000;
        };
        const heroToday = heroInfo && (heroInfo.isActive || heroInfo.date === todayStr);
        const todayLeft = heroToday || eventRows.some((r) => dOf(r.ev.event_date) === todayStr && evEnd(r) > nowMsEv);
        if (!todayLeft) {
          const todayItems = [
            ...(data?.recentlyCompleted || []).filter((s) => s.caregiverName && dOf(s.date) === todayStr).map((s) => ({
              kind: 'visit', key: `v${s.id}`, id: s.id, name: s.caregiverName, sort: hm(s.time),
              time: TimezoneHelper.formatTime(s.time), label: `${String(s.caregiverName).split(' ')[0]}${'\u2019'}s visit`,
            })),
            ...eventRows.filter((r) => dOf(r.ev.event_date) === todayStr).map((r) => ({
              kind: 'event', key: `e${r.ev.id}`, ev: r.ev, sort: hm(r.ev.event_time),
              time: r.ev.event_time ? TimezoneHelper.formatTime(r.ev.event_time) : 'All day', label: r.ev.title, notes: Number(r.ev.notes_count) || 0,
            })),
          ].sort((a, b) => a.sort - b.sort);
          const nextVisitsAll = upcoming.filter((s) => s.caregiverName && ['confirmed', 'in_progress'].includes(s.status) && dOf(s.date) > todayStr);
          const nextEventsAll = (careEventsUpcoming?.events || []).filter((ev) => dOf(ev.event_date) > todayStr);
          const nextDate = [...nextVisitsAll.map((s) => dOf(s.date)), ...nextEventsAll.map((ev) => dOf(ev.event_date))].sort()[0] || null;
          let next = null;
          if (nextDate) {
            const tomorrow = (() => { const [y, m, d] = todayStr.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10); })();
            const wk = new Date(nextDate + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
            const md = new Date(nextDate + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
            next = {
              date: nextDate,
              label: nextDate === tomorrow ? `Tomorrow, ${wk}` : `${wk}, ${md}`,
              visits: nextVisitsAll.filter((s) => dOf(s.date) === nextDate).map((s) => ({
                id: s.id, name: s.caregiverName, start: hm(s.time), end: hm(s.time) + Math.round((s.durationHours || 2) * 60),
              })),
              events: nextEventsAll.filter((ev) => dOf(ev.event_date) === nextDate).map((ev) => ({ ev, at: ev.event_time ? hm(ev.event_time) : 0 })),
            };
          }
          if (imminentId) setTimeout(() => setImminentId(null), 0); // fold mode: Next Up keeps every visit
          if (!todayItems.length && !next) return null;
          return (
            <DayFoldCard today={{ items: todayItems }} next={next}
              onOpenVisit={(id) => id && setVisitDetailSessionId(id)}
              onOpenEvent={(ev) => setEventSheet(ev)} />
          );
        }
        if ((heroInfo?.id || null) !== imminentId) setTimeout(() => setImminentId(heroInfo?.id || null), 0);
        // ─── v1.142.0 — today in short rows when caregivers are on today (Pete chose E, 11/21) ───
        {
          const nowLocal = (() => { try { const p = new Intl.DateTimeFormat('en-US', { timeZone: ftz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(nowMsEv)); const g = (t) => Number((p.find((x) => x.type === t) || {}).value); return g('hour') * 60 + g('minute'); } catch { return 0; } })();
          const doneToday = (data?.recentlyCompleted || []).filter((s) => s.caregiverName && dOf(s.date) === todayStr);
          const liveToday = upcoming.filter((s) => s.caregiverName && ['confirmed', 'in_progress'].includes(s.status) && (dOf(s.date) === todayStr || s.status === 'in_progress'));
          if (liveToday.length) {
            const mk = (s, state) => ({ id: s.id, name: s.caregiverName, start: hm(s.time), end: hm(s.time) + Math.round((s.durationHours || 2) * 60), state });
            const visitsToday = [
              ...doneToday.map((s) => mk(s, 'done')),
              ...liveToday.map((s) => mk(s, s.status === 'in_progress' ? 'now' : 'next')),
            ];
            const eventsToday = (careEventsUpcoming?.events || []).filter((ev) => dOf(ev.event_date) === todayStr).map((ev) => {
              const startMs = TimezoneHelper.buildDateTime(todayStr, ev.event_time || '00:00', ev.timezone || ftz).getTime();
              // v1.144.1 — an untimed (all-day) event is never "done" before the day is: Pete's
              // "Lunch at Peggy's with Ryan" had no time and showed as ✓ done at midnight.
              if (!ev.event_time) return { ev, at: 0, done: false, allDay: true };
              return { ev, at: hm(ev.event_time), done: evEnd({ ev, startMs }) <= nowMsEv };
            });
            return (
              <TodayRowsCard hero={heroToday ? heroInfo : null} visits={visitsToday} events={eventsToday} nowMin={nowLocal} tz={ftz}
                onOpenVisit={(id) => id && setVisitDetailSessionId(id)}
                onOpenEvent={(ev) => setEventSheet(ev)} />
            );
          }
        }
        if (!heroInfo && !eventRows.length) return null;
        return (
          <ComingUpSpine hero={heroInfo} events={eventRows}
            onOpenVisit={(id) => id && setVisitDetailSessionId(id)}
            onOpenEvent={(ev) => setEventSheet(ev)} />
        );
      })()}
      {/* v1.138.0 — today's doses and whose they are, one thin line (Pete, 81c2b623) */}
      {typeof MedsLine !== 'undefined' && <MedsLine groups={careTasksToday && careTasksToday.groups} onOpen={(occ, group) => setTaskSheet({ occ, group })} />}

      {/* Open Requests — unclaimed jobs the family posted */}
      {(() => {
        const tz = upcoming[0]?.timezone || TimezoneHelper.DEFAULT_TZ;
        // ─── v1.105.192 — a series is one thing waiting, not six ───
        // Pete: "If there is one job that is recurring, the caregiver will accept the series
        // not just the job every time it occurs. Therefore there should not be multiple
        // reminders... There should be one for the series... for the closest event." A
        // caregiver accepts the whole series, so six dashed cards for one unfilled weekly
        // request were six reminders of one fact. Fold them: the soonest occurrence carries
        // the card, with how many more ride behind it.
        const openAll = upcoming.filter(s => ['open', 'requested'].includes(s.status) && !s.caregiverName);
        const seenSeries = new Map();
        const openReqs = [];
        for (const s of openAll) {
          if (!s.recurrenceGroupId) { openReqs.push(s); continue; }
          const head = seenSeries.get(s.recurrenceGroupId);
          if (head) { head.__seriesMore += 1; continue; }
          const copy = { ...s, __seriesMore: 0 };
          seenSeries.set(s.recurrenceGroupId, copy);
          openReqs.push(copy);
        }
        if (openReqs.length === 0) return null;
        const showAll = awaitingExpanded || openReqs.length <= 2;
        const visibleReqs = showAll ? openReqs : openReqs.slice(0, 2);
        return (
          <div style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 10 }}>
              Awaiting Caregiver ({openReqs.length})
            </div>
            <div style={{ position: 'relative' }}>
              {visibleReqs.map((s, idx) => {
                const dayLabel = TimezoneHelper.getDateLabel((s.date || '').split('T')[0], tz);
                const timeLabel = TimezoneHelper.formatTime(s.time);
                return (
                  <div key={s.id || idx} onClick={() => {
                    if (s.id) setVisitDetailSessionId(s.id);
                  }} style={{
                    marginBottom: 8, padding: '14px 16px', cursor: 'pointer', borderRadius: 12,
                    border: '2px dashed #e8724a', background: 'var(--bg-warm)',
                  }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                      <div style={{ flex: 1 }}>
                        <div style={{ fontWeight: 600, fontSize: 15, color: 'var(--text-primary)' }}>
                          {s.recipientName || 'Care Visit'}
                        </div>
                        <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>
                          {dayLabel}{timeLabel ? ` at ${timeLabel}` : ''}
                          {s.durationHours ? ` \u2022 ${s.durationHours}hr` : ''}
                          {s.serviceType ? ` \u2022 ${formatServiceType(s.serviceType)}` : ''}
                        </div>
                        <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginTop: 4 }}>
                          {(() => {
                            // v1.125.2 — Pete, 10/28: "I cannot tell if this session is canceled on
                            // November 3 or if she's canceled the entire series." When a caregiver
                            // drops ONE visit of a series, that visit reopens and landed here under
                            // "series — no caregiver yet, whoever accepts takes the whole series":
                            // the opposite of what happened. Say which it is.
                            const keeper = s.recurrenceGroupId
                              ? upcoming.find(x => x.recurrenceGroupId === s.recurrenceGroupId && x.id !== s.id && x.caregiverName)
                              : null;
                            const keeperFirst = keeper ? String(keeper.caregiverName).split(' ')[0] : null;
                            if (keeper) {
                              return s.droppedByName
                                ? `${s.droppedByName} cancelled this day only \u2014 the rest of the series is still with ${keeperFirst}. Waiting for someone to cover ${dayLabel}.`
                                : `Just this visit needs a caregiver \u2014 the rest of the series is still with ${keeperFirst}.`;
                            }
                            if (s.recurrenceGroupId) {
                              return `${s.droppedByName ? `${s.droppedByName} cancelled. ` : ''}${s.recurrenceRule ? s.recurrenceRule.charAt(0).toUpperCase() + s.recurrenceRule.slice(1) : 'Recurring'} series \u2014 no caregiver yet. Whoever accepts takes the whole series${s.__seriesMore ? ` (${s.__seriesMore} more upcoming)` : ''}.`;
                            }
                            return s.droppedByName
                              ? `${s.droppedByName} cancelled \u2014 waiting for another caregiver to accept`
                              : 'No caregiver yet \u2014 waiting for someone to accept';
                          })()}
                        </div>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
                        <span style={{
                          padding: '4px 10px', borderRadius: 10, fontSize: 11, fontWeight: 600,
                          background: 'var(--color-warning-bg)', color: 'var(--color-warning)', textTransform: 'capitalize', whiteSpace: 'nowrap',
                        }}>Open</span>
                        {/* v1.125.2 — one Cancel, through the shared screen, which asks "just this
                            visit, or this and the later ones" for a series. The old "Cancel series"
                            called DELETE /recurring/:groupId, which skipped open visits (the very
                            ones on this card) and gave no choice. */}
                        {/* v1.129.2 — Edit request: the booking form, filled in (ddd923a7; Pete 11/17). */}
                        <button onClick={(e) => { e.stopPropagation(); window.__openEditRequest && window.__openEditRequest(s.id); }}
                          style={{ padding: '3px 8px', borderRadius: 6, border: '1px solid var(--role-color)', background: 'var(--bg-surface)', color: 'var(--role-color)', fontSize: 10, fontWeight: 600, cursor: 'pointer' }}>
                          Edit request
                        </button>
                        <button onClick={(e) => { e.stopPropagation(); setCancellingId(s.id); }}
                          style={{ padding: '3px 8px', borderRadius: 6, border: '1px solid var(--border-color)', background: 'var(--bg-surface)', color: 'var(--color-error)', fontSize: 10, fontWeight: 600, cursor: 'pointer' }}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
              {/* Gradient fade + "Show more" when collapsed with 3+ items */}
              {!showAll && (
                <div onClick={() => setAwaitingExpanded(true)} style={{
                  position: 'absolute', bottom: 0, left: 0, right: 0, height: 64, cursor: 'pointer',
                  background: 'linear-gradient(transparent 0%, var(--bg-primary) 100%)',
                  display: 'flex', alignItems: 'flex-end', justifyContent: 'center', paddingBottom: 4,
                }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--accent-color)' }}>
                    + {openReqs.length - 2} more &mdash; tap to expand
                  </span>
                </div>
              )}
              {showAll && openReqs.length > 2 && (
                <div onClick={() => setAwaitingExpanded(false)} style={{
                  textAlign: 'center', padding: '4px 0', cursor: 'pointer',
                }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-tertiary)' }}>Show less</span>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {parent && (
        <div className="betty-card" data-testid="betty-card" style={{ cursor: 'pointer', position: 'relative', padding: '14px 16px', marginBottom: 20 }}>
          {/* v1.137.0 — the smaller card (Pete picked B on the 11/20 canvas): her photo, name and
              town on one row, the care team under a divider. Pete: "that part of the green card is
              for betty, not me. I know who i am." So the viewer's own relationship label
              ("Least Favorite Son") is gone from here; it still shows on Care Team. Her health
              notes live on her profile, one tap away. */}
          <div onClick={() => onNavigate && onNavigate('care-profile')} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            {parent.photo
              ? <div style={{ width: 46, height: 46, borderRadius: '50%', overflow: 'hidden', flexShrink: 0 }}><img src={parent.photo} alt={parent.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} /></div>
              : <div style={{ width: 46, height: 46, fontSize: 32, lineHeight: '46px', textAlign: 'center', flexShrink: 0 }}>{parent.emoji || '🌷'}</div>}
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="betty-name" style={{ fontSize: 19, fontWeight: 800, marginBottom: 0, lineHeight: 1.2 }}>{parent.name}</div>
              {parent.location && <div className="betty-info" style={{ fontSize: 12.5, opacity: 0.85 }}>{parent.location}</div>}
            </div>
            <span aria-hidden="true" style={{ color: 'rgba(255,255,255,0.55)', fontSize: 22, padding: '0 4px' }}>›</span>
          </div>
          {/* Care team nested inside Betty card */}
          {/* v1.105.96 — this said `!isDemo &&`, and that is the whole answer to "why doesn't
              Paul Lowe have a care team?". He has one: three members, a group conversation, the
              lot. This card — the only place on the family home screen that shows it, overlapping
              member thumbnails and all — simply refused to render it for a demo account.

              The `!isDemo` guard is correct three times directly above (lines ~888/910/925) and
              wrong here, and the difference is what the guard is hiding. Those are onboarding
              PROMPTS: "add your loved one", "finish your profile" — things a demo visitor cannot
              and should not act on. This is CONTENT. Hiding it doesn't spare anyone a dead-end
              task, it just deletes a feature from the demo and makes the product look like it
              lacks one. Same idiom, opposite effect. */}
          {careTeams.length > 0 && (() => {
            const team = careTeams[0];
            const members = team.members || [];
            const pendingCount = team.pendingInvites || 0;
            const shown = members.slice(0, 4);
            const overflow = (members.length + pendingCount) - shown.length - pendingCount;
            const colors = ['var(--accent-color)', '#4a90d9', 'var(--color-violet)', '#2ecc71'];
            return (
            <div onClick={(e) => { e.stopPropagation(); onNavigate && onNavigate('care-team'); }}
              style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid rgba(255,255,255,0.15)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div style={{ display: 'flex' }}>
                  {shown.map((m, i) => {
                    const initials = `${(m.firstName || '')[0] || ''}${(m.lastName || '')[0] || ''}`.toUpperCase();
                    return m.avatarUrl ? (
                      <img key={i} src={m.avatarUrl} alt={initials} style={{ width: 28, height: 28, borderRadius: '50%', border: '2px solid #0f4238', marginLeft: i > 0 ? -8 : 0, objectFit: 'cover', zIndex: shown.length - i }} />
                    ) : (
                      <div key={i} style={{ width: 28, height: 28, borderRadius: '50%', background: colors[i % colors.length], border: '2px solid #0f4238', marginLeft: i > 0 ? -8 : 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, color: 'var(--text-on-primary)', fontWeight: 600, zIndex: shown.length - i }}>
                        {initials}
                      </div>
                    );
                  })}
                  {pendingCount > 0 && Array.from({ length: Math.min(pendingCount, 2) }).map((_, i) => (
                    <div key={'p' + i} style={{ width: 28, height: 28, borderRadius: '50%', background: 'rgba(255,255,255,0.2)', border: '2px solid #0f4238', marginLeft: -8, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, color: 'rgba(255,255,255,0.5)', fontWeight: 600, zIndex: 0 }}>
                      ?
                    </div>
                  ))}
                </div>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-on-primary)' }}>{team.name || 'Care Team'}</div>
                  <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.6)' }}>{team.memberCount || 0} member{(team.memberCount || 0) !== 1 ? 's' : ''}{pendingCount > 0 ? ` · ${pendingCount} pending` : ''}</div>
                </div>
              </div>
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {/* v1.135.2 — the calendar from the care team banner (Pete, 11/18: "a small icon
                    to fit on the care team banner ... just make it selectable"). */}
                <button type="button" aria-label="Calendar" title="Calendar" data-testid="banner-calendar"
                  onClick={(e) => { e.stopPropagation(); window.__navigateTo ? window.__navigateTo('schedule') : onNavigate && onNavigate('schedule'); }}
                  style={{ width: 44, height: 44, padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
                    background: 'rgba(255,255,255,0.14)', border: '1px solid rgba(255,255,255,0.35)', borderRadius: 10, cursor: 'pointer' }}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" />
                  </svg>
                </button>
                <span style={{ color: 'rgba(255,255,255,0.5)', fontSize: 14 }}>→</span>
              </span>
            </div>
            );
          })()}
        </div>
      )}

      {/* v1.109.9 — one-time to-dos (e4cd314a): no time, so they are not in the chronological
          Next Up list; they sit just above it, and only when one is waiting. */}
      {typeof CareTodoList !== 'undefined' && (
        <CareTodoList heading="To-dos for the next visit" hideWhenNothingOpen framed />
      )}

      {/* Next Up — up to 10 sessions within 2 weeks, collapsed to 2 cards with fade */}
      {(() => {
        const tz = upcoming[0]?.timezone || TimezoneHelper.DEFAULT_TZ;
        const nowMs = TimezoneHelper.realNowMs();
        const todayStr = TimezoneHelper.getToday(tz);

        const twoWeeksOut = new Date(nowMs + 14 * 24 * 3600000);

        // Sort all upcoming by date+time — exclude unclaimed open requests (shown separately below)
        // Also exclude the imminent hero session (already shown above Betty card)
        const confirmed = upcoming.filter(s => !((['open', 'requested'].includes(s.status)) && !s.caregiverName) && s.id !== imminentId);
        // Care tasks (v1.99.0): today's occurrences slot into the same
        // chronological list as sessions — no digging to complete a task.
        // v1.102.0 (Pete): a checked-off task shouldn't hold the top slot for
        // hours. Done/skipped rows stay inline ~30 min (acknowledgment + easy
        // undo), then fold into the compact "Done earlier today" strip below.
        const DONE_LINGER_MS = 30 * 60000;
        const allTaskItems = (careTasksToday?.groups || []).flatMap(g =>
          g.occurrences.map(o => ({
            __careTask: true, id: `ct-${o.id}`, occ: o, group: g,
            date: o.due_date, time: o.due_time || '', status: 'care_task',
          })));
        const isFolded = (o) => (o.status === 'done' || o.status === 'skipped')
          && (clearedNow.has(o.id) ||
              (o.completed_at && (nowMs - new Date(o.completed_at).getTime() > DONE_LINGER_MS)));
        const careTaskItems = allTaskItems.filter(it => !isFolded(it.occ));
        const doneEarlier = allTaskItems.filter(it => isFolded(it.occ));
        // Care events (v1.100.0): upcoming appointments/outings slot into the
        // same chronological list — situational awareness, no digging.
        // v1.102.0: a timed event that started >1h ago is over — drop it, the
        // feed should always point at the NEXT thing. (All-day events keep
        // their day; starts_at is a true instant as of v1.100.0.)
        const careEventItems = (careEventsUpcoming?.events || [])
          // v1.106.17 — promoted to a hero above, so it must not also appear here. Sessions have
          // been de-duplicated this way since the hero existed (`s.id !== imminentId` below);
          // events were not, because they were never promoted.
          .filter(ev => !imminentEventIds.has(ev.id))
          .filter(ev => ev.all_day || !ev.starts_at || nowMs - new Date(ev.starts_at).getTime() < 60 * 60000)
          .map(ev => ({
            __careEvent: true, id: `ce-${ev.id}`, ev,
            date: ev.event_date, time: ev.event_time || '', status: 'care_event',
          }));
        const sorted = [...confirmed, ...careTaskItems, ...careEventItems].sort((a, b) => {
          const ak = ((a.date || '').split('T')[0]) + (a.time || '');
          const bk = ((b.date || '').split('T')[0]) + (b.time || '');
          return ak.localeCompare(bk);
        });

        // Cap at 10 sessions within 2 weeks
        const allNextUp = sorted.filter(s => {
          if (s.__careTask) return true; // today by construction
          if (s.__careEvent) return true; // next 14 days by construction (server-filtered)
          const sDate = (s.date || '').split('T')[0];
          const sessionDT = TimezoneHelper.buildDateTime(sDate, s.time || '00:00', tz);
          return sessionDT <= twoWeeksOut || s.status === 'in_progress';
        }).slice(0, 10);

        // If nothing in 2 weeks, show next 1 session regardless
        const nextUp = allNextUp.length > 0 ? allNextUp : sorted.slice(0, 1);
        const showAll = nextUpExpanded || nextUp.length <= 2;
        const visible = showAll ? nextUp : nextUp.slice(0, 2);

        const hasBookableRecipient = data?.careRecipients?.some(cr => !cr.consent_status || cr.consent_status === 'verified');
        const showConsentGate = data?.careRecipients?.length > 0 && !hasBookableRecipient;
        // v1.102.0 — compact record of what already happened today, out of
        // the way of what's next. Undo still one tap away.
        const doneStrip = doneEarlier.length > 0 ? (
          <div style={{ marginTop: 4 }}>
            <div onClick={() => setDoneTodayExpanded(!doneTodayExpanded)}
              style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', padding: '6px 4px' }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-success)' }}>✓</span>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-tertiary)' }}>
                Done earlier today ({doneEarlier.length}) {doneTodayExpanded ? '▴' : '▾'}
              </span>
            </div>
            {doneTodayExpanded && doneEarlier.map(it => (
              <div key={it.id} style={{
                display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', borderRadius: 8,
                background: 'var(--bg-card)', border: '1px solid var(--border-light)', marginBottom: 4, opacity: 0.75,
              }}>
                <span style={{ fontSize: 13, color: it.occ.status === 'done' ? 'var(--color-success)' : 'var(--text-muted)' }}>
                  {it.occ.status === 'done' ? '✓' : '—'}
                </span>
                <span style={{ flex: 1, fontSize: 13, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {it.occ.title} · {it.occ.status === 'done' ? 'done' : 'skipped'} · {careTaskDoneBy(it.occ, true)} · for {it.group.recipientFirstName}
                </span>
                <button onClick={() => undoTask(it.occ)}
                  style={{ padding: '2px 8px', borderRadius: 6, border: '1px solid var(--border-color)', background: 'var(--bg-surface)', color: 'var(--text-tertiary)', fontSize: 10, fontWeight: 600, cursor: 'pointer' }}>
                  Undo
                </button>
              </div>
            ))}
          </div>
        ) : null;

        // v1.133.0 — the "+ Request Care" and "+ Log Visit" pills that lived here are now the +
        // in the middle of the phone's bottom bar (and the sidebar's Add on a computer), which
        // also carries Add event and Message <name> and works from every screen (QuickAdd.js).
        // Pete chose that over a bigger button here ("I want to be able to add wherever I am").

        if (nextUp.length === 0) return (
          <div style={{ marginBottom: 16 }}>
          <div style={{ border: '2px solid var(--border-color)', borderRadius: 14, padding: '20px 18px', textAlign: 'center' }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 6 }}>Next Up</div>
            <div style={{ fontSize: 14, color: 'var(--text-tertiary)' }}>No sessions or tasks scheduled</div>
            {showConsentGate ? (
              <button onClick={() => { if (onNavigate) { window.__accountTab = 'documents'; window.__documentsTab = 'consent'; onNavigate('account'); } }} style={{
                marginTop: 10, padding: '8px 20px', background: 'var(--border-light)', color: 'var(--text-tertiary)', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 700, cursor: 'pointer',
              }}>⚠️ Complete consent verification to book</button>
            ) : (
              <div style={{ marginTop: 8, fontSize: 13, color: 'var(--text-secondary)' }}>Use the + to log a visit, add an event or request care.</div>
            )}
          </div>
          {doneStrip}
          </div>
        );

        return (
          <div style={{ marginBottom: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                Next Up {nextUp.length > 2 && !showAll ? `(${nextUp.length})` : ''}
              </div>
              {showConsentGate ? (
                <button onClick={() => { if (onNavigate) { window.__accountTab = 'documents'; window.__documentsTab = 'consent'; onNavigate('account'); } }} style={{
                  padding: '4px 12px', background: 'var(--border-light)', color: 'var(--text-tertiary)', border: 'none', borderRadius: 6, fontSize: 11, fontWeight: 700, cursor: 'pointer',
                }}>⚠️ Verify consent first</button>
              ) : null}
            </div>
            <div style={{ position: 'relative' }}>
            {visible.map((s, idx) => {
              if (s.__careTask) {
                return (
                  <CareTaskNextUpRow key={s.id} occ={s.occ} group={s.group}
                    onQuickCheck={() => quickCheckTask(s.occ)}
                    onUndo={() => undoTask(s.occ)}
                    onDismiss={() => dismissTask(s.occ)}
                    onClear={() => setClearedNow(prev => new Set([...prev, s.occ.id]))}
                    onOpenSheet={() => setTaskSheet({ occ: s.occ, group: s.group })} />
                );
              }
              if (s.__careEvent) {
                return (
                  <CareEventNextUpRow key={s.id} ev={s.ev}
                    onRemove={() => removeEvent(s.ev)}
                    onOpenSheet={() => setEventSheet(s.ev)} />
                );
              }
              const dayLabel = TimezoneHelper.getDateLabel((s.date || '').split('T')[0], tz);
              const timeLabel = TimezoneHelper.formatTime(s.time);
              const isActive = s.status === 'in_progress';

              // Remaining time for in-progress sessions
              let remainingLabel = null;
              if (isActive && s.durationHours) {
                const tz = s.timezone || TimezoneHelper.DEFAULT_TZ;
                // v1.105.33 — the scheduled start, always. Anchoring on checkInTime moved
                // the finish line whenever someone arrived late. See the hero card above.
                const sDate = (s.date || '').split('T')[0];
                const startMs = TimezoneHelper.buildDateTime(sDate, s.time || '00:00', tz).getTime();
                const endMs = startMs + (s.durationHours * 3600000);
                const leftMs = endMs - Date.now();
                if (leftMs > 0) {
                  const leftMins = Math.ceil(leftMs / 60000);
                  const hrs = Math.floor(leftMins / 60);
                  const mins = leftMins % 60;
                  remainingLabel = hrs > 0 ? `${hrs}:${String(mins).padStart(2, '0')} remaining` : `${mins} min remaining`;
                } else {
                  remainingLabel = 'Expected end time passed';
                }
              }

              // Urgency: how soon is this session?
              const sDate = (s.date || '').split('T')[0];
              const sessionDT = TimezoneHelper.buildDateTime(sDate, s.time || '00:00', tz);
              const minsUntil = (sessionDT.getTime() - nowMs) / 60000;
              const isImminent = !isActive && s.status === 'confirmed' && minsUntil <= 60 && minsUntil > -120; // within 1 hour or started <2hr ago
              const isSoon = !isActive && !isImminent && s.status === 'confirmed' && minsUntil <= 180; // within 3 hours
              const isSeekingCaregiver = !s.caregiverName;
              const isToday = sDate === todayStr && !isActive;
              const hasPendingTimeChange = !!s.pendingTimeChangeId;

              // Border & background based on urgency — purple for pending time change
              const borderColor = hasPendingTimeChange ? 'var(--color-purple)' : isActive ? 'var(--color-warning)' : isImminent ? 'var(--accent-color)' : isSoon ? 'var(--accent-color)' : isSeekingCaregiver ? 'var(--accent-color)' : 'var(--role-color)';
              const bgColor = hasPendingTimeChange ? 'linear-gradient(135deg, var(--color-purple-bg) 0%, var(--bg-card) 100%)' : isActive ? 'linear-gradient(135deg, var(--color-warning-bg) 0%, var(--bg-card) 100%)' : isImminent ? 'linear-gradient(135deg, var(--bg-accent-light) 0%, var(--bg-card) 100%)' : 'var(--bg-card)';
              const borderWidth = hasPendingTimeChange ? 3 : isActive || isImminent ? 3 : 2;

              return (
                <div key={s.id || idx} className={isToday ? 'next-up-today-shimmer' : ''} onClick={() => {
                  if (s.id) setVisitDetailSessionId(s.id);
                }} style={{
                  marginBottom: 8, padding: '14px 16px', cursor: 'pointer', borderRadius: 12,
                  border: `${borderWidth}px solid ${borderColor}`,
                  background: bgColor,
                  boxShadow: isImminent ? '0 2px 12px rgba(232, 114, 74, 0.15)' : isActive ? '0 2px 12px rgba(245, 127, 23, 0.15)' : '0 1px 4px rgba(0,0,0,0.06)',
                  position: isToday ? 'relative' : undefined,
                  overflow: isToday ? 'hidden' : undefined,
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                    <div style={{ flex: 1 }}>
                      {isActive && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 2 }}>
                          <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-warning)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>In Progress Now</span>
                          {remainingLabel && (
                            <span style={{
                              fontSize: 11, fontWeight: 600,
                              color: remainingLabel.includes('passed') ? 'var(--color-error)' : 'var(--role-color)',
                              background: remainingLabel.includes('passed') ? 'var(--color-error-bg)' : 'var(--color-success-bg)',
                              padding: '2px 8px', borderRadius: 10,
                            }}>{remainingLabel}</span>
                          )}
                        </div>
                      )}
                      {isImminent && !isActive && <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent-color)', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 2 }}>{minsUntil <= 0 ? 'Started — awaiting check-in' : minsUntil <= 15 ? 'Check-in window open' : `Starting in ${Math.ceil(minsUntil)} min`}</div>}
                      {isSoon && <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--accent-color)', marginBottom: 2 }}>Coming up in {minsUntil <= 120 ? `${Math.ceil(minsUntil)} min` : `${Math.round(minsUntil / 60)}h`}</div>}
                      {hasPendingTimeChange && (
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-purple)', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 2 }}>
                          ⏰ Time Change Requested
                        </div>
                      )}
                      <div style={{ fontWeight: 600, fontSize: 15, color: 'var(--text-primary)' }}>
                        {s.recipientName || 'Care Visit'}
                        {s.caregiverName ? ` with ${s.caregiverName}` : ''}
                      </div>
                      {hasPendingTimeChange && s.tcProposedTime ? (
                        <>
                          <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>
                            {dayLabel}{timeLabel ? ` at ${timeLabel}` : ''}{s.durationHours ? ` \u2022 ${s.durationHours}hr` : ''}{s.serviceType ? ` \u2022 ${formatServiceType(s.serviceType)}` : ''}
                          </div>
                          {/* v1.123.0 — was "at ~~9:00 AM~~ 9:00 AM": the start struck through and printed again
                              when only the length changed. Now the change in words, from the shared describer. */}
                          <div style={{ fontSize: 13, color: 'var(--color-purple)', fontWeight: 700, marginTop: 2 }}>
                            {(() => {
                              const c = TimeChange.describe({ fromTime: s.time, fromHours: s.durationHours, toTime: s.tcProposedTime, toHours: s.tcProposedDuration || s.durationHours, fromDate: s.date, toDate: s.tcProposedDate || s.date });
                              return `${s.tcProposedBy === 'family' ? 'You asked to' : `${(s.caregiverName || 'The caregiver').split(' ')[0]} asked to`} ${c.phrase || 'change the time'}`;
                            })()}
                          </div>
                        </>
                      ) : (
                        <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>
                          {dayLabel}{timeLabel ? ` at ${timeLabel}` : ''}
                          {s.durationHours ? ` \u2022 ${s.durationHours}hr` : ''}
                          {s.serviceType ? ` \u2022 ${formatServiceType(s.serviceType)}` : ''}
                        </div>
                      )}
                      {isSeekingCaregiver && !s.offeredToCaregiverId && <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--accent-color)', marginTop: 4 }}>Seeking caregiver</div>}
                      {s.offeredToCaregiverId && !s.caregiverName && (() => {
                        const exUntil = s.exclusiveUntil ? new Date(s.exclusiveUntil) : null;
                        const exRemain = exUntil ? Math.max(0, Math.floor((exUntil - new Date()) / 60000)) : null;
                        const exExpired = exUntil && exRemain <= 0;
                        return exExpired
                          ? React.createElement('div', { style: { fontSize: 12, fontWeight: 600, color: 'var(--accent-color)', marginTop: 4 } }, 'Now open to all caregivers')
                          : React.createElement('div', { style: { fontSize: 12, fontWeight: 600, color: 'var(--color-purple-light)', marginTop: 4 } },
                              `\u2728 Sent to ${s.offeredCaregiverName || 'caregiver'}${exRemain !== null ? ` \u00B7 ${exRemain} min exclusive` : ''}`);
                      })()}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
                      <span style={{
                        padding: '4px 10px', borderRadius: 10, fontSize: 11, fontWeight: 600,
                        background: s.status === 'payment_hold' ? '#fff3e0' : isActive ? 'var(--color-warning-bg)' : isImminent ? 'var(--color-warning-bg)' : s.status === 'confirmed' ? 'var(--color-success-bg)' : 'var(--color-warning-bg)',
                        color: s.status === 'payment_hold' ? '#e65100' : isActive ? 'var(--color-warning)' : isImminent ? 'var(--accent-color)' : s.status === 'confirmed' ? 'var(--color-success)' : 'var(--color-warning)',
                        textTransform: 'capitalize', whiteSpace: 'nowrap',
                      }}>{s.status === 'payment_hold' ? 'On Hold' : isActive ? 'In Progress' : s.status}</span>
                      {s.status === 'confirmed' && s.caregiverName && !hasPendingTimeChange && (
                        <button onClick={(e) => { e.stopPropagation(); setTimeChangeModal({ sessionId: s.id, session: s }); }}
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
                      {['pending', 'open', 'requested'].includes(s.status) && !s.caregiverName && (
                        <button onClick={(e) => { e.stopPropagation(); window.__openEditRequest && window.__openEditRequest(s.id); }}
                          style={{ padding: '3px 8px', borderRadius: 6, border: '1px solid var(--role-color)', background: 'var(--bg-surface)', color: 'var(--role-color)', fontSize: 10, fontWeight: 600, cursor: 'pointer' }}>
                          Edit request
                        </button>
                      )}
                      {['confirmed', 'pending', 'open', 'requested'].includes(s.status) && (
                        <button onClick={(e) => { e.stopPropagation(); setCancellingId(s.id); }}
                          style={{ padding: '3px 8px', borderRadius: 6, border: '1px solid var(--border-color)', background: 'var(--bg-surface)', color: 'var(--color-error)', fontSize: 10, fontWeight: 600, cursor: 'pointer' }}>
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
              {/* Gradient fade + "Show more" when collapsed with 3+ items */}
              {!showAll && nextUp.length > 2 && (
                <div onClick={() => setNextUpExpanded(true)} style={{
                  position: 'absolute', bottom: 0, left: 0, right: 0, height: 64, cursor: 'pointer',
                  background: 'linear-gradient(transparent 0%, var(--bg-primary) 100%)',
                  display: 'flex', alignItems: 'flex-end', justifyContent: 'center', paddingBottom: 4,
                }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--role-color)' }}>
                    + {nextUp.length - 2} more &mdash; tap to expand
                  </span>
                </div>
              )}
              {showAll && nextUp.length > 2 && (
                <div onClick={() => setNextUpExpanded(false)} style={{
                  textAlign: 'center', padding: '4px 0', cursor: 'pointer',
                }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)' }}>Collapse</span>
                </div>
              )}
            </div>
            {doneStrip}
          </div>
        );
      })()}

      {/* Activity — THE one place to see and acknowledge what already happened
          (v1.103.0, Pete: "one place to acknowledge it, not five"). Consolidates
          the Latest-tile counts, the unread-notifications card, the yellow
          unread banner, and the Recent Activity card. Rule going forward:
          Next Up = future (act there); Activity = past (acknowledge HERE);
          nothing appears in both; new features announce with a line here,
          never a new banner. */}
      {(() => {
        const unread = notifications.filter(n => !n.read && n.type !== 'message');
        const typeIcons = {
          care_request_accepted: '✅', message: '\u{1F4AC}', payment: '\u{1F4B3}',
          manual_payment: '\u{1F4B5}', time_proposal: '\u{1F552}', proposal_accepted: '\u{1F91D}',
          proposal_declined: '❌', check_in: '\u{1F3E0}', check_out: '\u{1F44B}',
          missing_address: '\u{1F4CD}', care_task: '✅', care_event: '\u{1F4C5}', general: '\u{1F514}',
        };
        const getIcon = (type) => typeIcons[type] || typeIcons.general;
        const timeAgo = (dateStr) => {
          const diff = Date.now() - new Date(dateStr).getTime();
          const mins = Math.floor(diff / 60000);
          if (mins < 1) return 'Just now';
          if (mins < 60) return `${mins}m ago`;
          const hrs = Math.floor(mins / 60);
          if (hrs < 24) return `${hrs}h ago`;
          return `${Math.floor(hrs / 24)}d ago`;
        };
        // Read tail = recent activity that isn't already shown as an unread
        // notification (same event often lands in both streams).
        const unreadKeys = new Set(unread.map(n => (n.title || '').trim().toLowerCase()));
        // ─── v1.105.182 — dedupe on the THING, not on the wording ───
        //
        // The rule at the top of this block is "nothing appears in both". It was enforced by
        // comparing titles, which works only while the two writers happen to phrase it the same
        // way. Notes and visits now write an activity_feed row AND a notification, and they are
        // deliberately worded differently — the push is terse for a lock screen ("New note —
        // Betty"), the Activity row is descriptive ("Deborah added a note about Betty"). Under a
        // title comparison those are two different events and a fresh note showed up twice.
        //
        // They are the same event when they point at the same note or visit, so compare that.
        const unreadIds = new Set();
        for (const n of unread) {
          try {
            const d = n.data ? (typeof n.data === 'string' ? JSON.parse(n.data) : n.data) : null;
            if (d?.noteId) unreadIds.add('note:' + d.noteId);
            if (d?.visitId) unreadIds.add('visit:' + d.visitId);
          } catch { /* a malformed row must not collapse the feed */ }
        }
        const activityKey = (a) => {
          const d = a.link || null;
          if (d?.noteId) return 'note:' + d.noteId;
          if (d?.visitId) return 'visit:' + d.visitId;
          return null;
        };
        const readTail = activity.filter((a) => {
          const k = activityKey(a);
          if (k && unreadIds.has(k)) return false;          // same event, already shown above
          return !unreadKeys.has((a.title || '').trim().toLowerCase());
        }).slice(0, 6);
        if (unread.length === 0 && readTail.length === 0) return null;

        const combined = [
          ...unread.map(n => ({ kind: 'unread', it: n, key: `n-${n.id}` })),
          ...readTail.map(a => ({ kind: 'read', it: a, key: `a-${a.id}` })),
        ];
        const expanded = notificationsExpanded;
        const visibleItems = expanded ? combined.slice(0, 12) : combined.slice(0, 3);
        const hasMore = combined.length > 3;

        const openNotif = (n) => {
          const nData = n.data ? (typeof n.data === 'string' ? JSON.parse(n.data) : n.data) : {};
          // v1.105.176 — a row can now stand for several notifications (five messages from one
          // conversation are one row), so opening it clears all of them. Marking only the row's
          // own id would leave the badge counting messages the person has just been shown.
          markNotificationsRead(n.ids || [n.id]);
          if (nData.sessionId && typeof setVisitDetailSessionId === 'function') setVisitDetailSessionId(nData.sessionId);
          else if (['payment', 'manual_payment'].includes(nData.type) && onNavigate) onNavigate('payments');
          else if (window.__handlePushNavigate) window.__handlePushNavigate(nData);
        };

        return (
          <div className="card" style={{ marginBottom: 16 }}>
            <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <span>
                <span className="card-icon">📢</span>Activity
                {unread.length > 0 && (
                  <span style={{ background: 'var(--accent-color)', color: 'var(--text-on-primary)', borderRadius: 10, fontSize: 11, fontWeight: 700, padding: '1px 8px', marginLeft: 8, verticalAlign: 1 }}>
                    {unread.length} new
                  </span>
                )}
              </span>
              <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                {unread.length > 0 && (
                  <button onClick={() => markNotificationsRead(unread.flatMap(n => n.ids || [n.id]))} style={{
                    padding: '4px 10px', background: 'var(--role-color-light)', color: 'var(--role-color)',
                    border: 'none', borderRadius: 7, fontSize: 11, fontWeight: 700, cursor: 'pointer',
                  }}>✓ Mark all read</button>
                )}
                <span onClick={() => onNavigate && onNavigate('activity')} style={{ fontSize: 12, color: 'var(--role-color)', cursor: 'pointer', fontWeight: 600 }}>View all →</span>
              </span>
            </div>
            {visibleItems.map(({ kind, it, key }) => kind === 'unread' && quietSummaryItems(it) && quietSummaryItems(it).length > 0 ? (
              // v1.119.1 — a quiet-hours summary lists what it held, and tapping it does not
              // make it disappear (0783ec12). Each item opens itself; Done clears the summary.
              <div key={key} style={{ padding: '9px 0', borderBottom: '1px solid var(--border-light)' }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 9 }}>
                  <span style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--accent-color)', flexShrink: 0, marginTop: 6 }} />
                  <span style={{ fontSize: 16, flexShrink: 0 }}>{'\u{1F319}'}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <div style={{ fontWeight: 650, fontSize: 13.5, color: 'var(--text-primary)' }}>{it.title}</div>
                      <span style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0, marginTop: 2 }}>{timeAgo(it.created_at)}</span>
                    </div>
                    <QuietSummaryItems items={quietSummaryItems(it)}
                      onOpenItem={(item) => { markNotificationsRead(it.ids || [it.id]); openNotif({ id: item.id, data: item.data || { type: item.type } }); }}
                      onDone={() => markNotificationsRead(it.ids || [it.id])} />
                  </div>
                </div>
              </div>
            ) : kind === 'unread' ? (
              <div key={key} onClick={() => openNotif(it)} style={{ padding: '9px 0', borderBottom: '1px solid var(--border-light)', cursor: 'pointer' }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 9 }}>
                  <span style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--accent-color)', flexShrink: 0, marginTop: 6 }} />
                  <span style={{ fontSize: 16, flexShrink: 0 }}>{getIcon(it.type)}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 650, fontSize: 13.5, color: 'var(--text-primary)' }}>{it.title}</div>
                    {it.body && <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{it.body}</div>}
                  </div>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0, marginTop: 2 }}>{timeAgo(it.created_at)}</span>
                </div>
              </div>
            ) : (
              <div key={key} onClick={() => {
                  // v1.105.182 — an Activity row that cannot be opened is a row that tells you
                  // something happened and then refuses to show you. Notes and visits carry
                  // their own deep link in metadata now; sessions keep the modal they had.
                  if (it.sessionId) return setVisitDetailSessionId(it.sessionId);
                  // The server sends this as `link` (routes/dashboard.js) — a trimmed set of
                  // deep-link keys, not the raw metadata blob. Reading `metadata` here found
                  // nothing, so the row became clickable and did nothing, which is the exact
                  // dead end this change exists to remove. The fallbacks are for older payloads.
                  const md = it.link || it.metadata || it.meta;
                  const d = typeof md === 'string' ? (() => { try { return JSON.parse(md); } catch { return null; } })() : md;
                  if (d && d.type && window.__handlePushNavigate) window.__handlePushNavigate(d);
                }}
                style={{ padding: '9px 0', borderBottom: '1px solid var(--border-light)', opacity: 0.6, cursor: 'pointer' }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 9 }}>
                  <span style={{ width: 7, flexShrink: 0 }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 500, fontSize: 13, color: 'var(--text-primary)' }}>{it.title}</div>
                    {it.message && <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{it.message}</div>}
                  </div>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0, marginTop: 2 }}>{timeAgo(it.timestamp)}</span>
                </div>
              </div>
            ))}
            {hasMore && (
              <div onClick={() => setNotificationsExpanded(!expanded)} style={{ textAlign: 'center', padding: '8px 0 2px', cursor: 'pointer', fontSize: 12, color: 'var(--role-color)', fontWeight: 600 }}>
                {expanded ? 'Show less' : `Show ${Math.min(combined.length, 12) - 3} more`}
              </div>
            )}
          </div>
        );
      })()}

      {/* Recently Completed — recently completed sessions (faded, expandable) */}
      {(() => {
        const completed = data?.recentlyCompleted || [];
        if (completed.length === 0) return null;
        const showAll = finishedExpanded || completed.length <= 2;
        const visible = showAll ? completed.slice(0, 5) : completed.slice(0, 2);
        return (
          <div style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 10 }}>
              Recently Completed ({completed.length})
            </div>
            <div style={{ position: 'relative' }}>
              {visible.map((s, idx) => {
                const svcLabel = (s.serviceType || '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
                const fadeOpacity = idx === 0 ? 1.0 : idx === 1 ? 0.85 : 0.7;
                return (
                  <div key={s.id || idx} onClick={() => setVisitDetailSessionId(s.id)}
                    style={{
                      marginBottom: 8, padding: '12px 16px', cursor: 'pointer', borderRadius: 12,
                      border: '2px solid var(--border-teal-light)', background: 'var(--bg-card)',
                      boxShadow: '0 1px 4px rgba(0,0,0,0.04)',
                      opacity: fadeOpacity, transition: 'opacity 0.3s',
                    }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                      <div style={{ flex: 1 }}>
                        <div style={{ fontWeight: 600, fontSize: 15, color: 'var(--text-primary)' }}>
                          {s.recipientName || 'Care Visit'}
                          {s.caregiverName ? ` with ${s.caregiverName}` : ''}
                        </div>
                        <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>
                          {TimezoneHelper.getDateLabel((s.date || '').split('T')[0], upcoming[0]?.timezone || TimezoneHelper.DEFAULT_TZ)} · {svcLabel} · {s.durationHours || 2}h
                        </div>
                        {s.visitSummary && (
                          <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 4, fontStyle: 'italic' }}>
                            "{s.visitSummary.length > 80 ? s.visitSummary.slice(0, 80) + '...' : s.visitSummary}"
                          </div>
                        )}
                        {s.conditionTags && s.conditionTags.length > 0 && (
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                            {s.conditionTags.map((tag, i) => (
                              <span key={i} style={{ background: 'var(--color-success-bg)', color: 'var(--color-success)', padding: '2px 8px', borderRadius: 10, fontSize: 11, fontWeight: 500 }}>{tag}</span>
                            ))}
                          </div>
                        )}
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
                        {s.hasReview ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                            {[1,2,3,4,5].map(star => (
                              <span key={star} style={{ fontSize: 14, color: star <= (s.reviewRating || 0) ? '#f59e0b' : 'var(--border-light)' }}>{'\u2605'}</span>
                            ))}
                          </div>
                        ) : s.caregiverId ? (
                          <button onClick={(e) => { e.stopPropagation(); setReviewSession(s); setReviewRating(0); setReviewComment(''); }}
                            style={{ padding: '6px 14px', borderRadius: 10, border: 'none', background: 'var(--role-color)', color: 'var(--text-on-primary)', fontSize: 12, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                            {'\u2605'} Leave Review
                          </button>
                        ) : (
                          <span style={{ padding: '4px 10px', borderRadius: 10, fontSize: 11, fontWeight: 600, background: 'var(--color-success-bg)', color: 'var(--color-success)' }}>Completed</span>
                        )}
                        <span style={{ fontSize: 12, color: 'var(--role-color)', fontWeight: 600 }}>View Details {'\u2192'}</span>
                      </div>
                    </div>
                  </div>
                );
              })}
              {!showAll && (
                <div onClick={() => setFinishedExpanded(true)} style={{
                  position: 'absolute', bottom: 0, left: 0, right: 0, height: 64, cursor: 'pointer',
                  background: 'linear-gradient(transparent 0%, var(--bg-primary) 100%)',
                  display: 'flex', alignItems: 'flex-end', justifyContent: 'center', paddingBottom: 4,
                }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-tertiary)' }}>
                    + {completed.length - 2} more &mdash; tap to expand
                  </span>
                </div>
              )}
              {showAll && completed.length > 2 && (
                <div onClick={() => setFinishedExpanded(false)} style={{
                  textAlign: 'center', padding: '4px 0', cursor: 'pointer',
                }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-tertiary)' }}>Show less</span>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* Time Proposals moved to top — see above Awaiting Caregiver */}

      {/* (v1.103.0) yellow unread-notifications banner removed — the Activity
          card under Next Up is the one acknowledgment point. */}

      {/* Recent Visit Photos */}
      {((data.recentPhotos && data.recentPhotos.length > 0) || (data.hubRecipients && data.hubRecipients.length > 0)) && (
        <div className="card" data-testid="care-photos-card">
          <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <span><span className="card-icon">📸</span>Care photos</span>
            {data.hubRecipients && data.hubRecipients.length > 0
              ? <AddCarePhoto hubRecipients={data.hubRecipients} onAdded={fetchDashboard} />
              : <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>{data.recentPhotos.length} photo{data.recentPhotos.length !== 1 ? 's' : ''}</span>}
          </div>
          {(!data.recentPhotos || data.recentPhotos.length === 0) && (
            <div style={{ fontSize: 13, color: 'var(--text-secondary)', padding: '4px 0 8px' }}>
              Add a photo and it can show on {data.hubRecipients[0].firstName}'s screen.
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(100px, 1fr))', gap: 8, padding: '4px 0' }}>
            {data.recentPhotos.map((p, i) => (
              <div key={p.id || i} style={{ position: 'relative', borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border-color)', cursor: 'pointer' }}
                onClick={() => setLightboxPhoto(p)}>
                <img src={p.photoUrl} alt={p.caption || 'Visit photo'}
                  style={{ width: '100%', height: 90, objectFit: 'cover', display: 'block' }} />
                <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, background: 'linear-gradient(transparent, rgba(0,0,0,0.6))', padding: '12px 6px 4px', color: 'var(--text-on-primary)', fontSize: 10, lineHeight: 1.3 }}>
                  {p.caregiverName}
                </div>
                {p.showOnHub && (
                  <div title="On their screen" style={{ position: 'absolute', top: 4, right: 4, background: '#1b6b5a', color: '#fff', fontSize: 10, fontWeight: 700, borderRadius: 6, padding: '2px 6px' }}>On screen</div>
                )}
              </div>
            ))}
          </div>
          {data.recentPhotos && data.recentPhotos.length > 0 && (
            <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 6, textAlign: 'center' }}>
              {data.hubRecipients && data.hubRecipients.length > 0
                ? `Tap a photo to show it on ${data.hubRecipients[0].firstName}'s screen, move it, or delete it`
                : 'Tap a photo to see it, move it to a visit, or delete it'}
            </div>
          )}
        </div>
      )}

      {/* Photo lightbox */}
      {lightboxPhoto && (
        <div onClick={() => setLightboxPhoto(null)} style={{
          position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', display: 'flex',
          alignItems: 'center', justifyContent: 'center', zIndex: 2000, cursor: 'pointer', flexDirection: 'column',
        }}>
          <div style={{ position: 'relative', maxWidth: '90vw', maxHeight: '80vh' }}>
            <img src={lightboxPhoto.photoUrl} alt={lightboxPhoto.caption || 'Visit photo'}
              style={{ maxWidth: '90vw', maxHeight: '78vh', borderRadius: 8, objectFit: 'contain' }} />
            <button onClick={(e) => { e.stopPropagation(); setLightboxPhoto(null); }} style={{
              position: 'absolute', top: -12, right: -12, width: 32, height: 32,
              background: 'var(--bg-surface)', color: 'var(--text-primary)', border: 'none', borderRadius: '50%',
              fontSize: 18, cursor: 'pointer', fontWeight: 700,
            }}>×</button>
          </div>
          <div style={{ color: 'var(--text-on-primary)', marginTop: 10, textAlign: 'center', maxWidth: '80vw' }}>
            {lightboxPhoto.caption && <div style={{ fontSize: 14, marginBottom: 4 }}>{lightboxPhoto.caption}</div>}
            <div style={{ fontSize: 12, opacity: 0.7 }}>
              {lightboxPhoto.caregiverName} • {lightboxPhoto.sessionDate ? new Date(lightboxPhoto.sessionDate + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : ''}
            </div>
            {lightboxPhoto.sessionId && (
              <div onClick={(e) => { e.stopPropagation(); setLightboxPhoto(null); setVisitDetailSessionId(lightboxPhoto.sessionId); }}
                style={{ fontSize: 12, color: 'var(--role-color)', cursor: 'pointer', marginTop: 6, fontWeight: 600 }}>
                View visit details →
              </div>
            )}
            {/* v1.137.0 — move a saved photo to a visit, or delete it, right here (Pete, 11/20). */}
            <PhotoActions photo={lightboxPhoto} hubRecipients={data.hubRecipients}
              onChanged={(o) => { if (!(o && o.keepOpen)) setLightboxPhoto(null); fetchDashboard(); }} />
          </div>
        </div>
      )}

      {/* (v1.103.0) old bottom Recent Activity card removed — merged into the Activity card under Next Up. */}

      {/* Restore dismissed tiles — only when a tile is actually hidden right now
          (stale entries from previous days linger in localStorage and shouldn't show the pill) */}
      {Object.values(dismissedTiles).some(v => v === todayLocal()) && (
        <div style={{ textAlign: 'center', marginTop: 12, marginBottom: 12 }}>
          <button onClick={restoreTiles} style={{
            background: 'var(--bg-primary)', border: '1px solid var(--border-color)', color: 'var(--text-secondary)', fontSize: 13,
            cursor: 'pointer', padding: '8px 20px', borderRadius: 8, fontWeight: 600,
          }}>
            ↩ Restore hidden sections
          </button>
        </div>
      )}

      {/* Inline Analytics (collapsible) */}
      {analyticsData && (() => {
        const totals = analyticsData.totals || {};
        const cgStats = analyticsData.caregiverStats || [];
        const serviceBreakdown = analyticsData.serviceBreakdown || [];
        const serviceLabels = { meals: 'Meals', rides: 'Rides', companion: 'Companion', companionship: 'Companion', personal_care: 'Personal Care', meal_prep: 'Meal Prep', transportation: 'Transport', health_wellness: 'Health', full_day: 'Full Day' };
        return (
          <div className="card" style={{ marginTop: 0 }}>
            <div className="card-header" onClick={() => setAnalyticsOpen(!analyticsOpen)}
              style={{ cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span><span className="card-icon">📊</span>Care Analytics</span>
              <span style={{ fontSize: 12, color: 'var(--text-muted)', transition: 'transform 0.2s', display: 'inline-block', transform: analyticsOpen ? 'rotate(180deg)' : 'rotate(0deg)' }}>▼</span>
            </div>
            {data && data.spend30 && <Spend30 s={data.spend30} />}
            {!analyticsOpen ? (
              <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 13, color: 'var(--text-secondary)', marginTop: 8 }}>
                <span><strong>{totals.sessions}</strong> sessions</span>
                <span><strong>{totals.hours}</strong> hours</span>
                <span><strong>${totals.spend}</strong> spent</span>
                <span><strong>{cgStats.length}</strong> caregivers</span>
              </div>
            ) : (
              <div style={{ marginTop: 12 }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8, marginBottom: 16 }}>
                  {[
                    { icon: '📅', val: totals.sessions, label: 'Total Sessions' },
                    { icon: '⏱️', val: totals.hours, label: 'Total Hours' },
                    { icon: '💰', val: `$${totals.spend}`, label: 'Total Spend' },
                    { icon: '🤝', val: cgStats.length, label: 'Caregivers' },
                  ].map((s, i) => (
                    <div key={i} style={{ background: 'var(--bg-elevated)', borderRadius: 8, padding: '10px 12px', textAlign: 'center' }}>
                      <div style={{ fontSize: 18 }}>{s.icon}</div>
                      <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--role-color)' }}>{s.val}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{s.label}</div>
                    </div>
                  ))}
                </div>
                {/* Service breakdown */}
                {serviceBreakdown.length > 0 && (
                  <div style={{ marginBottom: 12 }}>
                    <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--text-primary)', marginBottom: 6 }}>Service Breakdown</div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {serviceBreakdown.map((s, i) => (
                        <span key={i} style={{ padding: '4px 10px', borderRadius: 12, background: 'var(--bg-highlight)', color: 'var(--role-color)', fontSize: 12, fontWeight: 500 }}>
                          {serviceLabels[s.serviceType] || s.serviceType}: {s.count}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {/* Caregiver utilization */}
                {cgStats.length > 0 && (
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--text-primary)', marginBottom: 6 }}>Caregiver Utilization</div>
                    {cgStats.map((cg, i) => {
                      const maxS = Math.max(...cgStats.map(c => c.sessions), 1);
                      return (
                        <div key={i} style={{ marginBottom: 8 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 2 }}>
                            <span style={{ fontWeight: 600 }}>{cg.name}</span>
                            <span style={{ color: 'var(--text-tertiary)' }}>{cg.sessions} sessions · {cg.hours}h{cg.rating > 0 ? ` · ⭐ ${cg.rating}` : ''}</span>
                          </div>
                          <div style={{ height: 6, background: 'var(--badge-muted-bg)', borderRadius: 3, overflow: 'hidden' }}>
                            <div style={{ height: '100%', width: `${Math.round(cg.sessions / maxS * 100)}%`, background: 'var(--role-color)', borderRadius: 3 }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })()}
      {/* Cancel Confirmation Modal — shared with Schedule via CancelSessionModal (v1.105.117) */}
      {cancellingId && (() => {
        const s = upcoming.find(x => x.id === cancellingId);
        if (!s) return null;
        return (
          <CancelSessionModal
            sessionId={cancellingId}
            dateISO={(s.date || '').split('T')[0]}
            time={s.time}
            timezone={s.timezone || (data && data.timezone)}
            caregiverName={s.caregiverName}
            recipientName={s.recipientName}
            onClose={() => setCancellingId(null)}
            onCancelled={(d) => {
              setCancellingId(null);
              fetchDashboard();
              if (d && d.canReview) setReviewSession(d.session);
            }}
          />
        );
      })()}

      {/* ─── Change a visit (family asking) — v1.124.0: the shared sheet, with a Day field ─── */}
      {timeChangeModal && (
        <ChangeVisitSheet session={timeChangeModal.session} role="family"
          onClose={() => setTimeChangeModal(null)} onDone={() => fetchDashboard()} />
      )}

      {/* ─── Acknowledge Time Change Modal (reviewing caregiver's proposal) ─── */}
      {timeChangeProposal && (() => {
        const p = timeChangeProposal;
        const s = p.session;
        const proposedByCaregiver = p.proposed_by === 'caregiver';
        return (
          <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
            <div style={{ background: 'var(--bg-surface)', borderRadius: 14, padding: 24, width: 420, maxWidth: '90vw' }}>
              <h3 style={{ margin: '0 0 8px', fontSize: 17, color: 'var(--color-purple)' }}>⏰ Time Change Request</h3>
              {/* v1.123.0 — the change in words first, then Was/New windows (TimeChangeSummary). */}
              <TimeChangeSummary proposal={p} session={s} proposerName={p.proposer_name} />
              {/* v1.171.0 — a gap next to a back-to-back visit, and the offer to ask that caregiver. */}
              {proposedByCaregiver && <CoverageAsk sessionId={s.id} proposalId={p.id} recipientName={s.recipientName} onChange={setTcAskNeighbor} />}
              {p.reason && (
                <div style={{ padding: '8px 10px', background: 'var(--bg-neutral)', borderRadius: 8, marginBottom: 12, fontSize: 12, color: 'var(--text-primary)', fontStyle: 'italic' }}>
                  "{p.reason}"
                </div>
              )}
              {/* Policy disclosure for family reviewing caregiver's proposal */}
              {proposedByCaregiver && p.is_within_24h === 1 && (
                <div style={{ padding: '8px 10px', background: 'var(--color-purple-bg)', borderRadius: 8, marginBottom: 14, fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                  <strong style={{ color: 'var(--color-purple)' }}>Late change policy:</strong> This change was requested within 24 hours of the session. You may cancel at no charge and leave a review if you prefer to decline.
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
                    if (r?.ok) { try { window.dispatchEvent(new Event('inplace:attention-stale')); } catch {}  showToast('Time change declined — keeping original time', 'info'); setTimeChangeProposal(null); fetchDashboard(); }
                  } catch {}
                  setTcRespondLoading(false);
                }}
                  style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid var(--color-error)', background: 'var(--bg-surface)', color: 'var(--color-error)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                  Decline
                </button>
                {/* Cancel with review (only if caregiver proposed within 24h) */}
                {proposedByCaregiver && p.is_within_24h === 1 && (
                  <button disabled={tcRespondLoading} onClick={async () => {
                    setTcRespondLoading(true);
                    try {
                      const r = await apiFetch(`/api/sessions/${s.id}/time-change/${p.id}/respond`, {
                        method: 'PUT', body: JSON.stringify({ action: 'cancel_with_review' }),
                      });
                      if (r?.ok) { try { window.dispatchEvent(new Event('inplace:attention-stale')); } catch {} 
                        const d = await r.json();
                        showToast('Session cancelled — no charge', 'info');
                        setTimeChangeProposal(null);
                        if (d.canReview && d.cancelledCaregiverId) {
                          setReviewSession({ id: s.id, caregiverId: d.cancelledCaregiverId, caregiverName: s.caregiverName, recipientName: s.recipientName, date: s.date });
                        }
                        fetchDashboard();
                      } else {
                        // v1.105.37 — silence here let the family believe the session was
                        // cancelled while it stayed booked and billable.
                        const d = await r?.json().catch(() => ({}));
                        showToast((d && d.error) || 'That did not go through — the session is still booked', 'error');
                      }
                    } catch {
                      showToast('That did not go through — the session is still booked', 'error');
                    }
                    setTcRespondLoading(false);
                  }}
                    style={{ padding: '8px 14px', borderRadius: 8, border: 'none', background: 'var(--color-error)', color: 'var(--text-on-primary)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                    Cancel + Review
                  </button>
                )}
                {/* Accept the new time */}
                <button disabled={tcRespondLoading} onClick={async () => {
                  setTcRespondLoading(true);
                  try {
                    const r = await apiFetch(`/api/sessions/${s.id}/time-change/${p.id}/respond`, {
                      method: 'PUT', body: JSON.stringify({ action: 'accept', ...(tcAskNeighbor === false ? { askNeighbor: false } : {}) }),
                    });
                    if (r?.ok) {
                      try { window.dispatchEvent(new Event('inplace:attention-stale')); } catch {}
                      const d = await r.json().catch(() => ({}));
                      // v1.171.0 — say who else was asked, so the next card isn't a surprise.
                      const asked = (d && d.coverageAsked) || [];
                      showToast(asked.length ? `New time accepted. Asked ${asked.map((a) => a.firstName).join(' and ')} to cover the gap.` : 'New time accepted!', 'success');
                      setTimeChangeProposal(null); fetchDashboard();
                    }
                  } catch {}
                  setTcRespondLoading(false);
                }}
                  style={{ padding: '8px 14px', borderRadius: 8, border: 'none', background: 'var(--color-purple)', color: 'var(--text-on-primary)', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
                  Accept New Time
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Visit Detail Modal */}
      {/* v1.156.1 — the Hub consent, opened from the agent's Needs-you card */}
      {dropInSheet && typeof HubDropInSettings !== 'undefined' && (
        <div data-testid="dropin-sheet" onClick={() => setDropInSheet(null)}
          style={{ position: 'fixed', inset: 0, zIndex: 2100, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div onClick={(e) => e.stopPropagation()}
            style={{ background: 'var(--bg-surface)', borderRadius: 14, padding: '14px 16px 18px', width: 'min(520px, 100%)', maxHeight: '88vh', overflowY: 'auto', boxSizing: 'border-box' }}>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="button" onClick={() => setDropInSheet(null)} aria-label="Close" style={{ background: 'none', border: 'none', fontSize: 22, cursor: 'pointer', color: 'var(--text-muted)' }}>{'\u00d7'}</button>
            </div>
            <HubDropInSettings recipientId={dropInSheet} name={null}
              signOnly onDone={() => { setDropInSheet(null); fetchDashboard(); }} />
          </div>
        </div>
      )}
      {taskSheet && (
        <CareTaskCheckSheet occ={taskSheet.occ} group={taskSheet.group}
          onClose={() => setTaskSheet(null)} onDone={() => fetchCareTasks()} />
      )}
      {showTaskCreate && (
        <CareTaskQuickCreate recipients={data?.careRecipients || []}
          onClose={() => setShowTaskCreate(false)} onCreated={() => fetchCareTasks()} />
      )}
      {showLogVisit && typeof LogVisitSheet !== 'undefined' && (
        <LogVisitSheet recipients={data?.careRecipients || []}
          presetRecipientId={showLogVisit.recipientId} position={showLogVisit.position}
          onClose={() => setShowLogVisit(null)}
          onSaved={() => { setVisitsToday((prev) => [...prev, showLogVisit.recipientId]); fetchDashboard(); }} />
      )}
      {eventSheet && (
        <CareEventSheet ev={eventSheet} canManage={!!eventSheet.canManage}
          onClose={() => setEventSheet(null)} onChanged={() => fetchCareEvents()}
          onEdit={() => { setEventEditing(eventSheet); setEventSheet(null); }} />
      )}
      {eventEditing && (
        <CareEventFormModal recipientId={eventEditing.care_recipient_id}
          recipientFirstName={eventEditing.recipientFirstName} timezone={eventEditing.timezone}
          existing={eventEditing}
          onClose={() => setEventEditing(null)} onSaved={() => fetchCareEvents()} />
      )}
      {visitDetailSessionId && (
        <VisitDetailModal sessionId={visitDetailSessionId} role="family" onClose={() => setVisitDetailSessionId(null)} onRefresh={() => fetchDashboard()} onTimeChange={(session, isReview) => {
          if (isReview) {
            // Fetch and show the pending proposal
            apiFetch(`/api/sessions/${session.id}/time-change`).then(r => r?.ok && r.json().then(d => {
              setTimeChangeProposal({ ...d.proposal, session: { id: session.id, recipientName: session.recipient_name, caregiverName: session.caregiver_name, durationHours: session.duration_hours, time: session.scheduled_time, date: session.scheduled_date } });
            })).catch(() => {});
          } else {
            const s = { id: session.id, recipientName: session.recipient_name, caregiverName: session.caregiver_name, durationHours: session.duration_hours, time: session.scheduled_time, date: session.scheduled_date, status: session.status };
            setTimeChangeModal({ sessionId: session.id, session: s });
          }
        }} />
      )}

      {/* Review Modal — works for both post-session and late-cancel reviews */}
      {reviewSession && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
          <div style={{ background: 'var(--bg-surface)', borderRadius: 16, padding: 28, width: 420, maxWidth: '90vw' }}>
            <div style={{ textAlign: 'center', marginBottom: 16 }}>
              <div style={{ fontSize: 36, marginBottom: 8 }}>{'\u2B50'}</div>
              <h3 style={{ margin: '0 0 6px', fontSize: 20, fontWeight: 700, color: 'var(--text-primary)' }}>
                How was {reviewSession.caregiverName || reviewSession.caregiver_name || 'your caregiver'}?
              </h3>
              <p style={{ fontSize: 13, color: 'var(--text-tertiary)', margin: 0 }}>
                {(reviewSession.recipientName || reviewSession.recipient_first_name) ? `Care visit with ${reviewSession.recipientName || reviewSession.recipient_first_name}` : 'Your recent care visit'}
                {(reviewSession.date || reviewSession.scheduled_date) ? ` on ${reviewSession.date || reviewSession.scheduled_date}` : ''}
              </p>
            </div>
            <div style={{ display: 'flex', gap: 10, marginBottom: 16, justifyContent: 'center' }}>
              {[1, 2, 3, 4, 5].map(star => (
                <button key={star} onClick={() => setReviewRating(star)}
                  style={{ fontSize: 36, background: 'none', border: 'none', cursor: 'pointer', color: star <= reviewRating ? '#f59e0b' : 'var(--border-light)', transition: 'transform 0.15s', transform: star <= reviewRating ? 'scale(1.15)' : 'scale(1)' }}>
                  {'\u2605'}
                </button>
              ))}
            </div>
            {reviewRating > 0 && (
              <div style={{ textAlign: 'center', fontSize: 13, color: 'var(--role-color)', fontWeight: 600, marginBottom: 12 }}>
                {reviewRating === 5 ? 'Excellent!' : reviewRating === 4 ? 'Great!' : reviewRating === 3 ? 'Good' : reviewRating === 2 ? 'Fair' : 'Poor'}
              </div>
            )}
            <textarea value={reviewComment} onChange={e => setReviewComment(e.target.value)}
              placeholder="Tell us more about your experience (optional)..."
              style={{ width: '100%', padding: '10px 14px', borderRadius: 10, border: '1px solid var(--border-color)', fontSize: 14, minHeight: 80, resize: 'vertical', marginBottom: 16, fontFamily: 'inherit', boxSizing: 'border-box' }} />

            <div style={{ display: 'flex', gap: 10 }}>
              <button onClick={() => { setReviewSession(null); setReviewRating(0); setReviewComment(''); setTipAmount(0); setTipCustom(''); setTipReason(''); }}
                style={{ flex: 1, padding: '12px 16px', borderRadius: 10, border: '1px solid var(--border-color)', background: 'var(--bg-surface)', fontSize: 14, fontWeight: 600, cursor: 'pointer', color: 'var(--text-secondary)' }}>
                Not Now
              </button>
              <button onClick={handleReview} disabled={!reviewRating || reviewLoading}
                style={{ flex: 1, padding: '12px 16px', borderRadius: 10, border: 'none', background: (!reviewRating || reviewLoading) ? 'var(--border-light)' : 'var(--role-color)', color: 'var(--text-on-primary)', fontSize: 14, fontWeight: 700, cursor: (!reviewRating || reviewLoading) ? 'default' : 'pointer' }}>
                {reviewLoading ? 'Submitting...' : 'Submit Review'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

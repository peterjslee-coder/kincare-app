// ─── v1.171.0 — "This leaves Mom alone 3:00–5:00 PM · Also ask Kay to start at 3:00 PM" ───
//
// Pete, 12/1 (43f7c9a6), mockup approved the same day. Shown under a caregiver's time change
// while the family decides. It reads what accepting would leave uncovered next to a back-to-back
// visit (GET /api/sessions/:id/time-change → coverage) and offers, ticked, to ask that caregiver
// to close the gap. The answer travels with Accept as `askNeighbor`; the server does the asking
// (routes/sessions.js, askForCoverage). Nothing renders when there's no gap.
const CoverageAsk = window.CoverageAsk = ({ sessionId, proposalId, recipientName, onChange }) => {
  const [gaps, setGaps] = useState([]);
  const [ask, setAsk] = useState(true);
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const r = await apiFetch(`/api/sessions/${sessionId}/time-change`);
        if (!r || !r.ok) return;
        const d = await r.json();
        if (!live) return;
        const same = d.proposal && (!proposalId || d.proposal.id === proposalId);
        setGaps(same && Array.isArray(d.coverage) ? d.coverage : []);
      } catch { /* no box: accepting still works, it just won't ask anyone */ }
    })();
    return () => { live = false; };
  }, [sessionId, proposalId]);
  useEffect(() => { if (onChange) onChange(gaps.length ? ask : null); }, [ask, gaps.length]);
  if (!gaps.length) return null;

  const clock = (t) => (typeof TimeChange !== 'undefined' ? TimeChange.clock(TimeChange.toMin(t)) : t);
  const who = (recipientName || 'Your loved one').split(' ')[0];
  const g0 = gaps[0];
  const names = gaps.map((g) => g.firstName).join(' and ');
  return (
    <div data-testid="coverage-ask" style={{ borderRadius: 12, border: '1px solid var(--color-warning)', background: 'var(--color-warning-bg)', padding: 12, margin: '0 0 12px', display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--text-primary)' }}>
        {'⏰'} This leaves {who} alone {gaps.map((g) => `${clock(g.gapStart)}–${clock(g.gapEnd)}`).join(' and ')}
      </div>
      {gaps.map((g) => (
        <div key={g.sessionId + g.side} style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
          {g.firstName}{'’'}s visit is now {clock(g.nowTime)}{'–'}{clock(g.nowEnd)}.
        </div>
      ))}
      <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: 10, borderRadius: 10, background: 'var(--bg-surface)', border: `2px solid ${ask ? 'var(--color-success)' : 'var(--border-color)'}`, cursor: 'pointer' }}>
        <input type="checkbox" checked={ask} onChange={(e) => setAsk(e.target.checked)} data-testid="coverage-ask-box"
          style={{ width: 20, height: 20, margin: '1px 0 0', flexShrink: 0, accentColor: 'var(--color-success)' }} />
        <span style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>
            {gaps.map((g) => (g.side === 'after'
              ? `Also ask ${g.firstName} to start at ${clock(g.askTime)}`
              : `Also ask ${g.firstName} to stay until ${clock(g.gapEnd)}`)).join('; ')}
          </span>
          <span style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
            {gaps.length === 1
              ? `${g0.firstName}’s visit would be ${clock(g0.askTime)}–${clock(g0.askEnd)} at the same rate. ${g0.firstName} decides; until then the visit stays as it is.`
              : `Same rate. ${names} each decide; until then their visits stay as they are.`}
            {' '}If {gaps.length === 1 ? g0.firstName : 'either'} says no, you{'’'}ll get a card to fill the gap.
          </span>
        </span>
      </label>
      {!ask && <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Accepting will leave the gap. You can request care for it afterwards.</div>}
    </div>
  );
};

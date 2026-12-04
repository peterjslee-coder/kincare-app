// ─── v1.173.0 — PayTrail: where each visit's money is ───
//
// Pete, 12/3: Kay said she'd only been paid for one visit. Every visit was paid; Stripe had
// put several into one bank deposit, and nobody — Pete or Kay — could see that. This draws
// the same answer for both of them, live from Stripe:
//   visit → sent to her Stripe account → on the way → in her bank (on a date)
// and lists the bank deposits themselves, so "one deposit, four visits" is plain to see.
//
// audience: 'admin' (Pete, in People) or 'caregiver' (her own Payments tab). Same data,
// "her" vs "your".

const PT_STATE = {
  in_bank:       { color: 'var(--color-success)', bg: 'var(--color-success-bg)', admin: 'In their bank',              cg: 'In your bank' },
  on_the_way:    { color: 'var(--color-info)', bg: 'var(--color-info-bg)', admin: 'On the way to their bank',   cg: 'On the way to your bank' },
  available:     { color: 'var(--text-secondary)', bg: 'var(--bg-surface)', admin: 'In their Stripe balance',    cg: 'In your Stripe balance' },
  held:          { color: 'var(--text-secondary)', bg: 'var(--bg-surface)', admin: 'In Stripe, not released yet', cg: 'In Stripe, not released yet' },
  sent:          { color: 'var(--text-secondary)', bg: 'var(--bg-surface)', admin: 'Sent to their Stripe account', cg: 'Sent to your Stripe account' },
  payout_failed: { color: 'var(--color-error)', bg: 'var(--color-error-bg)', admin: 'Bank deposit failed',      cg: 'Bank deposit failed' },
  reversed:      { color: 'var(--color-error)', bg: 'var(--color-error-bg)', admin: 'Refunded to the family',   cg: 'Refunded to the family' },
};

// "2026-11-27" (a care-location date) → "Nov 27" without letting a time zone move the day.
const ptDay = (ymd) => {
  if (!ymd) return '';
  const [y, m, d] = String(ymd).slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
};
const ptUsd = (c) => '$' + ((c || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const PayTrailChip = ({ item, audience }) => {
  const s = PT_STATE[item.state] || PT_STATE.sent;
  const when = item.date ? ptDay(item.date) : '';
  let suffix = '';
  if (item.state === 'in_bank' && when) suffix = ` · ${when}`;
  else if (item.state === 'on_the_way' && when) suffix = ` · arrives ${when}`;
  else if (item.state === 'held' && when) suffix = ` · releases ${when}`;
  else if (item.state === 'available') suffix = ' · goes out with the next deposit';
  return (
    <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: 10, fontSize: 11, fontWeight: 600, color: s.color, background: s.bg }}>
      {(audience === 'admin' ? s.admin : s.cg) + suffix}
    </span>
  );
};

// A worked visit with no money behind it, explained from our own payment status.
const ptNoMoney = (v, audience) => {
  const her = audience === 'admin' ? 'their' : 'your';
  if (v.status === 'in_progress') return 'Visit still in progress';
  if (v.paymentStatus === 'authorized') return "Family's card is held — charged after check-out";
  if (v.paymentStatus === 'paid') return audience === 'admin' ? 'Marked paid, but no payment to their Stripe account found' : 'Marked paid — ask InPlace if you don’t see it';
  if (v.paymentStatus === 'failed') return "The family's card was declined — InPlace is on it";
  if (v.paymentStatus === 'waived') return 'No charge for this visit';
  return `Not charged yet — nothing sent to ${her} account`;
};

const PayTrail = ({ userId, audience = 'caregiver' }) => {
  const [data, setData] = React.useState(null);
  const [err, setErr] = React.useState(null);
  const [loading, setLoading] = React.useState(false);
  const [showAll, setShowAll] = React.useState(false);
  const url = audience === 'admin' ? `/api/admin/users/${userId}/pay-trail` : '/api/payments/pay-trail';

  const load = React.useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      const res = await apiFetch(url);
      if (res?.ok) setData(await res.json());
      else { const d = res ? await res.json().catch(() => ({})) : {}; setErr(d.error || 'Couldn’t load payments'); }
    } catch { setErr('Network error'); }
    setLoading(false);
  }, [url]);
  React.useEffect(() => { load(); }, [load]);

  const muted = { fontSize: 12, color: 'var(--text-muted)' };
  if (!data && loading) return <div style={muted}>Checking with Stripe…</div>;
  if (err) return <div style={{ ...muted, color: 'var(--color-error)' }}>{err} <button onClick={load} style={{ marginLeft: 6, fontSize: 12, background: 'none', border: 'none', color: 'var(--role-color)', cursor: 'pointer', textDecoration: 'underline' }}>Try again</button></div>;
  if (!data) return null;

  if (!data.connected) {
    const msg = {
      demo: 'Demo account — no real money.',
      not_caregiver: 'Not a caregiver account.',
      no_stripe_account: audience === 'admin' ? 'No Stripe account connected yet, so no money can reach them.' : 'Connect Stripe below so InPlace can pay you.',
    }[data.reason] || 'No payment account.';
    return <div style={muted}>{msg}</div>;
  }

  const her = audience === 'admin' ? 'their' : 'your';
  const visits = data.visits || [];
  const shown = showAll ? visits : visits.slice(0, 8);
  const deposits = (data.payouts || []);
  const sched = data.account?.schedule;
  const schedText = sched ? (sched.interval === 'daily' ? `daily, ${sched.delay_days || 2}-day rolling` : sched.interval === 'weekly' ? `weekly on ${sched.weekly_anchor}` : sched.interval === 'monthly' ? 'monthly' : sched.interval) : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* Where it lands */}
      <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
        {data.account?.bank && <div>Deposits go to <strong>{data.account.bank.name || 'bank'}{data.account.bank.last4 ? ` ••${data.account.bank.last4}` : ''}</strong>{schedText ? ` · ${schedText}` : ''}</div>}
        {data.account && !data.account.payoutsEnabled && <div style={{ color: 'var(--color-error)', fontWeight: 600 }}>Stripe has paused deposits to {her} bank{data.account.disabledReason ? ` (${data.account.disabledReason.replace(/[._]/g, ' ')})` : ''}.</div>}
        {data.balance && <div>In Stripe now: <strong>{ptUsd(data.balance.pendingCents)}</strong> still clearing · <strong>{ptUsd(data.balance.availableCents)}</strong> ready for the next deposit</div>}
        <div style={muted}>Stripe often puts several visits into <strong>one</strong> bank deposit, so one line on {her} bank statement can cover more than one visit.</div>
      </div>

      {/* Per visit */}
      <div>
        <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.4, color: 'var(--text-secondary)', marginBottom: 6 }}>Each visit</div>
        {!visits.length && <div style={muted}>No completed visits yet.</div>}
        {shown.map((v) => (
          <div key={v.id} style={{ padding: '8px 0', borderBottom: '1px solid var(--border-color)' }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>
              {ptDay(v.date)}{v.recipientName ? ` · ${v.recipientName}` : ''}
            </div>
            {v.items.length ? v.items.map((it, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', minWidth: 70 }}>{ptUsd(it.netCents)}</span>
                {it.kind === 'tip' && <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>tip</span>}
                <PayTrailChip item={it} audience={audience} />
              </div>
            )) : <div style={{ ...muted, marginTop: 4 }}>{ptNoMoney(v, audience)}</div>}
          </div>
        ))}
        {visits.length > 8 && (
          <button onClick={() => setShowAll(!showAll)} style={{ marginTop: 6, fontSize: 12, background: 'none', border: 'none', color: 'var(--role-color)', cursor: 'pointer', padding: 0 }}>
            {showAll ? 'Show fewer' : `Show all ${visits.length} visits`}
          </button>
        )}
        {(data.other || []).length > 0 && (
          <div style={{ marginTop: 8 }}>
            <div style={{ ...muted, marginBottom: 4 }}>Other payments (not tied to a visit)</div>
            {data.other.map((it, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                <span style={{ fontSize: 13, fontWeight: 600, minWidth: 70 }}>{ptUsd(it.netCents)}</span>
                <span style={muted}>{ptDay(it.sentAt)}{it.description ? ` · ${it.description}` : ''}</span>
                <PayTrailChip item={it} audience={audience} />
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Bank deposits */}
      <div>
        <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.4, color: 'var(--text-secondary)', marginBottom: 6 }}>Bank deposits</div>
        {!deposits.length && <div style={muted}>No bank deposits yet. A new Stripe account's first deposit usually waits about a week.</div>}
        {deposits.map((p, i) => (
          <div key={p.id || i} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '6px 0', borderBottom: '1px solid var(--border-color)', fontSize: 13 }}>
            <span>{ptDay(p.arrivalDate)}</span>
            <span style={{ fontWeight: 600 }}>{ptUsd(p.amountCents)}</span>
            <span style={{ fontSize: 12, color: p.status === 'paid' ? 'var(--color-success)' : p.status === 'failed' || p.status === 'canceled' ? 'var(--color-error)' : 'var(--color-info)' }}>
              {p.status === 'paid' ? 'Arrived' : p.status === 'in_transit' ? 'On the way' : p.status === 'pending' ? 'Starting' : p.status}
            </span>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={muted}>From Stripe {data.checkedAt ? new Date(data.checkedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''}</span>
        <button onClick={load} disabled={loading} style={{ fontSize: 12, padding: '4px 10px', borderRadius: 6, border: '1px solid var(--border-color)', background: 'var(--bg-surface)', color: 'var(--text-primary)', cursor: 'pointer' }}>
          {loading ? 'Checking…' : 'Refresh'}
        </button>
      </div>
    </div>
  );
};

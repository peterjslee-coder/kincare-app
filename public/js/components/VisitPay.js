// ─── v1.174.0 — How your visits are paid ───
//
// Pete, 12/3: "bank payments as the default ... require a credit card for authorization that
// holds in case the bank account bounces." "As soon as there's a bank account linked, it's
// default payment without permission unless specifically authorized by that person." And:
// "tell them in onboarding that until they have a bank account, they're paying that extra fee."
//
// One card, used in onboarding (CareRecipients WizardStep3) and on Payments (FamilyPayments).
// The numbers come from the server's visitPay summary; the example fee is the same gross-up the
// server charges (utils/pricing visitCardFeeCents) — tests/visitCardFee.test.js pins the two.

const visitCardFeeCentsClient = window.visitCardFeeCentsClient = (amountCents) => {
  const a = Math.max(0, Math.round(Number(amountCents) || 0));
  if (!a) return 0;
  return Math.ceil((a + 30) / (1 - 0.029)) - a;
};

const VisitPayCard = window.VisitPayCard = ({ onAddMethod, adding, compact }) => {
  const [vp, setVp] = useState(null);
  const [saving, setSaving] = useState(false);

  const load = () => apiFetch('/api/payments/family/status').then(async (r) => {
    if (r?.ok) { const d = await r.json(); setVp(d.visitPay || null); }
  }).catch(() => {});
  useEffect(() => { load(); }, []);

  const setPreference = async (preference) => {
    if (preference === 'card') {
      const fee = vp?.card?.funding === 'credit'
        ? ' Visits paid by credit card include the card fee (2.9% + 30¢ of each visit).'
        : '';
      if (!window.confirm(`Pay your visits with your card instead of your bank?${fee}`)) return;
    }
    setSaving(true);
    try {
      const r = await apiFetch('/api/payments/family/visit-pay-preference', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preference }),
      });
      if (r?.ok) await load();
      else if (typeof showToast === 'function') showToast('Could not save that. Please try again.', 'error');
    } catch { if (typeof showToast === 'function') showToast('Could not save that. Please try again.', 'error'); }
    setSaving(false);
  };

  if (!vp) return null;
  const exampleVisit = 21120; // an 8-hour visit at $22/h with the 20% fee
  const exampleFee = visitCardFeeCentsClient(exampleVisit);
  const money = (c) => `$${(c / 100).toFixed(2)}`;
  const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : '');
  const bankLabel = vp.bank ? `${cap(vp.bank.brand) || 'Bank'} ending ${vp.bank.last4}` : null;
  const cardLabel = vp.card ? `${cap(vp.card.brand) || 'Card'}${vp.card.last4 ? ` ending ${vp.card.last4}` : ''}` : null;
  const paysByBank = vp.paysWith === 'bank';
  const creditOnly = !vp.hasBank && vp.card && vp.card.funding === 'credit';

  const box = (highlight) => ({
    background: 'var(--bg-card)', border: highlight ? '2px solid var(--role-color)' : '1px solid var(--border-color, #e5e7eb)',
    borderRadius: 12, padding: compact ? 12 : 16, display: 'flex', flexDirection: 'column', gap: 8,
  });
  const pill = (strong) => ({
    fontSize: 12, fontWeight: 700, borderRadius: 999, padding: '3px 10px',
    color: strong ? 'var(--role-color-dark, #0f4238)' : 'var(--text-primary)',
    background: strong ? 'var(--role-color-light, #e0f2e9)' : 'var(--bg-primary)',
  });
  const linkBtn = {
    background: 'none', border: 'none', padding: '6px 0', color: 'var(--role-text, var(--role-color))',
    fontSize: 13, fontWeight: 600, cursor: 'pointer', textDecoration: 'underline', alignSelf: 'flex-start', minHeight: 32,
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 12 }}>
      <div style={box(paysByBank || !vp.hasBank)}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <strong style={{ fontSize: 15 }}>Bank account</strong>
          <span style={pill(true)}>{paysByBank ? 'Pays your visits' : vp.hasBank ? 'Not in use' : 'Recommended'}</span>
        </div>
        {bankLabel ? (
          <div style={{ fontSize: 14 }}>{bankLabel}</div>
        ) : null}
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.45, color: 'var(--text-secondary)' }}>
          {paysByBank
            ? 'Each visit is paid from your bank after it ends. No card fee. It takes 1–3 business days to clear.'
            : vp.hasBank
              ? 'You chose to pay visits by card.'
              : 'Each visit is paid from your bank after it ends. No card fee.'}
        </p>
        {!vp.hasBank && onAddMethod && (
          <button className="btn btn-primary" onClick={onAddMethod} disabled={adding} style={{ minHeight: 44 }}>
            {adding ? 'Opening…' : 'Connect your bank'}
          </button>
        )}
        {vp.hasBank && vp.hasCard && (paysByBank
          ? <button style={linkBtn} disabled={saving} onClick={() => setPreference('card')}>Pay visits by card instead</button>
          : <button style={linkBtn} disabled={saving} onClick={() => setPreference('bank')}>Pay visits from my bank</button>)}
      </div>

      <div style={box(!paysByBank && vp.hasCard)}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <strong style={{ fontSize: 15 }}>Card</strong>
          <span style={pill(false)}>Required</span>
        </div>
        {cardLabel && <div style={{ fontSize: 14 }}>{cardLabel}</div>}
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.45, color: 'var(--text-secondary)' }}>
          {paysByBank
            ? 'We hold each visit on your card the day before, as a backup. When the bank payment clears, the hold is released. If it bounces, the card is charged instead.'
            : 'We hold each visit on your card the day before, and charge it after the visit.'}
        </p>
        {!vp.hasCard && onAddMethod && (
          <button className="btn btn-outline" onClick={onAddMethod} disabled={adding} style={{ minHeight: 44 }}>
            {adding ? 'Opening…' : 'Add a card'}
          </button>
        )}
      </div>

      {(!vp.hasBank || (!paysByBank && vp.cardFeeApplies)) && (
        <div role="note" style={{ background: 'var(--color-warning-bg)', border: '1px solid var(--color-warning)', borderRadius: 12, padding: '12px 14px', fontSize: 13, lineHeight: 1.45, color: 'var(--text-primary)' }}>
          {vp.hasBank
            ? <span><strong>Visits paid by credit card include the card fee</strong> (2.9% + 30¢ of each visit) — about {money(exampleFee)} on a {money(exampleVisit)} visit. Paying from your bank has no card fee.</span>
            : <span><strong>Until you add a bank account, visits are paid by card{creditOnly || !vp.card ? ', and a credit card pays the card fee' : ''}</strong> (2.9% + 30¢ of each visit) — about {money(exampleFee)} on a {money(exampleVisit)} visit. Add your bank and the fee goes away. Debit cards have no card fee.</span>}
        </div>
      )}
    </div>
  );
};

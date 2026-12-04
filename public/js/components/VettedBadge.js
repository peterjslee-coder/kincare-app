// v1.174.2 — the "Vetted" check. Pete, 12/4: "I want a blue check mark or something for 'i am
// vetted' … something that goes on Tina's profile and or pic."
//
// What it means, and the only thing it may mean: caregiver_profiles.is_background_checked — a
// Checkr result that came back clear (webhook-confirmed), or a "consider" result Pete reviewed and
// approved. A vouch is NOT vetting (it covers one family and runs no check), so callers pass the
// flag itself, never "vouched || checked".
//
//   <VettedSeal size={18} />        the round blue check; beside a name, or on a photo
//   <VettedPhoto vetted={...}>…</>  wraps an avatar and pins the seal to its lower right
//   <VettedPill />                  the words, for a profile's badge row
const VETTED_BLUE = '#1565c0';
const VETTED_TITLE = 'Vetted by InPlace: background check passed';

const VettedSeal = window.VettedSeal = ({ size = 18, ring = true }) => (
  <span role="img" aria-label={VETTED_TITLE} title={VETTED_TITLE} style={{
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
    width: size, height: size, borderRadius: '50%', background: VETTED_BLUE, color: '#ffffff',
    boxShadow: ring ? '0 0 0 2px var(--bg-card, #ffffff)' : 'none', verticalAlign: 'middle',
  }}>
    <svg viewBox="0 0 24 24" width={Math.round(size * 0.62)} height={Math.round(size * 0.62)} aria-hidden="true"
      fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  </span>
);

const VettedPhoto = window.VettedPhoto = ({ vetted, size = 72, children }) => (
  <span style={{ position: 'relative', display: 'inline-flex', flexShrink: 0 }}>
    {children}
    {vetted && (
      <span style={{ position: 'absolute', right: -2, bottom: -2, lineHeight: 0 }}>
        <VettedSeal size={Math.max(16, Math.round(size * 0.32))} />
      </span>
    )}
  </span>
);

const VettedPill = window.VettedPill = ({ small = false }) => (
  <span title={VETTED_TITLE} style={{
    display: 'inline-flex', alignItems: 'center', gap: 5,
    fontSize: small ? 10.5 : 11.5, fontWeight: 700, padding: small ? '2px 8px 2px 3px' : '3px 10px 3px 4px',
    borderRadius: 12, background: '#e3effc', color: '#0d47a1',
  }}>
    <VettedSeal size={small ? 13 : 15} ring={false} /> Vetted {'·'} background checked
  </span>
);

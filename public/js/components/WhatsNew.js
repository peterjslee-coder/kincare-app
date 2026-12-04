// ─── What's New (v1.112.4) ───
//
// Pete, 10/13: "can we do a 'what's new' splash screen on the app for recent changes? … I would
// want it to have a quick screenshot of what's new and how to use it like 'for tasks that need to
// be done, like water Kitchen plant or change litter out next time'."
//
// The entries come from the server (src/whatsNew/entries.js — the one place a release announces
// itself). This file draws them: one card per entry, a small picture of the feature, the steps,
// and a few examples in the family's own words.
//
// The "screenshot" is drawn, not a PNG: the same colours and shapes as the real screen, filled
// with made-up content. A real screenshot would either show a real person's care data or go stale
// the first time the screen is restyled; this does neither, and it follows dark mode.
//
// Shown once per entry, after the legal gate and never over the ID gate. Help → "What's new"
// opens everything from the last few weeks again.

const WN_EXAMPLE_TAG = {
  position: 'absolute', top: 8, right: 8, padding: '2px 8px', borderRadius: 10,
  background: 'var(--bg-neutral)', color: 'var(--text-tertiary)', fontSize: 10, fontWeight: 700,
  letterSpacing: 0.4, textTransform: 'uppercase',
};
const wnCard = { padding: '10px 12px', marginBottom: 6, borderRadius: 10, border: '1px solid var(--border-color)', background: 'var(--bg-card)' };
const wnHead = { fontSize: 10.5, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.5px', margin: '2px 2px 8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' };
const wnPill = (bg, fg) => ({ padding: '4px 10px', borderRadius: 8, background: bg, color: fg, fontSize: 11, fontWeight: 700 });

const WN_PREVIEWS = {
  // v1.173.0 — each visit's pay and where it is (made-up names and amounts)
  // v1.174.0 — the bank pays, the card holds (made-up visit and accounts)
  // v1.174.2 — the blue Vetted check (made-up caregiver)
  vettedCheck: () => (
    <div style={{ padding: 12, borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)', fontSize: 12.5, display: 'flex', gap: 12, alignItems: 'center' }}>
      {typeof VettedPhoto !== 'undefined' ? (
        <VettedPhoto vetted size={52}>
          <span aria-hidden="true" style={{ width: 52, height: 52, borderRadius: 26, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--role-color)', color: 'var(--text-on-primary)', fontWeight: 700, fontSize: 18 }}>JD</span>
        </VettedPhoto>
      ) : null}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <b style={{ color: 'var(--text-primary)', fontSize: 14 }}>Jane Doe</b>
        {typeof VettedPill !== 'undefined' ? <VettedPill small /> : null}
      </div>
    </div>
  ),
  bankPaysVisits: () => (
    <div style={{ padding: 12, borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)', fontSize: 12.5 }}>
      <div style={{ fontWeight: 800, color: 'var(--text-primary)', marginBottom: 8 }}>Jane with Mom {'\u00b7'} 8 hours</div>
      <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-primary)', marginBottom: 4 }}>
        <span>Paid from bank ending 1234</span><b>$211.20</b>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-secondary)', marginBottom: 4 }}>
        <span>Card fee</span><span style={{ color: 'var(--color-success)', fontWeight: 700 }}>$0.00</span>
      </div>
      <div style={{ color: 'var(--text-secondary)' }}>Hold on card ending 4242 released when it clears</div>
    </div>
  ),
  payTrail: () => (
    <div style={{ padding: 12, borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)', fontSize: 12.5 }}>
      <div style={{ fontWeight: 800, color: 'var(--text-primary)', marginBottom: 8 }}>Where your money is</div>
      {[['Nov 14 \u00b7 Jane', '$96.00', 'In your bank \u00b7 Nov 20', 'var(--color-success)'],
        ['Nov 18 \u00b7 Jane', '$120.00', 'On the way \u00b7 arrives Nov 24', 'var(--color-info)']].map(([d, a, st, c]) => (
        <div key={d} style={{ display: 'flex', gap: 8, alignItems: 'baseline', marginBottom: 4, color: 'var(--text-primary)' }}>
          <span style={{ minWidth: 92 }}>{d}</span>
          <b style={{ minWidth: 56 }}>{a}</b>
          <span style={{ color: c, fontWeight: 700 }}>{st}</span>
        </div>
      ))}
    </div>
  ),
  // v1.172.0 — taking a wrong time out of a night (made-up times)
  hubNightsCorrect: () => (
    <div style={{ padding: 12, borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)', fontSize: 12.5 }}>
      <div style={{ fontWeight: 800, color: 'var(--text-primary)', marginBottom: 8 }}>{'\u{1F319}'} Mom was awake until about 9 PM.</div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', color: 'var(--text-secondary)' }}>
        <span style={{ minWidth: 110, color: 'var(--text-primary)' }}>2:09 AM{'\u2013'}2:21 AM</span>
        <span style={{ color: 'var(--color-success)', fontWeight: 700 }}>Up</span>
      </div>
      <div style={{ marginTop: 4, color: 'var(--text-primary)' }}>Take 2:09 AM{'\u2013'}2:21 AM out? <b style={{ color: 'var(--color-error)' }}>Yes, Mom wasn{'\u2019'}t up</b></div>
    </div>
  ),
  // v1.171.0 — the gap and the offer (made-up names)
  coverageAsk: () => (
    <div style={{ padding: 12, borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)', fontSize: 12.5 }}>
      <div style={{ fontWeight: 800, color: 'var(--text-primary)', marginBottom: 6 }}>{'\u23F0'} This leaves Mom alone 3:00{'\u2013'}5:00 PM</div>
      <div style={{ display: 'flex', height: 16, borderRadius: 4, overflow: 'hidden', marginBottom: 8, fontSize: 9.5, fontWeight: 700, color: 'var(--text-on-primary)' }}>
        <span style={{ flex: 6, background: 'var(--role-color)', paddingLeft: 4, lineHeight: '16px' }}>Sam</span>
        <span style={{ flex: 2, background: 'repeating-linear-gradient(135deg, #d9711c 0 4px, #f6c99d 4px 7px)' }}></span>
        <span style={{ flex: 4, background: '#2f6fb3', paddingLeft: 4, lineHeight: '16px' }}>Jo</span>
      </div>
      <div style={{ ...wnCard, border: '2px solid var(--color-success)', color: 'var(--text-primary)', marginBottom: 0 }}>{'\u2611'} <b>Also ask Jo to start at 3:00 PM</b></div>
    </div>
  ),
  // v1.171.0 — the caregiver's yes or no (made-up names)
  coverageAskCaregiver: () => (
    <div style={{ padding: 12, borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)', fontSize: 12.5 }}>
      <div style={{ fontWeight: 800, color: 'var(--text-primary)', marginBottom: 6 }}>{'\u23F0'} Can you start at 3:00 PM?</div>
      <div style={{ ...wnCard, color: 'var(--text-secondary)' }}>Sam is now leaving at 3:00 PM. Starting at 3:00 PM keeps Mom covered.</div>
      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
        <span style={wnPill('var(--bg-surface)', 'var(--color-error)')}>No, keep my time</span>
        <span style={wnPill('var(--color-purple)', 'var(--text-on-primary)')}>Yes, I can</span>
      </div>
    </div>
  ),
  // v1.170.4 — the map is back under the pins (made-up names)
  mapsBack: () => (
    <div style={{ position: 'relative', height: 110, borderRadius: 12, border: '1px solid var(--border-color)', overflow: 'hidden',
      background: 'linear-gradient(135deg, #e8efe3 0%, #dde8d5 40%, #cfe0ee 40%, #cfe0ee 48%, #e8efe3 48%)' }}>
      <span style={{ position: 'absolute', left: 0, right: 0, top: 52, height: 6, background: '#f4e3a8' }}></span>
      <span style={{ position: 'absolute', top: 0, bottom: 0, left: 120, width: 5, background: '#ffffff' }}></span>
      {[[30, 24, 'Jane · 1.2 mi'], [150, 66, 'Sam · 3.4 mi'], [190, 18, 'Jo · 5.0 mi']].map(([x, y, t]) => (
        <span key={t} style={{ position: 'absolute', left: x, top: y, ...wnPill('#e8643c', '#fff'), fontSize: 10, padding: '3px 8px' }}>{'\u{1F4CD}'} {t}</span>
      ))}
    </div>
  ),
  // v1.133.0 — the + in the bottom bar and its four choices
  quickAdd: () => (
    <div style={{ padding: '12px 10px 10px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 4, marginBottom: 10 }}>
        {[['Log visit', '🏡'], ['Add event', '📅'], ['Message Mom', 'M'], ['Request care', '🤝']].map(([t, ic]) => (
          <div key={t} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
            <span style={{ width: 34, height: 34, borderRadius: 17, background: ic === 'M' ? 'var(--role-color-light)' : 'var(--bg-surface)', border: '1px solid var(--border-color)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: ic === 'M' ? 14 : 16, fontWeight: 700, color: 'var(--role-color)' }}>{ic}</span>
            <span style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-primary)', textAlign: 'center' }}>{t}</span>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-around', alignItems: 'flex-end', borderTop: '1px solid var(--border-color)', paddingTop: 6, fontSize: 10, color: 'var(--text-secondary)' }}>
        <span>Home</span><span>Loved One</span>
        <span style={{ width: 30, height: 30, borderRadius: 15, background: 'var(--role-color)', color: 'var(--text-on-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 18, fontWeight: 700, marginTop: -12 }}>+</span>
        <span>Messages</span><span>Account</span>
      </div>
    </div>
  ),
  // v1.133.0 — Got it on Mom's screen, "Mom saw it" in the group
  messageGotIt: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ ...wnCard, border: '2px solid var(--role-color)' }}>
        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-secondary)' }}>Message from Sam</div>
        <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 6 }}>Dentist is Friday at 9, Mom</div>
        <div style={{ ...wnPill('var(--role-color)', 'var(--text-on-primary)'), display: 'block', textAlign: 'center', padding: '6px 0' }}>Got it</div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
        <div style={{ textAlign: 'right' }}>
          <span style={{ ...wnPill('var(--role-color)', 'var(--text-on-primary)'), display: 'inline-block', padding: '6px 10px', fontSize: 12 }}>Dentist is Friday at 9, Mom</span>
          <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', marginTop: 3 }}>{'✓'} Mom saw it</div>
        </div>
      </div>
    </div>
  ),
  // v1.135.0 — the 24-hour calendar
  calendar24: () => {
    const row = (day, blocks) => (
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 5 }}>
        <span style={{ width: 34, fontSize: 10.5, fontWeight: 700, color: 'var(--text-primary)' }}>{day}</span>
        <span style={{ position: 'relative', flex: 1, height: 14, borderRadius: 4, background: 'var(--bg-surface)', boxShadow: 'inset 0 0 0 1px var(--border-color)' }}>
          {blocks.map(([s, e, req, name], i) => (
            <span key={i} style={{ position: 'absolute', left: (s / 24 * 100) + '%', width: ((e - s) / 24 * 100) + '%', top: 0, height: 14, borderRadius: 4,
              background: req ? 'repeating-linear-gradient(135deg, #d9711c 0 4px, #f6c99d 4px 7px)' : 'var(--role-color)',
              color: req ? '#5c2a05' : 'var(--text-on-primary)', fontSize: 9, fontWeight: 600, lineHeight: '14px', paddingLeft: 3, overflow: 'hidden', whiteSpace: 'nowrap' }}>{name}</span>
          ))}
        </span>
      </div>
    );
    return (
      <div style={{ padding: '12px 12px 8px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
        {row('Mon', [[8, 16, false, 'Sam']])}
        {row('Tue', [[8, 16, false, 'Sam'], [16, 20, true, 'Open']])}
        {row('Wed', [[22, 24, false, 'Jane']])}
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9, color: 'var(--text-muted)', marginLeft: 40 }}><span>12a</span><span>12p</span><span>12a</span></div>
      </div>
    );
  },
  // v1.134.0 — the caregiver home's optional sections close
  // v1.141.0 — today folds, the next day leads (made-up names)
  dayFolds: () => (
    <div style={{ padding: 12, borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)', fontSize: 12.5 }}>
      <div style={{ ...wnCard, background: 'var(--color-success-bg)', color: 'var(--text-primary)' }}>{'\u2713'} <b>Today</b> {'\u00b7'} Sam {'\u00b7'} 3 done</div>
      <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--accent-color)', margin: '8px 0 4px' }}>NEXT {'\u00b7'} TOMORROW, SUN</div>
      <div style={{ ...wnCard, color: 'var(--text-primary)', marginBottom: 0 }}><b>Jo</b> 8 AM{'\u2013'}2 PM</div>
      <div style={{ padding: '3px 10px', fontSize: 11.5, fontWeight: 600, color: 'var(--color-warning)', background: 'var(--color-warning-bg)' }}>{'\u21C5'} Both there 1:30{'\u2013'}2 PM</div>
      <div style={{ ...wnCard, color: 'var(--text-primary)' }}><b>Sam</b> 1:30{'\u2013'}5:30 PM</div>
    </div>
  ),
  // v1.140.0 — the day card stays (made-up names)
  dayCardStays: () => (
    <div style={{ padding: 12, borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)', fontSize: 12.5 }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent-color)' }}>TODAY</div>
      <div style={{ ...wnCard, color: 'var(--text-secondary)', opacity: 0.75 }}>9:00 AM {'\u00b7'} {'\u2713'} Sam arrived</div>
      <div style={{ ...wnCard, color: 'var(--text-primary)', border: '1px solid var(--color-success)' }}>
        <div>10:30 AM {'\u00b7'} {'\u2713'} done {'\u00b7'} <b>Dentist</b></div>
        <div style={{ marginTop: 4, padding: '4px 8px', borderRadius: 6, background: 'var(--role-color)', color: 'var(--text-on-primary)', fontWeight: 600 }}>{'\u{1F4DD}'} Notes from Sam {'\u00b7'} tap to read</div>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '6px 0' }}>
        <span style={{ fontSize: 9, fontWeight: 800, background: 'var(--accent-color)', color: 'var(--text-on-primary)', borderRadius: 8, padding: '2px 4px' }}>NOW</span>
        <span style={{ flex: 1, height: 2, background: 'var(--accent-color)' }}></span>
      </div>
      <div style={{ ...wnCard, color: 'var(--text-secondary)' }}>5:00 PM {'\u00b7'} Sam{'\u2019'}s visit ends</div>
    </div>
  ),
  // v1.139.0 — change the series (made-up names)
  changeSeries: () => (
    <div style={{ padding: 12, borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)', fontSize: 12.5 }}>
      <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--text-primary)', marginBottom: 6 }}>Change the series</div>
      <div style={{ ...wnCard, color: 'var(--text-primary)' }}>Starts 10 AM instead of 9 AM {'\u00b7'} $28/hr instead of $25/hr</div>
      <div style={{ ...wnCard, color: 'var(--text-secondary)' }}><b style={{ color: 'var(--text-primary)' }}>Sam{'\u2019'}s 6 visits:</b> Sam will be asked. If Sam says no, they stay the same.</div>
    </div>
  ),
  // v1.138.0 — the thin meds line (made-up names)
  medsLine: () => (
    <div style={{ padding: 12, borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 10px', borderRadius: 10, border: '1px solid var(--border-color)', borderLeft: '3px solid var(--role-color)', fontSize: 12.5, color: 'var(--text-secondary)' }}>
        <span>{'\u{1F48A}'}</span><span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>Meds today</span>
        <span>12 PM Sam{'\u2019'}s {'\u00b7'} <span style={{ color: 'var(--color-warning)', fontWeight: 600 }}>9 PM no caregiver on shift</span></span>
      </div>
    </div>
  ),
  // v1.137.0 — Save to care photos (made-up names)
  carePhotoSave: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 6 }}>Save to Mom's care photos</div>
      <div style={{ ...wnCard, fontSize: 12.5, color: 'var(--text-primary)', border: '2px solid var(--role-color)' }}>
        <span style={{ fontWeight: 700 }}>The visit with Sam</span> {'·'} Tue, Mar 3
      </div>
      <div style={{ ...wnCard, fontSize: 12.5, color: 'var(--text-secondary)' }}>Just Care photos</div>
    </div>
  ),
  // v1.137.0 — the smaller loved-one card (made-up names)
  smallerLovedOneCard: () => (
    <div style={{ padding: 12, borderRadius: 12, background: 'var(--bg-hero)', color: 'var(--text-on-primary)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span style={{ fontSize: 26 }}>{'\u{1F337}'}</span>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 16, fontWeight: 800 }}>Jane Doe</div>
          <div style={{ fontSize: 11.5, opacity: 0.85 }}>Springfield</div>
        </div>
        <span style={{ opacity: 0.6 }}>{'\u203A'}</span>
      </div>
      <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px solid rgba(255,255,255,0.15)', fontSize: 12, fontWeight: 600 }}>Jane's Care Team {'·'} 3 members</div>
    </div>
  ),
  // v1.136.0 — the 30-day all-in spend (made-up numbers)
  spend30: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>Last 30 days, all in</span>
        <span style={{ fontSize: 18, fontWeight: 700, color: 'var(--role-color)' }}>$1,284.00</span>
      </div>
      {[['Caregiver wages', '$1,040.00'], ['InPlace & card fees', '$208.00'], ['Tips', '$36.00']].map(([l, v]) => (
        <div key={l} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--text-secondary)' }}><span>{l}</span><span>{v}</span></div>
      ))}
    </div>
  ),
  caregiverHomeTidy: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ ...wnCard, display: 'flex', alignItems: 'flex-start', gap: 8 }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>Keep your account safe</div>
          <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>Face ID or fingerprint {'·'} about 1 minute</div>
        </div>
        <span style={{ ...wnPill('var(--role-color)', 'var(--text-on-primary)'), padding: '2px 8px' }}>{'\u2715'}</span>
      </div>
      <div style={{ ...wnCard, fontSize: 12.5, color: 'var(--text-primary)' }}>
        <span style={{ fontWeight: 700 }}>Find Work</span> {'·'} Just for you: Tuesday 10 AM
      </div>
    </div>
  ),
  // v1.131.0 — the background check by email
  checkrEmail: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 4 }}>Ready for your background check?</div>
      <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 8 }}>InPlace pays for it. There{'’'}s nothing to pay.</div>
      <div style={{ ...wnCard }}>
        <div style={{ fontSize: 11.5, color: 'var(--color-success)', fontWeight: 600 }}>{'✓'} Approved by InPlace {'·'} Nov 18</div>
      </div>
      <span style={{ ...wnPill('var(--role-color)', 'var(--text-on-primary)'), display: 'inline-block' }}>Continue to Checkr{'’'}s form</span>
    </div>
  ),
  // v1.129.2 — Edit request
  // v1.130.2 — weekly events
  weeklyEvents: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 6 }}>Church pickup {'·'} 9:30 AM</div>
      <div style={{ display: 'flex', gap: 5, marginBottom: 8 }}>
        <span style={{ ...wnPill('var(--bg-surface)', 'var(--text-secondary)'), border: '1px solid var(--border-color)' }}>Just once</span>
        <span style={wnPill('var(--role-color)', 'var(--text-on-primary)')}>🔁 Every week on Sunday</span>
      </div>
      {['Sun, Nov 22', 'Sun, Nov 29', 'Sun, Dec 6'].map((d) => (
        <div key={d} style={{ ...wnCard, fontSize: 12, color: 'var(--text-primary)' }}>{d} {'·'} 9:30 AM</div>
      ))}
    </div>
  ),
  // v1.130.1 — what's on the simple screen, I read it, Tell the family
  simpleChoices: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 6 }}>What Mom can see</div>
      {[['Notes from the family', true], ['Text button', true], ['Call buttons', false], ['Tell the family', false], ['Coming up', true]].map(([t, on]) => (
        <div key={t} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-primary)', marginBottom: 3 }}>
          <span style={{ width: 14, height: 14, borderRadius: 3, border: '1.5px solid var(--role-color)', background: on ? 'var(--role-color)' : 'transparent', color: 'var(--text-on-primary)', fontSize: 10, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{on ? '✓' : ''}</span>{t}
        </div>
      ))}
      <div style={{ fontSize: 11, color: 'var(--color-success)', fontWeight: 600, marginTop: 6 }}>{'✓'} Read today 8:13 PM (8 min)</div>
    </div>
  ),
  // v1.130.0 — the simple phone screen
  simpleScreen: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--text-primary)', marginBottom: 6 }}>Hi Mom!</div>
      <div style={{ ...wnCard, border: '2px solid var(--role-color)' }}>
        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-secondary)' }}>From Sam</div>
        <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>I'll be there at 10. Stay in the house.</div>
      </div>
      <div style={{ ...wnPill('var(--color-success, #1b7a3d)', '#fff'), display: 'block', textAlign: 'center', fontSize: 14, padding: '8px 0', margin: '4px 0 6px' }}>{'📞'} Call Sam</div>
      <div style={{ ...wnCard, fontSize: 12, color: 'var(--text-primary)' }}>Jane comes Thursday at 10:00 AM</div>
    </div>
  ),
  // v1.129.4 — the leader sets up a care recipient's own sign-in
  ownLogin: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--role-color)', marginBottom: 6 }}>Mom's own sign-in</div>
      <div style={{ ...wnCard, fontSize: 12, color: 'var(--text-secondary)' }}>mom.phone@example.com</div>
      <div style={{ ...wnCard, fontSize: 12, color: 'var(--text-secondary)' }}>{'•••••••••'}</div>
      <div style={{ ...wnPill('var(--role-color)', 'var(--text-on-primary)'), display: 'inline-block', marginTop: 4 }}>Create sign-in</div>
    </div>
  ),
  editRequest: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 8 }}>Edit request</div>
      <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 8 }}>
        {[['Companionship', false], ['Personal care', true], ['Meal prep', false]].map(([t, on]) => (
          <span key={t} style={on ? wnPill('var(--role-color)', 'var(--text-on-primary)') : { ...wnPill('var(--bg-surface)', 'var(--text-secondary)'), border: '1px solid var(--border-color)' }}>{t}</span>
        ))}
      </div>
      <div style={{ ...wnCard, fontSize: 12, color: 'var(--text-primary)' }}>Tue 9:00 AM {'\u00B7'} 3h {'\u00B7'} every week {'\u00B7'} Jane only</div>
      <div style={{ ...wnPill('var(--role-color)', 'var(--text-on-primary)'), display: 'inline-block', marginTop: 4 }}>Save changes</div>
    </div>
  ),
  // v1.129.0 — the caregiver Get Ready card
  getReady: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 0.5, textTransform: 'uppercase', color: 'var(--accent-color)' }}>Up next</div>
      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)', margin: '2px 0 8px' }}>2 steps until you can work for the Ellis family</div>
      {[['1', 'What care you\u2019re happy to do', 'Start', true], ['2', 'Where your pay lands', 'Connect bank', false]].map(([n, t, cta, on]) => (
        <div key={n} style={{ ...wnCard, display: 'flex', alignItems: 'center', gap: 8, border: on ? '1px solid var(--role-color)' : wnCard.border }}>
          <span style={{ width: 20, height: 20, borderRadius: 10, background: on ? 'var(--role-color)' : 'var(--border-color)', color: on ? 'var(--text-on-primary)' : 'var(--text-primary)', fontSize: 11, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{n}</span>
          <span style={{ flex: 1, fontSize: 12, fontWeight: 600, color: 'var(--text-primary)' }}>{t}</span>
          <span style={on ? wnPill('var(--role-color)', 'var(--text-on-primary)') : { ...wnPill('var(--bg-surface)', 'var(--text-primary)'), border: '1px solid var(--border-color)' }}>{cta}</span>
        </div>
      ))}
      <div style={{ fontSize: 11, color: 'var(--color-success)', fontWeight: 600, marginTop: 4 }}>{'\u2713'} Account {'\u00B7'} {'\u2713'} ID approved {'\u00B7'} {'\u2713'} Documents</div>
    </div>
  ),
  // v1.128.1 — certain days, for one week only
  daysThisWeek: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ ...wnHead, margin: '0 0 6px' }}><span>Repeat</span></div>
      <div style={{ display: 'flex', gap: 5, marginBottom: 8 }}>
        {[['One-time', false], ['Weekly', false], ['Certain days', true]].map(([t, on]) => (
          <span key={t} style={on ? wnPill('var(--role-color)', 'var(--text-on-primary)') : { ...wnPill('var(--bg-surface)', 'var(--text-secondary)'), border: '1px solid var(--border-color)' }}>{t}</span>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 4, marginBottom: 8 }}>
        {[['M', true], ['T', true], ['W', true], ['Th', false], ['F', false], ['Sa', false], ['Su', false]].map(([d, on]) => (
          <span key={d} style={{ ...(on ? wnPill('var(--role-color)', 'var(--text-on-primary)') : { ...wnPill('var(--bg-surface)', 'var(--text-tertiary)'), border: '1px solid var(--border-color)' }), minWidth: 22, textAlign: 'center', padding: '4px 4px' }}>{d}</span>
        ))}
      </div>
      <div style={{ ...wnCard, marginBottom: 4, fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary)' }}>This week only {'▾'}</div>
      <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Mon, Tue, Wed at 9:00 AM for Mom {'·'} nothing repeats</div>
    </div>
  ),
  // v1.128.0 — a late check-in asks the family instead of cancelling
  checkinChoice: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>Jane hasn{'’'}t checked in</div>
      <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', margin: '2px 0 8px' }}>Mom{'’'}s visit at 9:00 AM {'·'} flexible ({'±'}30 min)</div>
      <div style={{ ...wnHead, margin: '0 0 6px' }}><span>Give Jane more time</span></div>
      <div style={{ display: 'flex', gap: 6 }}>
        {['+15 min', '+30 min', '+60 min'].map((t) => (
          <span key={t} style={{ ...wnPill('var(--accent-color-dark)', 'var(--text-on-primary)'), flex: 1, textAlign: 'center' }}>{t}</span>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
        <span style={{ ...wnPill('var(--bg-surface)', 'var(--text-primary)'), flex: 1, textAlign: 'center', border: '1px solid var(--border-color)' }}>Message Jane</span>
        <span style={{ ...wnPill('var(--bg-surface)', 'var(--color-error)'), flex: 1, textAlign: 'center', border: '1px solid var(--border-color)' }}>Cancel the visit</span>
      </div>
    </div>
  ),
  // v1.127.1 — anyone who can schedule can leave the caregiver instructions
  iphoneUploads: () => (
    <div style={{ padding: '12px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 8 }}>Driver's License (front)</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: 8, borderRadius: 8, background: 'var(--bg-primary)' }}>
        <div style={{ width: 64, height: 40, borderRadius: 6, background: 'var(--border-light)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, color: 'var(--text-tertiary)' }}>ID</div>
        <span style={{ flex: 1, fontSize: 12, color: 'var(--text-secondary)' }}>IMG_2041.jpg</span>
        <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--role-color)' }}>{'\u2713'} Uploaded</span>
      </div>
    </div>
  ),
  teamInstructions: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
        <span style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--role-color)' }}>Caregiver Instructions</span>
        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--role-color)' }}>Edit</span>
      </div>
      <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>Lunch at noon, please. The mail key is on the hook by the door.</div>
      <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 6 }}>Left by Sam {'·'} Read by the caregiver at 9:02</div>
    </div>
  ),
  comingUpSpine: () => {
    const row = (dot, time, title, sub, visit) => (
      <div style={{ display: 'flex', alignItems: 'stretch' }}>
        <div style={{ width: 22, position: 'relative' }}>
          <span style={{ position: 'absolute', left: 9, top: 0, bottom: 0, width: 3, background: 'var(--role-color)' }} />
          <span style={{ position: 'absolute', left: 4, top: 11, width: 13, height: 13, borderRadius: 7, background: dot, boxShadow: '0 0 0 3px var(--bg-card)' }} />
        </div>
        <div style={{ flex: 1, margin: '0 0 6px 4px', padding: '6px 9px', borderRadius: 8, border: visit ? '1px solid var(--role-color)' : '1px solid var(--border-color)', background: visit ? 'var(--bg-highlight)' : 'var(--bg-card)' }}>
          <div style={{ fontSize: 10.5, fontWeight: 700, color: visit ? 'var(--role-color)' : 'var(--accent-color)' }}>{time}</div>
          <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }}>{title}</div>
          <div style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>{sub}</div>
        </div>
      </div>
    );
    return (
      <div style={{ padding: '10px 10px 6px', borderRadius: 12, border: '2px solid var(--role-color)', background: 'var(--bg-card)' }}>
        <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 0.5, textTransform: 'uppercase', color: 'var(--accent-color)' }}>Coming up</div>
        <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>Tomorrow {'·'} Thu, Nov 5</div>
        <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', marginBottom: 8 }}>3 things for Mom {'·'} all during Jane's visit</div>
        {row('var(--role-color)', '9:00 AM – 5:00 PM', 'Jane', 'with Mom · Companionship · 8 hr', true)}
        {row('var(--accent-color)', '9:30 AM', 'Haircut', 'for Mom')}
        {row('var(--accent-color)', '11:30 AM', 'Lunch at church', 'for Mom')}
      </div>
    );
  },
  todos: () => (
    <div>
      <div style={wnHead}>
        <span>{'📌'} To-dos for the next visit (2) {'▲'}</span>
        <span style={wnPill('var(--bg-teal-light)', 'var(--role-color)')}>+ Add to-do</span>
      </div>
      {['Water the kitchen plant', 'Change the litter next time'].map((t, i) => (
        <div key={t} style={wnCard}>
          <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--text-primary)' }}>{t}</div>
          <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)', marginTop: 2 }}>Added by Sam {'·'} {i ? 'Oct 12' : 'today'}</div>
          <div style={{ ...wnPill('var(--accent-color-dark)', 'var(--text-on-primary)'), marginTop: 6, textAlign: 'center' }}>{'✓'} I did this</div>
        </div>
      ))}
      <div style={{ display: 'flex', gap: 6, alignItems: 'baseline', padding: '4px 2px', fontSize: 12 }}>
        <span style={{ color: 'var(--role-color)', fontWeight: 700 }}>{'✓'}</span>
        <span style={{ color: 'var(--text-secondary)', textDecoration: 'line-through' }}>Lock the stove against the wall</span>
        <span style={{ color: 'var(--text-tertiary)', fontSize: 10.5 }}>{'·'} Jane</span>
      </div>
    </div>
  ),
  calendarWhole: () => (
    <div>
      <div style={{ ...wnHead, margin: '0 0 6px' }}><span>{'📅'} November</span></div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 3, marginBottom: 8 }}>
        {Array.from({ length: 21 }, (_, i) => i + 1).map((d) => (
          <div key={d} style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 6, padding: '3px 0 4px', textAlign: 'center' }}>
            <div style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>{d}</div>
            <div style={{ height: 6, display: 'flex', justifyContent: 'center' }}>
              {[2, 3, 4, 7, 9, 10, 11, 14, 16, 17, 18, 21].includes(d) && (
                <span style={{ width: 6, height: 6, borderRadius: 3, background: 'var(--role-color)' }} />
              )}
            </div>
          </div>
        ))}
      </div>
      <div style={{ ...wnCard, borderLeft: '4px solid var(--color-warning)' }}>
        <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }}>Already booked</div>
        <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>You already have a visit with Ruth on Sat, Nov 7 at 9:00 AM that overlaps this one.</div>
      </div>
    </div>
  ),
  foldedBar: () => (
    <div>
      <div className="care-todo-folded" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 40,
        padding: '0 12px', borderRadius: 10, background: 'var(--color-info-bg)', borderLeft: '4px solid var(--color-info)', marginBottom: 8 }}>
        <span style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--text-primary)' }}>{'📌'} To-do list {'·'} 3 items</span>
        <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)' }}>Show {'▾'}</span>
      </div>
      <div style={{ textAlign: 'center', fontSize: 14, color: 'var(--text-tertiary)', margin: '-2px 0 4px' }}>{'↓'} tap</div>
      {['Water the kitchen plant', 'Change the litter next time'].map((t) => (
        <div key={t} style={{ ...wnCard, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>{t}</span>
          <span style={wnPill('var(--accent-color-dark)', 'var(--text-on-primary)')}>{'✓'} I did this</span>
        </div>
      ))}
    </div>
  ),
  arrival: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1.5px solid var(--role-color)', background: 'var(--color-success-bg)' }}>
      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 6 }}>Looks like you{'’'}re with Mom</div>
      <div style={{ ...wnHead, margin: '0 0 6px' }}><span>{'📌'} Waiting at Mom{'’'}s (2)</span></div>
      {['Water the kitchen plant', 'Change the litter next time'].map((t) => (
        <div key={t} style={{ ...wnCard, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>{t}</span>
          <span style={wnPill('var(--accent-color-dark)', 'var(--text-on-primary)')}>{'✓'} I did this</span>
        </div>
      ))}
      <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
        <span style={wnPill('var(--role-color)', 'var(--text-on-primary)')}>Log this visit</span>
        <span style={wnPill('var(--bg-card)', 'var(--text-secondary)')}>Not now</span>
      </div>
    </div>
  ),
  handoff: () => (
    <div>
      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>{'💊'} Evening meds</div>
      <div style={{ fontSize: 11, color: 'var(--text-tertiary)', margin: '2px 0 8px' }}>Today at 5:00 PM {'·'} for Mom</div>
      <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
        <span style={{ ...wnPill('var(--color-success)', 'var(--text-on-primary)'), flex: 1, textAlign: 'center' }}>{'✓'} Taken</span>
        <span style={wnPill('var(--bg-card)', 'var(--text-secondary)')}>Skip today</span>
      </div>
      <div style={{ ...wnHead, margin: '0 0 6px' }}><span>Not done yet? Hand it to{'…'}</span></div>
      <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
        <span style={wnPill('var(--role-color-light)', 'var(--role-color)')}>Jane D.</span>
        <span style={wnPill('var(--bg-card)', 'var(--text-secondary)')}>Sam R.</span>
      </div>
      <div style={{ ...wnPill('var(--role-color-light)', 'var(--role-color)'), textAlign: 'center', border: '1.5px solid var(--role-color)' }}>Hand this task to Jane {'—'} not completed</div>
    </div>
  ),
  documents: () => (
    <div>
      <div style={wnHead}><span>{'📁'} Documents Center</span><span style={wnPill('var(--bg-teal-light)', 'var(--role-color)')}>+ Upload</span></div>
      {[['🩺', 'Cardiology visit summary', 'Medical · Sep 30'], ['💊', 'Medication list', 'Medical · Oct 2'], ['📜', 'Durable power of attorney', 'Legal · shared with team']].map(([ic, t, s]) => (
        <div key={t} style={{ ...wnCard, display: 'flex', gap: 10, alignItems: 'center' }}>
          <span style={{ fontSize: 18 }}>{ic}</span>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>{t}</div>
            <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>{s}</div>
          </div>
          <span aria-hidden="true" style={{ fontSize: 13 }}>{'🔒'}</span>
        </div>
      ))}
      <div style={{ ...wnCard, display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--bg-neutral)' }}>
        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>iPAi key {'·'} held by you</span>
        <span style={wnPill('var(--role-color-light)', 'var(--role-color)')}>On</span>
      </div>
    </div>
  ),
  readiness: () => (
    <div>
      <div style={wnHead}><span>{'⚖️'} Legal & money readiness</span></div>
      {[['Durable power of attorney', 'In place · agent: Jane', true], ['Healthcare directive', 'In place', true], ['Will or trust', 'Not yet — see local help', false]].map(([t, s, ok]) => (
        <div key={t} style={{ ...wnCard, display: 'flex', gap: 10, alignItems: 'center' }}>
          <span style={{ fontWeight: 700, color: ok ? 'var(--role-color)' : 'var(--color-warning)' }}>{ok ? '✓' : '!'}</span>
          <div>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>{t}</div>
            <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>{s}</div>
          </div>
        </div>
      ))}
    </div>
  ),
  // v1.147.0 — the Undo bar after accepting a visit
  // v1.150.0 — start and end set the visit; length is worked out
  // v1.153.0 — in-app calls on the Simple screen and the Hub
  simpleCalls: () => (
    <div style={{ background: '#1f1a16', borderRadius: 12, padding: '14px 10px', textAlign: 'center', color: '#f3ebe0' }}>
      <div style={{ width: 44, height: 44, borderRadius: 22, margin: '0 auto', border: '3px solid #e8b04a', background: 'var(--role-color-light, #f3e5f5)', color: 'var(--role-color)', fontSize: 18, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>S</div>
      <div style={{ fontSize: 15, fontWeight: 800, marginTop: 6 }}>Sam is calling</div>
      <div style={{ fontSize: 10.5, color: '#cbbfae' }}>Video call</div>
      <div style={{ margin: '8px auto 4px', width: '80%', background: '#1b7a3d', color: '#fff', borderRadius: 20, padding: '6px 0', fontSize: 13, fontWeight: 800 }}>{'\u{1F4DE}'} Answer</div>
      <div style={{ fontSize: 10.5, color: '#cbbfae' }}>Not now</div>
    </div>
  ),
  // v1.152.0 — InPlace Hub: the Simple screen as a little TV on the counter
  inplaceHub: () => (
    <div style={{ background: '#1d1b19', borderRadius: 12, padding: 6 }}>
      <div style={{ background: 'var(--bg-surface)', borderRadius: 7, padding: 8, display: 'grid', gridTemplateColumns: '1.1fr 1fr', gap: 6 }}>
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
            <div style={{ fontSize: 9.5, color: 'var(--text-secondary)', lineHeight: 1.2 }}>Monday<br />March 2, 2026</div>
            <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--text-primary)' }}>10:45</div>
          </div>
          <div style={{ ...wnCard, marginTop: 5, padding: '5px 7px', fontSize: 10.5, fontWeight: 700, color: 'var(--text-primary)' }}>Jane is here <span style={{ fontWeight: 400, color: 'var(--text-secondary)' }}>until 1:00 PM</span></div>
          <div style={{ ...wnCard, padding: '5px 7px', fontSize: 10, color: 'var(--text-primary)' }}>
            <div style={{ fontSize: 8.5, fontWeight: 800, color: 'var(--text-secondary)' }}>THIS WEEK</div>
            <div>Wed {'·'} Sam comes at 2:30</div>
            <div>Thu {'·'} Lunch at the diner</div>
          </div>
        </div>
        <div style={{ ...wnCard, padding: '5px 7px' }}>
          <div style={{ fontSize: 8.5, fontWeight: 800, color: 'var(--text-secondary)' }}>WHO'S WHO</div>
          <div style={{ display: 'flex', gap: 6, marginTop: 4, justifyContent: 'center' }}>
            {[['Jane', 'Mon and Thu'], ['Sam', 'your son']].map(([n, l]) => (
              <div key={n} style={{ textAlign: 'center' }}>
                <div style={{ width: 24, height: 24, borderRadius: 12, margin: '0 auto', background: 'var(--role-color-light, #f3e5f5)', color: 'var(--role-color)', fontSize: 11, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{n[0]}</div>
                <div style={{ fontSize: 9.5, fontWeight: 700, color: 'var(--text-primary)' }}>{n}</div>
                <div style={{ fontSize: 8, color: 'var(--text-secondary)' }}>{l}</div>
              </div>
            ))}
          </div>
        </div>
        <div style={{ gridColumn: '1 / 3', background: 'var(--role-color)', color: 'var(--text-on-primary)', borderRadius: 7, fontSize: 10.5, fontWeight: 800, textAlign: 'center', padding: '4px 0' }}>{'\u{1F4AC}'} Text my family</div>
      </div>
    </div>
  ),
  // v1.161.0 — one stream: a private message on her screen, and the pinned group
  hubOneStream: () => (
    <div style={{ ...wnCard, padding: 10, fontSize: 11, color: 'var(--text-primary)' }}>
      <div style={{ background: '#2a2622', color: '#f3ebe0', borderRadius: 8, padding: '7px 9px', marginBottom: 6 }}>
        <div style={{ fontSize: 10, color: '#FAC775' }}>Just to you, from Sam</div>
        <div style={{ fontWeight: 700, fontSize: 12.5 }}>Doctor moved to Thursday, I'll drive.</div>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '5px 7px', borderRadius: 6, border: '1px solid var(--border-color)' }}>
        <span>{'\u{1F4F1}'}</span><strong>Mom's Hub</strong><span style={{ color: 'var(--text-secondary)', marginLeft: 'auto' }}>pinned</span>
      </div>
    </div>
  ),
  // v1.161.0 — the caller's picture fills her tablet
  // v1.166.0 — lost mode
  // v1.168.0 — a late start, explained
  // v1.169.0 — Meds today opens the dose; change who gave it
  medsLineOpens: () => (
    <div style={{ ...wnCard, padding: 10, fontSize: 11, color: 'var(--text-primary)' }}>
      <div style={{ fontWeight: 700, fontSize: 12, marginBottom: 6 }}>Who gave it?</div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <span style={{ padding: '3px 10px', borderRadius: 12, border: '1px solid var(--border-color)' }}>Me</span>
        <span style={{ padding: '3px 10px', borderRadius: 12, border: '2px solid var(--role-color)', color: 'var(--role-color)', fontWeight: 700 }}>Tina S.</span>
      </div>
      <span style={{ display: 'block', marginTop: 8, background: 'var(--role-color)', color: 'var(--text-on-primary)', borderRadius: 8, padding: '5px 0', textAlign: 'center', fontWeight: 700 }}>Save</span>
    </div>
  ),
  // v1.169.0 — the calendar under Up next; a booked visit opens
  caregiverCalendarTop: () => (
    <div style={{ ...wnCard, padding: 10, fontSize: 11, color: 'var(--text-primary)' }}>
      <div style={{ fontWeight: 800, fontSize: 13, marginBottom: 6 }}>{'\u{1F4C5}\uFE0E'} Your calendar</div>
      <div style={{ padding: '6px 8px', background: 'var(--color-info-bg)', borderRadius: 6, borderLeft: '3px solid #42a5f5', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
        <span><b>Thu, Dec 10</b> {'\u00B7'} 8:00 AM {'\u00B7'} 6h</span>
        <span style={{ border: '1px solid var(--role-color)', color: 'var(--role-color)', borderRadius: 6, padding: '2px 6px', fontWeight: 700, fontSize: 10 }}>View / change</span>
      </div>
    </div>
  ),
  lateCheckinExplained: () => (
    <div style={{ ...wnCard, padding: 10, fontSize: 11, color: 'var(--text-primary)', textAlign: 'center' }}>
      <div style={{ fontSize: 10, fontWeight: 600, color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>You Earn</div>
      <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--role-color)' }}>$93.50</div>
      <div style={{ fontSize: 10, color: 'var(--text-tertiary)', lineHeight: 1.4, marginTop: 4, textAlign: 'left' }}>{'\u23F1\uFE0E'} You checked in at 10:47 AM, 1 h 47 min after the 9:00 AM start. Pay counts from check-in, so it's less than the $132.00 the job was booked at.</div>
    </div>
  ),
  findTheHub: () => (
    <div style={{ ...wnCard, padding: 10, fontSize: 11, background: '#b71c1c', color: '#fff', textAlign: 'center' }}>
      <div style={{ fontWeight: 800, fontSize: 13 }}>{'\u{1F50A}'} The family is looking for this tablet</div>
      <span style={{ display: 'inline-block', marginTop: 8, background: '#fff', color: '#b71c1c', borderRadius: 10, padding: '6px 14px', fontWeight: 800 }}>Found it {'\u2014'} stop the sound</span>
    </div>
  ),
  // v1.165.0 — is she on a call right now
  inCallNow: () => (
    <div style={{ ...wnCard, padding: 10, fontSize: 11, color: 'var(--text-primary)' }}>
      <div style={{ fontWeight: 700, fontSize: 13 }}>Mom right now</div>
      <div style={{ color: 'var(--color-success)', fontWeight: 700, marginTop: 4 }}>{'\u{1F4DE}'} In a call with Sam since 11:52 AM</div>
    </div>
  ),
  // v1.164.0 — checking what the Hub counts as up
  hubNoticingCheck: () => (
    <div style={{ ...wnCard, padding: 10, fontSize: 11, color: 'var(--text-primary)' }}>
      <div style={{ fontWeight: 700, marginBottom: 6, lineHeight: 1.4 }}>{'\u{1F319}'} Mom was restless all night, up on and off from about 9 PM to 5:50 AM. The longest quiet stretch was about an hour.</div>
      <span style={{ display: 'block', position: 'relative', height: 9, borderRadius: 3, background: 'var(--bg-surface)', border: '1px solid var(--border-color)', overflow: 'hidden' }}>
        {[[20, 30], [34, 40], [45, 58], [66, 70], [76, 88]].map(([a, b]) => <span key={a} style={{ position: 'absolute', top: 0, bottom: 0, left: a + '%', width: (b - a) + '%', background: '#1b7a3d' }} />)}
      </span>
    </div>
  ),
  // v1.163.0 — quiet hours, and calling twice to ring through
  quietRingThrough: () => (
    <div style={{ ...wnCard, padding: 10, fontSize: 11, color: 'var(--text-primary)', background: '#1f1a16' }}>
      <div style={{ color: '#f3ebe0', fontWeight: 800, fontSize: 13, textAlign: 'center' }}>{'\u{1F319}'} Mom</div>
      <div style={{ color: '#cbbfae', textAlign: 'center', margin: '6px 0' }}>Quiet hours, so this didn't ring. Call again within a minute to ring through.</div>
      <div style={{ display: 'flex', justifyContent: 'center', gap: 8 }}>
        <span style={{ background: '#b3261e', color: '#fff', borderRadius: 14, padding: '4px 10px', fontWeight: 700 }}>Hang up</span>
      </div>
    </div>
  ),
  // v1.170.0 — how sure each stretch is: seen, heard, household sounds
  hubHowSure: () => (
    <div style={{ ...wnCard, padding: 10, fontSize: 11, color: 'var(--text-primary)' }}>
      <div style={{ fontWeight: 800, marginBottom: 6 }}>{'\u{1F319}'} Mom was up again from about 3 AM to 4 AM (heard, not seen).</div>
      <div style={{ position: 'relative', height: 10, borderRadius: 3, background: 'var(--bg-surface)', border: '1px solid var(--border-color)', overflow: 'hidden', marginBottom: 6 }}>
        <span style={{ position: 'absolute', top: 0, bottom: 0, left: '0%', width: '30%', background: '#1b7a3d' }} />
        <span style={{ position: 'absolute', top: 0, bottom: 0, left: '60%', width: '10%', background: 'repeating-linear-gradient(45deg, #1b7a3d 0 3px, rgba(27,122,61,0.35) 3px 6px)' }} />
        <span style={{ position: 'absolute', top: 0, bottom: 0, left: '82%', width: '6%', background: 'rgba(27,122,61,0.35)' }} />
      </div>
      <div style={{ display: 'flex', gap: 10, color: 'var(--text-secondary)' }}>
        <span>Solid: seen</span><span>Striped: heard talking</span><span>Faint: household sounds</span>
      </div>
    </div>
  ),
  // v1.162.0 — Accessibility: Drop in on top, then the nights
  a11yNights: () => (
    <div style={{ ...wnCard, padding: 10, fontSize: 11, color: 'var(--text-primary)' }}>
      <div style={{ background: 'var(--role-color)', color: 'var(--text-on-primary)', borderRadius: 8, textAlign: 'center', padding: '6px 0', fontWeight: 800, marginBottom: 8 }}>{'\u{1F44B}'} Drop in on Mom</div>
      {[['Tue', [[0, 33], [65, 75]]], ['Mon', [[0, 31], [67, 73], [85, 100]]], ['Sun', [[0, 35], [84, 100]]]].map(([d, ups]) => (
        <div key={d} style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
          <span style={{ width: 24, color: 'var(--text-secondary)' }}>{d}</span>
          <span style={{ position: 'relative', flex: 1, height: 9, borderRadius: 3, background: 'var(--bg-surface)', border: '1px solid var(--border-color)', overflow: 'hidden' }}>
            {ups.map(([a, b], i) => <span key={i} style={{ position: 'absolute', top: 0, bottom: 0, left: a + '%', width: (b - a) + '%', background: '#1b7a3d' }} />)}
          </span>
        </div>
      ))}
    </div>
  ),
  hubVideoFill: () => (
    <div style={{ background: '#000', borderRadius: 10, aspectRatio: '16 / 10', position: 'relative', overflow: 'hidden', display: 'flex', flexDirection: 'column', alignItems: 'center', paddingTop: '6%' }}>
      <div style={{ width: '22%', aspectRatio: '1', borderRadius: '50%', background: '#d3d1c7' }} />
      <div style={{ width: '42%', height: '40%', background: '#888780', borderRadius: '40% 40% 0 0', marginTop: '2%' }} />
      <div style={{ position: 'absolute', left: 6, bottom: 6, background: 'rgba(0,0,0,0.5)', color: '#fff', borderRadius: 6, padding: '2px 6px', fontSize: 10 }}>Tap to see the whole picture</div>
    </div>
  ),
  // v1.160.0 — the person check: why a stretch counted
  hubPersonCheck: () => (
    <div style={{ ...wnCard, padding: 10, fontSize: 11, color: 'var(--text-primary)' }}>
      <div style={{ fontWeight: 800, marginBottom: 6 }}>{'\u{1F319}'} Mom was awake until about 11 PM.</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '3px 8px' }}>
        <span>9:02{'\u2013'}10:58 PM</span><span style={{ color: 'var(--role-color)', fontWeight: 700 }}>Up {'\u00b7'} person seen, talking</span>
        <span>10:58 PM{'\u2013'}6:50 AM</span><span style={{ color: 'var(--text-secondary)' }}>Quiet (TV on, nobody there)</span>
      </div>
    </div>
  ),
  // v1.158.0 — the Hub's status line and Refresh
  hubStatus: () => (
    <div style={{ ...wnCard, padding: 10, fontSize: 11, color: 'var(--text-primary)' }}>
      <div style={{ fontWeight: 800, marginBottom: 6 }}>InPlace Hub</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '5px 7px', borderRadius: 6, border: '1px solid var(--border-color)' }}>
        <span style={{ color: 'var(--text-secondary)' }}>Online {'\u00b7'} seen 1 min ago {'\u00b7'} locked to InPlace {'\u00b7'} charging 100%</span>
        <span style={{ marginLeft: 'auto', color: 'var(--role-color)', fontWeight: 700, whiteSpace: 'nowrap' }}>{'\u21BB'} Refresh</span>
      </div>
    </div>
  ),
  // 1.157.0 — drop-in: the Hub chimes, says who, and opens video by itself
  hubDropIn: () => (
    <div style={{ background: '#1d1b19', borderRadius: 12, padding: 6 }}>
      <div style={{ background: '#1f1a16', borderRadius: 7, padding: '14px 10px', color: '#f3ebe0', textAlign: 'center' }}>
        <div style={{ width: 38, height: 38, borderRadius: '50%', margin: '0 auto 6px', background: '#e8b04a', color: '#1f1a16', fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>S</div>
        <div style={{ fontSize: 15, fontWeight: 800 }}>{'\u{1F514}'} Sam is checking in</div>
        <div style={{ fontSize: 10.5, color: '#cbbfae', marginTop: 3 }}>Video, starting in a moment</div>
      </div>
      <div style={{ marginTop: 6, background: 'var(--bg-card)', borderRadius: 7, padding: '5px 8px', fontSize: 10.5, color: 'var(--text-primary)' }}>{'\u2611'} Keep the tablet on InPlace</div>
    </div>
  ),
  // v1.156.1 — the agent's Needs-you card, and calls that stop ringing elsewhere
  agentApprove: () => (
    <div style={{ ...wnCard, padding: 10, fontSize: 11.5, color: 'var(--text-primary)' }}>
      <div style={{ fontSize: 10, fontWeight: 800, color: 'var(--text-secondary)', marginBottom: 4 }}>NEEDS YOU</div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
        <div><strong>Review the InPlace Hub consent for Jane</strong><br /><span style={{ color: 'var(--text-secondary)', fontSize: 10.5 }}>Sam asked you, as the agent on record</span></div>
        <span style={{ background: 'var(--role-color)', color: 'var(--text-on-primary)', borderRadius: 7, padding: '3px 9px', fontWeight: 800, fontSize: 10.5 }}>Review</span>
      </div>
      <div style={{ marginTop: 8, background: 'var(--bg-surface)', borderRadius: 6, padding: '4px 6px', fontSize: 10.5 }}>{'\u{1F4F1}'} Answered on your other device</div>
    </div>
  ),
  // v1.156.1 — the overnight note leads the check-in briefing
  overnightFirst: () => (
    <div style={{ ...wnCard, padding: 10, fontSize: 11.5, color: 'var(--text-primary)' }}>
      <div style={{ borderLeft: '3px solid var(--role-color)', paddingLeft: 7, marginBottom: 6 }}>
        <div style={{ fontWeight: 800 }}>{'\u{1F319}'} Overnight</div>
        <div>Jane was up last night from about 2:04 AM to 5:10 AM (about 3 hours). Expect a nap.</div>
      </div>
      <div style={{ color: 'var(--text-secondary)', fontSize: 10.5 }}>Hand-off from Sam {'\u00b7'} Today's to-dos {'\u00b7'} What to know today</div>
    </div>
  ),
  // v1.156.0 — the drop-in consent, signed and recorded
  hubConsent: () => (
    <div style={{ ...wnCard, padding: 10, fontSize: 11.5, color: 'var(--text-primary)' }}>
      <div style={{ fontWeight: 800, marginBottom: 4 }}>Drop-in and noticing when Jane is up</div>
      <div style={{ color: 'var(--color-success)', fontWeight: 700 }}>{'\u2713'} Signed by Sam (agent under the durable power of attorney)</div>
      <div style={{ marginTop: 6, fontWeight: 700 }}>Who may drop in</div>
      <div>{'\u2611'} Sam {'\u00a0\u00a0'} {'\u2610'} Alex</div>
      <div style={{ marginTop: 6, background: 'var(--bg-surface)', borderRadius: 6, padding: '4px 6px' }}>{'\u{1F319}'} Jane was up last night from about 2:04 to 5:10 AM.</div>
    </div>
  ),
  // v1.155.7 — every year, and the holidays
  yearlyEvents: () => (
    <div style={{ ...wnCard, padding: 10 }}>
      <div style={{ fontSize: 10, fontWeight: 800, color: 'var(--text-secondary)', marginBottom: 4 }}>REPEATS</div>
      <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 8 }}>
        <span style={{ fontSize: 10.5, border: '1px solid var(--border-color)', borderRadius: 12, padding: '2px 8px', color: 'var(--text-secondary)' }}>Just once</span>
        <span style={{ fontSize: 10.5, border: '1px solid var(--border-color)', borderRadius: 12, padding: '2px 8px', color: 'var(--text-secondary)' }}>{'\u{1F501}'} Every week</span>
        <span style={{ fontSize: 10.5, background: 'var(--role-color)', color: 'var(--text-on-primary)', borderRadius: 12, padding: '2px 8px', fontWeight: 700 }}>{'\u{1F382}'} Every year on March 14</span>
      </div>
      <div style={{ fontSize: 11.5, color: 'var(--text-primary)', lineHeight: 1.6 }}>
        {'\u{1F382}'} Sam's birthday {'\u00b7'} Mar 14<br />{'\u{1F983}'} Thanksgiving {'\u00b7'} Nov 26<br />{'\u{1F384}'} Christmas {'\u00b7'} Dec 25
      </div>
    </div>
  ),
  // v1.155.5 — the sky background and the weather button under the clock
  hubWeather: () => (
    <div style={{ background: '#1d1b19', borderRadius: 12, padding: 6 }}>
      <div style={{ background: 'linear-gradient(165deg, #d3def3 0%, #a9bfe6 100%)', borderRadius: 7, padding: 10, color: '#14213d' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
          <div style={{ fontSize: 10, lineHeight: 1.25 }}><strong style={{ fontSize: 13 }}>Monday</strong><br />March 2, 2026</div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: 24, fontWeight: 800, lineHeight: 1 }}>8:25<span style={{ fontSize: 10 }}> PM</span></div>
            <div style={{ display: 'inline-block', marginTop: 4, background: 'rgba(255,255,255,0.8)', borderRadius: 12, padding: '2px 8px', fontSize: 11, fontWeight: 800 }}>{'\u{1F319}'} 41{'\u00B0'} {'\u00B7'} Clear</div>
          </div>
        </div>
        <div style={{ marginTop: 6, background: 'rgba(255,255,255,0.86)', borderRadius: 6, padding: '4px 7px', fontSize: 10.5 }}>Nothing else today {'\u{1F60C}'}</div>
      </div>
    </div>
  ),
  // v1.155.2 — "Jane will be here soon" on the Hub
  hubArriving: () => (
    <div style={{ background: '#1d1b19', borderRadius: 12, padding: 6 }}>
      <div style={{ background: 'rgba(16, 40, 33, 0.9)', borderRadius: 7, padding: 10, display: 'flex', justifyContent: 'center' }}>
        <div style={{ background: 'var(--bg-surface)', borderRadius: 10, border: '2px solid #1b6b5a', padding: '8px 10px', display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ width: 44, height: 44, borderRadius: 22, border: '3px solid #1b6b5a', background: '#e1f0eb', color: '#1b6b5a', fontSize: 18, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>J</div>
          <div>
            <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--text-primary)' }}>Jane will be here soon</div>
            <div style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>at 9:00 AM</div>
            <div style={{ marginTop: 4, display: 'inline-block', background: '#1b6b5a', color: '#fff', borderRadius: 6, padding: '2px 12px', fontSize: 11, fontWeight: 800 }}>OK</div>
          </div>
        </div>
      </div>
    </div>
  ),
  // v1.155.1 — Tomorrow at a glance, and the Hub's own Call button beside Text
  hubTomorrow: () => (
    <div style={{ background: '#1d1b19', borderRadius: 12, padding: 6 }}>
      <div style={{ background: 'var(--bg-surface)', borderRadius: 7, padding: 8 }}>
        <div style={{ ...wnCard, padding: '5px 7px' }}>
          <div style={{ fontSize: 8.5, fontWeight: 800, color: 'var(--text-secondary)' }}>TOMORROW {'·'} TUESDAY</div>
          <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-primary)' }}>Jane at 9:00 AM, Sam at 5:00 PM</div>
          <div style={{ fontSize: 10, color: 'var(--text-primary)', borderTop: '1px solid var(--border-color)', marginTop: 3, paddingTop: 3 }}><strong>1:00 PM</strong> Haircut at the salon</div>
        </div>
        <div style={{ display: 'flex', gap: 5, marginTop: 5 }}>
          <div style={{ flex: 1, background: '#1b7a3d', color: '#fff', borderRadius: 7, fontSize: 10.5, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4, padding: '4px 0' }}>
            <span style={{ width: 16, height: 16, borderRadius: 8, background: '#fff', color: '#1b7a3d', fontSize: 9, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>S</span> Call Sam
          </div>
          <div style={{ flex: 1, background: 'var(--role-color)', color: 'var(--text-on-primary)', borderRadius: 7, fontSize: 10.5, fontWeight: 800, textAlign: 'center', padding: '4px 0' }}>{'\u{1F4AC}'} Text my family</div>
        </div>
      </div>
    </div>
  ),
  // v1.155.0 — a photo the team chose, big on the Hub
  hubPhotos: () => (
    <div style={{ background: '#1d1b19', borderRadius: 12, padding: 6 }}>
      <div style={{ background: 'var(--bg-surface)', borderRadius: 7, padding: 8, display: 'grid', gridTemplateColumns: '1fr 1.2fr', gap: 6 }}>
        <div>
          <div style={{ fontSize: 9.5, color: 'var(--text-secondary)', lineHeight: 1.2 }}>Monday<br />March 2, 2026</div>
          <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--text-primary)' }}>10:45</div>
          <div style={{ ...wnCard, marginTop: 5, padding: '5px 7px', fontSize: 10.5, fontWeight: 700, color: 'var(--text-primary)' }}>Jane is here</div>
        </div>
        <div style={{ position: 'relative', borderRadius: 7, overflow: 'hidden', minHeight: 88, background: 'linear-gradient(160deg, #8fc7a8 0%, #3f8f6b 55%, #e8c46a 100%)' }}>
          <div aria-hidden="true" style={{ position: 'absolute', top: 14, left: '50%', marginLeft: -14, width: 28, height: 28, borderRadius: 14, background: '#f6d9b5' }} />
          <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, padding: '14px 7px 5px', background: 'linear-gradient(transparent, rgba(0,0,0,0.7))', color: '#fff' }}>
            <div style={{ fontSize: 10.5, fontWeight: 800 }}>Sam's first day of school</div>
            <div style={{ fontSize: 9 }}>From Jane {'·'} this morning</div>
          </div>
        </div>
      </div>
    </div>
  ),
  // v1.154.0 — the hand-off note from one caregiver to the next
  // v1.175.0 — speak the hand-off note
  handoffSpeak: () => (
    <div>
      <div style={{ ...wnCard, border: '1.5px solid var(--role-color)' }}>
        <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 0.4, color: 'var(--text-secondary)' }}>ANYTHING SAM SHOULD KNOW?</div>
        <div style={{ fontSize: 11, color: 'var(--text-primary)', marginTop: 5, padding: '6px 7px', borderRadius: 6, border: '1px solid var(--border-light)' }}>Mom had a big lunch and is napping. Evening pills are still due.</div>
        <div style={{ marginTop: 6, textAlign: 'center', fontSize: 11, fontWeight: 700, padding: '6px 0', borderRadius: 7, border: '1.5px solid var(--role-color)', background: 'var(--bg-teal-light)', color: 'var(--text-primary)' }}>{'🎤'}  Speak your note</div>
        <div style={{ marginTop: 6, textAlign: 'center', fontSize: 11, fontWeight: 700, padding: '6px 0', borderRadius: 7, background: 'var(--role-color)', color: 'var(--text-on-primary)' }}>Send to Sam</div>
      </div>
    </div>
  ),
  handoffNote: () => (
    <div>
      <div style={{ ...wnCard, border: '1.5px solid var(--role-color)' }}>
        <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-primary)' }}>Hand-off from Sam</div>
        <div style={{ fontSize: 10, color: 'var(--text-secondary)' }}>Written 4:48 PM</div>
        <div style={{ marginTop: 5 }}>
          <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 8, background: 'var(--color-success-bg)', color: 'var(--text-primary)' }}>Napping</span>
        </div>
        <div style={{ fontSize: 11, color: 'var(--text-primary)', marginTop: 5 }}>Mom is napping until 5:30. The back door sticks.</div>
        <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', marginTop: 4 }}>Evening meds {'·'} Still due 6:00 PM</div>
        <div style={{ marginTop: 6, textAlign: 'center', fontSize: 11, fontWeight: 700, padding: '6px 0', borderRadius: 7, background: 'var(--color-success)', color: 'var(--text-on-primary)' }}>Got it</div>
      </div>
    </div>
  ),
  // v1.153.3 — asleep at check-in, asked again at fifteen minutes
  asleepCheckIn: () => (
    <div>
      <div style={{ ...wnCard }}>
        <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 6 }}>Is Mom aware you{'’'}re here?</div>
        {['✅ Yes, they acknowledged me', '😴 Mom is asleep — I’ll ask when they wake'].map((t, i) => (
          <div key={i} style={{ fontSize: 10.5, padding: '5px 7px', borderRadius: 6, marginTop: 4, color: 'var(--text-primary)',
            border: i === 1 ? '1.5px solid var(--role-color)' : '1px solid var(--border-light)' }}>{t}</div>
        ))}
      </div>
      <div style={{ ...wnCard, border: '1.5px solid var(--role-color)' }}>
        <div style={{ fontSize: 10, color: 'var(--text-secondary)' }}>15 minutes later</div>
        <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-primary)' }}>Mom was asleep when you arrived. Does Mom know you{'’'}re here now?</div>
      </div>
    </div>
  ),
  // v1.151.0 — Request care, step 2: open request first, then the ranked list with stars
  rankedPicker: () => (
    <div>
      <div style={{ ...wnCard, border: '1.5px solid var(--role-color)' }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-primary)' }}>Post as open request</div>
        <div style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>The first to accept gets it</div>
      </div>
      <div style={{ ...wnCard }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-primary)' }}>Offer to a specific caregiver</div>
        {[['Sam', '\u2605 5.0 \u00b7 6 visits \u00b7 last week', true], ['Jane', 'Usually off Sundays \u00b7 \u2605 4.9', false]].map(([n, f, best]) => (
          <div key={n} style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6 }}>
            <span style={{ width: 20, height: 20, borderRadius: 10, background: 'var(--bg-primary)', border: '1px solid var(--border-light)', fontSize: 9, fontWeight: 700, color: 'var(--role-color)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{n[0]}</span>
            <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-primary)' }}>{n}</span>
            {best && <span style={{ fontSize: 8.5, fontWeight: 700, color: 'var(--role-color)', border: '1px solid var(--role-color)', borderRadius: 6, padding: '0 4px' }}>BEST MATCH</span>}
            <span style={{ fontSize: 10, color: 'var(--text-secondary)', marginLeft: 'auto' }}>{f}</span>
          </div>
        ))}
      </div>
      <div style={{ ...wnCard, display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
        <span style={{ color: 'var(--text-secondary)' }}>Your offer</span>
        <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>$23/hr {'\u00b7'} your usual</span>
      </div>
    </div>
  ),
  startEndTimes: () => (
    <div>
      <div style={{ ...wnCard }}>
        <div style={{ display: 'flex', gap: 8 }}>
          {[['Start', '1:30 PM'], ['End', '6:00 PM']].map(([k, v]) => (
            <div key={k} style={{ flex: 1 }}>
              <div style={{ fontSize: 9.5, fontWeight: 700, color: 'var(--text-secondary)' }}>{k}</div>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-primary)', border: '1px solid var(--border-color)', borderRadius: 6, padding: '4px 7px', marginTop: 2 }}>{v}</div>
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 4, marginTop: 7, flexWrap: 'wrap' }}>
          {['2 hr', '3 hr', '4 hr', '4\u00bd hr', '6 hr'].map((h) => (
            <span key={h} style={{ fontSize: 10, fontWeight: 600, padding: '2px 8px', borderRadius: 10, border: h === '4\u00bd hr' ? '1.5px solid var(--accent-color)' : '1px solid var(--border-color)', color: h === '4\u00bd hr' ? 'var(--accent-color)' : 'var(--text-secondary)' }}>{h}</span>
          ))}
        </div>
        <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', marginTop: 6 }}>Sun {'\u00b7'} 1:30 PM {'\u2013'} 6:00 PM {'\u00b7'} 4{'\u00bd'} hr</div>
      </div>
    </div>
  ),
  // v1.148.0 — a caregiver's offered time, answered on the one Needs-you card
  timeOfferCard: () => (
    <div>
      <div style={{ ...wnCard, border: '2px solid var(--accent-color)' }}>
        <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 10, background: 'var(--accent-color-dark)', color: 'var(--text-on-primary)' }}>{'\u{1F551}'} SCHEDULE</span>
        <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)', marginTop: 5 }}>Jane offered a time</div>
        <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', marginTop: 2 }}>Sun at 1:30 PM {'\u00b7'} instead of 9:00 AM {'\u00b7'} 4 hr</div>
        <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', marginTop: 2, fontStyle: 'italic' }}>{'\u201c'}Church until 1, I can come at 1:30{'\u201d'}</div>
        <div style={{ display: 'flex', gap: 6, marginTop: 7 }}>
          <span style={{ flex: 1, textAlign: 'center', fontSize: 10.5, fontWeight: 700, padding: '4px 10px', borderRadius: 7, background: 'var(--accent-color-dark)', color: 'var(--text-on-primary)' }}>Accept</span>
          <span style={{ fontSize: 10.5, fontWeight: 700, padding: '4px 10px', borderRadius: 7, border: '1px solid var(--border-color)', color: 'var(--color-error)' }}>Decline</span>
        </div>
      </div>
    </div>
  ),
  undoAccept: () => (
    <div>
      <div style={wnCard}>
        <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }}>Companionship {'\u00b7'} Tue 9:00 AM</div>
        <div style={{ fontSize: 10.5, color: 'var(--color-success)', fontWeight: 700, marginTop: 2 }}>{'\u2713'} Accepted</div>
      </div>
      <div style={{ ...wnCard, display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
        <span style={{ flex: 1, fontSize: 11, color: 'var(--text-primary)' }}>Accepted. Tapped by mistake?</span>
        <span style={{ fontSize: 10.5, fontWeight: 700, padding: '3px 10px', borderRadius: 7, background: 'var(--role-color)', color: 'var(--text-on-primary)' }}>Undo</span>
      </div>
    </div>
  ),
  // v1.146.0 — the pinned update on a caregiver's Home
  // v1.149 — the green Got it button, and Seen by under a note
  readReceipts: () => (
    <div>
      <div style={wnCard}>
        <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }}>Mom ate a full dinner tonight</div>
        <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginTop: 2 }}>Jane {'\u00B7'} Nov 22</div>
        <div style={{ marginTop: 6, padding: '7px 0', borderRadius: 8, background: 'var(--color-success, #2e7d32)', color: '#fff', fontSize: 12.5, fontWeight: 800, textAlign: 'center' }}>{'\u2713'} Got it! {'\u2014'} Mark read</div>
        <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', marginTop: 6 }}>
          <span style={{ fontWeight: 700, color: 'var(--color-success)' }}>Seen by </span>Sam
        </div>
      </div>
    </div>
  ),
  caregiverUpdate: () => (
    <div>
      <div style={{ ...wnCard, borderLeft: '4px solid var(--role-color)' }}>
        <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.06em', color: 'var(--role-color)' }}>{'\u{1F4A1}'} TIP FROM INPLACE</div>
        <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)', marginTop: 3 }}>Check-in works best at the door</div>
        <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', marginTop: 2 }}>Tap Check in as you arrive, so the family sees you got there.</div>
        <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginTop: 3 }}>{'\u2014'} Sam, InPlace</div>
        <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
          <span style={{ fontSize: 10.5, fontWeight: 700, padding: '3px 10px', borderRadius: 7, background: 'var(--role-color)', color: 'var(--text-on-primary)' }}>Got it</span>
          <span style={{ fontSize: 10.5, fontWeight: 700, padding: '3px 10px', borderRadius: 7, border: '1px solid var(--border-color)', color: 'var(--text-primary)' }}>Reply to Sam</span>
        </div>
      </div>
    </div>
  ),
  notice: () => (
    <div>
      <div style={wnHead}><span>{'🔔'} Notifications</span></div>
      <div style={{ ...wnCard, opacity: 0.55 }}>
        <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)', textDecoration: 'line-through' }}>Care task not checked off</div>
        <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>Evening meds {'·'} 5:00 PM</div>
      </div>
      <div style={{ textAlign: 'center', fontSize: 14, color: 'var(--text-tertiary)', margin: '-2px 0 4px' }}>{'↓'}</div>
      <div style={wnCard}>
        <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }}>{'✓'} Care task checked off</div>
        <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>Jane checked off Mom{'’'}s 5:00 PM task at 7:12 PM</div>
      </div>
    </div>
  ),
  cardDeclined: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '2px solid var(--accent-color)', background: 'var(--bg-attention-card)' }}>
      <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 0.4, color: 'var(--text-tertiary)', marginBottom: 4 }}>{'💳'} CARD DECLINED {'·'} FOR MOM</div>
      <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--text-primary)' }}>Card declined {'—'} Jane{'’'}s visit isn{'’'}t paid for yet</div>
      <div style={{ fontSize: 11, color: 'var(--text-tertiary)', margin: '4px 0 10px' }}>Visa ending 4242 was declined {'—'} there wasn{'’'}t enough money on it. The visit can{'’'}t start until it goes through.</div>
      <div style={{ display: 'flex', gap: 6 }}>
        <span style={{ ...wnPill('var(--accent-color-dark)', 'var(--text-on-primary)'), flex: 1, textAlign: 'center', padding: '8px 10px' }}>Try the card again</span>
        <span style={{ ...wnPill('var(--bg-card)', 'var(--accent-color)'), border: '1.5px solid var(--accent-color)', padding: '8px 10px' }}>Open {'›'}</span>
      </div>
    </div>
  ),
  // v1.120.1 — the payer is reminded until a reimbursement is paid
  // v1.121.0 — the loved one's page: the guide bar, and To do grouped by when (a747e1cb)
  lovedOnePage: () => (
    <div style={{ padding: '10px 10px 8px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ display: 'flex', gap: 5, overflow: 'hidden', marginBottom: 10 }}>
        {['Mom', 'To do', 'Notes', 'Calendar', 'Money'].map((c, i) => (
          <span key={c} style={{ ...wnPill(i === 1 ? 'var(--role-color)' : 'var(--bg-elevated)', i === 1 ? 'var(--text-on-primary)' : 'var(--text-secondary)'), borderRadius: 999, whiteSpace: 'nowrap' }}>{c}</span>
        ))}
      </div>
      <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 0.4, color: 'var(--text-tertiary)', marginBottom: 4 }}>NOW</div>
      {[['💊', 'Morning pills', '9:00 AM', true], ['🍽️', 'Lunch', '12:30 PM', false]].map(([ic, t, at, due]) => (
        <div key={t} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', marginBottom: 4, borderRadius: 8,
          border: `1.5px solid ${due ? 'var(--color-warning)' : 'var(--border-color)'}`, fontSize: 12 }}>
          <span style={{ width: 16, height: 16, borderRadius: '50%', border: '2px solid var(--border-color)', flexShrink: 0 }} />
          <span style={{ flex: 1, color: 'var(--text-primary)', fontWeight: 600 }}>{ic} {t}</span>
          <span style={{ color: 'var(--text-muted)' }}>{at}</span>
        </div>
      ))}
      <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 0.4, color: 'var(--text-tertiary)', margin: '8px 0 2px' }}>NEXT VISIT</div>
      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{'☐'} Water the kitchen plant</div>
    </div>
  ),
  toPay: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '2px solid var(--accent-color)', background: 'var(--bg-attention-card)' }}>
      <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 0.4, color: 'var(--text-tertiary)', marginBottom: 4 }}>{'💵'} TO PAY {'·'} FOR MOM</div>
      <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--text-primary)' }}>Pay $95.00 to Sam</div>
      <div style={{ fontSize: 11, color: 'var(--text-tertiary)', margin: '4px 0 10px' }}>Internet {'·'} approved, but no money has moved yet.</div>
      <span style={{ ...wnPill('var(--accent-color-dark)', 'var(--text-on-primary)'), display: 'block', textAlign: 'center', padding: '8px 10px' }}>Pay {'›'}</span>
    </div>
  ),
  // v1.124.0 — move a visit to another day (Pete, 10/19)
  // v1.125.2 — cancelling a visit in a series asks which (Pete, 10/28: "is this Nov 3 or the entire series?")
  cancelOneOrSeries: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 6 }}>Cancel visit</div>
      <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>This visit is part of a series. Cancel:</div>
      {[['Just Mon Nov 3', 'The other 5 visits stay as booked.', true], ['Mon Nov 3 and the 5 after it', 'Every visit through Mon Dec 8.', false]].map(([l, sub, on]) => (
        <div key={l} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: '7px 9px', marginBottom: 5, borderRadius: 8,
          border: on ? '2px solid var(--role-color)' : '1px solid var(--border-color)' }}>
          <span style={{ width: 12, height: 12, marginTop: 2, borderRadius: 6, flexShrink: 0, border: '2px solid var(--role-color)', background: on ? 'var(--role-color)' : 'transparent' }} />
          <span>
            <span style={{ display: 'block', fontSize: 12, fontWeight: 700, color: 'var(--text-primary)' }}>{l}</span>
            <span style={{ display: 'block', fontSize: 10.5, color: 'var(--text-secondary)' }}>{sub}</span>
          </span>
        </div>
      ))}
      <div style={{ marginTop: 6, padding: '6px 8px', borderRadius: 8, border: '2px dashed var(--accent-color)', fontSize: 10.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
        Jane cancelled this day only {'—'} the rest of the series is still with Jane.
      </div>
    </div>
  ),
  // v1.126.4 — Google place search in every address box
  placeSearch: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 0.4, color: 'var(--text-tertiary)', marginBottom: 6 }}>LOCATION</div>
      <div style={{ padding: '7px 10px', borderRadius: 8, border: '2px solid var(--role-color)', fontSize: 12.5, color: 'var(--text-primary)', marginBottom: 6 }}>first baptist</div>
      {[['First Baptist Church', '100 Main St, Springfield'], ['First Baptist Church Annex', '12 Elm St, Springfield']].map(([n, a], i) => (
        <div key={n} style={{ padding: '6px 8px', borderTop: i ? '1px solid var(--border-light)' : 'none', background: i ? 'transparent' : 'var(--bg-highlight)', borderRadius: 6 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)' }}>{n}</div>
          <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{a}</div>
        </div>
      ))}
      <div style={{ fontSize: 10, color: 'var(--text-tertiary)', textAlign: 'right', marginTop: 4 }}>Powered by Google</div>
    </div>
  ),
  // v1.127.0 — legs chain from where the last trip ended (Pete, 10/30)
  mileageLegs: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 6 }}>Mileage today</div>
      {[['Home → Diner', 'Lunch out', '2.1 mi'], ['Diner → Clinic', 'Shoulder appointment', '3.0 mi'], ['Clinic → Home', 'Back home', '2.6 mi']].map(([r, n, mi]) => (
        <div key={r} style={{ display: 'flex', gap: 8, padding: '6px 0', borderTop: '1px solid var(--border-light)' }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)' }}>{r}</div>
            <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{'“'}{n}{'”'}</div>
          </div>
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-primary)' }}>{mi}</div>
        </div>
      ))}
      <div style={{ fontSize: 9.5, fontWeight: 700, color: 'var(--text-muted)', margin: '6px 0 4px' }}>FROM</div>
      <div style={{ display: 'flex', gap: 6 }}>
        <span style={{ ...wnPill('var(--role-color-light)', 'var(--role-color-dark)'), flex: 1, textAlign: 'center', border: '2px solid var(--role-color)' }}>Clinic</span>
        <span style={{ ...wnPill('var(--bg-neutral)', 'var(--text-secondary)'), flex: 1, textAlign: 'center' }}>Use my location</span>
      </div>
      <span style={{ display: 'block', textAlign: 'center', marginTop: 6, padding: '6px 10px', borderRadius: 16, border: '1px solid var(--border-color)', color: 'var(--text-primary)', fontSize: 12 }}>{'↩'} Back to Mom{'’'}s home</span>
    </div>
  ),
  // v1.127.0 — appointment recording: pause, honest clock, screen kept on
  recordPause: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1px solid var(--color-error)', background: 'var(--bg-card)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ width: 9, height: 9, borderRadius: '50%', background: 'var(--color-error)' }} />
        <span style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--text-primary)' }}>Recording 14:32</span>
      </div>
      <div style={{ fontSize: 11, color: 'var(--text-secondary)', margin: '4px 0 8px' }}>The screen will stay on while recording.</div>
      <div style={{ display: 'flex', gap: 6 }}>
        <span style={{ ...wnPill('var(--bg-neutral)', 'var(--text-primary)'), flex: 1, textAlign: 'center' }}>{'❚❚'} Pause</span>
        <span style={{ ...wnPill('var(--color-error)', 'var(--text-on-primary)'), flex: 1, textAlign: 'center' }}>Stop &amp; file it</span>
      </div>
    </div>
  ),
  // v1.126.1 — visit mileage (Pete, 10/28: "make sure cost/gas is covered")
  mileageCaregiver: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13.5, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 6 }}>
        <span>Mileage today</span><span style={{ fontSize: 11, fontWeight: 500, color: 'var(--text-tertiary)' }}>50{'¢'} a mile</span>
      </div>
      {[['Home → CVS Pharmacy → Home', 'Picked up a prescription', '4.8 mi', '$2.40'], ['Home → Library → Home', 'Book drop', '3.2 mi', '$1.60']].map(([r, n, mi, c]) => (
        <div key={r} style={{ display: 'flex', gap: 8, padding: '6px 0', borderTop: '1px solid var(--border-light)' }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)' }}>{r}</div>
            <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{'“'}{n}{'”'}</div>
          </div>
          <div style={{ textAlign: 'right', fontSize: 12, fontWeight: 700, color: 'var(--text-primary)' }}>{mi}<div style={{ fontSize: 11, fontWeight: 400, color: 'var(--text-tertiary)' }}>{c}</div></div>
        </div>
      ))}
      <div style={{ height: 6, borderRadius: 3, background: 'var(--border-color)', margin: '6px 0 8px', overflow: 'hidden' }}><div style={{ width: '40%', height: 6, background: 'var(--role-color)' }} /></div>
      <span style={{ display: 'block', textAlign: 'center', padding: '7px 10px', borderRadius: 16, border: '2px solid var(--role-color)', color: 'var(--role-color)', fontSize: 12, fontWeight: 700 }}>+ Log a trip</span>
    </div>
  ),
  mileageFamily: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ padding: '8px 10px', borderRadius: 10, background: 'var(--color-warning-bg)', marginBottom: 8 }}>
        <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }}>3.4 mi past your 20-mile cap</div>
        <div style={{ fontSize: 11, color: 'var(--text-secondary)', margin: '2px 0 6px' }}>Library book drop {'·'} {'“'}Mom asked to return the library books{'”'}</div>
        <div style={{ display: 'flex', gap: 6 }}>
          <span style={{ ...wnPill('var(--role-color)', 'var(--text-on-primary)'), flex: 1, textAlign: 'center' }}>Approve $1.70</span>
          <span style={{ ...wnPill('var(--bg-neutral)', 'var(--text-secondary)'), flex: 1, textAlign: 'center' }}>{'Don’t pay'}</span>
        </div>
      </div>
      {[['CVS Pharmacy', '4.8 mi', '$2.40'], ['Dr. Patel → Kroger', '11.2 mi', '$5.60']].map(([n, mi, c]) => (
        <div key={n} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, padding: '4px 2px', borderTop: '1px solid var(--border-light)', color: 'var(--text-primary)' }}>
          <span>{n}</span><span>{mi} {'·'} {c}</span>
        </div>
      ))}
    </div>
  ),
  changeVisitDay: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--color-purple)', marginBottom: 8 }}>{'⏰'} Change this visit</div>
      <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
        {[['Day', 'Sat, Nov 14'], ['Start', '9:00 AM'], ['How long', '8 hrs']].map(([l, v]) => (
          <div key={l} style={{ flex: 1 }}>
            <div style={{ fontSize: 9.5, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 2 }}>{l}</div>
            <div style={{ fontSize: 11.5, padding: '5px 6px', borderRadius: 6, border: '1px solid var(--border-color)', color: 'var(--text-primary)' }}>{v}</div>
          </div>
        ))}
      </div>
      <div style={{ padding: '6px 8px', borderRadius: 8, background: 'var(--color-purple-bg)', fontSize: 12, fontWeight: 700, color: 'var(--color-purple)', marginBottom: 8 }}>Move to Sat, Nov 14 instead of Sat, Nov 7</div>
      <span style={{ ...wnPill('var(--color-purple)', 'var(--text-on-primary)'), display: 'block', textAlign: 'center', padding: '8px 10px' }}>Send to Jane</span>
    </div>
  ),
  // v1.123.0 — a time change says what moves (Pete, 10/19: "9am to 9am makes no sense")
  timeChangeWords: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '2px solid var(--accent-color)', background: 'var(--bg-attention-card)' }}>
      <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 0.4, color: 'var(--text-tertiary)', marginBottom: 4 }}>{'🕑'} SCHEDULE {'·'} FOR MOM</div>
      <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--text-primary)' }}>Jane asked to end a visit early</div>
      <div style={{ fontSize: 11, color: 'var(--text-tertiary)', margin: '4px 0 8px' }}>Thu, Nov 5 {'·'} End at 3:30 PM instead of 5:00 PM {'·'} 6½ hr instead of 8 hr</div>
      {[['Was', '9:00 AM', '5:00 PM', '8 hr', false], ['New', '9:00 AM', '3:30 PM', '6½ hr', true]].map(([l, a, b, h, isNew]) => (
        <div key={l} style={{ display: 'flex', gap: 8, alignItems: 'baseline', padding: '5px 8px', marginBottom: 3, borderRadius: 8, fontSize: 12,
          background: isNew ? 'var(--color-purple-bg)' : 'var(--bg-neutral)', border: isNew ? '1.5px solid var(--color-purple)' : '1.5px solid transparent' }}>
          <span style={{ width: 28, fontSize: 9.5, fontWeight: 800, color: isNew ? 'var(--color-purple)' : 'var(--text-muted)', textTransform: 'uppercase' }}>{l}</span>
          <span style={{ flex: 1, color: 'var(--text-secondary)' }}>{a} {'–'} <span style={isNew ? { color: 'var(--color-purple)', fontWeight: 800 } : {}}>{b}</span></span>
          <span style={{ color: isNew ? 'var(--color-purple)' : 'var(--text-muted)', fontWeight: isNew ? 800 : 400 }}>{h}</span>
        </div>
      ))}
    </div>
  ),
  // v1.120.0 — "Did the check arrive?" (feedback bfbb79bd)
  checkArrived: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 0.4, color: 'var(--text-tertiary)', marginBottom: 4 }}>{'💵'} DID IT ARRIVE?</div>
      <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--text-primary)' }}>Did Sam{'’'}s check for $42.00 arrive?</div>
      <div style={{ fontSize: 11, color: 'var(--text-tertiary)', margin: '4px 0 10px' }}>Groceries for Mom {'·'} approved, but nothing has marked it paid.</div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <span style={{ ...wnPill('var(--bg-card)', 'var(--role-color)'), border: '1.5px solid var(--role-color)', padding: '8px 14px' }}>Got it</span>
        <span style={{ fontSize: 12, color: 'var(--text-tertiary)', textDecoration: 'underline' }}>Not yet</span>
      </div>
    </div>
  ),
  // v1.120.0 — quiet hours says what it held (feedback 0783ec12)
  whileAway: () => (
    <div style={{ padding: '12px 12px 10px', borderRadius: 12, border: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
      <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 6 }}>{'🌙'} While you were away</div>
      {[['6:41 AM', 'Jane checked in'], ['6:55 AM', 'New note about Mom']].map(([t, x]) => (
        <div key={t} style={{ display: 'flex', gap: 8, padding: '5px 8px', marginBottom: 3, borderRadius: 8, background: 'var(--bg-elevated)', fontSize: 12 }}>
          <span style={{ color: 'var(--text-muted)', minWidth: 52 }}>{t}</span>
          <span style={{ flex: 1, color: 'var(--text-primary)' }}>{x}</span>
          <span style={{ color: 'var(--role-color)', fontWeight: 600 }}>Open</span>
        </div>
      ))}
    </div>
  ),
  id: () => (
    <div style={{ textAlign: 'center', padding: '6px 4px' }}>
      <div style={{ fontSize: 30 }}>{'🪪'}</div>
      <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--text-primary)', marginTop: 4 }}>Verify your ID</div>
      <div style={{ fontSize: 11, color: 'var(--text-tertiary)', margin: '4px 0 8px' }}>Driver{'’'}s license or passport {'·'} takes a minute</div>
      <span style={wnPill('var(--accent-color-dark)', 'var(--text-on-primary)')}>Upload a photo</span>
    </div>
  ),
};
window.WN_PREVIEW_KEYS = Object.keys(WN_PREVIEWS);

const WhatsNewModal = window.WhatsNewModal = ({ entries, onClose, onNavigate }) => {
  const [i, setI] = useState(0);
  const e = entries[Math.min(i, entries.length - 1)];
  if (!e) return null;
  const last = i >= entries.length - 1;
  const Preview = WN_PREVIEWS[e.preview];
  const btn = { minHeight: 44, padding: '0 16px', borderRadius: 12, fontSize: 14.5, fontWeight: 700, cursor: 'pointer' };
  return (
    <div role="dialog" aria-modal="true" aria-label="What's new in InPlace" data-testid="whats-new"
      style={{ position: 'fixed', inset: 0, zIndex: 10040, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ background: 'var(--bg-primary)', borderRadius: 18, width: '100%', maxWidth: 440, maxHeight: '92vh', overflowY: 'auto', boxSizing: 'border-box', padding: '18px 18px 16px', position: 'relative' }}>
        <button onClick={onClose} aria-label="Close"
          style={{ position: 'absolute', top: 8, right: 8, minWidth: 44, minHeight: 44, border: 'none', background: 'none', fontSize: 22, color: 'var(--text-tertiary)', cursor: 'pointer' }}>{'×'}</button>
        <div style={{ display: 'inline-block', padding: '3px 10px', borderRadius: 20, background: 'var(--color-info-bg)', color: 'var(--color-info)', fontSize: 11, fontWeight: 700, letterSpacing: 0.5, textTransform: 'uppercase' }}>
          What{'’'}s new{entries.length > 1 ? ` · ${i + 1} of ${entries.length}` : ''}
        </div>
        <h2 style={{ margin: '10px 40px 6px 0', fontSize: 20, fontWeight: 700, color: 'var(--text-primary)' }}>{e.title}</h2>
        <p style={{ margin: '0 0 12px', fontSize: 14, lineHeight: 1.55, color: 'var(--text-secondary)' }}>{e.body}</p>

        {Preview && (
          <div aria-hidden="true" style={{ position: 'relative', padding: '30px 12px 8px', borderRadius: 14, border: '1px solid var(--border-color)', background: 'var(--bg-surface)', pointerEvents: 'none', userSelect: 'none', marginBottom: 14 }}>
            <span style={WN_EXAMPLE_TAG}>Example</span>
            <Preview />
          </div>
        )}

        {Array.isArray(e.examples) && e.examples.length > 0 && (
          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 6 }}>Good for things like</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {e.examples.map((x) => (
                <span key={x} style={{ padding: '5px 10px', borderRadius: 14, background: 'var(--role-color-light)', color: 'var(--role-color)', fontSize: 12.5, fontWeight: 600 }}>{'“'}{x}{'”'}</span>
              ))}
            </div>
          </div>
        )}

        {Array.isArray(e.howTo) && e.howTo.length > 0 && (
          <div style={{ marginBottom: 14 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 6 }}>How to use it</div>
            <ol style={{ margin: 0, paddingLeft: 20, fontSize: 13.5, lineHeight: 1.6, color: 'var(--text-primary)' }}>
              {e.howTo.map((s) => <li key={s}>{s}</li>)}
            </ol>
          </div>
        )}

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {e.action && onNavigate && (
            <button onClick={() => { onClose(); if (e.action.focus) window.__pendingFocus = e.action.focus; onNavigate(e.action.page); }}
              style={{ ...btn, border: '1px solid var(--border-color)', background: 'var(--bg-card)', color: 'var(--role-color)' }}>
              {e.action.label}
            </button>
          )}
          <button onClick={() => (last ? onClose() : setI(i + 1))}
            style={{ ...btn, flex: 1, border: 'none', background: 'var(--accent-color)', color: 'var(--text-on-primary)' }}>
            {last ? 'Got it' : 'Next'}
          </button>
        </div>
        {entries.length > 1 && (
          <div style={{ display: 'flex', justifyContent: 'center', gap: 2, marginTop: 8 }}>
            {entries.map((x, k) => (
              <button key={x.id} onClick={() => setI(k)} aria-label={`Show ${x.title}`}
                style={{ width: 28, height: 28, minWidth: 28, minHeight: 28, padding: 0, border: 'none', background: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <span style={{ display: 'block', width: 8, height: 8, borderRadius: '50%', background: k === i ? 'var(--role-color)' : 'var(--border-color)' }} />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

// Mounted once in app.js. `ready` is false while anything else owns the screen (legal gate, ID
// gate, demo, an admin viewing as someone).
const WhatsNewHost = window.WhatsNewHost = ({ userId, ready, onNavigate }) => {
  const [entries, setEntries] = useState(null);
  const [replay, setReplay] = useState(false);
  const fetched = useRef(null);

  useEffect(() => {
    if (!ready || !userId || fetched.current === userId) return;
    fetched.current = userId;
    let gone = false;
    (async () => {
      try {
        const res = await apiFetch('/api/whats-new');
        if (!res?.ok || gone) return;
        const d = await res.json();
        if (!gone && Array.isArray(d.entries) && d.entries.length) { setReplay(false); setEntries(d.entries); }
      } catch { /* the splash is a courtesy; never in the way */ }
    })();
    return () => { gone = true; };
  }, [userId, ready]);

  // Help → "What's new" (or anything else) re-opens everything recent.
  useEffect(() => {
    const open = async () => {
      try {
        const res = await apiFetch('/api/whats-new?all=1');
        if (!res?.ok) return;
        const d = await res.json();
        if (Array.isArray(d.entries) && d.entries.length) { setReplay(true); setEntries(d.entries); }
        else if (typeof window.__showToast === 'function') window.__showToast('Nothing new in the last few weeks', 'info');
      } catch {}
    };
    window.addEventListener('inplace:whatsNew', open);
    return () => window.removeEventListener('inplace:whatsNew', open);
  }, []);

  if (!entries || !entries.length) return null;
  const close = () => {
    const ids = entries.map((e) => e.id);
    setEntries(null);
    if (replay) return;
    apiFetch('/api/whats-new/seen', { method: 'POST', body: JSON.stringify({ ids }) }).catch(() => {});
  };
  return <WhatsNewModal entries={entries} onClose={close} onNavigate={onNavigate} />;
};

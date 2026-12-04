// ─── Safe-Area Polyfill (Capacitor WKWebView) ───
// env(safe-area-inset-*) returns 0 when contentInsetAdjustmentBehavior=never.
// Detect actual safe area and expose as globals + CSS custom properties.
window.__safeAreaTop = 0;
window.__safeAreaBottom = 0;
// True only inside the Capacitor iOS WKWebView — the one surface where
// env(safe-area-inset-*) can report 0 while a notch/Dynamic Island really is covering the
// top of the page. Everywhere else a 0 inset means there is nothing to inset.
function isCapacitorIOS(){
  try{
    if(!window.Capacitor) return false;
    if(typeof window.Capacitor.isNativePlatform==='function' && !window.Capacitor.isNativePlatform()) return false;
    if(typeof window.Capacitor.getPlatform==='function') return window.Capacitor.getPlatform()==='ios';
    return false;
  }catch(e){ return false; }
}
// v1.134.0 — true only inside the Capacitor ANDROID app. Android 15+ draws the app under the
// status bar and the button bar (edge-to-edge), and Capacitor 8 tells the page how big they are
// AFTER it has loaded — through env() on new WebViews and as --safe-area-inset-* variables on
// every WebView. This polyfill used to measure once, at script start, before either arrived,
// so it read 0 and kept it: a caregiver's Samsung (11/18) had "Welcome, Kay!" under the clock
// and the Home/Find Work/Messages/Account bar under Android's own buttons.
function isCapacitorAndroid(){
  try{
    if(!window.Capacitor) return false;
    if(typeof window.Capacitor.isNativePlatform==='function' && !window.Capacitor.isNativePlatform()) return false;
    return typeof window.Capacitor.getPlatform==='function' && window.Capacitor.getPlatform()==='android';
  }catch(e){ return false; }
}
function probeInset(side, withCapVar){
  var d=document.createElement('div');
  var v='env(safe-area-inset-'+side+',0px)';
  if(withCapVar) v='max('+v+', var(--safe-area-inset-'+side+',0px))';
  d.style.cssText='position:absolute;visibility:hidden;padding-'+side+':'+v;
  document.body.appendChild(d);
  var px=parseFloat(getComputedStyle(d)['padding'+side.charAt(0).toUpperCase()+side.slice(1)])||0;
  document.body.removeChild(d);
  return px;
}
function applyInsets(top,bottom){
  var root=document.documentElement.style;
  var changed = top!==window.__safeAreaTop || bottom!==window.__safeAreaBottom;
  window.__safeAreaTop=top;
  window.__safeAreaBottom=bottom;
  // Write only what differs: the Android observer below watches this same style attribute,
  // and a write that changes nothing must not wake it.
  if(root.getPropertyValue('--sat')!==top+'px') root.setProperty('--sat',top+'px');
  if(root.getPropertyValue('--sab')!==bottom+'px') root.setProperty('--sab',bottom+'px');
  return changed;
}
(function(){try{
  var android=isCapacitorAndroid();
  // Probe env() to see if it returns real values
  var v=probeInset('top', android);
  var top=0,bottom=0;
  if(v>0 || android){
    top=v;
    bottom=probeInset('bottom', android);
  }else if(isCapacitorIOS()){
    // ─── v1.105.166 — env() returned 0. Only ONE surface lies about that. ───
    //
    // Pete, on Debbie's screen: "way too much void at the top of the screen."
    // Measured on production at 375x812: `env(safe-area-inset-top)` resolved to 0px, this
    // heuristic saw a tall screen and set --sat to 47px anyway, and the Messages container
    // duly drew a 47px spacer above the header — on top of the space the browser had
    // ALREADY left for the status bar. The status bar got reserved twice.
    //
    // env() returning 0 is only ever wrong in one place: the Capacitor iOS WKWebView with
    // contentInsetAdjustmentBehavior=never, which is what this polyfill was written for.
    // Everywhere else — a Safari tab, a home-screen PWA, Android, a desktop window — 0 is
    // the truth: the surface does not extend under the status bar, so nothing is needed.
    //
    // The old test was the screen's aspect ratio, which is not evidence about insets at all.
    // It fires on any tall phone in any browser, and (h/w > 1.7) fires on an ordinary
    // 2560x1440 desktop monitor too, for a 20px band of nothing.
    var h=Math.max(screen.height,screen.width),w=Math.min(screen.height,screen.width);
    top=(h/w>2.0)?(h>=852?59:47):20;
    bottom=(h/w>2.0)?34:0;
  }
  // Also set CSS vars (for any CSS that references them)
  applyInsets(top,bottom);

  // v1.134.0 — Android: keep listening. Capacitor writes --safe-area-inset-* on <html> when the
  // insets arrive and again whenever they change (rotation, keyboard, gesture vs 3-button nav).
  // Re-read on each; the App re-renders on 'inplace:safe-area' so inline paddings follow.
  if(android){
    var remeasure=function(){
      try{
        if(applyInsets(probeInset('top',true), probeInset('bottom',true))){
          window.dispatchEvent(new Event('inplace:safe-area'));
        }
      }catch(e){}
    };
    try{ new MutationObserver(remeasure).observe(document.documentElement,{attributes:true,attributeFilter:['style']}); }catch(e){}
    window.addEventListener('resize', remeasure);
    [300,1000,2500].forEach(function(ms){ setTimeout(remeasure, ms); });
  }
}catch(e){console.warn('safe-area polyfill error',e)}})();

// ─── Deep Link Handler (Capacitor App Links → OAuth callback) ───
// When OAuth runs in a Chrome Custom Tab (Android), the final redirect to
// yourinplace.com?oauth_code=... triggers App Links, which brings the user
// back to the Capacitor app. This listener catches that URL and navigates
// the WebView so the existing LoginPage OAuth-exchange code kicks in.
(function() {
  try {
    if (!window.Capacitor?.isNativePlatform?.()) return;
    var AppPlugin = window.Capacitor?.Plugins?.App;
    if (!AppPlugin) return;
    AppPlugin.addListener('appUrlOpen', function(data) {
      console.log('[DeepLink] appUrlOpen:', data.url);
      try {
        var url = new URL(data.url);
        // Custom scheme: inplace://oauth?oauth_code=...
        // Sent by server after Google/Apple OAuth completes in Chrome Custom Tab
        var oauthCode = url.searchParams.get('oauth_code');
        var oauthSignup = url.searchParams.get('oauth_signup');
        var oauthError = url.searchParams.get('oauth_error');
        if (oauthCode || oauthSignup || oauthError) {
          // Close the Chrome Custom Tab
          if (window.Capacitor?.Plugins?.Browser?.close) {
            window.Capacitor.Plugins.Browser.close();
          }
          // Navigate WebView so existing LoginPage OAuth exchange code runs
          var params = oauthCode ? 'oauth_code=' + oauthCode
            : oauthSignup ? 'oauth_signup=' + oauthSignup
            : 'oauth_error=' + oauthError;
          window.location.href = '/?' + params;
          return;
        }
        openOwnLink(url);
      } catch (e) {
        console.error('[DeepLink] Error handling appUrlOpen:', e);
      }
    });
    // v1.134.0 — a cold start from a link carries the URL here, not (always) as an event.
    if (typeof AppPlugin.getLaunchUrl === 'function') {
      AppPlugin.getLaunchUrl().then(function(r) {
        if (r && r.url) { try { openOwnLink(new URL(r.url)); } catch (e) { /* not ours */ } }
      }).catch(function() {});
    }
  } catch (e) { console.warn('[DeepLink] init error', e); }

  // ─── v1.134.0 — email links open in the app ───
  // Pete, 11/18: "when they click an email link it should open the app not chrome." The
  // Android build declares yourinplace.com links (AndroidManifest App Links, verified by
  // /.well-known/assetlinks.json). Android hands the link to the app; this puts the WebView
  // on it, so an invite's ?platformInvite=, a reset link, or /account do what they do in
  // Chrome. Same origin only — never navigate the app to a URL someone else chose.
  function openOwnLink(url) {
    if (!url || url.protocol !== 'https:') return;
    var host = url.hostname.replace(/^www\./, '');
    if (host !== window.location.hostname.replace(/^www\./, '')) return;
    var target = url.pathname + url.search + url.hash;
    var here = window.location.pathname + window.location.search + window.location.hash;
    if (!target || target === here) return;
    // Once per link: the app strips ?platformInvite= etc. after reading it, and getLaunchUrl
    // keeps answering with the launch link after the reload — without this, a loop.
    try {
      if (sessionStorage.getItem('inplace:openedLink') === url.href) return;
      sessionStorage.setItem('inplace:openedLink', url.href);
    } catch (e) { /* storage blocked: the event path still works, the launch path may repeat once */ }
    window.location.href = target;
  }
})();

// ─── PWA Install Prompt ───
const PWAInstallBanner = window.PWAInstallBanner = () => {
  const [deferredPrompt, setDeferredPrompt] = useState(null);
  const [dismissed, setDismissed] = useState(false);
  const [isStandalone, setIsStandalone] = useState(false);
  const [showInstructions, setShowInstructions] = useState(false);

  // Detect browser
  const ua = navigator.userAgent || '';
  const isSafari = /Safari/i.test(ua) && !/Chrome|CriOS|Chromium/i.test(ua);
  const isChrome = /Chrome|CriOS/i.test(ua) && !/Edge/i.test(ua);
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  useEffect(() => {
    // Check if already installed or running in native Capacitor shell
    if (window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone || window.Capacitor) {
      setIsStandalone(true);
      return;
    }
    // Check if previously dismissed
    if (localStorage.getItem('pwa_dismissed')) {
      setDismissed(true);
      return;
    }
    const handler = (e) => {
      e.preventDefault();
      setDeferredPrompt(e);
      window.__pwaInstallPrompt = e;
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  const handleInstall = async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') setDeferredPrompt(null);
    } else {
      setShowInstructions(true);
    }
  };

  const handleDismiss = () => {
    setDismissed(true);
    localStorage.setItem('pwa_dismissed', '1');
    setShowInstructions(false);
  };

  // Show for Safari/iOS even without deferredPrompt
  const canShow = deferredPrompt || (isSafari || isIOS);
  if (isStandalone || dismissed || !canShow) return null;

  return (
    <>
      <div className="pwa-install-banner">
        <img src="/icons/icon-192.png" alt="InPlace" className="pwa-install-banner-icon" />
        <div className="pwa-install-banner-text">
          <div className="pwa-install-banner-title">Add InPlace to Home Screen</div>
          <div className="pwa-install-banner-subtitle">Quick access to care coordination</div>
        </div>
        <button className="pwa-install-btn" onClick={handleInstall}>Install</button>
        <button className="pwa-install-dismiss" onClick={handleDismiss}>&times;</button>
      </div>

      {showInstructions && (
        <div className="pwa-instructions-overlay" onClick={() => setShowInstructions(false)}>
          <div className="pwa-instructions-modal" onClick={(e) => e.stopPropagation()}>
            <button className="pwa-instructions-close" onClick={() => setShowInstructions(false)}>&times;</button>
            <img src="/icons/icon-192.png" alt="InPlace" style={{ width: 56, height: 56, borderRadius: 12, marginBottom: 12 }} />
            <h3 style={{ margin: '0 0 4px', fontSize: 18, color: 'var(--role-color)' }}>Install InPlace</h3>
            <p style={{ margin: '0 0 16px', fontSize: 13, color: 'var(--text-tertiary)' }}>Add to your home screen for the best experience</p>

            {(isSafari || isIOS) && (
              <div className="pwa-instructions-section">
                <div className="pwa-instructions-browser-label">
                  <span style={{ fontSize: 18 }}>&#127760;</span> Safari
                </div>
                <div className="pwa-instructions-steps">
                  <div className="pwa-instructions-step">
                    <span className="pwa-step-num">1</span>
                    <span>Tap the <strong>Share</strong> button <span style={{ fontSize: 16 }}>&#xFE0E;&#x2B06;</span> at the bottom of your screen</span>
                  </div>
                  <div className="pwa-instructions-step">
                    <span className="pwa-step-num">2</span>
                    <span>Scroll down and tap <strong>"Add to Home Screen"</strong></span>
                  </div>
                  <div className="pwa-instructions-step">
                    <span className="pwa-step-num">3</span>
                    <span>Tap <strong>"Add"</strong> in the top right</span>
                  </div>
                </div>
              </div>
            )}

            {(isChrome || !isSafari) && (
              <div className="pwa-instructions-section">
                <div className="pwa-instructions-browser-label">
                  <span style={{ fontSize: 18 }}>&#127760;</span> Chrome
                </div>
                <div className="pwa-instructions-steps">
                  <div className="pwa-instructions-step">
                    <span className="pwa-step-num">1</span>
                    <span>Tap the <strong>three dots</strong> <strong>&#8942;</strong> menu in the top right</span>
                  </div>
                  <div className="pwa-instructions-step">
                    <span className="pwa-step-num">2</span>
                    <span>Tap <strong>"Add to Home screen"</strong> or <strong>"Install app"</strong></span>
                  </div>
                  <div className="pwa-instructions-step">
                    <span className="pwa-step-num">3</span>
                    <span>Tap <strong>"Install"</strong> to confirm</span>
                  </div>
                </div>
              </div>
            )}

            <button className="pwa-instructions-got-it" onClick={() => setShowInstructions(false)}>Got it</button>
          </div>
        </div>
      )}
    </>
  );
};

// ─── Offline Indicator + Sync Badge ───
const OfflineIndicator = window.OfflineIndicator = () => {
  const [offline, setOffline] = useState(!navigator.onLine);
  const [pendingCount, setPendingCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState(null);

  useEffect(() => {
    const goOffline = () => setOffline(true);
    const goOnline = () => {
      setOffline(false);
      // Auto-sync is handled by offlineQueue.js online listener
    };
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', goOnline);

    // Listen for pending count changes from OfflineQueue
    let unsub;
    if (window.OfflineQueue) {
      window.OfflineQueue.getPendingCount().then(setPendingCount).catch(() => {});
      unsub = window.OfflineQueue.onPendingChange(setPendingCount);
    }

    // Listen for SW sync trigger
    const handleSWMessage = (event) => {
      if (event.data?.type === 'OFFLINE_SYNC_TRIGGER' && window.OfflineQueue) {
        window.OfflineQueue.sync();
      }
    };
    navigator.serviceWorker?.addEventListener('message', handleSWMessage);

    return () => {
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', goOnline);
      if (unsub) unsub();
      navigator.serviceWorker?.removeEventListener('message', handleSWMessage);
    };
  }, []);

  // Clear sync result toast after 4 seconds
  useEffect(() => {
    if (!syncResult) return;
    const t = setTimeout(() => setSyncResult(null), 4000);
    return () => clearTimeout(t);
  }, [syncResult]);

  const handleManualSync = async () => {
    if (!window.OfflineQueue || syncing) return;
    setSyncing(true);
    try {
      const result = await window.OfflineQueue.sync();
      setSyncResult(result);
    } catch {
      setSyncResult({ synced: 0, failed: 0, error: true });
    }
    setSyncing(false);
  };

  // Sync success toast
  if (syncResult && syncResult.synced > 0 && !offline) {
    return (
      <div style={{
        position: 'fixed', top: 0, left: 0, right: 0, zIndex: 9999,
        background: '#16a34a', color: '#fff', textAlign: 'center',
        padding: '8px 12px', fontSize: '13px', fontWeight: 600,
      }}>
        Synced {syncResult.synced} offline action{syncResult.synced !== 1 ? 's' : ''} successfully
      </div>
    );
  }

  // Pending sync badge (online but have queued items)
  if (!offline && pendingCount > 0) {
    return (
      <div style={{
        position: 'fixed', top: 0, left: 0, right: 0, zIndex: 9999,
        background: '#f59e0b', color: '#fff', textAlign: 'center',
        padding: '6px 12px', fontSize: '13px', fontWeight: 600,
        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
      }}>
        <span style={{
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          width: '20px', height: '20px', borderRadius: '50%', background: '#fff', color: '#f59e0b',
          fontSize: '11px', fontWeight: 700,
        }}>{pendingCount}</span>
        <span>offline action{pendingCount !== 1 ? 's' : ''} waiting to sync</span>
        <button onClick={handleManualSync} disabled={syncing} style={{
          marginLeft: '8px', padding: '2px 10px', borderRadius: '4px',
          background: '#fff', color: '#f59e0b', border: 'none', fontWeight: 700,
          fontSize: '12px', cursor: syncing ? 'wait' : 'pointer', opacity: syncing ? 0.7 : 1,
        }}>
          {syncing ? 'Syncing...' : 'Sync Now'}
        </button>
      </div>
    );
  }

  if (!offline) return null;

  // Offline banner — updated message when items are queued
  return (
    <div style={{
      position: 'fixed', top: 0, left: 0, right: 0, zIndex: 9999,
      background: 'var(--color-warning)', color: 'var(--text-on-primary)', textAlign: 'center',
      padding: '6px 12px', fontSize: '13px', fontWeight: 600,
    }}>
      {pendingCount > 0
        ? `You're offline — ${pendingCount} action${pendingCount !== 1 ? 's' : ''} saved, will sync when reconnected`
        : "You're offline — check-ins, check-outs & notes will be saved locally"
      }
    </div>
  );
};

// ─── Demo Mode Banner ───
// Persistent header bar when logged in as a demo account.
// Shows current persona, quick-switch buttons for other demo accounts, and Exit Demo button.
const DemoModeBanner = window.DemoModeBanner = ({ currentUser, onSwitchAccount, onExit }) => {
  const [switching, setSwitching] = useState(null);

  const demoAccounts = [
    { email: 'paul@inplace.care', label: 'Paul', icon: '👨‍👩‍👧', color: 'var(--role-color)' },
    { email: 'maria@inplace.care', label: 'Maria', icon: '🤝', color: 'var(--role-color)' },
    { email: 'barbara@inplace.care', label: 'Barbara', icon: '🌷', color: 'var(--accent-color)' },
  ];

  const handleSwitch = async (account) => {
    if (account.email === currentUser?.email) return;
    setSwitching(account.email);
    try {
      const csrf = typeof getCsrfToken === 'function' ? getCsrfToken() : null;
      const hdrs = { 'Content-Type': 'application/json' };
      if (csrf) hdrs['X-CSRF-Token'] = csrf;
      const res = await fetch('/api/auth/demo-login', {
        method: 'POST',
        headers: hdrs,
        credentials: 'same-origin',
        body: JSON.stringify({ email: account.email }),
      });
      const data = await res.json();
      if (data.token) {
        // Set token in memory only (cookie cleared by server for demo logins)
        AUTH_TOKEN = data.token;
        // Clear stale active role from previous demo user
        if (window.setActiveRole) window.setActiveRole(null);
        if (window.connectSocket) connectSocket(data.token);
        onSwitchAccount(data.user || { role: 'family', roles: ['family'] });
      }
    } catch (err) {
      console.error('Demo switch failed:', err);
    }
    setSwitching(null);
  };

  return (
    <div className="demo-mode-banner">
      <div className="demo-mode-banner-inner">
        <span className="demo-mode-label">DEMO</span>
        <div className="demo-mode-accounts">
          {demoAccounts.map((account) => {
            const isActive = account.email === currentUser?.email;
            const isLoading = switching === account.email;
            return (
              <button
                key={account.email}
                onClick={() => handleSwitch(account)}
                disabled={isActive || switching !== null}
                className={`demo-mode-chip ${isActive ? 'active' : ''}`}
                style={{ '--chip-color': account.color }}
                title={`Switch to ${account.label}`}
              >
                {isLoading ? (
                  <span className="demo-mode-chip-spinner" />
                ) : (
                  <span className="demo-mode-chip-icon">{account.icon}</span>
                )}
                <span className="demo-mode-chip-label">{account.label}</span>
              </button>
            );
          })}
        </div>
        <button className="demo-mode-exit" onClick={onExit}>
          Exit Demo
        </button>
      </div>
    </div>
  );
};

// Dynamic calendar icon showing today's date number (red/white theme)
const _DayIcon = () => {
  const day = new Date().getDate();
  return React.createElement('svg', { width: 20, height: 20, viewBox: '0 0 20 20', style: { display: 'inline-block', verticalAlign: 'middle' } },
    React.createElement('rect', { x: 0, y: 0, width: 20, height: 20, rx: 3, fill: 'var(--text-on-primary)', stroke: 'var(--border-light)', strokeWidth: 1 }),
    React.createElement('rect', { x: 0, y: 0, width: 20, height: 6, rx: 3, fill: 'var(--color-error)' }),
    React.createElement('text', { x: 10, y: 15.5, textAnchor: 'middle', fontSize: 9, fontWeight: 700, fill: 'var(--text-primary)' }, day)
  );
};

// Main App Component — role-aware routing & sidebar

// ─── AdminPanelLazy (v1.85, infra #5) ───
// AdminPanel + AdminFinancials + SafetyFlagsTab live in bundle-admin.js,
// injected as a classic script the first time an admin opens this page.
// Components are window-globals, so no module system is needed.
const AdminPanelLazy = (props) => {
  const [ready, setReady] = React.useState(() => !!window.AdminPanel);
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    if (window.AdminPanel) return;
    const existing = document.getElementById('admin-bundle');
    const onload = () => { if (window.AdminPanel) setReady(true); else setFailed(true); };
    if (existing) {
      // Already injected (fast re-mount) — poll briefly for it to finish
      existing.addEventListener('load', onload);
      existing.addEventListener('error', () => setFailed(true));
      if (window.AdminPanel) setReady(true);
      return;
    }
    const s = document.createElement('script');
    s.id = 'admin-bundle';
    s.src = window.__ADMIN_BUNDLE_URL || '/js-compiled/bundle-admin.js';
    s.onload = onload;
    s.onerror = () => setFailed(true);
    document.head.appendChild(s);
  }, []);
  if (failed) return (
    <div style={{ padding: 32, textAlign: 'center' }}>
      <p>Couldn't load the admin tools — check your connection.</p>
      <button className="btn btn-primary" onClick={() => window.location.reload()}>Reload</button>
    </div>
  );
  if (!ready) return <LoadingSpinner text="Loading admin tools..." />;
  const AP = window.AdminPanel;
  return <AP {...props} />;
};

// ── Session-active flag helpers (v1.98.11) ────────────────────────────────
// Controls silent auto-restore. "Remember this device" → persistent flag in
// localStorage (survives browser/app close). Unchecked (default) → flag lives
// in sessionStorage only, so closing the browser/app ends the session and an
// unknown device (e.g. a shared phone) won't silently auto-log the user back in.
window.__setSessionActive = function (remember) {
  try {
    if (remember) {
      localStorage.setItem('inplace_session_active', '1');
      sessionStorage.removeItem('inplace_session_active');
    } else {
      sessionStorage.setItem('inplace_session_active', '1');
      localStorage.removeItem('inplace_session_active');
    }
  } catch {}
};
window.__hasActiveSession = function () {
  try {
    return localStorage.getItem('inplace_session_active')
      || sessionStorage.getItem('inplace_session_active');
  } catch { return null; }
};
window.__sessionIsPersistent = function () {
  try { return !!localStorage.getItem('inplace_session_active'); } catch { return false; }
};
window.__clearSessionActive = function () {
  try {
    localStorage.removeItem('inplace_session_active');
    sessionStorage.removeItem('inplace_session_active');
  } catch {}
};

// ─── The one place /api/auth/me becomes the client's user object (v1.105.76) ───
//
// There were SEVEN hand-written copies of this mapping. v1.105.70 added identityVerified and
// identityStatus to two of them — the boot restore and login — because MyAccount's Identity
// Verification card reads user.identityStatus and was showing "Not Verified" to a caregiver
// whose ID was approved. It fixed the two paths that were tested and left five untouched,
// including the one Julia actually takes: finishing caregiver onboarding.
//
// So she completed onboarding, the app rebuilt her user object without the field, and the card
// went back to "Not Verified" — the same bug, one commit after it was declared fixed, on a
// different path. That is what a field-by-field copy guarantees: adding a field is a chore you
// must remember to do N times, and nothing tells you when you miss one.
//
// Every setCurrentUser({...}) now goes through here. Per-site differences (a demo switch forces
// isDemo, impersonation forces isAdmin false) are passed as overrides, so a NEW field is added
// once and every path gets it. tests/clientUserShape.test.js fails the build if a raw object
// literal reappears.
const toClientUser = window.toClientUser = (u, overrides = {}) => {
  const roles = u.roles || (u.role ? [u.role] : []);
  return {
    id: u.id, email: u.email, role: u.role, roles,
    firstName: u.first_name || u.firstName, lastName: u.last_name || u.lastName,
    first_name: u.first_name || u.firstName, last_name: u.last_name || u.lastName,
    profilePhoto: u.profile_photo || u.profilePhoto || null,
    emailVerified: !!u.email_verified,
    isDemo: !!u.is_demo,
    isAdmin: !!u.is_admin,
    is_tester: !!u.is_tester,
    account_approved: !!u.account_approved,
    companionAccess: !!u.companion_access,
    onboardingComplete: u.onboarding_complete,
    selfOnboardingComplete: u.selfOnboardingComplete,
    careRecipientId: u.careRecipientId,
    // v1.130.0 — the care team leader turned on this person's simple phone screen.
    simpleMode: !!u.simpleMode,
    // The two that started this. Anything the server computes about who this person IS belongs
    // here, not in one caller.
    identityVerified: !!u.identityVerified,
    identityStatus: u.identityStatus,
    // v1.112.0 — the identity gate: { status, allowed, graceUntil, identityStatus } or null
    // when the server could not say (null is never drawn as blocked — the server enforces).
    careAccess: u.careAccess || null,
    ...overrides,
  };
};

const App = () => {
  // v1.134.0 — the Android app learns its status/button bar sizes after load (see the
  // safe-area polyfill above); re-render so inline paddings read the new values.
  const [, setInsetTick] = useState(0);
  useEffect(() => {
    const on = () => setInsetTick((n) => n + 1);
    window.addEventListener('inplace:safe-area', on);
    return () => window.removeEventListener('inplace:safe-area', on);
  }, []);
  // Detect URL params at init — BEFORE any useEffect or auto-login can race
  // Capture verify token BEFORE any replaceState can strip the URL
  const [pendingVerifyToken] = useState(() => {
    const p = new URLSearchParams(window.location.search);
    const vt = p.get('verify');
    if (vt) window.history.replaceState({}, '', window.location.pathname);
    return vt || null;
  });
  const [appState, setAppState] = useState(() => {
    if (pendingVerifyToken) return 'verifying-email';
    const p = new URLSearchParams(window.location.search);
    if (p.get('reset')) return 'reset-password';
    if (p.get('consent-response')) return 'consent-response';
    // OAuth callback: go straight to login so LoginPage can exchange the code
    if (p.get('oauth_code') || p.get('oauth_error')) return 'login';
    // OAuth signup: new user from Google/Apple → send to registration
    if (p.get('oauth_signup')) return 'register';
    // v1.88: referral links (?ref=CODE) and /register?role=caregiver land
    // straight on registration — RegisterPage reads ?ref itself to auto-claim.
    if (p.get('ref') || window.location.pathname === '/register') return 'register';
    return 'splash';
  });
  const [currentUser, setCurrentUser] = useState(null);
  // v1.98.8 — capture the notification/cold-start deep link HERE, in the state
  // initializer, because it runs on first render BEFORE the effect at ~line 585
  // strips the URL query with replaceState (that strip was eating page/focus/
  // careTeamId, so the tap always fell back to Home — the "top of the hero" bug).
  // v1.105.153 — how many people's notes are shared with me. Decides whether the Care Notes
  // tab exists at all; 0 means it never appears. Asked once, after auth.
  const [sharedNotesRecipients, setSharedNotesRecipients] = useState(0);
  // v1.105.153 — only the people who are NOT the family owner need this; the family has the
  // full care profile. One request, on role change, and a failure leaves the tab hidden rather
  // than showing one that cannot load.
  useEffect(() => {
    if (!currentUser || (currentUser.role || 'family') === 'family') { setSharedNotesRecipients(0); return; }
    let cancelled = false;
    const check = async () => {
      try {
        const res = await apiFetch('/api/notes/mine/recipients');
        if (cancelled || !res?.ok) return;
        const data = await res.json();
        setSharedNotesRecipients((data.recipients || []).length);
      } catch { /* no tab, rather than a broken one */ }
    };
    check();
    // ─── v1.105.184 — ask again, because access is granted while the app is open ───
    //
    // Julia: "when I click on notifications I can see the notes, but they don't 'live' anywhere
    // in the platform for me."
    //
    // The Care Notes tab exists only when this count is above zero, and it was asked EXACTLY
    // ONCE, on login. Julia had no read access at that moment, so she had no tab — and when
    // Pete ticked "read care notes" for her, nothing in her running app ever found out. A push
    // could still deep-link her INTO the notes, which is why she could see them and then had no
    // way back to them: the destination existed, the door did not.
    //
    // Re-asking when the app comes back to the foreground is the cheapest thing that makes a
    // permission change land without a re-login. Same trigger as the socket liveness probe.
    const onVisible = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [currentUser]);


  const [currentPage, setCurrentPage] = useState(() => {
    try {
      const p = new URLSearchParams(window.location.search);
      const focus = p.get('focus'); if (focus) window.__pendingFocus = focus;
      const team = p.get('careTeamId'); if (team) window.__pendingTeam = team;
      const conv = p.get('conversation'); if (conv) { window.__pendingConversation = conv; window.__pendingPage = 'messages'; return 'messages'; }
      // v1.174.1 — the outreach push's cold URL carries adminTab (+ unlock=1 for the passkey
      // sheet). Parked here because the query string is stripped before AdminPanel can read it.
      const adminTab = p.get('adminTab'); if (adminTab) { window.__pendingAdminTab = adminTab; if (p.get('unlock') === '1') window.__pendingAdminUnlock = true; }
      const page = p.get('page'); if (page) { window.__pendingPage = page; return page; }
    } catch {}
    return 'dashboard';
  });
  const [pageNavCount, setPageNavCount] = useState(0);

  // ─── v1.112.0 — the identity gate ───
  // apiFetch announces a 403 ID_REQUIRED (utils.js). Re-read who we are so the page becomes the
  // "Verify your ID" screen — e.g. a grace period that ran out while the app was open. Only the
  // gate fields are taken from the answer; everything else about the user object stays as the
  // login path built it (demo/impersonation overrides included).
  const refreshCareAccess = useCallback(async () => {
    const data = await fetchMe({ force: true });
    if (!data?.user) return false;
    setCurrentUser((prev) => prev ? {
      ...prev,
      careAccess: data.user.careAccess || null,
      identityStatus: data.user.identityStatus,
      identityVerified: !!data.user.identityVerified,
      selfOnboardingComplete: data.user.selfOnboardingComplete,
      careRecipientId: data.user.careRecipientId,
    } : prev);
    return true;
  }, []);
  useEffect(() => {
    let last = 0;
    const onGate = () => {
      const now = Date.now();
      if (now - last < 5000) return; // a page firing ten requests at once is one event
      last = now;
      refreshCareAccess().catch(() => {});
    };
    const onChanged = () => { refreshCareAccess().catch(() => {}); };
    window.addEventListener('inplace:id-required', onGate);
    window.addEventListener('inplace:care-access-changed', onChanged);
    return () => {
      window.removeEventListener('inplace:id-required', onGate);
      window.removeEventListener('inplace:care-access-changed', onChanged);
    };
  }, [refreshCareAccess]);
  // v1.104.4 — expose the current page to the ErrorBoundary crash reporter
  useEffect(() => { try { window.__currentPage = currentPage; } catch {} }, [currentPage]);
  // v1.105.187 — a screen change is a safe moment to apply a waiting app update (index.html
  // owns the check and the "App updated" card; it declines if a form has text or a modal is open).
  useEffect(() => { try { if (window.__swApplyPendingUpdate) window.__swApplyPendingUpdate(); } catch {} }, [currentPage]);
  const [showRequestCareModal, setShowRequestCareModal] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [showDisclaimer, setShowDisclaimer] = useState(false);
  const [pendingLegalDocs, setPendingLegalDocs] = useState([]);
  // v1.105.98 — shown once per browser session to demo visitors, in place of the legal gate.
  // sessionStorage, not localStorage: switching demo persona should not re-show it, but a
  // genuinely new visit should.
  const [showDemoOrientation, setShowDemoOrientation] = useState(false);
  // Dual-role: active role for users with multiple roles
  const [activeRole, setActiveRoleState] = useState(getActiveRole());
  // ─── v1.106.34 — how many jobs are waiting just for her ───
  //
  // Pete: "I'm not sure she even realizes they're there." The offers block collapses past
  // two now, so the pile no longer buries the screen — but a pile she cannot see is a pile
  // she still does not know about. The hub publishes the count; the bottom bar shows it on
  // Find Work, the tab she already has.
  const [offerCount, setOfferCount] = useState(0);
  useEffect(() => {
    const onCount = (e) => setOfferCount(Number(e?.detail) || 0);
    window.addEventListener('inplace:offerCount', onCount);
    return () => window.removeEventListener('inplace:offerCount', onCount);
  }, []);

  // Unread message count for nav badge
  const [unreadMsgCount, setUnreadMsgCount] = useState(0);
  // Admin alert count for nav badge
  const [adminAlertCount, setAdminAlertCount] = useState(0);
  const [adminAlertDetails, setAdminAlertDetails] = useState(null);
  // In-app notification badge (v1.56.0)
  const [unreadNotifCount, setUnreadNotifCount] = useState(0);
  // v1.105.98 — one effect rather than eight. setShowDisclaimer(true) is called from eight
  // places (login, demo login, refresh, OAuth return...) and adding a ninth branch to each was
  // how the old flow got hard to reason about. Demo orientation keys off the user instead, so
  // it also survives switching persona inside the demo without re-prompting.
  useEffect(() => {
    if (!currentUser || !currentUser.isDemo) { setShowDemoOrientation(false); return; }
    let seen = false;
    try { seen = sessionStorage.getItem('inplace_demo_oriented') === '1'; } catch { /* private mode */ }
    if (!seen) setShowDemoOrientation(true);
  }, [currentUser && currentUser.isDemo]);

  // ─── Admin Impersonation (View As) state ───
  const [impersonating, setImpersonating] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem('inplace_impersonation_user')); } catch { return null; }
  });

  // ─── v1.117.0 — journey tracking (utils.js InPlaceJourney; server: utils/tracking.js) ───
  // Before sign-in the "screen" is the app state (splash, register, login, invite...); after,
  // it is the page. An admin viewing as someone records nothing — that visit isn't theirs.
  useEffect(() => {
    if (impersonating || appState === 'restoring') return;
    try { window.InPlaceJourney?.page(appState === 'app' ? currentPage : appState); } catch {}
  }, [appState, currentPage, impersonating]);
  useEffect(() => {
    if (impersonating || appState !== 'app' || !currentUser?.id || currentUser.isDemo) return;
    try { window.InPlaceJourney?.identify(currentUser.id); } catch {}
  }, [appState, currentUser?.id, impersonating]);

  // ─── In-app navigation history (prevents PWA back-swipe from closing app) ───
  const navHistoryRef = useRef(['dashboard']);
  const popstateNavRef = useRef(false);

  // Push history state whenever currentPage changes (unless it's from popstate)
  useEffect(() => {
    if (appState !== 'app') return;
    const current = navHistoryRef.current;
    if (popstateNavRef.current) {
      popstateNavRef.current = false;
      return;
    }
    if (current[current.length - 1] !== currentPage) {
      current.push(currentPage);
      window.history.pushState({ page: currentPage }, '', window.location.pathname);
    }
  }, [currentPage, appState]);

  // v1.97.0 — ONE router for every notification tap: web push (via the service
  // worker's PUSH_NAVIGATE), native iOS/Android push taps, and clicks on the
  // in-app notification list all land here. Payload convention:
  // {type, page?, focus?, careTeamId?, conversationId?, sessionId?}.
  // `page` picks the SPA page; `focus` scrolls to / opens the specific item
  // (e.g. "reimbursement:<id>" auto-opens the approve modal for approvers).
  // Defined in its own UNCONDITIONAL effect — the session-restore effect above
  // early-returns for fresh sessions, so nothing tap-critical can live there.
  useEffect(() => {
    window.__handlePushNavigate = (d) => {
      if (!d) return;
      if (d.focus) window.__pendingFocus = d.focus;
      if (d.careTeamId) setSelectedCareTeamId(d.careTeamId);
      const t = String(d.type || '');
      // v1.105.126 — if a push is ABOUT a session, the screen it opens must say which one.
      // Pete, Aug 22: "I hit the notification and it takes me to the app with no indication
      // of what I'm supposed to be seeing." He was tapping overdue_check_out_family, which
      // carries a sessionId and falls through to the generic `d.page` branch below — so it
      // landed on the dashboard with nothing highlighted, twenty-three times.
      //
      // Set the focus for EVERY session-bearing push rather than adding another type to the
      // list underneath. The named branches keep their own assignment; this only reaches the
      // ones nobody thought to name.
      if (d.sessionId && !d.focus && !window.__pendingFocus) window.__pendingFocus = `session:${d.sessionId}`;
      // Compute the destination page, then route through applyTarget() below so
      // EVERY tap (web push, native push, in-app list) gets the same clobber
      // protection the web-URL cold path already has.
      let target = null;
      // v1.105.99 — an incoming call arriving as a push (the phone was locked, so there was no
      // socket to ring). Tapping it must land on Messages with enough to answer: the room, the
      // type and who is calling. Without this branch the push would fall through to the default
      // and open the dashboard, which is a call you cannot pick up.
      if (t === 'call_incoming') {
        window.__pendingCall = {
          roomName: d.roomName,
          callType: d.callType,
          callerId: d.callerId,
          callerName: d.callerName,
          at: Date.now(), // v1.156.1 — stamped from the tap, so Messages offers it
        };
        try { window.dispatchEvent(new Event('inplace:pending-call')); } catch { /* Messages picks it up on mount */ }
        target = 'messages';
      } else if ((t === 'message' || t === 'video_call') && d.conversationId) {
        window.__pendingConversation = d.conversationId;
        target = 'messages';
      } else if (t.startsWith('reimbursement')) {
        target = 'care-team';
      } else if (t === 'time_change' || t === 'time_change_accepted' || t === 'time_change_expired') {
        // v1.124.1 — a change to a BOOKED visit opens that visit on Home, where both hubs claim
        // `session:` focus and draw the review. It went to Find Work (caregiver) / Schedule
        // (family), where nothing claims it: Tina tapped Pete's Nov 7 → Nov 14 request and
        // landed on a job board.
        if (d.sessionId && !d.focus) window.__pendingFocus = `session:${d.sessionId}`;
        target = 'dashboard';
      } else if (t === 'care_request' || t === 'care_request_accepted' || t === 'time_proposal' || t === 'proposal_accepted' || t === 'proposal_declined' || t === 'proposal_expired') {
        if (d.sessionId && !d.focus) window.__pendingFocus = `session:${d.sessionId}`;
        target = (window.__currentRole || 'family') === 'caregiver' ? 'find-work' : 'schedule';
      } else if (t === 'new_job') {
        target = 'find-work';
      } else if (t === 'check_in_reminder' || t === 'check_out_reminder' || t === 'caregiver_arriving' || t === 'caregiver_arriving_recipient' || t === 'session_in_progress' || t === 'session_complete') {
        if (d.sessionId && !d.focus) window.__pendingFocus = `session:${d.sessionId}`;
        target = 'dashboard';
        // v1.149.1 — "Session Complete" opens the visit report (with its Got it button). If Home
        // is already open it does not remount, so its claim() has to be told to look.
        setTimeout(() => window.dispatchEvent(new Event('inplace:focus')), 0);
      } else if (t === 'team_note' || t === 'observation_attention' || t === 'family_visit') {
        // ─── v1.105.153 — send them where they can actually read it ───
        //
        // The push carries page:"care-profile", which is the FAMILY's record and loads an
        // endpoint restricted to family/admin/care_for. Julia is on Betty's care team and is
        // allowed to read the note (the fan-out is gated on READ_NOTES since v1.105.81) — she
        // just landed on a page that then told her she had no care recipient.
        //
        // Routed on the viewer, not on the note: the family owner keeps the full profile,
        // everyone else gets the notes list. A caregiver who is not on the team never receives
        // this push at all, so this branch is not what decides who may read.
        // v1.105.156 — visits land on the same screen as notes now, so they route the same
        // way. A visit has no note id to focus; opening on the right person is the whole job.
        if (d.careRecipientId) window.__pendingNoteRecipientId = d.careRecipientId;
        if (d.noteId && !d.focus) window.__pendingFocus = `note:${d.noteId}`;
        // v1.105.163 — a visit push carries visitId, not noteId. Without this it arrived with
        // no focus at all and dropped the person at the top of a long page to go hunting,
        // which is the exact complaint.
        if (d.visitId && !d.noteId && !d.focus) window.__pendingFocus = `visit:${d.visitId}`;
        target = (window.__currentRole || 'family') === 'family' ? 'care-profile' : 'care-notes';
        // v1.149.1 — if that page is already open it does not remount, so tell it (CareProfile
        // switches to the right person and claims the focus; TeamNotes ignores what it can't use).
        setTimeout(() => window.dispatchEvent(new Event('inplace:focus')), 0);
      } else if (t.startsWith('care_task') || t.startsWith('care_event')) {
        target = 'dashboard';
      } else if (t === 'safety_flag') {
        // v1.105.177 — there was no branch here at all, and the payload carried no `page`, so
        // `target` stayed null and the whole handler returned: the tap opened the app and did
        // nothing. Pete: "just dead ends. found it when i went looking in admin."
        if (d.flagId && !d.focus) window.__pendingFocus = `safetyFlag:${d.flagId}`;
        target = 'admin';
      } else if (t === 'cancel_fee_notice' || t === 'cancel_fee_pending' || t === 'cancel_fee_waived') {
        // v1.109.9 — Pete (9d286a8a): "I tapped on the push notification and it just brought me
        // to the homepage. No explanation or no indication that there's a place for me to
        // indicate something is wrong." No branch, no `page` in the payload: target stayed null
        // and the tap did nothing. The fee sheet is mounted at the root and claims this token
        // on mount (cold start) and on inplace:focus (warm).
        if (d.sessionId) window.__pendingFocus = `cancelFee:${d.sessionId}`;
        setTimeout(() => window.dispatchEvent(new Event('inplace:focus')), 0);
        target = 'dashboard';
      } else if (t === 'overdue_check_in_family') {
        // v1.128.0 — "hasn't checked in" opens the choice: more time, a message, or cancel.
        if (d.sessionId) window.__pendingFocus = d.focus || `checkinOverdue:${d.sessionId}`;
        setTimeout(() => window.dispatchEvent(new Event('inplace:focus')), 0);
        target = 'dashboard';
      } else if (t === 'hold_declined' || t === 'payment_hold') {
        // v1.117.0 — a declined card hold opens the sheet with "Try the card again".
        if (d.sessionId) window.__pendingFocus = d.focus || `holdDeclined:${d.sessionId}`;
        setTimeout(() => window.dispatchEvent(new Event('inplace:focus')), 0);
        target = 'dashboard';
      } else if (t === 'review_received') {
        // v1.107.8 — her own profile, where the review is.
        if (d.caregiverId) window.__viewCaregiverId = d.caregiverId;
        target = 'caregiver-profile';
      } else if (t === 'kindred_relay') {
        target = 'messages';
      } else if (t === 'admin_setting_change') {
        target = 'dashboard';
      } else if (d.page === 'admin' && d.adminTab) {
        // v1.174.2 — any admin push that names its tab (the Checkr pushes say "bgchecks"): the
        // same passkey sheet as an outreach reply, then that tab. Caregiver-side background-check
        // pushes (bg_check_approved, …) say page:"account" and never reach this branch.
        window.__pendingAdminTab = d.adminTab;
        window.__pendingAdminUnlock = true;
        setTimeout(() => window.dispatchEvent(new Event('inplace:admin-unlock')), 0);
        target = 'admin';
      } else if (t === 'checkr_blocked') {
        // Sent before v1.174.2 without an adminTab; same destination.
        window.__pendingAdminTab = 'bgchecks';
        window.__pendingAdminUnlock = true;
        setTimeout(() => window.dispatchEvent(new Event('inplace:admin-unlock')), 0);
        target = 'admin';
      } else if (t === 'outreach_reply') {
        // v1.174.1 — Pete, 12/4: tapping an outreach reply "opens the app" and nothing else —
        // no branch, no `page`, so target stayed null. Now: passkey, then Admin → Outreach.
        // AdminPanel reads both flags on mount (cold) or on inplace:admin-unlock (already open).
        window.__pendingAdminTab = 'outreach';
        window.__pendingAdminUnlock = true;
        setTimeout(() => window.dispatchEvent(new Event('inplace:admin-unlock')), 0);
        target = 'admin';
      } else if (d.page) {
        // Generic deep-link (e.g. team_note / observation_attention → care-profile)
        target = d.page;
      }
      // v1.109.9 — the other half of v1.105.126. That change set a `session:` focus for every
      // session-bearing push "rather than adding another type to the list" — but left `target`
      // null for any type with no branch and no `page`, and a null target returns right here.
      // So session_cancelled, no_show_cancelled, caregiver_no_show, the cancellation-fee pushes
      // (9d286a8a) and the rest wrote a focus nobody would ever read and opened nothing. Both
      // homes (Dashboard, CaretakerHub) claim `session:` and open the visit.
      if (!target && d.sessionId) target = 'dashboard';
      if (!target) return;
      // v1.121.0 — reimbursements moved to the loved one's page; old and new taps both land there.
      if (typeof lovedOneRoute === 'function') target = lovedOneRoute(target, window.__pendingFocus, d.careTeamId);
      // v1.98.14 — stash + self-re-assert. On a native/cold push tap the router
      // fires while the async /auth/me restore is still landing on 'dashboard';
      // a one-shot setCurrentPage loses that race and the tap "falls to Home"
      // (the messages-push-goes-to-homepage bug). Stashing __pendingPage also lets
      // the appState/currentUser re-assert effect protect it, and this local loop
      // covers the already-warm case. Cleared once the window closes.
      window.__pendingPage = target;
      setCurrentPage(target);
      let ticks = 0;
      const iv = setInterval(() => {
        ticks += 1;
        setCurrentPage(target);
        if (ticks >= 9) {
          clearInterval(iv);
          if (window.__pendingPage === target) window.__pendingPage = null;
        }
      }, 200);
    };
  }, []);
  // v1.174.1 — a native tap that arrived before the router above existed (cold start) was parked
  // by utils.js; route it now instead of losing it. Declared after the router's effect, so it runs
  // after it.
  useEffect(() => {
    if (!window.__pendingPushTap || !window.__handlePushNavigate) return;
    const parked = window.__pendingPushTap;
    window.__pendingPushTap = null;
    window.__handlePushNavigate(parked);
  }, []);

  // v1.98.5/.6 — Apply a stashed cold-start deep link AFTER the app is ready.
  // The async /auth/me restore (and invite/oauth paths) land on 'dashboard' by
  // default, and those setters can fire across SEVERAL ticks — clobbering a
  // notification tap's target page ("top of the hero" bug). A single re-apply
  // loses to a later clobber, so we re-assert the target through the restore
  // window (~1.8s), then release. The target component's focus effect then
  // consumes window.__pendingFocus to scroll to / open the exact item.
  useEffect(() => {
    if (appState !== 'app' || !window.__pendingPage) return;
    const target = window.__pendingPage;
    if (window.__pendingTeam) setSelectedCareTeamId(window.__pendingTeam);
    setCurrentPage(target);
    let ticks = 0;
    const iv = setInterval(() => {
      ticks += 1;
      setCurrentPage(target); // re-assert to beat late 'dashboard' defaults
      if (ticks >= 9) {
        clearInterval(iv);
        window.__pendingPage = null;
        window.__pendingTeam = null;
      }
    }, 200);
    return () => clearInterval(iv);
  }, [appState, currentUser]);

  // Expose modal opener and navigation for child components
  useEffect(() => {
    window.__openRequestCareModal = (prefillDate, prefillCaregiver) => {
      if (prefillDate) window.__requestCareDate = prefillDate;
      if (prefillCaregiver) window.__requestCareCaregiver = prefillCaregiver;
      setShowRequestCareModal(true);
    };
    // v1.129.2 — open the booking form on a sent request, filled in, to edit it.
    window.__openEditRequest = (sessionId) => {
      if (!sessionId) return;
      window.__requestCareEdit = { sessionId };
      setShowRequestCareModal(true);
    };
    window.__navigateTo = (page) => setCurrentPage(page);
    window.__navHistory = navHistoryRef.current; // expose for feedback context

    // Push initial history entry so there's always something to go back to
    window.history.replaceState({ page: 'dashboard' }, '', window.location.pathname);

    const handlePopState = (e) => {
      // v1.125.1 — a screen that pushed its own history entry (Admin → Outreach's conversation)
      // gets Back first, and Back stops there. Checking `e.state.modal` below cannot do this:
      // after Back, e.state is the entry we LANDED on — the page underneath — so the page
      // router popped Admin too ("I can't go back a screen without exiting Admin").
      if (typeof window.__modalBackHandler === 'function') {
        const h = window.__modalBackHandler;
        window.__modalBackHandler = null;
        h();
        return;
      }
      // Skip if a modal is cleaning up its own history entry
      if (window.__skipPopstate) return;
      // If a modal pushed its own history state, let the modal handle it
      if (e.state?.modal) return;
      if (navHistoryRef.current.length > 1) {
        navHistoryRef.current.pop();
        const prevPage = navHistoryRef.current[navHistoryRef.current.length - 1];
        popstateNavRef.current = true;
        setCurrentPage(prevPage);
      } else {
        // At root — push a dummy entry so next back doesn't close PWA
        window.history.pushState({ page: 'dashboard' }, '', window.location.pathname);
      }
    };
    window.addEventListener('popstate', handlePopState);

    return () => {
      delete window.__openRequestCareModal;
      delete window.__navigateTo;
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  // ─── Swipe-back navigation ───
  // Swipe from left edge → history.back() (like mobile browser back gesture)
  useEffect(() => {
    let touchStartX = 0;
    let touchStartY = 0;
    let swiping = false;

    const onTouchStart = (e) => {
      const touch = e.touches[0];
      // Only trigger from left 30px edge
      if (touch.clientX < 30) {
        touchStartX = touch.clientX;
        touchStartY = touch.clientY;
        swiping = true;
      }
    };

    const onTouchEnd = (e) => {
      if (!swiping) return;
      swiping = false;
      const touch = e.changedTouches[0];
      const dx = touch.clientX - touchStartX;
      const dy = Math.abs(touch.clientY - touchStartY);
      // Require horizontal swipe > 80px and mostly horizontal (not vertical scroll)
      if (dx > 80 && dy < dx * 0.5) {
        window.history.back();
      }
    };

    document.addEventListener('touchstart', onTouchStart, { passive: true });
    document.addEventListener('touchend', onTouchEnd, { passive: true });
    return () => {
      document.removeEventListener('touchstart', onTouchStart);
      document.removeEventListener('touchend', onTouchEnd);
    };
  }, []);

  // ─── Unread message count polling ───
  useEffect(() => {
    if (appState !== 'app' || !currentUser) return;
    const fetchUnread = async () => {
      try {
        const res = await apiFetch('/api/messages/conversations');
        if (res?.ok) {
          const data = await res.json();
          const total = (data.conversations || []).reduce((sum, c) => sum + (c.unreadCount || 0), 0);
          setUnreadMsgCount(total);
        }
      } catch {}
    };
    // v1.106.6 — only while the tab is visible; `new_message` over the socket already keeps
    // this badge honest for anyone actually looking at the app.
    return startVisiblePoll(fetchUnread, 30000);
  }, [appState, currentUser?.id]);

  // ─── Admin alert count polling (admin users only) ───
  useEffect(() => {
    if (appState !== 'app' || !currentUser?.isAdmin) return;
    const fetchAlerts = async () => {
      try {
        const res = await apiFetch('/api/admin/alerts');
        if (res?.ok) {
          const data = await res.json();
          setAdminAlertCount(data.total || 0);
          setAdminAlertDetails(data);
        }
      } catch {}
    };
    // v1.105.113 — dismissing needs to re-ask, not assume. Work items are no longer
    // suppressible by the snapshot, so the honest count after a dismiss is whatever the server
    // still says is outstanding.
    window.__refetchAdminAlerts = fetchAlerts;
    return startVisiblePoll(fetchAlerts, 60000);
  }, [appState, currentUser?.id, currentUser?.isAdmin]);

  // ─── In-app notification count polling (v1.56.0) ───
  useEffect(() => {
    if (appState !== 'app' || !currentUser) return;
    const fetchNotifCount = async () => {
      try {
        const res = await apiFetch('/api/push/notifications?limit=1');
        if (res?.ok) {
          const data = await res.json();
          setUnreadNotifCount(data.unreadCount || 0);
        }
      } catch {}
    };
    return startVisiblePoll(fetchNotifCount, 30000);
  }, [appState, currentUser?.id]);

  // ─── Version heartbeat — notify (not auto-reload) when a new deploy lands ───
  const [updateAvailable, setUpdateAvailable] = useState(null);
  useEffect(() => {
    const checkVersion = async () => {
      try {
        const res = await fetch('/api/version', { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        if (data.version && data.version !== window.APP_VERSION) {
          console.log(`[version] New version available: ${data.version} (current: ${window.APP_VERSION})`);
          setUpdateAvailable(data.version);
        }
      } catch {}
    };
    // Check on tab focus (but only once per 5 min to avoid spam during active dev)
    let lastCheck = 0;
    const onVisChange = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastCheck > 5 * 60 * 1000) {
        lastCheck = Date.now();
        checkVersion();
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    // Also check every 10 minutes while tab is open
    const interval = setInterval(checkVersion, 10 * 60 * 1000);
    // Initial check after 30s (let the app finish loading first)
    const initTimeout = setTimeout(() => { lastCheck = Date.now(); checkVersion(); }, 30000);
    return () => {
      document.removeEventListener('visibilitychange', onVisChange);
      clearInterval(interval);
      clearTimeout(initTimeout);
    };
  }, []);

  // Update unread count on real-time message events
  useEffect(() => {
    if (typeof onSocketEvent !== 'function') return;
    const cleanup = onSocketEvent('new_message', () => {
      // Bump count optimistically, then re-fetch
      setUnreadMsgCount(c => c + 1);
      apiFetch('/api/messages/conversations').then(async res => {
        if (res?.ok) {
          const data = await res.json();
          const total = (data.conversations || []).reduce((sum, c) => sum + (c.unreadCount || 0), 0);
          setUnreadMsgCount(total);
        }
      }).catch(() => {});
    });
    return cleanup;
  }, []);

  // ─── v1.127.3 — waiting for approval: check, don't only listen ───
  // The socket event below is the fast path, but it only lands if the app is open and connected
  // at the moment an admin approves. On a phone it usually isn't: the person taps the
  // "approved" push, the app comes back, and the screen still says Pending until they log out
  // and in. So while pending, re-check every 20 s and whenever the app comes to the front.
  const pendingApproval = !!(currentUser && !currentUser.account_approved && !currentUser.isDemo && !currentUser.is_admin);
  useEffect(() => {
    if (!pendingApproval) return;
    let stopped = false;
    const check = () => {
      if (stopped || document.visibilityState === 'hidden') return;
      fetchMe({ force: true }).then((data) => {
        if (!stopped && data?.user?.account_approved) setCurrentUser(prev => ({ ...prev, ...data.user, account_approved: true }));
      }).catch(() => {});
    };
    const timer = setInterval(check, 20000);
    const onVisible = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => { stopped = true; clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('focus', onVisible); };
  }, [pendingApproval]);

  // ─── Account approved — refresh user data to unlock the app ───
  useEffect(() => {
    if (typeof onSocketEvent !== 'function') return;
    const cleanup = onSocketEvent('account_approved', () => {
      // Re-fetch user to pick up account_approved = true
      // force: the whole point is to observe a change the server just made.
      fetchMe({ force: true }).then((data) => {
        if (data?.user) setCurrentUser(prev => ({ ...prev, ...data.user, account_approved: true }));
      }).catch(() => {});
    });
    return cleanup;
  }, []);

  // ─── v1.130.0 — the leader switched this person's simple phone screen on or off ───
  useEffect(() => {
    if (typeof onSocketEvent !== 'function') return;
    const cleanup = onSocketEvent('simple_mode_changed', (payload) => {
      setCurrentUser(prev => prev ? ({ ...prev, simpleMode: !!(payload && payload.on) }) : prev);
    });
    return cleanup;
  }, []);

  // ─── Global incoming call notification (browser notification when not on Messages) ───
  useEffect(() => {
    if (typeof onSocketEvent !== 'function') return;
    // v1.156.1 — a call parked for Messages but answered on another device is dropped.
    const offElsewhere = onSocketEvent('call_answered_elsewhere', (d) => {
      try { if (window.__pendingCall && window.__pendingCall.roomName === d?.roomName) window.__pendingCall = null; } catch { /* nothing parked */ }
    });
    const cleanup = onSocketEvent('call_incoming', (data) => {
      // Start pulling the 624 KB video SDK now, while the phone is still ringing (v1.106.6).
      if (typeof warmVideoSdk === 'function') warmVideoSdk();
      // calls-native (1.3): the phone itself is ringing full-screen; no banner, no page jump.
      if (window.NativeCalls && window.NativeCalls.ringsHere && window.NativeCalls.ringsHere(data)) return;
      // If on Messages page, the Messages component handles the banner UI
      // But always fire browser notification if tab is hidden/unfocused
      // v1.105.49 — navigate FIRST. This used to come after `new Notification(...)`, which
      // throws on iOS, so an incoming call on an iPhone did nothing whatsoever: no alert,
      // and the app didn't even switch to Messages. Ordering it this way means a
      // notification problem can never cost the navigation again.
      // v1.155.2 — Pete: "When I 'call Peter' from the hub it doesn't ring my phone while the
      // app is open." This navigated to Messages, but Messages' own call_incoming listener only
      // exists once Messages has mounted — after this event had already gone by. So the app
      // jumped to Messages and nothing rang (the notification below does nothing in the iOS
      // app). Park the call where Messages picks it up on mount, as the push path already does.
      if (currentPage !== 'messages') {
        try {
          window.__pendingCall = { roomName: data.roomName, callType: data.callType, callerId: data.callerId, callerName: data.callerName, at: Date.now() };
        } catch { /* Messages still opens */ }
        setCurrentPage('messages');
      }
      const typeLabel = data.callType === 'video' ? 'Video' : 'Voice';
      // Clicks route through sw.js's notificationclick handler via data.page — no onclick
      // handle needed, which is also what makes this work on iOS.
      showLocalNotification(`Incoming ${typeLabel} Call`, {
        body: `${data.callerName || 'Someone'} is calling you on InPlace`,
        icon: '/icons/icon-192x192.png',
        tag: 'incoming-call-global',
        requireInteraction: true,
        data: { type: 'video_call', page: 'messages', conversationId: data.conversationId },
      });
      // A ringing call is stale after 30 seconds.
      setTimeout(() => closeLocalNotification('incoming-call-global'), 30000);
    });
    // Request notification permission on first load
    // Guard typeof check: some browsers (older Android WebView) have Notification
    // in window but without requestPermission as a callable function
    if ('Notification' in window && typeof Notification.requestPermission === 'function' && Notification.permission === 'default') {
      Notification.requestPermission();
    }
    return () => { cleanup(); offElsewhere(); };
  }, [currentPage]);

  // ─── calls-native (1.3): answered on the phone's own call screen → go to the call ───
  // nativeCalls.js parks the call on window.__pendingCall; Messages picks it up and joins.
  useEffect(() => {
    const go = () => setCurrentPage('messages');
    window.addEventListener('inplace:native-call-answered', go);
    if (window.__pendingCall && window.__pendingCall.answeredNatively) go();
    return () => window.removeEventListener('inplace:native-call-answered', go);
  }, []);

  // ─── Role-color CSS custom properties ───
  // Must be here (before any early returns) to satisfy Rules of Hooks
  useEffect(() => {
    // v1.105.2 — `bright` is the role colour lifted enough to read on a dark
    // background. The three `main` values are all dark, so in dark mode a filled
    // control (a checked toggle) was nearly indistinguishable from an empty one.
    // Dark mode maps --toggle-on to this; light mode keeps using `main`.
    const roleColors = {
      family:    { main: '#1b6b5a', light: '#e0f2e9', dark: '#0f4238', bright: '#2f9e85' },
      caregiver: { main: '#2e5984', light: '#dce8f3', dark: '#1a3a5c', bright: '#5b93cc' },
      care_for:  { main: '#7b5ea7', light: '#f3e5f5', dark: '#4a2d7a', bright: '#a98ad1' },
    };
    const rc = roleColors[activeRole] || roleColors.family;
    const root = document.documentElement;
    root.style.setProperty('--role-color', rc.main);
    root.style.setProperty('--role-color-light', rc.light);
    root.style.setProperty('--role-color-dark', rc.dark);
    root.style.setProperty('--role-color-bright', rc.bright);
    window.ROLE_COLOR = rc.main;
    window.ROLE_COLOR_LIGHT = rc.light;
  }, [activeRole]);

  const [resetToken, setResetToken] = useState(() => {
    const p = new URLSearchParams(window.location.search);
    const rt = p.get('reset');
    if (rt) window.history.replaceState({}, '', window.location.pathname);
    return rt || null;
  });
  const [consentResponseToken] = useState(() => {
    const p = new URLSearchParams(window.location.search);
    const ct = p.get('consent-response');
    if (ct) window.history.replaceState({}, '', window.location.pathname);
    return ct || null;
  });
  const [verifyMessage, setVerifyMessage] = useState(null);

  // v1.105.101 — this banner had no way out.
  //
  // Tyler, a brand-new user, reported "Welcome to InPlace!" would not go away "at all or when
  // navigating to new screens." It is not a modal — it is THIS banner, rendered above
  // renderPage(), so it is app-level state that no page change touches. It is set the instant
  // he accepts the legal docs, which happens BEHIND the full-screen DisclaimerModal, so he
  // never saw it appear; it simply materialised over the app and stayed.
  //
  // The only dismissal was a bare "×" with no padding: roughly a 10x18px tap target on a
  // phone, against Apple's 44x44 minimum. So "does not go away at all" was literally true —
  // he was tapping it and missing.
  //
  // Celebrations expire; problems don't. A success message has been read the moment it is
  // seen, so it clears itself. An error is the only thing the user has telling them what went
  // wrong, and it stays until they dismiss it. Not on the login page, where "Email verified!
  // Sign in to continue." is an instruction they may still be reading.
  useEffect(() => {
    if (!verifyMessage || verifyMessage.type !== 'success' || appState !== 'app') return;
    const t = setTimeout(() => setVerifyMessage(null), 6000);
    return () => clearTimeout(t);
  }, [verifyMessage, appState]);


  // ─── Dedicated email verification useEffect (isolated from auto-login) ───
  useEffect(() => {
    if (!pendingVerifyToken) return;
    const loggedIn = !!AUTH_TOKEN;
    trackAuthEvent('email-verify', 'attempt', { loggedIn, source: 'verify-link' });
    fetch(API_BASE + `/api/auth/verify?token=${pendingVerifyToken}`)
      .then(r => r.json())
      .then(data => {
        if (data?.message) {
          trackAuthEvent('email-verify', 'success', { loggedIn });
          setVerifyMessage({ type: 'success', text: 'Email verified! Sign in to continue.' });
          if (loggedIn) {
            fetchMe({ force: true }).then(meData => {
              if (meData?.user) setCurrentUser(prev => prev ? { ...prev, emailVerified: !!meData.user.email_verified } : prev);
            }).catch(() => {});
          } else {
            setAppState('login');
          }
        } else {
          trackAuthEvent('email-verify', 'error', { loggedIn, error: data?.error || 'unknown' });
          setVerifyMessage({ type: 'error', text: data?.error || 'Verification failed' });
          setAppState('login');
        }
      })
      .catch((err) => {
        trackAuthEvent('email-verify', 'error', { loggedIn, error: err?.message || 'network-error' });
        setVerifyMessage({ type: 'error', text: 'Verification failed. Please try again or contact support.' });
        setAppState('login');
      });
  }, []);

  const [pendingInviteToken, setPendingInviteToken] = useState(null);
  // v1.105.194 — the caregiver's first-visit tour. Started from the hub's offer card, the
  // "Where things live" card, or Help → "Show me around again". Lives here because stops 1–3
  // change pages underneath it.
  const [tourOpen, setTourOpen] = useState(false);
  useEffect(() => {
    window.__startCaregiverTour = () => setTourOpen(true);
    return () => { if (window.__startCaregiverTour) window.__startCaregiverTour = null; };
  }, []);
  // v1.105.186 — a platform invite (today: a family adding a caregiver it knows) opened by
  // someone who already has an account. Accepting it is one POST; the server does the rest.
  const acceptPendingPlatformInvite = () => {
    let tok = null;
    try { tok = localStorage.getItem('pendingPlatformInvite'); } catch (e) { tok = null; }
    if (!tok) return;
    apiFetch('/api/platform-invites/accept-invite', {
      method: 'POST',
      body: JSON.stringify({ token: tok }),
    }).then(async r => {
      const d = r ? await r.json().catch(() => ({})) : {};
      if (r?.ok) {
        setVerifyMessage({ type: 'success', text: d.kind === 'known-caregiver'
          ? 'You\u2019re set up with that family. Once your pay has somewhere to land, they can book you.'
          : (d.message || 'Invite accepted') });
      } else {
        setVerifyMessage({ type: 'error', text: d.error || 'Could not accept this invite. It may have expired.' });
      }
      try { localStorage.removeItem('pendingPlatformInvite'); } catch (e) { /* ignore */ }
    }).catch(() => { /* keep it for the next load */ });
  };
  const pendingInviteRef = useRef(null); // Ref mirror — survives closures
  const [inviteInfo, setInviteInfo] = useState(null); // { email, role, teamName, recipientName, inviterName }
  const [acceptingInvite, setAcceptingInvite] = useState(false); // True while invite acceptance is in-flight
  const [platformInviteToken, setPlatformInviteToken] = useState(null);
  const [selectedCareTeamId, setSelectedCareTeamId] = useState(() => {
    try { return new URLSearchParams(window.location.search).get('careTeamId') || null; } catch { return null; }
  });
  // Email-first signup: prefilled from signup intent token
  const [signupPrefill, setSignupPrefill] = useState(null); // { email, role, signupToken }

  useEffect(() => {
    // If we're in a pre-auth URL mode, skip auto-login entirely.
    // 'login' is included because it may be set by an OAuth redirect (oauth_code in URL).
    // Running auto-login concurrently with the OAuth exchange causes a race condition:
    // the stale session's 401 → refresh-fail → logout cascade fires and clears the
    // fresh cookies that the exchange just set, causing immediate re-logout.
    if (appState === 'reset-password' || appState === 'consent-response' || appState === 'login') return;

    // Auto-restore only if user has an active session flag.
    // Persistent flag (localStorage) survives browser/app restarts — set when the
    // user checked "Keep me signed in on this device". Session-only flag
    // (sessionStorage) is cleared when the browser/app closes, so a shared/unknown
    // device won't silently auto-log the user back in. (v1.98.11)
    // Invite links bypass this check so the accept-invite flow still works.
    const hasActiveSession = window.__hasActiveSession();
    const hasInviteToken = new URLSearchParams(window.location.search).get('invite')
      || new URLSearchParams(window.__originalSearch || '').get('invite')
      || localStorage.getItem('pendingInviteToken');
    if (!hasActiveSession && !hasInviteToken) return;

    // ─── v1.106.7 — a returning user is not a stranger, and a 502 is not a logout ───
    //
    // This effect used to fire /api/auth/me and leave appState at 'splash' until it came back.
    // Two consequences, both bad. On a good day the returning user saw the MARKETING page for
    // as long as the round trip took. On a bad day — a deploy 502, a phone waking on one bar,
    // Railway swapping containers — the .catch() below swallowed it and they STAYED on the
    // marketing page, which looks exactly like having been logged out. Pete has hit this: the
    // app is fine, the session is fine, and the screen says "sign up".
    //
    // So: say "Reconnecting…" instead of "sign up", and keep asking. A 401 is a real answer
    // and ends it; anything else is the network, and the network usually comes back.
    if (hasActiveSession) setAppState((prev) => (prev === 'splash' ? 'restoring' : prev));

    const RESTORE_DEADLINE_MS = 60000;
    const restoreStartedAt = Date.now();
    let restoreAttempt = 0;

    const restoreFailed = (permanent) => {
      // Permanent (the server said 401): the session really is gone. Clear the flag so the
      // next load does not do this dance again, and show the splash honestly.
      if (permanent) { try { window.__setSessionActive(false); } catch {} }
      setAppState((prev) => (prev === 'restoring' ? 'splash' : prev));
    };

    const attemptRestore = () => {
      restoreAttempt += 1;
      return apiFetch('/api/auth/me').then(async r => {
        if (r?.ok) {
          const data = await r.json();
          // Server includes token for in-memory use (WebSocket auth)
          if (data.token) {
            AUTH_TOKEN = data.token;
            if (typeof connectSocket === 'function') connectSocket(data.token);
          }
          if (data.user) {
            // Don't auto-restore demo sessions — send them back to splash
            if (data.user.is_demo) {
              setAuthToken(null);
              if (typeof disconnectSocket === 'function') disconnectSocket();
              return restoreFailed(true);   // v1.106.7 — a real answer; leave 'restoring'
            }
            // Apply user's saved theme now that we know they're authenticated
            if (typeof window.__applyUserTheme === 'function') window.__applyUserTheme();
            const userRoles = data.user.roles || [data.user.role];
            setCurrentUser(toClientUser(data.user));
            // Sync active role: use saved preference if valid, else default to first role
            const saved = getActiveRole();
            const validRole = saved && userRoles.includes(saved) ? saved : userRoles[0];
            setActiveRoleState(validRole);
            window.setActiveRole(validRole);
            // Check if legal documents need to be accepted (skip if account not yet approved)
            if (data.user.account_approved) {
              if (data.user.pendingLegalDocs && data.user.pendingLegalDocs.length > 0) {
                setPendingLegalDocs(data.user.pendingLegalDocs);
                setShowDisclaimer(true);
              } else if (!data.user.disclaimer_accepted_at || data.user.disclaimer_version !== '1.0') {
                setShowDisclaimer(true);
              }
            }
            // Apply accessibility text size from user prefs
            try {
              if (typeof window.__setUiPrefs === 'function') window.__setUiPrefs(data.user.ui_prefs); // v1.105.171 — which sections he keeps folded
              const a11y = data.user.accessibility_prefs ? JSON.parse(data.user.accessibility_prefs) : {};
              if (a11y.textSize && typeof applyTextSize === 'function') applyTextSize(a11y.textSize);
            } catch {}
            // Session successfully restored — re-assert the flag in whichever
            // storage it already lived in (preserve persistent vs session-only).
            window.__setSessionActive(window.__sessionIsPersistent());
            setAppState('app');
            // v1.105.157 — the path everyone actually takes. See ensurePushRegistered.
            ensurePushRegistered();
            acceptPendingPlatformInvite(); // v1.105.186
            // If returning user has a pending invite token, accept it now
            // Check URL, __originalSearch, and localStorage (survives approval gate)
            const inviteParam = new URLSearchParams(window.location.search).get('invite')
              || new URLSearchParams(window.__originalSearch || '').get('invite')
              || localStorage.getItem('pendingInviteToken');
            if (inviteParam) {
              setAcceptingInvite(true);
              apiFetch('/api/care-teams/accept-invite', {
                method: 'POST',
                body: JSON.stringify({ token: inviteParam }),
              }).then(async r => {
                if (r?.ok) {
                  const d = await r.json();
                  setVerifyMessage({ type: 'success', text: d.message || "You've joined the care team!" });
                  if (d.careTeamId) { setSelectedCareTeamId(d.careTeamId); setCurrentPage('care-team'); }
                } else {
                  let errData = null;
                  try { errData = await r?.json(); } catch { errData = null; }
                  // v1.112.0 — the identity gate refused it WITHOUT using the invite. Keep the
                  // token so it is accepted on a later visit, once the ID is approved.
                  if (errData?.code === 'ID_REQUIRED') {
                    localStorage.setItem('pendingInviteToken', inviteParam);
                    setVerifyMessage({ type: 'info', text: "You'll join the care team as soon as your ID is approved." });
                    return;
                  }
                  setVerifyMessage({ type: 'error', text: errData?.error || 'Could not accept this invite. It may have expired.' });
                }
                // Clear on any response (success or permanent error)
                localStorage.removeItem('pendingInviteToken');
              }).catch(() => {
                setVerifyMessage({ type: 'error', text: 'Could not accept this invite. Please check your connection and try again.' });
                // Keep in localStorage on network errors so it retries next load
              }).finally(() => {
                setAcceptingInvite(false);
              });
              setPendingInviteToken(null);
              pendingInviteRef.current = null;
              setInviteInfo(null);
            }
          } else {
            // 200 with no user is as final as a 401 — retrying cannot change it.
            return restoreFailed(true);
          }
          return;
        }
        // A 401 means the cookie is gone or dead — a real answer, not a blip.
        if (r && r.status === 401) return restoreFailed(true);
        throw new Error(`restore failed: ${r ? r.status : 'no response'}`);
      });
    };

    const retryRestore = (err) => {
      if (Date.now() - restoreStartedAt > RESTORE_DEADLINE_MS) {
        console.warn('Session restore gave up after 60s:', err && err.message);
        return restoreFailed(false);
      }
      // 1s, 2s, 4s, 8s, capped at 8s. A container swap is back inside that.
      const delay = Math.min(1000 * Math.pow(2, restoreAttempt - 1), 8000);
      setTimeout(() => { attemptRestore().catch(retryRestore); }, delay);
    };

    attemptRestore().catch(retryRestore);
    const params = new URLSearchParams(window.location.search);
    // Preserve original search params before any replaceState calls strip them
    window.__originalSearch = window.location.search;

    // Email verification is handled by its own dedicated useEffect above

    // Check for care team invite token in URL or localStorage (survives approval gate)
    const inviteToken = params.get('invite') || localStorage.getItem('pendingInviteToken');
    if (params.get('invite')) localStorage.setItem('pendingInviteToken', params.get('invite'));
    if (inviteToken) {
      setPendingInviteToken(inviteToken);
      pendingInviteRef.current = inviteToken;
      window.history.replaceState({}, '', window.location.pathname);
      // Fetch invite details and route to dedicated invite page
      fetch(`/api/care-teams/invite-info?token=${inviteToken}`)
        .then(r => r.ok ? r.json() : null)
        .then(data => {
          if (data?.invite) {
            setInviteInfo(data.invite);
            // Only show invite page if user is NOT already logged in.
            // v1.105.32 — asks the session flag, not AUTH_TOKEN. Auth here is an httpOnly
            // cookie; AUTH_TOKEN is populated only once /api/auth/me comes back, so a
            // signed-in member following an invite link could lose the race and get
            // bounced to the invite page.
            if (!window.__hasActiveSession()) {
              setAppState('invite');
            }
          }
        })
        .catch(() => {});
      // Show invite page immediately (inviteInfo populates async).
      // v1.105.32 — this read an identifier that was never declared anywhere in the
      // bundle (`savedToken`), so on EVERY invite-link arrival it threw a ReferenceError
      // and abandoned the rest of this effect — the platform-invite, signup-confirmation
      // and password-reset branches below it never ran. Same question as above, same
      // synchronous answer: the session flag.
      if (!window.__hasActiveSession()) setAppState('invite');
    }

    // Check for platform (onboarding) invite token
    const pInvite = params.get('platformInvite');
    if (pInvite) {
      window.history.replaceState({}, '', window.location.pathname);
      // v1.105.186 — someone who already has an account (a caregiver a family added by email)
      // must not be walked into "Create your account". Park the token; the session restore
      // and the login handler both accept it.
      if (window.__hasActiveSession && window.__hasActiveSession()) {
        try { localStorage.setItem('pendingPlatformInvite', pInvite); } catch (e) { /* private mode */ }
      } else {
        setPlatformInviteToken(pInvite);
        setAppState('platform-onboarding');
      }
    }

    // Check for email-first signup confirmation token (legacy flow — route to unified register)
    const signupToken = params.get('signupToken');
    if (signupToken) {
      window.history.replaceState({}, '', window.location.pathname);
      fetch(`/api/auth/confirm-signup?token=${signupToken}`)
        .then(r => r.json().then(data => ({ ok: r.ok, status: r.status, data })))
        .then(({ ok, status, data }) => {
          if (ok && data.email && data.role) {
            setSignupPrefill({ email: data.email, role: data.role, signupToken });
            // All roles now go through unified RegisterPage
            setAppState('register');
          } else if (status === 409 && data.alreadyRegistered) {
            setVerifyMessage({
              type: data.needsProfile ? 'info' : 'success',
              text: data.error || 'This email is already registered. Please sign in.',
            });
            setAppState('login');
          } else {
            setVerifyMessage({ type: 'error', text: data.error || 'Invalid signup link.' });
          }
        })
        .catch(() => {
          setVerifyMessage({ type: 'error', text: 'Failed to validate signup link.' });
        });
    }

    // OAuth signup: new user from Google/Apple — fetch their info and send to registration
    const oauthSignupCode = params.get('oauth_signup');
    if (oauthSignupCode) {
      window.history.replaceState({}, '', window.location.pathname);
      fetch(`/api/oauth/pending-signup?code=${oauthSignupCode}`)
        .then(r => r.json().then(data => ({ ok: r.ok, data })))
        .then(({ ok, data }) => {
          if (ok && data.email) {
            setSignupPrefill({ email: data.email, firstName: data.firstName, lastName: data.lastName, oauthSignupCode: oauthSignupCode, oauthProvider: data.provider });
            setAppState('register');
          } else {
            setVerifyMessage({ type: 'error', text: 'Sign-up link expired. Please try again.' });
            setAppState('login');
          }
        })
        .catch(() => {
          setVerifyMessage({ type: 'error', text: 'Failed to load sign-up info.' });
          setAppState('login');
        });
    }

    // Sandbox mode detection
    if (params.get('sandbox') === 'true') {
      window.__sandboxMode = true;
      setAppState('register');
    }

    // Stripe Connect return — redirect to caretaker financials tab
    const hash = window.location.hash;
    if (hash === '#payments-complete' || hash === '#payments-refresh') {
      setCurrentPage('financials');
      window.history.replaceState({}, '', window.location.pathname);
    }

    // Deep-link from push notification — open conversation or page
    const convId = params.get('conversation');
    if (convId) {
      window.__pendingConversation = convId;
      window.__pendingPage = 'messages'; // v1.98.5 — survive the async login-restore race (see below)
      setCurrentPage('messages');
      window.history.replaceState({}, '', window.location.pathname);
    }
    // v1.97.0 — cold-start deep link: the service worker opens
    // /?page=...&careTeamId=...&focus=... when no app window exists yet.
    // v1.98.5 — the async /auth/me restore below calls setCurrentPage('dashboard')
    // AFTER this runs, clobbering the target back to Home ("top of the hero").
    // Stash the intent in window vars so a post-ready effect can re-apply it.
    const deepFocus = params.get('focus');
    if (deepFocus) window.__pendingFocus = deepFocus;
    const deepTeam = params.get('careTeamId');
    if (deepTeam) { window.__pendingTeam = deepTeam; setSelectedCareTeamId(deepTeam); }
    let deepPage = params.get('page');
    // v1.121.0 — same rule as a push tap: a reimbursement opens on the loved one's page.
    if (deepPage && typeof lovedOneRoute === 'function') deepPage = lovedOneRoute(deepPage, deepFocus, deepTeam);
    if (deepPage) {
      window.__pendingPage = deepPage;
      setCurrentPage(deepPage);
      window.history.replaceState({}, '', window.location.pathname);
    } else if (deepFocus || deepTeam) {
      window.history.replaceState({}, '', window.location.pathname);
    }

    // Listen for messages from service worker
    if ('serviceWorker' in navigator) {
      // Respond to SW asking if user is viewing a specific conversation (for push suppression)
      navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data?.type === 'CHECK_ACTIVE_CONVERSATION') {
          const isViewing = window.__activeConversationId === event.data.conversationId;
          if (event.ports?.[0]) event.ports[0].postMessage({ viewing: isViewing });
        }
      });
      navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data?.type === 'PUSH_NAVIGATE') {
          window.__handlePushNavigate(event.data.data || {});
        }
        // v1.105.143 — "Decline" tapped on the call notification itself. The service worker
        // cannot reach the socket; the page can. Declining has to actually tell the caller,
        // otherwise the notification's own button silently does nothing and they stand there
        // listening to a call that is never going to be answered.
        if (event.data?.type === 'CALL_DECLINE') {
          const d = event.data.data || {};
          try {
            if (window._socket && d.callerId) {
              window._socket.emit('call_decline', { callerId: d.callerId, roomName: d.roomName });
            }
          } catch { /* nothing left to do from here */ }
        }
      });
    }
  }, []);

  // ─── v1.105.157 — keeping push alive for someone who never logs in again ───
  //
  // Pete: "I got notifications until about two days ago… I am running the TestFlight app."
  //
  // Installing a new TestFlight build gives the app a NEW APNs device token; the old one is
  // dead, APNs answers 410, and routes/push.js correctly deletes it on the first send. So
  // every build I ship costs him his registration — and the only two things that would put it
  // back, subscribeNativePush() and the checkPushHealth timer, both live inside handleLogin.
  //
  // He does not log in. Nobody does: the app restores the session. So for every already
  // signed-in user the health check has never once run — not the version fixed in v1.105.151,
  // not any version. It was written to repair exactly this and was unreachable.
  //
  // Registering is an upsert on the endpoint, so calling this more often than strictly needed
  // costs one request and changes nothing.
  const ensurePushRegistered = React.useCallback(() => {
    try {
      if (window.Capacitor?.isNativePlatform?.()) {
        if (typeof subscribeNativePush === 'function') {
          subscribeNativePush().then((r) => {
            if (r) localStorage.setItem('native_push_registered', '1');
          }).catch(() => {});
        }
        if (typeof initNativeTokenRefresh === 'function') initNativeTokenRefresh();
        // calls-native (1.3): does nothing without the native call plugin (the 1.2 store build).
        if (window.NativeCalls) window.NativeCalls.start().catch(() => {});
      } else if (typeof subscribeToPush === 'function' && 'Notification' in window
                 && Notification.permission === 'granted') {
        subscribeToPush().catch(() => {});
      }
      if (typeof checkPushHealth === 'function') {
        // Once NOW, not in half an hour. A phone that cannot be reached should not stay that
        // way for thirty minutes because a timer has not ticked yet.
        checkPushHealth().catch(() => {});
        if (window._pushHealthTimer) clearInterval(window._pushHealthTimer);
        window._pushHealthTimer = setInterval(() => checkPushHealth().catch(() => {}), 30 * 60 * 1000);
      }
    } catch { /* push is a convenience; it must never break the app starting */ }
  }, []);

  // Coming back to the app is the other moment a token can be new — a fresh TestFlight
  // install's first foreground, or iOS having rotated it while we were away.
  React.useEffect(() => {
    if (appState !== 'app') return;
    const onResume = () => ensurePushRegistered();
    document.addEventListener('resume', onResume);          // Capacitor native
    const onVisible = () => { if (document.visibilityState === 'visible') ensurePushRegistered(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('resume', onResume);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [appState, ensurePushRegistered]);

  const handleLogin = (user, remember = true) => {
    // Mark this session active. remember=true → persistent (survives close);
    // remember=false → session-only (ends when browser/app closes). Defaults to
    // true so OAuth/passkey flows (which don't pass a value) stay persistent as
    // before; email/password passes the "Keep me signed in" checkbox value.
    window.__setSessionActive(remember);
    // Clear stale active role from any previous session
    window.setActiveRole(null);
    setActiveRoleState(null);
    // Fetch full user data to get disclaimer status
    fetchMe().then((data) => {
      if (data?.user) {
        // Apply user's saved theme now that we know they're authenticated
        if (typeof window.__applyUserTheme === 'function') window.__applyUserTheme();
        let userRoles;
        try { userRoles = data.user.roles ? (typeof data.user.roles === 'string' ? JSON.parse(data.user.roles) : data.user.roles) : [data.user.role]; }
        catch { userRoles = [data.user.role]; }
        setCurrentUser(toClientUser(data.user));
        // Sync activeRole to new user's primary role
        if (userRoles.length === 1) {
          window.setActiveRole(userRoles[0]);
          setActiveRoleState(userRoles[0]);
        }
        // Check if legal documents need to be accepted (skip if not yet approved)
        if (data.user.account_approved) {
          if (data.user.pendingLegalDocs && data.user.pendingLegalDocs.length > 0) {
            setPendingLegalDocs(data.user.pendingLegalDocs);
            setShowDisclaimer(true);
          } else if (!data.user.disclaimer_accepted_at || data.user.disclaimer_version !== '1.0') {
            setShowDisclaimer(true);
          }
        }
        // Apply accessibility text size
        try {
          if (typeof window.__setUiPrefs === 'function') window.__setUiPrefs(data.user.ui_prefs); // v1.105.171 — which sections he keeps folded
            const a11y = data.user.accessibility_prefs ? JSON.parse(data.user.accessibility_prefs) : {};
          if (a11y.textSize && typeof applyTextSize === 'function') applyTextSize(a11y.textSize);
        } catch {}
      }
    }).catch(() => {});
    setCurrentPage('dashboard');
    setAppState('app');
    // Start proactive auth token refresh (keeps user logged in across app restarts)
    if (typeof startProactiveRefresh === 'function') startProactiveRefresh();
    // Re-sync push subscription on login — one definition, shared with session restore and
    // with coming back to the foreground (v1.105.157).
    ensurePushRegistered();
    // v1.105.40 — set the app-icon badge from the server's count as soon as we know who
    // this is. Without this the badge only ever moved when a push arrived.
    if (typeof refreshAppBadge === 'function') refreshAppBadge();
    // Start periodic push health check (every 30 min) to keep subscriptions fresh
    // Connect WebSocket for real-time updates
    if (AUTH_TOKEN && typeof connectSocket === 'function') {
      connectSocket(AUTH_TOKEN);
    }
    acceptPendingPlatformInvite(); // v1.105.186
    // Accept pending care team invite if one exists (use ref to avoid stale closure)
    const inviteTokenNow = pendingInviteRef.current || localStorage.getItem('pendingInviteToken');
    if (inviteTokenNow) {
      setAcceptingInvite(true);
      apiFetch('/api/care-teams/accept-invite', {
        method: 'POST',
        body: JSON.stringify({ token: inviteTokenNow }),
      }).then(async r => {
        if (r?.ok) {
          const data = await r.json();
          setVerifyMessage({ type: 'success', text: data.message || 'You\'ve joined the care team!' });
          if (data.careTeamId) { setSelectedCareTeamId(data.careTeamId); setCurrentPage('care-team'); }
          // Clear invite token on success
          localStorage.removeItem('pendingInviteToken');
        } else {
          // Show error to user — expired token, wrong email, etc.
          let errData = null;
          try { errData = await r?.json(); } catch { errData = null; }
          // v1.112.0 — refused by the identity gate, invite untouched: keep it for after approval.
          if (errData?.code === 'ID_REQUIRED') {
            localStorage.setItem('pendingInviteToken', inviteTokenNow);
            setVerifyMessage({ type: 'info', text: "You'll join the care team as soon as your ID is approved." });
            return;
          }
          setVerifyMessage({ type: 'error', text: errData?.error || 'Could not accept this invite. It may have expired.' });
          // Clear on permanent failure (don't retry bad tokens forever)
          localStorage.removeItem('pendingInviteToken');
        }
      }).catch(() => {
        setVerifyMessage({ type: 'error', text: 'Could not accept this invite. Please check your connection and try again.' });
        // Keep in localStorage on network errors so it retries next load
      }).finally(() => {
        setAcceptingInvite(false);
      });
      setPendingInviteToken(null);
      pendingInviteRef.current = null;
      window.__originalSearch = ''; // Clear so auto-auth won't re-try
    }
  };

  const handleLogout = async () => {
    // Clear session-active flag (both storages) so next load requires re-auth
    window.__clearSessionActive();
    // Clear server-side session: revoke refresh token + clear httpOnly cookies
    // v1.74.4 — awaited (3s cap) so navigation can't cancel the cookie clear
    AUTH_TOKEN = null;
    try {
      await Promise.race([
        fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
    } catch (e) {}
    // Clear client state
    setCurrentUser(null);
    setAuthToken(null);
    window.setActiveRole(null);
    setActiveRoleState(null);
    setCurrentPage('dashboard');
    setAppState('splash');
    // Clear any pending invite token
    localStorage.removeItem('pendingInviteToken');
    // Reset text size to default
    if (typeof applyTextSize === 'function') applyTextSize('default');
    // Disconnect WebSocket
    if (typeof disconnectSocket === 'function') disconnectSocket();
  };

  const handleExitDemo = () => {
    setCurrentUser(null);
    setAuthToken(null);
    setCurrentPage('dashboard');
    setAppState('demo');
    if (typeof disconnectSocket === 'function') disconnectSocket();
  };

  const handleDemoSwitch = (user) => {
    // Normalize user object to match expected camelCase shape
    // (API returns snake_case: is_demo, first_name, etc.)
    const roles = Array.isArray(user.roles) ? user.roles : [user.role];
    const primaryRole = roles[0];
    // A demo persona is asserted, not read: these values do not come from /api/auth/me.
    setCurrentUser(toClientUser(user, {
      roles, emailVerified: true, isDemo: true, isAdmin: false, is_tester: false,
      account_approved: true, onboardingComplete: true,
    }));
    // Sync active role to new demo user's primary role
    setActiveRoleState(primaryRole);
    window.setActiveRole(primaryRole);
    setCurrentPage('dashboard');
  };

  const handleNavigate = (page) => {
    setAppState(page);
  };

  const handlePageChange = (page) => {
    setCurrentPage(page);
    setPageNavCount(c => c + 1);
    setSidebarOpen(false);
    // Clear unread badge when opening messages
    if (page === 'messages') setUnreadMsgCount(0);
    // Clear admin badge when opening admin — save current counts as "seen"
    if (page === 'admin' && adminAlertCount > 0 && adminAlertDetails?._raw) {
      // v1.105.113 — do NOT zero it locally.
      //
      // Pete: "I log into the Admin page and there's no demand for my attention." Opening this
      // page used to set the badge to 0 on the spot AND record a server-side snapshot, so an
      // identity document waiting on his decision was silenced by being LOOKED AT rather than
      // by being FINISHED. The server now refuses to snapshot work items; this stops lying
      // about them in the meantime, and re-asks so anything still outstanding comes straight
      // back.
      apiFetch('/api/admin/alerts/dismiss-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ snapshot: adminAlertDetails._raw }),
      }).then(() => {
        if (typeof window.__refetchAdminAlerts === 'function') window.__refetchAdminAlerts();
      }).catch(() => {});
    }
  };

  // Declared before the first early return on purpose. `const` is not hoisted, and both
  // callers below sit inside `return <CaregiverOnboarding onComplete={...} />` branches — put
  // this after them and the render returns before the binding initialises, so onComplete throws
  // "Cannot access 'restoreAfterOnboarding' before initialization" the moment a caregiver
  // finishes onboarding. Exactly the path this function exists to serve.
  // ─── v1.106.13 — one post-onboarding restore, not two ───
  //
  // This was two byte-identical 29-line copies, on the resume-onboarding and signup-onboarding
  // branches. The v1.105.76 comment inside it describes exactly the bug duplication causes — a
  // field added to one copy of a user-object build and not the others, which sent Julia's
  // Identity Verification card back to "Not Verified" the moment she finished onboarding — and
  // then that very fix was pasted twice. The next field goes in one place.
  const restoreAfterOnboarding = (token) => {
    if (!token) { setAppState('splash'); return; }
    AUTH_TOKEN = token;
    // Token stored in httpOnly cookie by server; keep in-memory for WebSocket
    if (typeof connectSocket === 'function') connectSocket(token);
    // force: the token just changed, and this has to be the new user — never a cached answer
    // for whoever was signed in a moment ago.
    fetchMe({ force: true }).then((data) => {
      if (!data?.user) return;
      setCurrentUser(toClientUser(data.user, { isDemo: false }));
      if (data.user.pendingLegalDocs && data.user.pendingLegalDocs.length > 0) {
        setPendingLegalDocs(data.user.pendingLegalDocs);
        setShowDisclaimer(true);
      } else if (!data.user.disclaimer_accepted_at || data.user.disclaimer_version !== '1.0') {
        setShowDisclaimer(true);
      }
      try {
        if (typeof window.__setUiPrefs === 'function') window.__setUiPrefs(data.user.ui_prefs); // v1.105.171 — which sections he keeps folded
        const a11y = data.user.accessibility_prefs ? JSON.parse(data.user.accessibility_prefs) : {};
        if (a11y.textSize && typeof applyTextSize === 'function') applyTextSize(a11y.textSize);
      } catch {}
      // Post-onboarding: send caregiver to dashboard where First Steps guides them
      window.__postOnboarding = true;
      setCurrentPage('dashboard');
      setAppState('app');
    }).catch(() => setAppState('splash'));
  };

  // ─── v1.106.7 — "Reconnecting…", not the marketing page ───
  // Deliberately plain and brand-coloured, matching the "App updated" card in index.html, so
  // the two transient full-screen states look like the same app rather than two bugs.
  if (appState === 'restoring') {
    return (
      <div style={{
        position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center', gap: 14,
        background: '#1b6b5a', color: '#fff', textAlign: 'center', padding: 32,
      }} role="status" aria-live="polite">
        <div style={{
          width: 56, height: 56, borderRadius: 14, background: 'rgba(255,255,255,.14)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          fontWeight: 800, fontSize: 22,
        }}>iP</div>
        <div style={{ fontSize: 20, fontWeight: 700 }}>Reconnecting…</div>
        <div style={{ opacity: .85, maxWidth: '26ch', lineHeight: 1.45 }}>
          Getting your care details back. This only takes a moment.
        </div>
      </div>
    );
  }

  // Platform invite onboarding flow (caregiver, family, or care_for)
  if (appState === 'platform-onboarding' && platformInviteToken) {
    return <CaregiverOnboarding inviteToken={platformInviteToken} onComplete={(token) => {
      setPlatformInviteToken(null);
      restoreAfterOnboarding(token);
    }} />;
  }

  // Resume onboarding — logged-in caregiver with no profile
  if (appState === 'resume-onboarding' && currentUser) {
    return <CaregiverOnboarding resumeMode={true} resumeUser={{ firstName: currentUser.firstName, lastName: currentUser.lastName, email: currentUser.email }} onComplete={(token) => {
      // Token is null if cancelled, or the existing token on success
      if (token) {
        // Profile was created — send to dashboard where First Steps guides them
        window.__postOnboarding = true;
        setCurrentPage('dashboard');
        setAppState('app');
      } else {
        // Cancelled — go back to dashboard (will show the "no profile" state)
        setAppState('app');
      }
    }} />;
  }

  // Email-first signup → caregiver onboarding (same wizard, no platform invite needed)
  if (appState === 'signup-onboarding' && signupPrefill) {
    return <CaregiverOnboarding signupToken={signupPrefill.signupToken} signupEmail={signupPrefill.email} onComplete={(token) => {
      setSignupPrefill(null);
      restoreAfterOnboarding(token);
    }} />;
  }

  // Pre-auth pages — wrap with FeedbackButton so testers can leave feedback before logging in
  const preAuthPages = {
    invite: <InviteLandingPage inviteInfo={inviteInfo} onNavigate={handleNavigate} />,
    splash: <SplashPage onNavigate={handleNavigate} inviteInfo={inviteInfo} />,
    demo: <DemoPickerPage onLogin={handleLogin} onNavigate={handleNavigate} />,
    'verifying-email': <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '100vh', background: 'var(--bg-primary)', padding: 24 }}>
      <div style={{ background: 'var(--bg-card)', borderRadius: 16, padding: '48px 40px', maxWidth: 420, width: '100%', textAlign: 'center', boxShadow: '0 2px 12px rgba(0,0,0,0.08)' }}>
        <div style={{ fontSize: 48, marginBottom: 16 }}>{'\u2709\uFE0F'}</div>
        <h2 style={{ margin: '0 0 8px', fontSize: 22, fontWeight: 700, color: 'var(--text-primary)' }}>Verifying your email...</h2>
        <p style={{ fontSize: 15, color: 'var(--text-secondary)', margin: 0 }}>Just a moment while we confirm your address.</p>
      </div>
    </div>,
    login: <LoginPage onLogin={handleLogin} onNavigate={handleNavigate} banner={verifyMessage} onDismissBanner={() => setVerifyMessage(null)} inviteInfo={inviteInfo} />,
    register: <RegisterPage onLogin={handleLogin} onNavigate={handleNavigate} prefilledEmail={signupPrefill?.email || inviteInfo?.email} prefilledRole={signupPrefill?.role || (inviteInfo?.role === 'helper' ? 'helper' : null) || new URLSearchParams(window.location.search).get('role')} signupToken={signupPrefill?.signupToken} pendingInviteToken={pendingInviteToken} sandboxMode={!!window.__sandboxMode} oauthSignupCode={signupPrefill?.oauthSignupCode} prefilledFirstName={signupPrefill?.firstName} prefilledLastName={signupPrefill?.lastName} oauthProvider={signupPrefill?.oauthProvider} />,
    'forgot-password': <ForgotPasswordPage onNavigate={handleNavigate} />,
    'reset-password': <ResetPasswordPage token={resetToken} onNavigate={handleNavigate} />,
    'consent-response': <ConsentResponsePage token={consentResponseToken} />,
  };
  if (preAuthPages[appState]) {
    return <>
      {preAuthPages[appState]}
    </>;
  }

  const role = activeRole || currentUser?.role || 'family';
  // v1.112.0 — held by the identity gate: account pages only (src/utils/careAccess.js).
  const careBlocked = !!(currentUser?.careAccess && currentUser.careAccess.allowed === false);
  window.__currentRole = role; // v1.97.0 — read by __handlePushNavigate (defined pre-auth, so no closure over role)

  window.__currentUserId = currentUser?.id; // v1.99.0 — read by CareTaskCheckSheet's who-did-it picker

  // v1.105.169 — read by VisitGeoStatus, which is admin-only while the distance it reports
  // is still wrong. Same shape as the two globals above: components deep in the tree that
  // need one fact about the signed-in user, without threading a prop through every parent.
  window.__isAdmin = !!(currentUser?.is_admin || currentUser?.isAdmin);

  // ─── Role-specific color theming ───
  // Changes sidebar active color, role switcher accent, and other themed elements per role
  const roleColors = {
    family:    { main: '#1b6b5a', light: '#e0f2e9', dark: '#0f4238' },
    caregiver: { main: '#2e5984', light: '#dce8f3', dark: '#1a3a5c' },
    care_for:  { main: '#7b5ea7', light: '#f3e5f5', dark: '#4a2d7a' },
  };
  const currentRoleColor = roleColors[role] || roleColors.family;

  // Role switcher handler
  const handleSwitchRole = (newRole) => {
    if (!currentUser?.roles?.includes(newRole)) return;
    setActiveRoleState(newRole);
    window.setActiveRole(newRole);
    setCurrentPage('dashboard');
    setSidebarOpen(false);
  };

  // ─── Admin Impersonation: start viewing as another user ───
  const startImpersonation = async (userId) => {
    try {
      // Use the admin's real token for this request (not impersonation token)
      const headers = { 'Content-Type': 'application/json' };
      const adminToken = sessionStorage.getItem('inplace_admin_token_backup') || null;
      const token = adminToken || (window.getAuthToken ? window.getAuthToken() : null);
      if (token) headers['Authorization'] = `Bearer ${token}`;
      const csrf = typeof getCsrfToken === 'function' ? getCsrfToken() : null;
      if (csrf) headers['X-CSRF-Token'] = csrf;

      // Step 1: Get passkey challenge
      const challengeRes = await fetch('/api/admin/impersonate/' + userId + '/challenge', { method: 'POST', headers, credentials: 'same-origin' });
      if (!challengeRes?.ok) { const err = await challengeRes.json().catch(() => ({})); alert(err.error || 'Failed to start passkey challenge'); return; }
      const challengeData = await challengeRes.json();
      const challengeKey = challengeData._challengeKey;

      // v1.106.3 — the passkey step is unconditional. It used to be skipped when the server
      // answered `noPasskey: true`, which it did for any admin with no passkey on file; the
      // server no longer offers that, and not branching here means a future server change
      // cannot quietly re-enable a skip from this side either.
      let impersonateBody;
      if (!window.SimpleWebAuthnBrowser?.startAuthentication) {
        alert('Passkey library not available. Try Test Mode from desktop.');
        return;
      }
      try {
        const authResp = await window.SimpleWebAuthnBrowser.startAuthentication({ optionsJSON: challengeData });
        impersonateBody = { ...authResp, _challengeKey: challengeKey };
      } catch (passkeyErr) {
        console.error('Passkey verification failed:', passkeyErr);
        alert(`Passkey verification failed: ${passkeyErr.message || passkeyErr}.\n\nTry from desktop, or add a passkey on this device under Account → Security.`);
        return;
      }

      // Step 3: Impersonate with passkey proof
      const res = await fetch('/api/admin/impersonate/' + userId, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(impersonateBody), credentials: 'same-origin',
      });
      if (!res?.ok) { const err = await res.json().catch(() => ({})); alert(err.error || 'Failed to impersonate'); return; }
      const data = await res.json();
      // Back up admin's real token so we can restore later
      if (!sessionStorage.getItem('inplace_admin_token_backup')) {
        sessionStorage.setItem('inplace_admin_token_backup', window.getAuthToken ? window.getAuthToken() : '');
      }
      // Store impersonation state
      const impUser = { id: data.user.id, firstName: data.user.firstName || data.user.first_name, lastName: data.user.lastName || data.user.last_name, roles: data.user.roles };
      sessionStorage.setItem('inplace_impersonation_user', JSON.stringify(impUser));
      window.setImpersonationToken(data.token);
      setImpersonating(impUser);
      // Switch active role to the impersonated user's primary role
      const impRole = data.user.roles[0] || 'family';
      setActiveRoleState(impRole);
      window.setActiveRole(impRole);
      // Reload user context as the impersonated user
      const meRes = await apiFetch('/api/auth/me');
      if (meRes?.ok) {
        const meData = await meRes.json();
        if (meData.user) {
          const userRoles = meData.user.roles || [meData.user.role];
          // Impersonation never inherits admin, whatever the impersonated record says.
          setCurrentUser(toClientUser(meData.user, { roles: userRoles, isAdmin: false }));
        }
      }
      setCurrentPage('dashboard');
    } catch (err) {
      console.error('Impersonation error:', err);
      alert(`Failed to start impersonation: ${err.message || err}`);
    }
  };
  // Expose to AdminPanel
  window.__startImpersonation = startImpersonation;

  // ─── Admin Impersonation: stop and return to admin view ───
  const stopImpersonation = async () => {
    // Clear all impersonation state
    window.setImpersonationToken(null);
    sessionStorage.removeItem('inplace_impersonation_user');
    const backupToken = sessionStorage.getItem('inplace_admin_token_backup');
    sessionStorage.removeItem('inplace_admin_token_backup');
    setImpersonating(null);
    // Reset active role back to family (admin's default)
    window.setActiveRole('family');
    setActiveRoleState('family');
    // Restore admin's auth cookie by calling refresh (cookie-based, ignores bearer token)
    try {
      const csrf = typeof getCsrfToken === 'function' ? getCsrfToken() : null;
      const refreshRes = await fetch('/api/auth/refresh', {
        method: 'POST', credentials: 'same-origin',
        headers: csrf ? { 'X-CSRF-Token': csrf } : {},
      });
      if (refreshRes.ok) {
        const data = await refreshRes.json();
        if (data.token) window.setAuthToken(data.token);
      }
    } catch (e) { /* if refresh fails, reload will use whatever cookie is left */ }
    window.location.reload();
  };

  // Role-based navigation items — main nav (top) and bottom nav (pinned to sidebar bottom)
  // v1.112.0 — while the identity gate holds someone, every care page is the "Verify your ID"
  // screen, so the nav offers Home (that screen) and nothing that would only lead back to it.
  // Help and My Account stay, pinned below. Mirrored in getBottomNavItems.
  const ID_GATE_NAV = [{ id: 'dashboard', icon: '🏠', label: 'Home' }];

  const getNavItems = () => {
    if (careBlocked) return ID_GATE_NAV;
    if (role === 'caregiver') {
      const cgOnboarded = currentUser?.onboardingComplete !== false;
      const cgNav = [
        { id: 'dashboard', icon: '🏠', label: 'Home' },
        { id: 'find-work', icon: '🔍', label: 'Find Work', isAction: true, disabled: !cgOnboarded },
        { id: 'messages', icon: '💬', label: 'Messages' },
      ];
      // v1.105.153 — only for someone a family has actually put on a care team and shared the
      // record with. Pete: "not all caregivers should get it… not all caregivers will be on
      // the care team." So this is driven by what the server says this person can read, never
      // by the role — a caregiver with no shared record never sees the tab, rather than seeing
      // one that explains why it is empty.
      if (sharedNotesRecipients > 0) {
        cgNav.push({ id: 'care-notes', icon: '📝', label: 'Care Notes' });
      }
      return cgNav;
    }
    if (role === 'care_for') {
      return [
        { id: 'dashboard', icon: '🏠', label: 'My Home' },
        { id: 'messages', icon: '💬', label: 'Messages' },
        { id: 'kindred', icon: '💜', label: 'Kindred', isKindred: true },
        // Documents Center — her own medical records and the iPAi key she holds.
        { id: 'documents-center', icon: '📁', label: 'Documents' },
      ];
    }
    // family (default)
    const familyNav = [
      { id: 'dashboard', icon: '🏠', label: 'Home' },
      { id: '_request_care', icon: '➕', label: 'Add', isAction: true },
      { id: 'care-profile', icon: '🌷', label: 'My Loved One', children: [
        { id: 'care-team', icon: '👪', label: 'Care Team' },
        { id: 'caregivers', icon: '🤝', label: 'Caregivers' },
        // Documents Center Phase 1. On the phone the family bar is full (5), so the same page
        // is reached from the Loved One screen (CareProfile.js) — see getBottomNavItems.
        { id: 'documents-center', icon: '📁', label: 'Documents' },
      ]},
      { id: 'activity', icon: '📢', label: 'Activity Feed' },
      { id: 'messages', icon: '💬', label: 'Messages' },
    ];
    if (currentUser?.isAdmin) {
      familyNav.push({ id: 'admin', icon: '🛡️', label: 'Admin' });
    }
    return familyNav;
  };

  // Bottom sidebar items — Help + Account pinned at bottom for all roles
  const getBottomSidebarItems = () => [
    { id: 'help', icon: '❓', label: 'Help' },
    { id: 'account', icon: '👤', label: 'My Account' },
  ];

  const renderPage = () => {
    // Role-aware page rendering
    // key includes currentUser.id so demo account switches force full remount (fresh data fetch)
    const pageKey = currentPage + '-' + (currentUser?.id || '') + '-' + pageNavCount;

    // ─── Wizard guard: if setup wizard is in progress, redirect to it ───
    // Allow account & help so users can still manage settings or get help
    try {
      const wizardData = sessionStorage.getItem('inplace_wizard');
      if (wizardData && currentPage !== 'recipients' && currentPage !== 'account' && currentPage !== 'help' && currentPage !== 'care-team') {
        // Auto-redirect to wizard — use setTimeout to avoid render-during-render
        setTimeout(() => setCurrentPage('recipients'), 0);
        return <div key={pageKey} style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '60vh', color: 'var(--text-secondary)' }}>Returning to setup...</div>;
      }
    } catch {}

    // ─── v1.112.0 — the identity gate ───
    // Account pages stay open (My Account is where the ID is uploaded). A care_for self-signup
    // still gets her wizard — it is where SHE verifies, and it saves her answers until approval.
    // Everything else is the one calm screen, rather than a page of 403s.
    if (careBlocked) {
      const ACCOUNT_PAGES = ['account', 'help', 'documents', 'payments', 'financials'];
      const selfOnboardingDone = currentUser?.selfOnboardingComplete || currentUser?.self_onboarding_complete;
      const wizardOpen = role === 'care_for' && currentPage === 'dashboard' && !selfOnboardingDone;
      if (!ACCOUNT_PAGES.includes(currentPage) && !wizardOpen) {
        return typeof IdGateScreen !== 'undefined'
          ? <IdGateScreen key={pageKey} user={currentUser} onNavigate={setCurrentPage}
              onRefresh={refreshCareAccess}
              onCaregiverSetup={role === 'caregiver' ? () => setAppState('resume-onboarding') : null} />
          : <div key={pageKey} style={{ padding: 24, textAlign: 'center', color: 'var(--text-secondary)' }}>Verify your ID from My Account to see care.</div>;
      }
    }

    if (currentPage === 'dashboard') {
      if (role === 'caregiver') return <CaretakerHub key={pageKey} onNeedsOnboarding={() => setAppState('resume-onboarding')} />;
      // v1.105.93 — a helper gets her own screen. Routing her to the family Dashboard would
      // show a request-care flow, payments and a schedule that are not hers, most of it empty
      // against a Helper capability set.
      if (role === 'helper') return <HelperHub key={pageKey} />;
      if (role === 'care_for') {
        // Check if self-onboarding is complete
        const selfOnboardingDone = currentUser?.selfOnboardingComplete || currentUser?.self_onboarding_complete;
        if (!selfOnboardingDone) {
          return <SelfOnboardingWizard key={pageKey} user={currentUser} careRecipientId={currentUser?.careRecipientId} onComplete={() => {
                    fetchMe({ force: true }).then((data) => {
                      if (data?.user) {
                        const userRoles = data.user.roles || [data.user.role];
                        setCurrentUser(toClientUser(data.user, { roles: userRoles }));
                      }
                    });
                  }} />;
        }
        return <CaredForView key={pageKey} />;
      }
      return <Dashboard key={pageKey} onNavigate={setCurrentPage} acceptingInvite={acceptingInvite} />;
    }
    if (currentPage === 'care-profile') return <CareProfile key={pageKey} onNavigate={setCurrentPage} />;
    // v1.105.153 — the care team's notes for people who are not the family. Guarded like every
    // other optional component: a missing bundle entry must not white-screen the app.
    if (currentPage === 'care-notes') {
      return typeof TeamNotes !== 'undefined'
        ? <TeamNotes key={pageKey} onNavigate={setCurrentPage} />
        : <Dashboard onNavigate={setCurrentPage} />;
    }
    if (currentPage === 'care-team') return <CareTeamPage key={pageKey} selectedTeamId={selectedCareTeamId} onNavigate={setCurrentPage} />;
    if (currentPage === 'find-work') return <FindWork key={pageKey} />;
    if (currentPage === 'schedule') return <Schedule key={pageKey} />;
    if (currentPage === 'caregivers') return <Caregivers key={pageKey} />;
    // v1.106.29 — one caregiver, in full. Guarded like every other optional component: a
    // missing bundle entry must not white-screen the app.
    if (currentPage === 'caregiver-profile') {
      return typeof CaregiverProfilePage !== 'undefined'
        ? <CaregiverProfilePage key={pageKey} caregiverId={window.__viewCaregiverId} onNavigate={setCurrentPage} />
        : <Caregivers key={pageKey} />;
    }
    // Documents Center Phase 1 — guarded like every other optional component.
    if (currentPage === 'documents-center') {
      return typeof DocumentsCenter !== 'undefined'
        ? <DocumentsCenter key={pageKey} onNavigate={setCurrentPage} />
        : <Dashboard onNavigate={setCurrentPage} />;
    }
    if (currentPage === 'documents') { window.__accountTab = 'documents'; return <MyAccount key={pageKey} setCurrentUser={setCurrentUser} onNavigate={setCurrentPage} />; }
    if (currentPage === 'analytics') return <Analytics key={pageKey} />;
    if (currentPage === 'activity') return <ActivityFeed key={pageKey} />;
    if (currentPage === 'recipients') return <CareRecipients key={pageKey} />;
    if (currentPage === 'messages') return <Messages key={pageKey} />;
    if (currentPage === 'account') return <MyAccount key={pageKey} setCurrentUser={setCurrentUser} onNavigate={setCurrentPage} />;
    if (currentPage === 'help') return <HelpPage key={pageKey} currentUser={currentUser} onNavigate={setCurrentPage} />;
    if (currentPage === 'financials') return <MyAccount key={pageKey} setCurrentUser={setCurrentUser} onNavigate={setCurrentPage} />; {/* Financials moved to Account */}
    if (currentPage === 'payments') { window.__accountTab = 'payments'; return <MyAccount key={pageKey} setCurrentUser={setCurrentUser} onNavigate={setCurrentPage} />; }
    if (currentPage === 'admin' && currentUser?.isAdmin) return <AdminPanelLazy key={pageKey} currentUser={currentUser} />;
    return <Dashboard key={pageKey} onNavigate={setCurrentPage} />;
  };

  // ─── v1.105.193 — a locked button says why ───
  // Find Work is greyed until First Steps are done. It used to be a dead tap. Now it names
  // what is left and takes you to the card that lists it.
  const explainLockedFindWork = () => {
    const left = window.__caregiverFirstStepsLeft || [];
    const msg = left.length
      ? `Find Work unlocks when you finish: ${left.join(', ')}.`
      : 'Find Work unlocks when your First Steps are done \u2014 they\u2019re on your Home screen.';
    try { window.__showToast?.(msg, 'info'); } catch { /* the navigation below still explains */ }
    handlePageChange('dashboard');
  };

  // Bottom nav items (max 5 for mobile)
  const getBottomNavItems = () => {
    if (careBlocked) return [...ID_GATE_NAV, { id: 'account', icon: '👤', label: 'Account' }];
    if (role === 'caregiver') {
      const cgOnboarded = currentUser?.onboardingComplete !== false;
      const firstStepsRemain = !!window.__caregiverFirstStepsRemain;
      const cgBottom = [
        { id: 'dashboard', icon: '🏠', label: 'Home' },
        { id: 'find-work', icon: '🔍', label: 'Find Work', isAccent: true, disabled: !cgOnboarded || firstStepsRemain },
        { id: 'messages', icon: '💬', label: 'Messages' },
      ];
      // ─── v1.105.190 — the door, on the phone ───
      //
      // Pete, Sep 11: "julia still can't see care notes." Her share carries read_notes, the
      // server lists Betty for her, and v1.105.153 / .184 put the Care Notes tab in getNavItems
      // — the DESKTOP sidebar. This is the bottom bar. She is on an iPhone. The tab has never
      // once existed on the screen she uses; two fixes shipped against a door on the other
      // building. Same rule as above: driven by what the server says she may read, never by
      // role. Five items is the family bar's count, so it fits.
      if (sharedNotesRecipients > 0) cgBottom.push({ id: 'care-notes', icon: '📝', label: 'Care Notes' });
      cgBottom.push({ id: 'account', icon: '👤', label: 'Account' });
      return cgBottom;
    }
    if (role === 'care_for') {
      return [
        { id: 'dashboard', icon: '🏠', label: 'Home' },
        { id: 'messages', icon: '💬', label: 'Messages' },
        { id: 'kindred', icon: '💜', label: 'Kindred', isKindred: true },
        { id: 'documents-center', icon: '📁', label: 'Documents' },
        { id: 'account', icon: '👤', label: 'Account' },
      ];
    }
    // v1.133.0 — Pete, 11/18: "I want to be able to add wherever I am, and don't mind losing
    // caregivers." The middle slot is the + (QuickAdd.js): Log visit · Add event · Message
    // <name> · Request care. Caregivers moved to a card on the Loved One screen (CareProfile.js),
    // the same way Documents did; desktop keeps it under My Loved One.
    const familyBottom = [
      { id: 'dashboard', icon: '🏠', label: 'Home' },
      { id: 'care-profile', icon: '🌷', label: 'Loved One' },
      { id: '_quick_add', isQuickAdd: true },
      { id: 'messages', icon: '💬', label: 'Messages' },
    ];
    familyBottom.push({ id: 'account', icon: '👤', label: 'Account' });
    // Documents Center: the family bar already carries five, so it is NOT a tab here. It is
    // the "Documents Center" button on the Loved One screen (CareProfile.js), which this bar
    // reaches as 'care-profile'. Desktop carries it under My Loved One in getNavItems.
    // v1.80.0 — Admin left the bottom bar (Pete was the only one seeing 6 tabs);
    // it now lives in the feedback floater's fan-out. Desktop sidebar unchanged.
    return familyBottom;
  };

  const isDemo = currentUser?.isDemo;

  // ─── v1.130.0 — the simple phone screen ───
  // The care team leader turned it on for this person. No sidebar, no tab bar, no What's New,
  // no banners — one screen, built to be read inside Apple's Assistive Access frame. Not while
  // an admin is viewing as them: that keeps the normal shell (and its exit), and CaredForView
  // draws the same SimpleView inside it as the preview.
  // v1.130.1 — and the same when an admin views as them, so "view as Betty" is exactly Betty's
  // screen (Pete saw Kindred and caregiver rates in the old preview). The only addition is the
  // Exit bar, without which the admin would be stuck in it.
  if (role === 'care_for' && currentUser?.simpleMode && !careBlocked
      && typeof SimpleView !== 'undefined') {
    return (
      <div className="simple-mode-root">
        {impersonating && (
          <div style={{ background: '#ff6f00', color: '#fff', padding: '8px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 13, fontWeight: 600 }}>
            <span>Viewing as {impersonating.firstName} {impersonating.lastName}</span>
            <button onClick={stopImpersonation} style={{ background: 'rgba(255,255,255,0.25)', border: 'none', color: '#fff', padding: '4px 12px', borderRadius: 6, cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>Exit</button>
          </div>
        )}
        <SimpleView />
        <OfflineIndicator />
      </div>
    );
  }

  const appContent = (
    <React.Fragment>
      {/* v1.105.98 — a demo visitor gets one screen, not three contracts. The server no longer
          returns pendingLegalDocs for a demo account (auth.js), so showDisclaimer never fires
          for them; this is what they see instead, once per session. Real users are unchanged. */}
      {showDemoOrientation && <DemoOrientation onAcknowledge={() => {
        try { sessionStorage.setItem('inplace_demo_oriented', '1'); } catch {}
        setShowDemoOrientation(false);
      }} />}
      {/* v1.112.4 — What's New: once per entry, only when nothing else owns the screen. */}
      {typeof WhatsNewHost !== 'undefined' && <WhatsNewHost
        userId={currentUser?.id}
        ready={appState === 'app' && !!currentUser && !isDemo && !impersonating && !careBlocked
          && !showDisclaimer && !showDemoOrientation
          && !(activeRole === 'care_for' && !(currentUser?.selfOnboardingComplete || currentUser?.self_onboarding_complete))}
        onNavigate={setCurrentPage}
      />}
      {showDisclaimer && <DisclaimerModal
        pendingDocs={pendingLegalDocs}
        onAccept={() => {
          setShowDisclaimer(false);
          setPendingLegalDocs([]);
          setVerifyMessage({ type: 'success', text: 'Welcome to InPlace!' });
        }}
      />}
      {sidebarOpen && <div className="sidebar-overlay" onClick={() => setSidebarOpen(false)} />}
      <aside className={`sidebar ${sidebarOpen ? 'sidebar-open' : ''}`}>
        <div className="sidebar-logo">
          <InPlaceIcon width={36} height={36} />
          <div className="sidebar-logo-text"><span className="logo-in">in</span><span className="logo-place">Place</span></div>
          <button className="sidebar-close" onClick={() => setSidebarOpen(false)} aria-label="Close menu">&times;</button>
        </div>
        {currentUser && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '8px 16px 14px', gap: '6px' }}>
            <div className="sidebar-avatar" style={{
              width: 44, height: 44, borderRadius: '50%',
              background: currentUser.profilePhoto ? `url(${currentUser.profilePhoto}) center/cover` : 'var(--accent-color)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              color: 'white', fontSize: 16, fontWeight: 600, flexShrink: 0, overflow: 'hidden',
            }}>
              {!currentUser.profilePhoto && (currentUser.firstName?.[0] || '?').toUpperCase()}
            </div>
            <div style={{ fontSize: '14px', color: 'rgba(255,255,255,0.9)', fontWeight: 600, textAlign: 'center', lineHeight: 1.3 }}>
              {currentUser.firstName || 'User'} {currentUser.lastName || ''}
            </div>
          </div>
        )}
        {(() => {
          const allRoles = ['family', 'caregiver', 'care_for'];
          const labels = { family: 'Family', caregiver: 'Caregiver', care_for: 'Recipient' };
          const icons = { family: '👪', caregiver: '💼', care_for: '🏠' };
          const userRoles = currentUser?.roles || [role];
          return (
            <div style={{ margin: '0 12px 4px' }}>
              {userRoles.length > 1 && (
                <div style={{ fontSize: '10px', color: 'rgba(255,255,255,0.45)', textTransform: 'uppercase', letterSpacing: '1px', padding: '0 4px 4px', textAlign: 'center' }}>
                  Viewing as
                </div>
              )}
              <div style={{ padding: '3px', display: 'flex', gap: '3px', background: 'rgba(0,0,0,0.15)', borderRadius: '6px' }}>
                {allRoles.map(r => {
                  const hasRole = userRoles.includes(r);
                  const isActive = r === role;
                  return React.createElement('button', {
                    key: r,
                    onClick: hasRole ? () => handleSwitchRole(r) : undefined,
                    style: {
                      flex: 1, padding: '8px 6px', borderRadius: '5px', border: 'none',
                      cursor: hasRole ? 'pointer' : 'default',
                      fontSize: '11px', fontWeight: isActive ? 700 : 500, textAlign: 'center',
                      background: isActive ? 'rgba(255,255,255,0.2)' : 'transparent',
                      color: isActive ? 'white' : hasRole ? 'rgba(255,255,255,0.5)' : 'rgba(255,255,255,0.2)',
                      transition: 'all 0.2s',
                      opacity: hasRole ? 1 : 0.5,
                    },
                  }, `${icons[r] || ''} ${labels[r] || r}`);
                })}
              </div>
            </div>
          );
        })()}
        <nav style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
          <ul className="nav-menu">
            {getNavItems().map(item => {
              // Action button (orange highlight) — Request Care for family, Find Work for caregiver
              if (item.isAction) {
                const actionClick = item.disabled ? (item.id === 'find-work' ? explainLockedFindWork : () => {}) : item.id === '_request_care'
                  // v1.133.0 — the same + menu as the phone's bar (Request care is one of its four)
                  ? () => { setSidebarOpen(false); if (window.__openQuickAdd) window.__openQuickAdd(null); else handlePageChange('schedule'); }
                  : item.id === '_launch_kindred'
                  ? () => { window.open(`/kindred?token=${encodeURIComponent(AUTH_TOKEN)}`, '_blank'); setSidebarOpen(false); }
                  : () => { handlePageChange(item.id); setSidebarOpen(false); };
                return (
                  <li key={item.id} className="nav-item">
                    <button onClick={actionClick} className="nav-link" style={item.disabled ? { background: 'var(--text-muted)', color: 'rgba(255,255,255,0.5)', fontWeight: 600, cursor: 'not-allowed', opacity: 0.5 } : item.id === '_launch_kindred' ? { background: 'var(--color-info)', color: 'var(--bg-card)', fontWeight: 600 } : { background: 'var(--accent-color)', color: 'var(--bg-card)', fontWeight: 600 }} title={item.disabled ? 'Complete your profile first' : item.id === '_launch_kindred' ? 'Open Kindred (new tab)' : ''}>
                      <span className="nav-icon">{item.icon}</span> {item.label} {item.disabled && '🔒'}
                    </button>
                  </li>
                );
              }
              // Nav item with children dropdown
              const isParentActive = currentPage === item.id || (item.children && item.children.some(c => currentPage === c.id));
              return (
                <li key={item.id} className="nav-item">
                  <button className={`nav-link ${currentPage === item.id ? 'active' : ''}`} onClick={item.disabled ? (item.id === 'find-work' ? explainLockedFindWork : undefined) : () => handlePageChange(item.id)} style={item.disabled ? { position: 'relative', opacity: 0.4, cursor: 'not-allowed' } : { position: 'relative' }} title={item.disabled ? 'Complete your profile first' : ''}>
                    <span className="nav-icon">{item.icon}</span>
                    {item.label} {item.disabled && '🔒'}
                    {item.id === 'messages' && unreadMsgCount > 0 && (
                      <span style={{
                        marginLeft: 'auto', background: 'var(--accent-color)', color: 'var(--text-on-primary)', borderRadius: 10,
                        padding: '1px 6px', fontSize: 10, fontWeight: 700,
                        minWidth: 18, textAlign: 'center', lineHeight: '16px',
                      }}>{unreadMsgCount > 99 ? '99+' : unreadMsgCount}</span>
                    )}
                    {item.id === 'admin' && adminAlertCount > 0 && (
                      <span title={adminAlertDetails ? [
                        adminAlertDetails.pendingUsers && `${adminAlertDetails.pendingUsers} pending users`,
                        adminAlertDetails.pausedCaregivers && `${adminAlertDetails.pausedCaregivers} paused caregivers`,
                        adminAlertDetails.pendingConsent && `${adminAlertDetails.pendingConsent} pending consent`,
                        adminAlertDetails.newFeedback && `${adminAlertDetails.newFeedback} new feedback`,
                        // v1.105.68 — an ID waiting on review is a person who cannot finish
                        // onboarding until an admin looks at it. It counted for nothing here.
                        adminAlertDetails.pendingIdentity && `${adminAlertDetails.pendingIdentity} ID verification${adminAlertDetails.pendingIdentity === 1 ? '' : 's'} to review`,
                        // v1.105.70 — the AI decided these by itself. Nobody has checked them.
                        adminAlertDetails.aiApprovedIdentity && `${adminAlertDetails.aiApprovedIdentity} AI-approved ID${adminAlertDetails.aiApprovedIdentity === 1 ? '' : 's'} unchecked`,
                        adminAlertDetails.checkrAlerts && `${adminAlertDetails.checkrAlerts} background check updates`,
                      ].filter(Boolean).join(', ') : ''} style={{
                        marginLeft: 'auto', background: 'var(--color-error)', color: 'var(--bg-card)', borderRadius: 10,
                        padding: '1px 6px', fontSize: 10, fontWeight: 700,
                        minWidth: 18, textAlign: 'center', lineHeight: '16px',
                      }}>{adminAlertCount > 99 ? '99+' : adminAlertCount}</span>
                    )}
                  </button>
                  {item.children && isParentActive && (
                    <ul style={{ listStyle: 'none', margin: 0, padding: '2px 0 2px 20px' }}>
                      {item.children.map(child => (
                        <li key={child.id}>
                          <button className={`nav-link ${currentPage === child.id ? 'active' : ''}`} onClick={() => handlePageChange(child.id)} style={{ fontSize: 13, padding: '6px 12px' }}>
                            <span className="nav-icon" style={{ fontSize: 14 }}>{child.icon}</span>
                            {child.label}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
          <div style={{ marginTop: 'auto', paddingTop: '12px', borderTop: '1px solid rgba(255,255,255,0.1)' }}>
            <ul className="nav-menu" style={{ marginBottom: 0 }}>
              {getBottomSidebarItems().map(item => (
                <li key={item.id} className="nav-item">
                  <button className={`nav-link ${currentPage === item.id ? 'active' : ''}`} onClick={() => handlePageChange(item.id)} style={{ position: 'relative' }}>
                    <span className="nav-icon">{item.icon}</span>
                    {item.label}
                  </button>
                </li>
              ))}
            </ul>
            <button className="nav-link" onClick={isDemo ? handleExitDemo : handleLogout}>
              <span className="nav-icon">🚪</span> {isDemo ? 'Exit Demo' : 'Logout'}
            </button>
            <div style={{ padding: '4px 16px 4px', fontSize: '10px', color: 'rgba(255,255,255,0.3)' }}>
              v{window.APP_VERSION || '?'}
            </div>
          </div>
        </nav>
      </aside>
      <main className="main-content" style={currentPage === 'messages' ? { padding: 0, overflow: 'hidden' } : window.__safeAreaTop ? { paddingTop: window.__safeAreaTop } : undefined}>
        {/* Impersonation banner — shown when admin is viewing as another user */}
        {impersonating && (
          <div style={{
            background: '#ff6f00', color: '#fff', padding: '8px 16px',
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            fontSize: 13, fontWeight: 600, borderRadius: 8, margin: '0 0 8px',
            boxShadow: '0 2px 8px rgba(255,111,0,0.3)',
          }}>
            <span>Viewing as {impersonating.firstName} {impersonating.lastName} — Test Mode (GPS skipped, no payments)</span>
            <button onClick={stopImpersonation} style={{
              background: 'rgba(255,255,255,0.25)', border: 'none', color: '#fff',
              padding: '4px 12px', borderRadius: 6, cursor: 'pointer', fontSize: 12, fontWeight: 600,
              marginLeft: 12, flexShrink: 0,
            }}>Exit</button>
          </div>
        )}
        <div className="hamburger-wrapper" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
          <button className="hamburger-btn" onClick={() => setSidebarOpen(true)} aria-label="Open menu" style={{ position: 'relative', zIndex: 1 }}>
            <span></span><span></span><span></span>
          </button>
        </div>
        {verifyMessage && (
          <div style={{
            padding: '12px 16px', marginBottom: '16px', borderRadius: '8px', fontSize: '14px', fontWeight: 500,
            background: verifyMessage.type === 'success' ? 'var(--role-color-light)' : verifyMessage.type === 'info' ? 'var(--color-info-bg)' : 'var(--color-error-bg)',
            color: verifyMessage.type === 'success' ? 'var(--role-color)' : verifyMessage.type === 'info' ? 'var(--color-info)' : 'var(--color-error)',
            display: 'flex', justifyContent: 'space-between', alignItems: 'center',
          }}>
            <span>{verifyMessage.type === 'success' ? '✅ ' : '⚠️ '}{verifyMessage.text}</span>
            {/* v1.105.101 — was a bare 16px "×" with no padding: about a 10x18px tap target,
                against Apple's 44x44 minimum. Tyler could not dismiss this banner because he
                kept missing it. Negative margin keeps the banner the same height. */}
            <button onClick={() => setVerifyMessage(null)} aria-label="Dismiss" style={{
              background: 'none', border: 'none', cursor: 'pointer', fontSize: '20px', lineHeight: 1,
              color: 'inherit', minWidth: '44px', minHeight: '44px', margin: '-12px -16px -12px 0',
              display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
            }}>&times;</button>
          </div>
        )}
        {updateAvailable && (
          <div style={{
            padding: '8px 16px', marginBottom: '12px', borderRadius: '8px', fontSize: '13px',
            background: 'var(--color-info-bg)', color: 'var(--color-info)',
            display: 'flex', justifyContent: 'space-between', alignItems: 'center',
          }}>
            <span>v{updateAvailable} available</span>
            <button onClick={() => {
              if (window.caches) { caches.keys().then(keys => Promise.all(keys.map(k => caches.delete(k)))).then(() => window.location.reload()); }
              else { window.location.reload(); }
            }} style={{ background: 'var(--color-info)', color: 'white', border: 'none', borderRadius: 6, padding: '4px 12px', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>Update</button>
          </div>
        )}
        {currentUser && currentUser.emailVerified === false && !currentUser.isDemo && !verifyMessage && currentUser.account_approved && (
          <EmailVerificationBanner userId={currentUser.id} />
        )}
        {/* Account approval gate — show pending message for unapproved non-demo users.
            v1.127.3 — Pete, Nov 13: "it just sits on the screen where it shows 'home' and
            'account' at the bottom, neither of which work." The bottom bar drew under this
            screen and changed the page BEHIND it. Account and Help now open for real while
            waiting — Account is also where Delete My Account lives, which App Review requires
            to be reachable by every account (Guideline 5.1.1(v)). Home stays this screen. */}
        {currentUser && !currentUser.account_approved && !currentUser.isDemo && !currentUser.is_admin && !['account', 'help'].includes(currentPage) ? (
          <div style={{ maxWidth: 500, margin: '60px auto', textAlign: 'center', padding: 32 }}>
            <div style={{ fontSize: 48, marginBottom: 16 }}>{'\u23F3'}</div>
            <h2 style={{ margin: '0 0 12px', fontSize: 24, fontWeight: 700, color: 'var(--text-primary)' }}>Account Pending Approval</h2>
            <p style={{ fontSize: 15, color: 'var(--text-secondary)', lineHeight: 1.6, margin: '0 0 20px' }}>
              Thank you for signing up for InPlace! Your account is being reviewed by our team.
              You'll receive a notification once you've been approved to continue.
            </p>

            {/* Email verification info */}
            <div style={{ background: 'var(--color-info-bg)', border: '1px solid #90caf9', borderRadius: 12, padding: 16, margin: '0 0 20px', textAlign: 'center' }}>
              <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--color-info)', marginBottom: 4 }}>Email verification</div>
              <p style={{ fontSize: 13, color: 'var(--color-info)', margin: 0, lineHeight: 1.5 }}>
                Once your account is approved, you'll receive an email to verify your address and complete sign-up.
              </p>
            </div>

            <div style={{ background: 'var(--bg-highlight)', border: '1px solid #b2dfdb', borderRadius: 12, padding: 16, margin: '0 0 20px', textAlign: 'left' }}>
              <p style={{ fontSize: 14, color: 'var(--text-primary)', lineHeight: 1.6, margin: '0 0 12px' }}>
                If you're reading this message and you haven't spoken to admin about creating an account, thank you for your interest and we'll be in touch.
              </p>
              <p style={{ fontSize: 14, color: 'var(--text-primary)', lineHeight: 1.6, margin: 0 }}>
                If you have spoken to admin, your account creation will be approved shortly.
              </p>
            </div>

            <p style={{ fontSize: 13, color: 'var(--text-muted)' }}>
              If you have questions, contact us at support@yourinplace.com.
            </p>
            <button onClick={async () => { AUTH_TOKEN = null; try { await Promise.race([fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }), new Promise((resolve) => setTimeout(resolve, 3000))]); } catch (e) {} window.location.reload(); }}
              style={{ marginTop: 20, padding: '10px 24px', background: 'var(--bg-primary)', color: 'var(--text-secondary)', border: '1px solid #ddd', borderRadius: 8, fontSize: 14, cursor: 'pointer' }}>
              Log Out
            </button>
          </div>
        ) : renderPage()}
      </main>
      {/* Bottom navigation bar — visible on mobile only (CSS hides on desktop) */}
      <nav className="bottom-nav" style={window.__safeAreaBottom ? { paddingBottom: window.__safeAreaBottom } : undefined}>
        {getBottomNavItems().map(item => item.isQuickAdd ? (
          typeof QuickAddButton !== 'undefined' ? <QuickAddButton key={item.id} /> : null
        ) : (
          <button key={item.id} data-tour={`nav-${item.id}`} className={`bottom-nav-item ${currentPage === item.id ? 'active' : ''}`} onClick={item.disabled ? (item.id === 'find-work' ? explainLockedFindWork : undefined) : item.isKindred ? () => window.open(`/kindred?token=${encodeURIComponent(AUTH_TOKEN)}`, '_blank') : () => handlePageChange(item.id)} style={{ position: 'relative', ...(item.disabled ? { opacity: 0.35, cursor: 'not-allowed' } : {}), ...(item.isAccent && currentPage !== item.id && !item.disabled ? { color: 'var(--accent-color)' } : {}), ...(item.isKindred ? { color: 'var(--color-info)' } : {}) }}>
            <span className="bottom-nav-icon" style={item.isAccent && currentPage !== item.id ? { background: 'var(--bg-accent-light)', borderRadius: '50%', padding: '2px' } : undefined}>{item.icon}</span>
            {item.id === 'messages' && unreadMsgCount > 0 && (
              <span style={{
                position: 'absolute', top: 2, right: '50%', marginRight: -18,
                background: 'var(--accent-color)', color: 'var(--text-on-primary)', borderRadius: 10,
                padding: '1px 5px', fontSize: 9, fontWeight: 700,
                minWidth: 16, textAlign: 'center', lineHeight: '14px',
                boxShadow: '0 1px 3px rgba(0,0,0,0.3)',
              }}>{unreadMsgCount > 99 ? '99+' : unreadMsgCount}</span>
            )}
            {item.id === 'find-work' && offerCount > 0 && (
              <span style={{
                position: 'absolute', top: 2, right: '50%', marginRight: -18,
                background: 'var(--color-purple-light)', color: 'var(--text-on-primary)', borderRadius: 10,
                padding: '1px 5px', fontSize: 9, fontWeight: 700,
                minWidth: 16, textAlign: 'center', lineHeight: '14px',
                boxShadow: '0 1px 3px rgba(0,0,0,0.3)',
              }}>{offerCount > 99 ? '99+' : offerCount}</span>
            )}
            {item.id === 'admin' && adminAlertCount > 0 && (
              <span style={{
                position: 'absolute', top: 2, right: '50%', marginRight: -18,
                background: 'var(--color-error)', color: 'var(--bg-card)', borderRadius: 10,
                padding: '1px 5px', fontSize: 9, fontWeight: 700,
                minWidth: 16, textAlign: 'center', lineHeight: '14px',
                boxShadow: '0 1px 3px rgba(0,0,0,0.3)',
              }}>{adminAlertCount > 99 ? '99+' : adminAlertCount}</span>
            )}
            <span className="bottom-nav-label">{item.label}</span>
          </button>
        ))}
      </nav>
      {showRequestCareModal && <RequestCareModal onClose={() => setShowRequestCareModal(false)} />}
      {/* v1.109.9 — one fee sheet for every page; a push tap or Needs-you row opens it */}
      {typeof CancelFeeSheet !== 'undefined' && <CancelFeeSheet />}
      {typeof CareToolsSheet !== 'undefined' && <CareToolsSheet />}
      {/* v1.133.0 — the + menu; family only (the phone bar's middle slot and the sidebar's Add) */}
      {role === 'family' && typeof QuickAdd !== 'undefined' && <QuickAdd />}
      {/* v1.117.0 — a declined card hold: try the same card again, or use another */}
      {typeof HoldDeclinedSheet !== 'undefined' && <HoldDeclinedSheet onNavigate={setCurrentPage} />}
      {typeof CheckinOverdueSheet !== 'undefined' && <CheckinOverdueSheet onNavigate={setCurrentPage} />}
      {(currentUser?.is_tester || currentUser?.isAdmin) && <FeedbackButton currentPage={currentPage} userRole={activeRole || currentUser?.role} currentUser={currentUser} onNavigate={setCurrentPage} />}
      {/* v1.105.194 — the caregiver's first-visit tour, above everything, across pages */}
      {tourOpen && role === 'caregiver' && typeof CaregiverTour !== 'undefined' && (
        <CaregiverTour onNavigate={handlePageChange} firstName={currentUser?.firstName || ''}
          onClose={() => setTourOpen(false)} />
      )}
      <PWAInstallBanner />
      <OfflineIndicator />
    </React.Fragment>
  );

  return (
    <div className={`app-container ${isDemo ? 'demo-mode-active' : ''}`}>
      {isDemo && (
        <DemoModeBanner currentUser={currentUser} onSwitchAccount={handleDemoSwitch} onExit={handleExitDemo} />
      )}
      {isDemo ? (
        <div className="demo-mode-body">{appContent}</div>
      ) : (
        appContent
      )}
    </div>
  );
};

ReactDOM.render(
  React.createElement(ErrorBoundary, null,
    React.createElement(ToastProvider, null, React.createElement(App))),
  document.getElementById('root')
);

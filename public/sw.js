// InPlace Service Worker — v1.57.14
const CACHE_NAME = 'inplace-build-054b2894';
const SW_VERSION = 'build-054b2894';
const STATIC_ASSETS = [
  '/',
  '/css/styles.css',
  '/vendor/react.production.min.js',
  '/vendor/react-dom.production.min.js',
  '/vendor/socket.io.min.js',
  '/vendor/twilio-video-2.36.1.min.js',
  '/vendor/leaflet.js',
  '/vendor/leaflet.css',
  '/js-compiled/bundle.js',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/badge-monochrome-96.png',
  '/manifest.json',
];

// Install: cache static assets, then wait for activation (no skipWaiting — avoids
// killing in-flight fetches during SW transition, which caused dashboard load failures)
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      const promises = STATIC_ASSETS.map((url) =>
        cache.add(url).catch(() => console.log('SW: skip caching', url))
      );
      return Promise.all(promises);
    })
  );
  // NOT calling self.skipWaiting() — new SW activates on next navigation,
  // preventing TypeError: Failed to fetch on dashboard load after deploys
});

// Activate: delete old caches, notify clients of new version
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => {
          console.log('SW: deleting old cache', k);
          return caches.delete(k);
        })
      )
    ).then(() => {
      // Claim uncontrolled clients (first visit or hard refresh)
      return self.clients.claim();
    }).then(() => {
      // Notify all clients about the new version
      return self.clients.matchAll({ type: 'window' }).then((clients) => {
        for (const client of clients) {
          client.postMessage({ type: 'SW_UPDATED', version: SW_VERSION });
        }
      });
    })
  );
});

// Fetch strategy
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Map tiles: let browser handle natively (no SW interception)
  if (url.hostname.includes('tile.openstreetmap.org')) {
    return; // Don't call event.respondWith — browser fetches directly
  }

  // ─── v1.105.95: cross-origin images are the browser's business, not ours ───
  //
  // Every demo avatar rendered as a broken image, and the cause was here. An <img> pointing at
  // another origin is governed by CSP img-src, which allows `https:`. But this worker caught
  // that request and re-issued it with its own fetch() — and a service worker's fetch is a
  // *connect*, judged by connect-src, which lists only our own origin and a handful of APIs.
  // So the worker took a request the page was allowed to make and made one the page was not.
  // Nothing logged; the image simply never arrived.
  //
  // The tile-server line directly above is the same exception, discovered the same way and
  // written for one hostname. This is the general case: we have no caching story for other
  // people's images, so there is nothing to gain by standing in front of them.
  if (event.request.destination === 'image' && url.origin !== self.location.origin) {
    return; // Don't call event.respondWith — browser fetches directly under img-src
  }

  // API calls: network-first, with offline-queueable awareness
  if (url.pathname.startsWith('/api/')) {
    // Check if this is an offline-queueable POST (check-in, check-out, notes)
    const isQueueable = event.request.method === 'POST' && (
      url.pathname.match(/\/api\/sessions\/[^/]+\/check-in$/) ||
      url.pathname.match(/\/api\/sessions\/[^/]+\/check-out$/) ||
      url.pathname === '/api/notes'
    );

    event.respondWith(
      fetch(event.request).catch(() => {
        if (isQueueable) {
          // Return a special 503 with queueable flag so the client knows to queue
          return new Response(JSON.stringify({
            error: 'You appear to be offline',
            queueable: true,
            offlineMessage: 'Your action has been saved and will sync when you reconnect.',
          }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ error: 'You appear to be offline' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      })
    );
    return;
  }

  // Navigation requests (HTML): ALWAYS network-first, never serve stale HTML
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).then((response) => {
        if (response.ok && event.request.method === 'GET') {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return response;
      }).catch(() => {
        return caches.match(event.request).then((cached) => {
          return cached || caches.match('/').then(r => r || new Response('Offline', { status: 503 }));
        });
      })
    );
    return;
  }

  // CDN assets: network-first with cache fallback (ensures fresh SDK loads)
  if (url.hostname.includes('cdnjs') || url.hostname.includes('unpkg') ||
      url.hostname.includes('cdn.socket.io') || url.hostname.includes('sdk.twilio.com')) {
    event.respondWith(
      fetch(event.request).then((response) => {
        if (response.ok) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return response;
      }).catch(() => {
        return caches.match(event.request).then((cached) => {
          return cached || new Response('', { status: 503 });
        });
      })
    );
    return;
  }

  // App assets (JS bundle, CSS, images): network-first with cache fallback
  // The ?v= query string busts browser cache, but SW also always tries network first
  event.respondWith(
    fetch(event.request).then((response) => {
      if (response.ok && url.origin === self.location.origin && event.request.method === 'GET') {
        const clone = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
      }
      return response;
    }).catch(() => {
      return caches.match(event.request).then((cached) => {
        return cached || new Response('Offline', { status: 503 });
      });
    })
  );
});

// ─── Push Notifications ───
self.addEventListener('push', (event) => {
  let data = { title: 'InPlace', body: 'You have a new notification' };
  try {
    if (event.data) data = event.data.json();
  } catch (e) {
    // fallback to default
  }

  const pushData = data.data || {};

  // Suppress notification if user is actively viewing this conversation
  // Ask the focused client if this conversation is active
  event.waitUntil(
    (async () => {
      if (pushData.type === 'message' && pushData.conversationId) {
        const windowClients = await clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of windowClients) {
          if (client.focused || client.visibilityState === 'visible') {
            try {
              // Use MessageChannel to ask the client if it's viewing this conversation
              const isViewing = await new Promise((resolve) => {
                const mc = new MessageChannel();
                mc.port1.onmessage = (e) => resolve(e.data?.viewing === true);
                client.postMessage({ type: 'CHECK_ACTIVE_CONVERSATION', conversationId: pushData.conversationId }, [mc.port2]);
                setTimeout(() => resolve(false), 200); // timeout fallback
              });
              if (isViewing) {
                console.log('SW: suppressed notification — user is viewing conversation', pushData.conversationId);
                return; // Don't show the notification
              }
            } catch {}
          }
        }
      }

      // v1.105.40 — the app-icon badge for the INSTALLED PWA (home-screen app). Works on
      // iOS 16.4+ and desktop Chrome/Edge; a no-op in a plain browser tab, which is fine.
      // The number is computed server-side and rides on every push, so the badge is
      // corrected on every notification — including downward, and including to 0.
      // The native iOS app gets the same number via aps.badge instead; see utils/apns.js.
      try {
        if (self.registration && typeof self.navigator?.setAppBadge === 'function') {
          const n = Number(data.badgeCount);
          if (Number.isFinite(n) && n > 0) await self.navigator.setAppBadge(n);
          else if (Number.isFinite(n)) await self.navigator.clearAppBadge();
        }
      } catch { /* badging is a bonus — never block the notification */ }

      // ─── v1.105.143 — a call is not a notification about a thing that happened ───
      //
      // Pete: "says they aren't in the app but notifying their phone...but no one ever picks
      // up. not sure it's actually ringing."
      //
      // It wasn't, in the sense he means. Every push this app sends arrives as the same
      // banner: Open / Dismiss, gone the moment it scrolls off. For a message that is right.
      // For someone standing there waiting for an answer it is not — the whole point of a
      // call is that it demands attention NOW and stays until it is dealt with.
      //
      // requireInteraction keeps it on screen instead of auto-dismissing, the actions become
      // the two answers a ringing phone has, and the tag is per-CALL so a second call never
      // silently replaces the first (v1.105.126 was that same collapse bug wearing a
      // different hat).
      const isCall = pushData.type === 'call_incoming';

      const actions = isCall
        ? [{ action: 'answer', title: 'Answer' }, { action: 'decline', title: 'Decline' }]
        : [{ action: 'open', title: 'Open' }];
      if (!isCall && pushData.mapsUrl) {
        actions.push({ action: 'directions', title: 'Directions' });
      }
      if (!isCall) actions.push({ action: 'dismiss', title: 'Dismiss' });

      const options = {
        body: data.body,
        icon: '/icons/icon-192.png',
        badge: '/icons/icon-maskable-96.png',
        vibrate: isCall ? [400, 200, 400, 200, 400] : [100, 50, 100],
        data: pushData,
        tag: isCall ? `call-${pushData.roomName || Date.now()}` : (data.tag || undefined),
        renotify: isCall ? true : !!data.tag,
        requireInteraction: isCall,
        actions,
      };

      await self.registration.showNotification(data.title, options);
    })()
  );
});

// Handle notification click — open the app with deep-link
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  if (event.action === 'dismiss') return;

  // v1.105.143 — "Decline" from the lock screen must actually decline, not open the app and
  // leave the caller listening to nothing. The page does the socket work; the click just has
  // to carry the intent through.
  if (event.action === 'decline') {
    const d = event.notification.data || {};
    event.waitUntil(
      clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
        for (const client of list) {
          if (client.url.includes(self.location.origin)) {
            client.postMessage({ type: 'CALL_DECLINE', data: d });
            return;
          }
        }
        // No open window to relay through — nothing to do but let it ring out.
      })
    );
    return;
  }

  // "Directions" action — open maps directly
  if (event.action === 'directions' && event.notification.data?.mapsUrl) {
    event.waitUntil(clients.openWindow(event.notification.data.mapsUrl));
    return;
  }

  const data = event.notification.data || {};
  let targetUrl = '/?page=dashboard';
  const type = String(data.type || '');
  if (type === 'message' && data.conversationId) {
    targetUrl = `/?conversation=${data.conversationId}`;
  } else if (type.startsWith('reimbursement')) {
    // v1.97.0 — straight to the item: page + team + focus token
    targetUrl = `/?page=care-team${data.careTeamId ? `&careTeamId=${encodeURIComponent(data.careTeamId)}` : ''}${data.focus ? `&focus=${encodeURIComponent(data.focus)}` : ''}`;
  } else if (type === 'care_request' || type === 'care_request_accepted') {
    targetUrl = `/?page=schedule${data.sessionId ? `&focus=${encodeURIComponent('session:' + data.sessionId)}` : ''}`;
  } else if (type === 'check_in_reminder' || type === 'check_out_reminder' || type === 'caregiver_arriving') {
    targetUrl = '/?page=dashboard';
  } else if (type === 'video_call' && data.conversationId) {
    targetUrl = `/?conversation=${data.conversationId}`;
  } else if (type === 'new_job') {
    targetUrl = '/?page=find-work';
  } else if ((type === 'cancel_fee_notice' || type === 'cancel_fee_pending' || type === 'cancel_fee_waived') && data.sessionId) {
    // v1.109.9 — cold start: open the fee sheet, not a bare dashboard (9d286a8a)
    targetUrl = `/?page=dashboard&focus=${encodeURIComponent(data.focus || ('cancelFee:' + data.sessionId))}`;
  } else if ((type === 'hold_declined' || type === 'payment_hold') && data.sessionId) {
    // v1.117.0 — cold start: open the declined-card sheet
    targetUrl = `/?page=dashboard&focus=${encodeURIComponent(data.focus || ('holdDeclined:' + data.sessionId))}`;
  } else if (type === 'kindred_relay') {
    targetUrl = '/?page=messages';
  } else if (type === 'admin_setting_change') {
    targetUrl = '/?page=dashboard';
  } else if (data.page === 'admin' && data.adminTab) {
    // v1.174.2 — admin pushes that name a tab (Checkr → BG Checks), passkey first
    targetUrl = `/?page=admin&adminTab=${encodeURIComponent(data.adminTab)}&unlock=1`;
  } else if (type === 'checkr_blocked') {
    targetUrl = '/?page=admin&adminTab=bgchecks&unlock=1';
  } else if (type === 'outreach_reply') {
    // v1.174.1 — passkey, then Admin → Outreach (app.js parks adminTab/unlock before stripping the URL)
    targetUrl = '/?page=admin&adminTab=outreach&unlock=1';
  } else if (!data.page && data.sessionId) {
    // v1.109.9 — any session-bearing push with no page of its own opens that visit, the same
    // fallback __handlePushNavigate now takes when a window is already open.
    targetUrl = `/?page=dashboard&focus=${encodeURIComponent(data.focus || ('session:' + data.sessionId))}`;
  } else if (data.page) {
    // Generic deep-link — carry the item focus and team through cold start
    targetUrl = `/?page=${encodeURIComponent(data.page)}${data.careTeamId ? `&careTeamId=${encodeURIComponent(data.careTeamId)}` : ''}${data.focus ? `&focus=${encodeURIComponent(data.focus)}` : ''}`;
  }

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url.includes(self.location.origin) && 'focus' in client) {
          client.postMessage({ type: 'PUSH_NAVIGATE', data });
          return client.focus();
        }
      }
      return clients.openWindow(targetUrl);
    })
  );
});

// ─── Background Sync: replay queued offline actions ───
self.addEventListener('sync', (event) => {
  if (event.tag === 'offline-sync') {
    event.waitUntil(
      self.clients.matchAll({ type: 'window' }).then((clients) => {
        for (const client of clients) {
          client.postMessage({ type: 'OFFLINE_SYNC_TRIGGER' });
        }
      })
    );
  }
});

// ─── Message handler: version reporting + push health check ───
self.addEventListener('message', (event) => {
  if (event.data?.type === 'GET_VERSION') {
    event.ports?.[0]?.postMessage({ version: SW_VERSION });
  }

  // v1.78.0 — user tapped the update pill: activate the waiting SW now.
  // Safe because it only ever fires on explicit user consent (never automatic —
  // automatic skipWaiting is what broke in-flight dashboards pre-v1.57.14).
  if (event.data?.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }

  // Force update check requested by page
  if (event.data?.type === 'FORCE_UPDATE') {
    self.registration.update();
  }

  // Push keepalive: page can ask SW to verify push subscription is active
  if (event.data?.type === 'CHECK_PUSH_SUBSCRIPTION') {
    event.waitUntil(
      self.registration.pushManager.getSubscription().then((sub) => {
        const active = !!(sub && sub.endpoint);
        self.clients.matchAll().then((clients) => {
          for (const client of clients) {
            client.postMessage({
              type: 'PUSH_SUBSCRIPTION_STATUS',
              active,
              endpoint: sub ? sub.endpoint.slice(-20) : null,
            });
          }
        });
      })
    );
  }
});

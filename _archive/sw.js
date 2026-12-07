const CACHE_NAME = 'zahine-edit-v1';
const ASSETS_TO_CACHE = [
  '/',
  '/index.html',
  '/manifest.json',
  '/styles.css'
];

// Install event: cache assets
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ASSETS_TO_CACHE).catch(() => {
        // Gracefully handle missing files during dev
        console.log('Some assets not available for caching yet');
      });
    })
  );
  self.skipWaiting();
});

// Activate event: clean up old caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames
          .filter((name) => name !== CACHE_NAME)
          .map((name) => caches.delete(name))
      );
    })
  );
  self.clients.claim();
});

// Fetch event: network-first for API, cache-first for assets
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // API calls: network-first with offline fallback
  if (url.pathname.includes('/api/') || url.hostname.includes('groq')) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          // Cache successful responses
          if (response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(request, clone);
            });
          }
          return response;
        })
        .catch(() => {
          // Fall back to cache
          return caches.match(request).then((response) => {
            return response || new Response('Offline - API unavailable', { status: 503 });
          });
        })
    );
  } else {
    // Assets: cache-first
    event.respondWith(
      caches.match(request).then((response) => {
        return response || fetch(request).then((response) => {
          if (response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(request, clone);
            });
          }
          return response;
        });
      })
    );
  }
});

// Background sync for queued transcriptions
self.addEventListener('sync', (event) => {
  if (event.tag === 'transcribe-audio') {
    event.waitUntil(
      // Check localStorage for pending jobs and retry
      new Promise(async (resolve) => {
        const pending = JSON.parse(localStorage.getItem('pending_transcriptions') || '[]');
        for (const job of pending) {
          try {
            // Retry transcription
            const response = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${job.apiKey}`,
              },
              body: job.formData,
            });
            if (response.ok) {
              // Remove from pending
              localStorage.setItem(
                'pending_transcriptions',
                JSON.stringify(pending.filter((j) => j.id !== job.id))
              );
            }
          } catch (e) {
            console.error('Transcription retry failed:', e);
          }
        }
        resolve();
      })
    );
  }
});

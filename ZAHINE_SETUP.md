# Zahine Edit — Setup & Deployment Guide

**Persian RTL Audio Timeline Editor with Whisper Transcription**

---

## Quick Start

### 1. Get Groq API Key
- Go to [console.groq.com](https://console.groq.com) and sign up (free tier available)
- Create an API key
- Paste it in the app's settings (you'll see the key input on first load)

### 2. Local Development

**With Create React App:**
```bash
npx create-react-app zahine-edit
cd zahine-edit
# Replace src/App.jsx with ZahineEdit.jsx
cp ZahineEdit.jsx src/App.jsx
npm install lucide-react
npm start
```

**With Vite:**
```bash
npm create vite@latest zahine-edit -- --template react
cd zahine-edit
cp ZahineEdit.jsx src/App.jsx
npm install lucide-react
npm run dev
```

**With plain HTML + CDN (fastest):**
```html
<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="theme-color" content="#1a1d3a" />
  <link rel="manifest" href="manifest.json" />
  <title>Zahine Edit</title>
  <script crossorigin src="https://unpkg.com/react@18/umd/react.production.min.js"></script>
  <script crossorigin src="https://unpkg.com/react-dom@18/umd/react-dom.production.min.js"></script>
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-[#1a1d3a]">
  <div id="root"></div>
  <script src="https://unpkg.com/@babel/standalone/babel.min.js"></script>
  <script type="text/babel" src="ZahineEdit.jsx"></script>
</body>
</html>
```

---

## Deployment

### Option 1: Cloudflare Pages (Recommended)

```bash
# Install Wrangler
npm install -g wrangler

# Login
wrangler login

# Deploy
wrangler pages deploy dist/
```

**Manual via UI:**
1. Go to [dash.cloudflare.com](https://dash.cloudflare.com) → Pages
2. Connect GitHub repo
3. Framework: React
4. Deploy

### Option 2: Vercel

```bash
npm i -g vercel
vercel
```

### Option 3: Self-hosted (Nginx)

1. **Build:**
   ```bash
   npm run build
   ```

2. **Nginx config (`/etc/nginx/sites-available/zahine`):**
   ```nginx
   server {
       listen 443 ssl http2;
       server_name zahine-edit.example.com;

       ssl_certificate /path/to/cert.pem;
       ssl_certificate_key /path/to/key.pem;

       root /var/www/zahine/dist;
       index index.html;

       # PWA manifest
       location = /manifest.json {
           add_header 'Content-Type' 'application/manifest+json';
       }

       # Service worker
       location = /sw.js {
           add_header 'Service-Worker-Allowed' '/';
           add_header 'Cache-Control' 'no-cache';
       }

       # HTML: no cache
       location ~* \.html$ {
           add_header 'Cache-Control' 'no-cache, no-store, must-revalidate';
       }

       # Assets: cache aggressively
       location ~* \.(js|css|png|jpg|svg|webp)$ {
           add_header 'Cache-Control' 'public, max-age=31536000, immutable';
       }

       # SPA fallback
       location / {
           try_files $uri /index.html;
       }
   }
   ```

3. **Enable service worker registration** in your HTML:
   ```html
   <script>
     if ('serviceWorker' in navigator) {
       navigator.serviceWorker.register('/sw.js').catch(e => console.log(e));
     }
   </script>
   ```

---

## Features

✅ **Voice Upload & Transcription**
- Accepts MP3, WAV, M4A, WebM, OGG
- Uses Groq Whisper (free tier: ~500 min/month)
- Supports Persian language detection

✅ **Timeline Editor**
- Waveform visualization (Canvas-based)
- Sync playhead with text chunks
- Click to seek

✅ **Text Editing**
- Edit individual segments
- Delete/remove chunks
- Find & highlight filler words
- RTL Persian text support

✅ **PWA**
- Install as native app (iOS/Android/Desktop)
- Offline-first UI
- localStorage persistence
- Service worker caching

✅ **Privacy**
- Audio stored locally in user's browser
- Only sent to Groq for transcription
- No tracking, no analytics

---

## Customization

### Change Accent Color
Replace `#F4B183` (saffron) with your choice throughout:
```jsx
// Change these:
className="bg-[#F4B183]"  // Your new color
className="text-[#F4B183]"
className="border-[#F4B183]"
```

### Add Your Branding
Replace the "ز" icon in the header:
```jsx
<div className="w-8 h-8 bg-gradient-to-br from-[#YOUR_COLOR] to-[#YOUR_COLOR2] rounded flex items-center justify-center font-bold">
  YOUR_ICON
</div>
```

### Extend Filler Word Filters
Add more buttons in the Transcript section:
```jsx
<button onClick={() => highlightFilterWord('خب')}>🔍 خب</button>
<button onClick={() => highlightFilterWord('یعنی')}>🔍 یعنی</button>
```

---

## Architecture

```
┌─────────────────┐
│   User Device   │
├─────────────────┤
│  React PWA      │ ← Browser storage (localStorage)
│  UI/Waveform    │
│  Timeline Editor│
└────────┬────────┘
         │
         │ (transcription only)
         ↓
┌─────────────────┐
│  Groq Whisper   │
│  (API)          │
└─────────────────┘
```

- **Frontend:** React + Tailwind + Canvas (waveform)
- **Transcription:** Groq Whisper API (free tier ~500 min/month)
- **Storage:** Browser localStorage (up to ~5MB per domain)
- **Sync:** Service worker for offline UI, cache-first for assets

---

## Groq API Pricing

**Free tier:** 
- 500 requests/month
- ~40 min/month of audio

**Paid:** 
- $0.15 per hour of audio (as of 2024)
- Much cheaper than Descript ($20/mo) or Adobe

---

## Troubleshooting

**Transcription fails with "401 Unauthorized"**
→ Check your Groq API key in settings

**Waveform not showing**
→ Audio element may need CORS headers from server
→ Enable in Nginx: `add_header 'Access-Control-Allow-Origin' '*';`

**App crashes on large files**
→ Whisper API has ~25MB limit
→ Split audio using ffmpeg: `ffmpeg -i audio.mp3 -f segment -segment_time 300 chunks/%03d.mp3`

**Service worker not updating**
→ Clear cache: DevTools → Application → Clear site data
→ Or force refresh: `Cmd+Shift+R` (Mac) / `Ctrl+Shift+R` (Windows)

---

## Future Ideas

- 🎙️ Native recording UI (mic button)
- 🎵 Background music/music detection
- 🗣️ Speaker diarization (who said what)
- 🔤 Export to SRT subtitles
- 📱 iOS/Android app wrapper (React Native)
- 🎯 Monetization: pro tier for >500 min/month

---

## License

Built for Zahine podcast + Persian creators. Modify freely for your use.

**Contact:** mosijab@gmail.com  
**Portfolio:** lagomium.com

---

*Last updated: July 2026*

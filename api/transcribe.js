export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).send('Method not allowed');
  
  const { audioBase64 } = req.body;
  const groqKey = process.env.GROQ_API_KEY;
  
  if (!groqKey) return res.status(500).send('API key not configured');
  
  try {
    const buf = Buffer.from(audioBase64, 'base64');
    const fd = new FormData();
    fd.append('file', new Blob([buf], { type: 'audio/wav' }), 'audio.wav');
    fd.append('model', 'whisper-large-v3');
    fd.append('response_format', 'verbose_json');
    fd.append('language', 'fa');
    fd.append('timestamp_granularities[]', 'segment');
    
    const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${groqKey}` },
      body: fd,
    });
    
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    res.json(await r.json());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

import React, { useState, useRef, useEffect } from 'react';
import { Play, Pause, Upload, Mic, Trash2, Copy, Settings, RotateCcw } from 'lucide-react';

export default function ZahineEdit() {
  // State
  const [audioFile, setAudioFile] = useState(null);
  const [audioUrl, setAudioUrl] = useState('');
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [transcript, setTranscript] = useState([]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [groqKey, setGroqKey] = useState(localStorage.getItem('groq_key') || '');
  const [showKeyInput, setShowKeyInput] = useState(!groqKey);
  const [selectedChunk, setSelectedChunk] = useState(null);
  const [editingChunkId, setEditingChunkId] = useState(null);
  const [editingText, setEditingText] = useState('');
  const [projectName, setProjectName] = useState(localStorage.getItem('current_project') || 'Untitled');
  const [showWaveform, setShowWaveform] = useState(true);

  // Refs
  const audioRef = useRef(null);
  const canvasRef = useRef(null);
  const fileInputRef = useRef(null);
  const animationIdRef = useRef(null);

  // Save key to localStorage
  const handleSaveKey = () => {
    localStorage.setItem('groq_key', groqKey);
    setShowKeyInput(false);
  };

  // Handle audio file upload
  const handleAudioUpload = (e) => {
    const file = e.target.files?.[0];
    if (file) {
      setAudioFile(file);
      const url = URL.createObjectURL(file);
      setAudioUrl(url);
      setTranscript([]);
    }
  };

  // Transcribe with Groq Whisper
  const handleTranscribe = async () => {
    if (!audioFile || !groqKey) {
      alert('Please upload audio and enter Groq API key');
      return;
    }

    setIsTranscribing(true);
    try {
      const base64Audio = await fileToBase64(audioFile);
      const response = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${groqKey}`,
        },
        body: (() => {
          const formData = new FormData();
          formData.append('file', audioFile);
          formData.append('model', 'whisper-large-v3');
          formData.append('response_format', 'verbose_json');
          formData.append('language', 'fa');
          return formData;
        })(),
      });

      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error?.message || 'Transcription failed');
      }

      const data = await response.json();
      const chunks = parseTranscriptToChunks(data);
      setTranscript(chunks);
      localStorage.setItem(`project_${projectName}`, JSON.stringify(chunks));
    } catch (error) {
      alert(`Error: ${error.message}`);
    } finally {
      setIsTranscribing(false);
    }
  };

  const fileToBase64 = (file) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

  // Parse Whisper response into chunks
  const parseTranscriptToChunks = (data) => {
    const chunks = [];
    let id = 0;

    if (data.text) {
      // Simple sentence splitting for Persian
      const sentences = data.text
        .split(/([.!?]+)/g)
        .reduce((acc, part, i) => {
          if (i % 2 === 0 && part.trim()) {
            acc.push(part.trim());
          } else if (i % 2 === 1 && acc.length > 0) {
            acc[acc.length - 1] += part;
          }
          return acc;
        }, []);

      sentences.forEach((sentence, idx) => {
        if (sentence.trim()) {
          chunks.push({
            id: id++,
            text: sentence.trim(),
            start: (idx / sentences.length) * duration,
            end: ((idx + 1) / sentences.length) * duration,
          });
        }
      });
    }

    return chunks;
  };

  // Update playback
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const handleTimeUpdate = () => setCurrentTime(audio.currentTime);
    const handleEnded = () => {
      setIsPlaying(false);
      audio.currentTime = 0;
    };
    const handleLoadedMetadata = () => setDuration(audio.duration);

    audio.addEventListener('timeupdate', handleTimeUpdate);
    audio.addEventListener('ended', handleEnded);
    audio.addEventListener('loadedmetadata', handleLoadedMetadata);

    return () => {
      audio.removeEventListener('timeupdate', handleTimeUpdate);
      audio.removeEventListener('ended', handleEnded);
      audio.removeEventListener('loadedmetadata', handleLoadedMetadata);
    };
  }, []);

  // Draw waveform
  useEffect(() => {
    if (!canvasRef.current || !audioRef.current || !showWaveform) return;

    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;

    ctx.fillStyle = '#1a1d3a';
    ctx.fillRect(0, 0, w, h);

    // Simple waveform visualization
    const analyser = new (window.AudioContext || window.webkitAudioContext)();
    const source = analyser.createMediaElementAudioSource(audioRef.current);
    analyser.connect(analyser.destination);
    source.connect(analyser);

    const dataArray = new Uint8Array(analyser.frequencyBinCount);

    const draw = () => {
      animationIdRef.current = requestAnimationFrame(draw);
      analyser.getByteFrequencyData(dataArray);

      ctx.fillStyle = '#1a1d3a';
      ctx.fillRect(0, 0, w, h);

      const gradient = ctx.createLinearGradient(0, 0, w, 0);
      gradient.addColorStop(0, '#1a1d3a');
      gradient.addColorStop(0.5, '#F4B183');
      gradient.addColorStop(1, '#1a1d3a');

      const barWidth = w / dataArray.length;
      dataArray.forEach((value, i) => {
        const barHeight = (value / 255) * h * 0.8;
        ctx.fillStyle = gradient;
        ctx.fillRect(i * barWidth, h - barHeight, barWidth - 1, barHeight);
      });

      // Playhead
      const playheadX = (currentTime / duration) * w;
      ctx.strokeStyle = '#F4B183';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(playheadX, 0);
      ctx.lineTo(playheadX, h);
      ctx.stroke();
    };

    draw();
    return () => cancelAnimationFrame(animationIdRef.current);
  }, [currentTime, duration, showWaveform]);

  // Delete chunk
  const deleteChunk = (id) => {
    const updated = transcript.filter((c) => c.id !== id);
    setTranscript(updated);
    localStorage.setItem(`project_${projectName}`, JSON.stringify(updated));
  };

  // Edit chunk
  const saveChunkEdit = (id) => {
    const updated = transcript.map((c) =>
      c.id === id ? { ...c, text: editingText } : c
    );
    setTranscript(updated);
    localStorage.setItem(`project_${projectName}`, JSON.stringify(updated));
    setEditingChunkId(null);
  };

  // Seek to chunk
  const seekToChunk = (start) => {
    if (audioRef.current) {
      audioRef.current.currentTime = start;
      audioRef.current.play();
      setIsPlaying(true);
    }
  };

  const formatTime = (sec) => {
    if (isNaN(sec)) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60)
      .toString()
      .padStart(2, '0');
    return `${m}:${s}`;
  };

  const handlePlayPause = () => {
    if (audioRef.current) {
      if (isPlaying) {
        audioRef.current.pause();
      } else {
        audioRef.current.play();
      }
      setIsPlaying(!isPlaying);
    }
  };

  const highlightFilterWord = (word) => {
    const edited = transcript.map((c) => ({
      ...c,
      text: c.text.replace(
        new RegExp(`\\b${word}\\b`, 'gi'),
        `<mark style="background:#F4B183;color:#1a1d3a">$&</mark>`
      ),
    }));
    setTranscript(edited);
  };

  return (
    <div dir="rtl" className="min-h-screen bg-gradient-to-br from-[#1a1d3a] to-[#252d52] text-white font-sans">
      {/* Header */}
      <header className="border-b border-[#F4B183]/20 bg-[#1a1d3a]/80 backdrop-blur sticky top-0 z-40">
        <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 bg-gradient-to-br from-[#F4B183] to-[#D4851B] rounded flex items-center justify-center font-bold">
              ز
            </div>
            <div>
              <h1 className="text-xl font-bold">Zahine Edit</h1>
              <p className="text-xs text-gray-400">ویرایشگر صوت و متن</p>
            </div>
          </div>
          <button
            onClick={() => setShowKeyInput(!showKeyInput)}
            className="p-2 hover:bg-white/10 rounded-lg transition"
          >
            <Settings size={20} />
          </button>
        </div>
      </header>

      {/* API Key Input */}
      {showKeyInput && (
        <div className="bg-[#252d52] border-b border-[#F4B183]/20 p-4">
          <div className="max-w-7xl mx-auto flex gap-3 items-center">
            <input
              type="password"
              placeholder="Groq API Key"
              value={groqKey}
              onChange={(e) => setGroqKey(e.target.value)}
              className="flex-1 px-3 py-2 bg-[#1a1d3a] border border-[#F4B183]/30 rounded text-sm focus:outline-none focus:border-[#F4B183]"
              dir="ltr"
            />
            <button
              onClick={handleSaveKey}
              className="px-4 py-2 bg-[#F4B183] text-[#1a1d3a] rounded font-semibold hover:bg-[#D4851B] transition text-sm"
            >
              ذخیره
            </button>
          </div>
          <p className="text-xs text-gray-400 mt-2 max-w-7xl mx-auto">
            کلید از <a href="https://console.groq.com" className="text-[#F4B183] hover:underline" target="_blank" rel="noopener noreferrer">console.groq.com</a> دریافت کنید
          </p>
        </div>
      )}

      {/* Main Content */}
      <div className="max-w-7xl mx-auto p-6 space-y-6">
        {/* Upload Section */}
        {!audioUrl ? (
          <div className="grid grid-cols-2 gap-4">
            <button
              onClick={() => fileInputRef.current?.click()}
              className="p-8 border-2 border-dashed border-[#F4B183]/50 rounded-lg hover:border-[#F4B183] hover:bg-[#F4B183]/5 transition flex flex-col items-center gap-3"
            >
              <Upload size={32} className="text-[#F4B183]" />
              <span className="font-semibold">آپلود فایل صوتی</span>
              <span className="text-xs text-gray-400">MP3, WAV, M4A</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="audio/*"
              onChange={handleAudioUpload}
              className="hidden"
            />
          </div>
        ) : (
          <div className="space-y-4">
            {/* Waveform Canvas */}
            {showWaveform && (
              <div className="bg-[#1a1d3a] rounded-lg overflow-hidden border border-[#F4B183]/20">
                <canvas
                  ref={canvasRef}
                  width={800}
                  height={120}
                  className="w-full"
                  onClick={(e) => {
                    if (audioRef.current && duration) {
                      const rect = canvasRef.current.getBoundingClientRect();
                      const percent = (e.clientX - rect.left) / rect.width;
                      audioRef.current.currentTime = percent * duration;
                    }
                  }}
                  style={{ cursor: 'pointer' }}
                />
              </div>
            )}

            {/* Playback Controls */}
            <div className="flex items-center gap-4 bg-[#1a1d3a] rounded-lg p-4 border border-[#F4B183]/20">
              <button
                onClick={handlePlayPause}
                className="p-3 bg-gradient-to-br from-[#F4B183] to-[#D4851B] rounded-full hover:shadow-lg hover:shadow-[#F4B183]/30 transition text-[#1a1d3a]"
              >
                {isPlaying ? <Pause size={20} /> : <Play size={20} fill="currentColor" />}
              </button>

              <div className="flex-1">
                <input
                  type="range"
                  min="0"
                  max={duration}
                  value={currentTime}
                  onChange={(e) => {
                    audioRef.current.currentTime = parseFloat(e.target.value);
                  }}
                  className="w-full h-2 bg-[#F4B183]/20 rounded appearance-none cursor-pointer"
                  style={{
                    background: `linear-gradient(to right, #F4B183 0%, #F4B183 ${(currentTime / duration) * 100}%, #F4B183/20 ${(currentTime / duration) * 100}%, #F4B183/20 100%)`,
                  }}
                />
              </div>

              <span className="text-sm font-mono text-[#F4B183]" dir="ltr">
                {formatTime(currentTime)} / {formatTime(duration)}
              </span>

              <button
                onClick={() => {
                  setAudioUrl('');
                  setTranscript([]);
                }}
                className="p-2 hover:bg-red-500/20 rounded transition text-red-400"
              >
                <Trash2 size={18} />
              </button>
            </div>

            {/* Transcribe Button */}
            <button
              onClick={handleTranscribe}
              disabled={isTranscribing || transcript.length > 0}
              className="w-full py-3 bg-gradient-to-r from-[#F4B183] to-[#D4851B] text-[#1a1d3a] rounded-lg font-semibold hover:shadow-lg hover:shadow-[#F4B183]/30 disabled:opacity-50 disabled:cursor-not-allowed transition"
            >
              {isTranscribing ? 'درحال رونویسی...' : transcript.length > 0 ? 'رونویسی شده' : 'شروع رونویسی (Whisper)'}
            </button>

            {/* Transcript Chunks */}
            {transcript.length > 0 && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-lg font-bold">متن رونویسی شده</h2>
                  <div className="flex gap-2">
                    <button
                      onClick={() => highlightFilterWord('اما')}
                      className="px-3 py-1 text-xs bg-[#F4B183]/20 border border-[#F4B183]/50 rounded hover:bg-[#F4B183]/30 transition"
                    >
                      🔍 اما
                    </button>
                    <button
                      onClick={() => highlightFilterWord('ولی')}
                      className="px-3 py-1 text-xs bg-[#F4B183]/20 border border-[#F4B183]/50 rounded hover:bg-[#F4B183]/30 transition"
                    >
                      🔍 ولی
                    </button>
                  </div>
                </div>

                {transcript.map((chunk) => (
                  <div
                    key={chunk.id}
                    onClick={() => seekToChunk(chunk.start)}
                    className={`p-4 rounded-lg border cursor-pointer transition ${
                      selectedChunk === chunk.id
                        ? 'border-[#F4B183] bg-[#F4B183]/10'
                        : 'border-[#F4B183]/20 hover:border-[#F4B183]/50 bg-[#1a1d3a]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div className="flex-1">
                        <span className="text-xs text-[#F4B183] font-mono" dir="ltr">
                          {formatTime(chunk.start)}
                        </span>
                        {editingChunkId === chunk.id ? (
                          <textarea
                            autoFocus
                            value={editingText}
                            onChange={(e) => setEditingText(e.target.value)}
                            className="w-full mt-2 p-2 bg-[#252d52] border border-[#F4B183]/50 rounded text-sm focus:outline-none focus:border-[#F4B183]"
                            rows="3"
                          />
                        ) : (
                          <p className="mt-1 text-base leading-relaxed">{chunk.text}</p>
                        )}
                      </div>

                      <div className="flex gap-2">
                        {editingChunkId === chunk.id ? (
                          <>
                            <button
                              onClick={() => saveChunkEdit(chunk.id)}
                              className="px-3 py-1 text-xs bg-green-600/20 border border-green-600/50 rounded hover:bg-green-600/30 transition"
                            >
                              ✓
                            </button>
                            <button
                              onClick={() => setEditingChunkId(null)}
                              className="px-3 py-1 text-xs bg-gray-600/20 border border-gray-600/50 rounded hover:bg-gray-600/30 transition"
                            >
                              ✕
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              onClick={() => {
                                setEditingChunkId(chunk.id);
                                setEditingText(chunk.text);
                              }}
                              className="px-3 py-1 text-xs bg-[#F4B183]/20 border border-[#F4B183]/50 rounded hover:bg-[#F4B183]/30 transition"
                            >
                              ویرایش
                            </button>
                            <button
                              onClick={() => deleteChunk(chunk.id)}
                              className="px-3 py-1 text-xs bg-red-600/20 border border-red-600/50 rounded hover:bg-red-600/30 transition"
                            >
                              حذف
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Audio Element */}
      <audio ref={audioRef} src={audioUrl} crossOrigin="anonymous" />

      {/* PWA Install Prompt */}
      <div className="fixed bottom-6 right-6 p-4 bg-[#1a1d3a] border border-[#F4B183]/50 rounded-lg max-w-xs text-sm">
        <p className="text-[#F4B183] font-semibold mb-2">Zahine Edit</p>
        <p className="text-gray-300 mb-3">برای استفاده آفلاین، این اپ را نصب کنید</p>
        <button className="w-full py-2 bg-[#F4B183] text-[#1a1d3a] rounded font-semibold hover:bg-[#D4851B] transition text-sm">
          نصب اپ
        </button>
      </div>
    </div>
  );
}

import React, { useState, useRef, useEffect } from 'react';
import { Play, Pause, Upload, Trash2, Settings, Download, Search } from 'lucide-react';

export default function ZahineEdit() {
  const [audioFile, setAudioFile] = useState(null);
  const [audioUrl, setAudioUrl] = useState('');
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [transcript, setTranscript] = useState([]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [groqKey, setGroqKey] = useState(localStorage.getItem('groq_key') || '');
  const [showKeyInput, setShowKeyInput] = useState(!groqKey);
  const [editingChunkId, setEditingChunkId] = useState(null);
  const [editingText, setEditingText] = useState('');
  const [highlightedMistake, setHighlightedMistake] = useState(null);

  const audioRef = useRef(null);
  const fileInputRef = useRef(null);

  const handleSaveKey = () => {
    localStorage.setItem('groq_key', groqKey);
    setShowKeyInput(false);
  };

  const handleAudioUpload = (e) => {
    const file = e.target.files?.[0];
    if (file) {
      setAudioFile(file);
      setAudioUrl(URL.createObjectURL(file));
      setTranscript([]);
    }
  };

  const handleTranscribe = async () => {
    if (!audioFile || !groqKey) {
      alert('Upload audio and enter Groq API key');
      return;
    }

    setIsTranscribing(true);
    try {
      const formData = new FormData();
      formData.append('file', audioFile);
      formData.append('model', 'whisper-large-v3');
      formData.append('response_format', 'verbose_json');
      formData.append('language', 'fa');

      const response = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${groqKey}` },
        body: formData,
      });

      if (!response.ok) throw new Error('Transcription failed');

      const data = await response.json();
      const chunks = parseTranscriptToChunks(data.text, duration);
      setTranscript(chunks);
    } catch (error) {
      alert(`Error: ${error.message}`);
    } finally {
      setIsTranscribing(false);
    }
  };

  const parseTranscriptToChunks = (text, dur) => {
    const chunks = [];
    let id = 0;

    if (!text) return chunks;

    // Split by Persian punctuation (؟!.)
    const parts = text.split(/([؟!.]+)/g);
    const sentences = [];

    for (let i = 0; i < parts.length; i += 2) {
      if (parts[i].trim().length > 3) {
        const sentence = parts[i].trim() + (parts[i + 1] || '');
        sentences.push(sentence);
      }
    }

    // Assign timestamps based on even distribution
    const durationPerChunk = dur / Math.max(sentences.length, 1);

    sentences.forEach((text, idx) => {
      if (text.trim()) {
        chunks.push({
          id: id++,
          text: text.trim(),
          start: idx * durationPerChunk,
          end: (idx + 1) * durationPerChunk,
        });
      }
    });

    return chunks;
  };

  useEffect(() => {
    if (!audioRef.current) return;
    const audio = audioRef.current;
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

  const formatTime = (sec) => {
    if (isNaN(sec)) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  const formatSRT = (sec) => {
    const hours = Math.floor(sec / 3600);
    const minutes = Math.floor((sec % 3600) / 60);
    const seconds = Math.floor(sec % 60);
    const ms = Math.floor((sec % 1) * 1000);
    return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')},${ms.toString().padStart(3, '0')}`;
  };

  const handlePlayPause = () => {
    if (audioRef.current) {
      isPlaying ? audioRef.current.pause() : audioRef.current.play();
      setIsPlaying(!isPlaying);
    }
  };

  const deleteChunk = (id) => setTranscript(transcript.filter(c => c.id !== id));

  const saveChunkEdit = (id) => {
    setTranscript(transcript.map(c => c.id === id ? { ...c, text: editingText } : c));
    setEditingChunkId(null);
  };

  const seekToChunk = (start) => {
    if (audioRef.current) {
      audioRef.current.currentTime = start;
      audioRef.current.play();
      setIsPlaying(true);
    }
  };

  const findFirstMistake = () => {
    const mistakeChunk = transcript.find(c => c.text.includes('غلط'));
    if (mistakeChunk) {
      seekToChunk(mistakeChunk.start);
      setHighlightedMistake(mistakeChunk.id);
    } else {
      alert('هیچ "غلط" یافت نشد');
    }
  };

  const exportSRT = () => {
    let srtContent = '';
    transcript.forEach((chunk, idx) => {
      srtContent += `${idx + 1}\n${formatSRT(chunk.start)} --> ${formatSRT(chunk.end)}\n${chunk.text}\n\n`;
    });
    const blob = new Blob([srtContent], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'transcript.srt';
    a.click();
  };

  const exportText = () => {
    const text = transcript.map(c => `${formatTime(c.start)}: ${c.text}`).join('\n');
    const blob = new Blob([text], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'transcript.txt';
    a.click();
  };

  return (
    <div dir="rtl" className="min-h-screen bg-gradient-to-br from-[#1a1d3a] to-[#252d52] text-white font-sans">
      <header className="border-b border-[#F4B183]/20 bg-[#1a1d3a]/80 sticky top-0 z-40">
        <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 bg-gradient-to-br from-[#F4B183] to-[#D4851B] rounded flex items-center justify-center font-bold">ز</div>
            <div>
              <h1 className="text-xl font-bold">Zahine Edit</h1>
              <p className="text-xs text-gray-400">ویرایشگر صوت و متن</p>
            </div>
          </div>
          <button onClick={() => setShowKeyInput(!showKeyInput)} className="p-2 hover:bg-white/10 rounded-lg">
            <Settings size={20} />
          </button>
        </div>
      </header>

      {showKeyInput && (
        <div className="bg-[#252d52] border-b border-[#F4B183]/20 p-4">
          <div className="max-w-7xl mx-auto flex gap-3">
            <input
              type="password"
              placeholder="Groq API Key"
              value={groqKey}
              onChange={(e) => setGroqKey(e.target.value)}
              className="flex-1 px-3 py-2 bg-[#1a1d3a] border border-[#F4B183]/30 rounded text-sm focus:outline-none focus:border-[#F4B183]"
              dir="ltr"
            />
            <button onClick={handleSaveKey} className="px-4 py-2 bg-[#F4B183] text-[#1a1d3a] rounded font-semibold hover:bg-[#D4851B]">ذخیره</button>
          </div>
        </div>
      )}

      <div className="max-w-7xl mx-auto p-6 space-y-6">
        {!audioUrl ? (
          <button onClick={() => fileInputRef.current?.click()} className="w-full p-8 border-2 border-dashed border-[#F4B183]/50 rounded-lg hover:border-[#F4B183] flex flex-col items-center gap-3">
            <Upload size={32} className="text-[#F4B183]" />
            <span className="font-semibold">آپلود فایل صوتی</span>
            <span className="text-xs text-gray-400">MP3, WAV, M4A</span>
            <input ref={fileInputRef} type="file" accept="audio/*" onChange={handleAudioUpload} className="hidden" />
          </button>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center gap-4 bg-[#1a1d3a] rounded-lg p-4 border border-[#F4B183]/20">
              <button onClick={handlePlayPause} className="p-3 bg-gradient-to-br from-[#F4B183] to-[#D4851B] rounded-full text-[#1a1d3a]">
                {isPlaying ? <Pause size={20} /> : <Play size={20} fill="currentColor" />}
              </button>
              <input type="range" min="0" max={duration} value={currentTime} onChange={(e) => audioRef.current.currentTime = parseFloat(e.target.value)} className="flex-1 h-2 bg-[#F4B183]/20 rounded cursor-pointer" />
              <span className="text-sm text-[#F4B183] font-mono" dir="ltr">{formatTime(currentTime)} / {formatTime(duration)}</span>
              <button onClick={() => { setAudioUrl(''); setTranscript([]); }} className="p-2 hover:bg-red-500/20 rounded text-red-400">
                <Trash2 size={18} />
              </button>
            </div>

            <button onClick={handleTranscribe} disabled={isTranscribing || transcript.length > 0} className="w-full py-3 bg-gradient-to-r from-[#F4B183] to-[#D4851B] text-[#1a1d3a] rounded-lg font-semibold hover:shadow-lg disabled:opacity-50">
              {isTranscribing ? 'درحال رونویسی...' : transcript.length > 0 ? 'رونویسی شده' : 'شروع رونویسی'}
            </button>

            {transcript.length > 0 && (
              <div className="space-y-4">
                {/* Timeline Visualization */}
                <div className="bg-[#1a1d3a] rounded-lg p-4 border border-[#F4B183]/20">
                  <p className="text-sm font-semibold mb-2">خط زمانی</p>
                  <div className="relative h-16 bg-[#252d52] rounded border border-[#F4B183]/30 overflow-x-auto">
                    <div className="relative h-full flex items-end">
                      {transcript.map((chunk) => {
                        const isMistake = chunk.text.includes('غلط');
                        return (
                          <button
                            key={chunk.id}
                            onClick={() => seekToChunk(chunk.start)}
                            className={`h-full text-xs font-bold hover:opacity-80 transition ${
                              highlightedMistake === chunk.id ? 'ring-2 ring-red-500' : ''
                            }`}
                            style={{
                              width: `${Math.max(1, ((chunk.end - chunk.start) / duration) * 100)}%`,
                              backgroundColor: isMistake ? '#EF4444' : '#F4B183',
                              color: isMistake ? 'white' : '#1a1d3a',
                            }}
                            title={chunk.text}
                          >
                            {isMistake && '⚠️'}
                          </button>
                        );
                      })}
                    </div>
                    {/* Playhead */}
                    <div
                      className="absolute top-0 bottom-0 w-0.5 bg-white pointer-events-none"
                      style={{ left: `${duration > 0 ? (currentTime / duration) * 100 : 0}%` }}
                    />
                  </div>
                </div>

                {/* Find Mistakes Button */}
                <button
                  onClick={findFirstMistake}
                  className="w-full py-2 bg-red-600/20 border border-red-600/50 rounded hover:bg-red-600/30 text-red-400 font-semibold flex items-center justify-center gap-2"
                >
                  <Search size={16} />
                  پیدا کردن "غلط" ({transcript.filter(c => c.text.includes('غلط')).length})
                </button>

                {/* Export Buttons */}
                <div className="flex gap-2">
                  <button
                    onClick={exportSRT}
                    className="flex-1 py-2 bg-blue-600/20 border border-blue-600/50 rounded hover:bg-blue-600/30 text-blue-400 font-semibold flex items-center justify-center gap-2"
                  >
                    <Download size={16} />
                    دانلود SRT
                  </button>
                  <button
                    onClick={exportText}
                    className="flex-1 py-2 bg-green-600/20 border border-green-600/50 rounded hover:bg-green-600/30 text-green-400 font-semibold flex items-center justify-center gap-2"
                  >
                    <Download size={16} />
                    دانلود متن
                  </button>
                </div>

                {/* Transcript List */}
                <div className="space-y-3">
                  <h2 className="text-lg font-bold">متن رونویسی شده</h2>
                  {transcript.map((chunk) => {
                    const isMistake = chunk.text.includes('غلط');
                    return (
                      <div
                        key={chunk.id}
                        onClick={() => seekToChunk(chunk.start)}
                        className={`p-4 rounded-lg border cursor-pointer transition ${
                          highlightedMistake === chunk.id
                            ? 'border-red-500 bg-red-500/10'
                            : isMistake
                            ? 'border-red-500/50 bg-red-500/5 hover:border-red-500/80'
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
                                className="w-full mt-2 p-2 bg-[#252d52] border border-[#F4B183]/50 rounded text-sm"
                                rows="2"
                              />
                            ) : (
                              <p className={`mt-1 ${isMistake ? 'text-red-300 font-semibold' : ''}`}>
                                {chunk.text}
                              </p>
                            )}
                          </div>
                          <div className="flex gap-2">
                            {editingChunkId === chunk.id ? (
                              <>
                                <button onClick={() => saveChunkEdit(chunk.id)} className="px-3 py-1 text-xs bg-green-600/20 rounded hover:bg-green-600/30">✓</button>
                                <button onClick={() => setEditingChunkId(null)} className="px-3 py-1 text-xs bg-gray-600/20 rounded hover:bg-gray-600/30">✕</button>
                              </>
                            ) : (
                              <>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setEditingChunkId(chunk.id);
                                    setEditingText(chunk.text);
                                  }}
                                  className="px-3 py-1 text-xs bg-[#F4B183]/20 rounded hover:bg-[#F4B183]/30"
                                >
                                  ویرایش
                                </button>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    deleteChunk(chunk.id);
                                  }}
                                  className="px-3 py-1 text-xs bg-red-600/20 rounded hover:bg-red-600/30"
                                >
                                  حذف
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <audio ref={audioRef} src={audioUrl} crossOrigin="anonymous" />
    </div>
  );
}

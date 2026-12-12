import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  Play, Pause, Square, SkipBack, SkipForward,
  Upload, Trash2, Settings, Download, Search,
  ZoomIn, ZoomOut, Volume2, VolumeX,
  Edit3, Check, X, Mic, Scissors, RotateCcw, Save,
  AlignLeft
} from 'lucide-react';
import {
  fmt, fmtMs, fmtDur, fmtSRT, computePeaks, mergeRanges, keepRangesFrom,
  toEditedTime, spliceBuffer, encodeWAV, snapToSilence, segmentsFromWhisper, CROSSFADE_MS,
} from './lib/audio';

// ═══════════════════════════════════════════
// TOKENS
// ═══════════════════════════════════════════
const T = {
  bg:          '#0C0C0F', panel:       '#131316',
  surface:     '#1A1A1F', raised:      '#212128',
  border:      '#2A2A36', borderStrong:'#3A3A4A',
  accent:      '#7C5CF6', accentDim:   '#2E2059',
  amber:       '#F4B183', playhead:    '#FF3D5A',
  text:        '#E6E6EE', textSec:     '#9090A8',
  muted:       '#52526A', error:       '#EF4444',
  success:     '#22C55E', warn:        '#F59E0B',
  snap:        '#FFFFFF',
  selection:   'rgba(124,92,246,0.28)',
  waveOn:      '#7C5CF6', waveOff:     '#2A1E5A',
  trackColors: ['#7C5CF6','#5B8CF6','#22C5C5','#22C55E','#F59E0B','#F4B183','#EF4444','#C55BF6'],
};
const PX_PER_SEC    = 100;

const SNAP_PX       = 10;    // snap-to-segment within 10px
// Deleting a segment cuts from its start to the next segment's start plus
// this pad (Whisper start times tend to be late). Deliberate product choice.
const NEXT_SEG_PAD  = 0.2;
const LAST_SEG_PAD  = 0.5;
const LARGE_FILE_MB = 150;   // warn: whole file is decoded into memory
const GROQ_MAX_MB   = 25;    // Groq free-tier upload limit

const isAudioFile = f => !!f && (f.type.startsWith('audio/') || /\.(mp3|wav|m4a|aac|flac|ogg|oga|opus|webm|mp4)$/i.test(f.name));

// Trigger a download and release the blob URL afterwards (avoids leaking
// large WAV blobs for the lifetime of the tab).
const downloadBlob = (blob, name) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};

// ═══════════════════════════════════════════
// AUDIO: decode + peaks
// ═══════════════════════════════════════════
const decodeFile = async (file, numPts=4000) => {
  const ab=await file.arrayBuffer();
  const actx=new (window.AudioContext||window.webkitAudioContext)();
  try {
    const buf=await actx.decodeAudioData(ab);
    const chans=[];
    for (let c=0;c<buf.numberOfChannels;c++) chans.push(buf.getChannelData(c));
    return { peaks: computePeaks(chans, numPts), audioBuffer: buf };
  } finally {
    actx.close().catch(()=>{});
  }
};

// Size a canvas for the device pixel ratio so it is sharp on HiDPI screens.
// Returns a context already scaled so drawing code can use CSS pixels.
const prepCanvas = canvas => {
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth || canvas.width / dpr, H = canvas.clientHeight || canvas.height / dpr;
  const bw = Math.max(1, Math.round(W * dpr)), bh = Math.max(1, Math.round(H * dpr));
  if (canvas.width !== bw) canvas.width = bw;
  if (canvas.height !== bh) canvas.height = bh;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, W, H };
};

// ═══════════════════════════════════════════
// CANVAS: ruler
// ═══════════════════════════════════════════
const drawRuler = (canvas, duration, pxPerSec, scrollLeft) => {
  if (!canvas||!duration) return;
  const { ctx, W, H } = prepCanvas(canvas);
  ctx.clearRect(0,0,W,H); ctx.fillStyle=T.surface; ctx.fillRect(0,0,W,H);
  const vis=W/pxPerSec;
  let tick=1;
  if(vis>300)tick=60; else if(vis>90)tick=30; else if(vis>45)tick=10;
  else if(vis>20)tick=5; else if(vis>8)tick=2;
  const s0=Math.floor(scrollLeft/pxPerSec/tick)*tick, s1=(scrollLeft+W)/pxPerSec+tick;
  ctx.font='9px "SF Mono","Fira Code",monospace'; ctx.textAlign='center';
  for (let t=s0;t<=Math.min(s1,duration+tick);t+=tick) {
    const x=Math.round(t*pxPerSec-scrollLeft);
    if(x<-40||x>W+40) continue;
    ctx.fillStyle=T.borderStrong; ctx.fillRect(x,H-10,1,10);
    ctx.fillStyle=T.textSec; ctx.fillText(fmt(t),x,H-13);
  }
  if (tick/5*pxPerSec>5)
    for(let t=s0;t<=s1;t+=tick/5){
      const x=Math.round(t*pxPerSec-scrollLeft);
      if(x>=0&&x<=W){ctx.fillStyle=T.border;ctx.fillRect(x,H-4,1,4);}
    }
  ctx.fillStyle=T.border; ctx.fillRect(0,H-1,W,1);
};

// ═══════════════════════════════════════════
// CANVAS: waveform
// ═══════════════════════════════════════════
const drawWaveform = (canvas, peaks, duration, currentTime, pxPerSec, scrollLeft,
                      deletedRanges=[], selection=null, segments=[], snapIndicator=null) => {
  if (!canvas||!peaks||!duration) return;
  const { ctx, W, H } = prepCanvas(canvas), midY=H/2;
  const totalW=duration*pxPerSec, pStep=peaks.length/totalW;
  ctx.clearRect(0,0,W,H); ctx.fillStyle=T.surface; ctx.fillRect(0,0,W,H);

  // interpolated peak lookup
  const pk = absX => {
    if(absX<0||absX>=totalW) return 0;
    const e=absX*pStep, i0=Math.floor(e), i1=Math.min(i0+1,peaks.length-1), f=e-i0;
    return (peaks[i0]||0)*(1-f)+(peaks[i1]||0)*f;
  };
  const path = () => {
    ctx.beginPath(); ctx.moveTo(0,midY);
    for(let x=0;x<=W;x++) ctx.lineTo(x,midY-pk(x+scrollLeft)*midY*0.92);
    for(let x=W;x>=0;x--) ctx.lineTo(x,midY+pk(x+scrollLeft)*midY*0.92);
    ctx.closePath();
  };
  const playedX=Math.max(0,Math.round(currentTime*pxPerSec-scrollLeft));

  path(); ctx.fillStyle=T.waveOff; ctx.fill();
  if (playedX>0) {
    ctx.save(); ctx.beginPath(); ctx.rect(0,0,playedX,H); ctx.clip();
    path();
    const g=ctx.createLinearGradient(0,0,0,H);
    g.addColorStop(0,T.accent+'BB'); g.addColorStop(.5,T.accent); g.addColorStop(1,T.accent+'BB');
    ctx.fillStyle=g; ctx.fill(); ctx.restore();
  }

  // segment boundary lines (subtle)
  for (const seg of segments) {
    const bx=Math.round(seg.start*pxPerSec-scrollLeft);
    if(bx>=0&&bx<=W) { ctx.fillStyle='rgba(255,255,255,0.07)'; ctx.fillRect(bx,0,1,H); }
    const ex=Math.round(seg.end*pxPerSec-scrollLeft);
    if(ex>=0&&ex<=W) { ctx.fillStyle='rgba(255,255,255,0.04)'; ctx.fillRect(ex,0,1,H); }
  }

  ctx.fillStyle=T.borderStrong; ctx.fillRect(0,midY,W,1);

  // deleted ranges (red hatched)
  for (const r of deletedRanges) {
    const x1=Math.max(0,Math.round(r.start*pxPerSec-scrollLeft));
    const x2=Math.min(W,Math.round(r.end*pxPerSec-scrollLeft));
    if(x2<=x1) continue;
    ctx.fillStyle='rgba(239,68,68,0.18)'; ctx.fillRect(x1,0,x2-x1,H);
    ctx.save(); ctx.beginPath(); ctx.rect(x1,0,x2-x1,H); ctx.clip();
    ctx.strokeStyle='rgba(239,68,68,0.4)'; ctx.lineWidth=1;
    for(let sx=x1-H;sx<x2+H;sx+=10){ctx.beginPath();ctx.moveTo(sx,0);ctx.lineTo(sx+H,H);ctx.stroke();}
    ctx.restore();
    ctx.fillStyle='rgba(239,68,68,0.7)';
    ctx.fillRect(x1,0,x2-x1,2); ctx.fillRect(x1,H-2,x2-x1,2);
  }

  // selection highlight
  if (selection&&selection.end>selection.start) {
    const sx1=Math.max(0,Math.round(selection.start*pxPerSec-scrollLeft));
    const sx2=Math.min(W,Math.round(selection.end*pxPerSec-scrollLeft));
    if(sx2>sx1) {
      ctx.fillStyle=T.selection; ctx.fillRect(sx1,0,sx2-sx1,H);
      ctx.fillStyle=T.accent; ctx.fillRect(sx1,0,2,H); ctx.fillRect(sx2-2,0,2,H);
      // duration label inside selection
      const selW=sx2-sx1;
      if(selW>40) {
        ctx.fillStyle='rgba(255,255,255,0.85)';
        ctx.font='bold 10px "SF Mono","Fira Code",monospace';
        ctx.textAlign='center';
        ctx.fillText(fmtDur(selection.end-selection.start),(sx1+sx2)/2,midY);
      }
    }
  }

  // snap indicator (bright vertical line when snapping to segment boundary)
  if (snapIndicator!==null) {
    const sx=Math.round(snapIndicator*pxPerSec-scrollLeft);
    if(sx>=0&&sx<=W) {
      ctx.fillStyle='rgba(255,255,255,0.55)';
      ctx.fillRect(sx-1,0,3,H);
      ctx.fillStyle='rgba(255,255,255,0.9)';
      ctx.font='10px "SF Mono","Fira Code",monospace';
      ctx.textAlign=sx>W/2?'right':'left';
      ctx.fillText(fmt(snapIndicator),sx+(sx>W/2?-6:6),14);
    }
  }

  // playhead
  const px=Math.round(currentTime*pxPerSec-scrollLeft);
  if(px>=-1&&px<=W+1) {
    ctx.fillStyle=T.playhead; ctx.fillRect(px-1,0,2,H);
    ctx.beginPath(); ctx.moveTo(px-7,0); ctx.lineTo(px+7,0); ctx.lineTo(px,11); ctx.closePath(); ctx.fill();
  }
};

// ═══════════════════════════════════════════
// COMPONENTS
// ═══════════════════════════════════════════
function Toast({ toasts, onDismiss }) {
  return (
    <div role="status" aria-live="polite" style={{position:'fixed',bottom:20,right:20,zIndex:9999,display:'flex',flexDirection:'column',gap:8,pointerEvents:'none'}}>
      {toasts.map(t=>(
        <div key={t.id} style={{pointerEvents:'all',display:'flex',alignItems:'center',gap:10,padding:'10px 14px',borderRadius:8,maxWidth:360,
          background:t.type==='error'?'#2A0E0E':t.type==='success'?'#0D2018':t.type==='warn'?'#1E1500':T.raised,
          border:`1px solid ${t.type==='error'?'#7A1A1A':t.type==='success'?'#1A5A30':t.type==='warn'?'#5A3800':T.border}`,
          color:T.text,fontSize:13,boxShadow:'0 4px 20px rgba(0,0,0,0.5)',animation:'wl-slideIn .2s ease'}}>
          <span style={{flex:1}}>{t.msg}</span>
          <button onClick={()=>onDismiss(t.id)} aria-label="Dismiss" style={{background:'none',border:'none',color:T.muted,cursor:'pointer',fontSize:17,lineHeight:1}}>×</button>
        </div>
      ))}
    </div>
  );
}

function IconBtn({ onClick, title, children, active, danger, style: sx={}, disabled }) {
  const [hov,setHov]=useState(false);
  return (
    <button type="button" onClick={onClick} title={title} aria-label={title} disabled={disabled}
      onMouseEnter={()=>setHov(true)} onMouseLeave={()=>setHov(false)}
      style={{background:active?T.accent:hov&&!disabled?T.raised:'transparent',border:'none',cursor:disabled?'default':'pointer',padding:'5px 7px',borderRadius:6,
        color:disabled?T.muted:danger?T.error:active?'#fff':hov?T.text:T.textSec,display:'flex',alignItems:'center',justifyContent:'center',gap:4,
        transition:'all .1s',flexShrink:0,fontFamily:'inherit',opacity:disabled?.5:1,...sx}}>
      {children}
    </button>
  );
}

function ContextMenu({ menu, onClose, onJump, onEdit, onDelete }) {
  useEffect(()=>{
    const h=()=>onClose();
    document.addEventListener('mousedown',h);
    return ()=>document.removeEventListener('mousedown',h);
  },[onClose]);
  if(!menu) return null;
  const row=(label,icon,action,red=false)=>(
    <button onMouseDown={e=>{e.stopPropagation();action();onClose();}}
      style={{display:'flex',alignItems:'center',gap:8,width:'100%',padding:'7px 14px',background:'none',border:'none',
        color:red?T.error:T.text,cursor:'pointer',fontSize:13,textAlign:'left',fontFamily:'inherit'}}
      onMouseEnter={e=>e.currentTarget.style.background=T.raised}
      onMouseLeave={e=>e.currentTarget.style.background='none'}>
      {icon} {label}
    </button>
  );
  // Position adjustment: keep menu inside viewport
  const mx=Math.min(menu.x, window.innerWidth-180);
  const my=Math.min(menu.y, window.innerHeight-120);
  return (
    <div onMouseDown={e=>e.stopPropagation()}
      style={{position:'fixed',left:mx,top:my,background:T.raised,border:`1px solid ${T.border}`,borderRadius:8,
        padding:'4px 0',zIndex:10000,boxShadow:'0 8px 30px rgba(0,0,0,0.6)',minWidth:175}}>
      {row('Jump to here',<Play size={13}/>,onJump)}
      {row('Edit text',<Edit3 size={13}/>,onEdit)}
      <div style={{height:1,background:T.border,margin:'3px 0'}}/>
      {row('Delete & cut audio',<Scissors size={13}/>,onDelete,true)}
    </div>
  );
}

// ═══════════════════════════════════════════
// MAIN
// ═══════════════════════════════════════════
export default function Waveline() {
  // audio
  const [audioFile,    setAudioFile]    = useState(null);
  const [audioUrl,     setAudioUrl]     = useState('');
  const [duration,     setDuration]     = useState(0);
  const [currentTime,  setCurrentTime]  = useState(0);
  const [isPlaying,    setIsPlaying]    = useState(false);
  const [volume,       setVolume]       = useState(1);
  const [isMuted,      setIsMuted]      = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);

  // timeline
  const [peaks,          setPeaks]          = useState(null);
  const [zoom,           setZoom]           = useState(1);
  const [scrollLeft,     setScrollLeft]     = useState(0);
  const [containerWidth, setContainerWidth] = useState(900);

  // editing
  const [deletedRanges, setDeletedRanges] = useState([]);
  const [undoStack,     setUndoStack]     = useState([]);

  // selection
  const [selection,     setSelection]     = useState(null);  // {start,end}
  const [isDragging,    setIsDragging]    = useState(false);
  const [dragStart,     setDragStart]     = useState(0);
  const [snapIndicator, setSnapIndicator] = useState(null);  // time of snap point or null

  // transcript
  const [transcript,     setTranscript]     = useState([]);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [editingId,      setEditingId]      = useState(null);
  const [editingText,    setEditingText]    = useState('');

  // context menu
  const [contextMenu, setContextMenu] = useState(null);

  // app
  const [groqKey,      setGroqKey]      = useState(localStorage.getItem('groq_key')||'');
  // Settings: Whisper model and spoken language (kept in this browser).
  const [groqModel,    setGroqModel]    = useState(localStorage.getItem('groq_model')||'whisper-large-v3');
  const [sttLang,      setSttLang]      = useState(localStorage.getItem('stt_lang')||'fa');
  const [keyCheck,     setKeyCheck]     = useState(null);
  const [showSettings, setShowSettings] = useState(!localStorage.getItem('groq_key'));
  const [toasts,       setToasts]       = useState([]);
  const [isDragOver,   setIsDragOver]   = useState(false);
  const [isSaving,     setIsSaving]     = useState(false);

  // refs (values needed inside event closures)
  const audioRef        = useRef(null);
  const audioBufferRef  = useRef(null);
  const fileInputRef    = useRef(null);
  const timelineWrapRef = useRef(null);
  const rulerRef        = useRef(null);
  const waveRef         = useRef(null);
  const containerRef    = useRef(null);
  const transcriptRef   = useRef(null);
  const scrollLeftRef   = useRef(0);
  const pxPerSecRef     = useRef(PX_PER_SEC);
  const transcriptSnap  = useRef([]);   // mirror of transcript for snap logic in closures
  const durationRef     = useRef(0);
  const peaksRef        = useRef(null); // mirror of peaks — available synchronously in async callbacks
  const loadIdRef       = useRef(0);    // bumps on every load/remove; stale async results are dropped
  const audioUrlRef     = useRef('');

  const toast = useCallback((msg,type='info')=>{
    const id=Date.now()+Math.random();
    setToasts(t=>[...t,{id,msg,type}]);
    setTimeout(()=>setToasts(t=>t.filter(x=>x.id!==id)),4500);
  },[]);
  const dismissToast = useCallback(id=>setToasts(t=>t.filter(x=>x.id!==id)),[]);

  // keep refs in sync
  useEffect(()=>{ transcriptSnap.current=transcript; },[transcript]);
  useEffect(()=>{ durationRef.current=duration; },[duration]);

  // container resize
  useEffect(()=>{
    if(!containerRef.current) return;
    const ro=new ResizeObserver(([e])=>setContainerWidth(Math.floor(e.contentRect.width)));
    ro.observe(containerRef.current);
    return()=>ro.disconnect();
  },[]);

  // audio events
  useEffect(()=>{
    const a=audioRef.current; if(!a) return;
    const onTime=()=>setCurrentTime(a.currentTime);
    const onEnded=()=>setIsPlaying(false);
    const onMeta=()=>setDuration(a.duration);
    a.addEventListener('timeupdate',onTime);
    a.addEventListener('ended',onEnded);
    a.addEventListener('loadedmetadata',onMeta);
    return()=>{a.removeEventListener('timeupdate',onTime);a.removeEventListener('ended',onEnded);a.removeEventListener('loadedmetadata',onMeta);};
  },[]);
  useEffect(()=>{if(audioRef.current) audioRef.current.volume=isMuted?0:volume;},[volume,isMuted]);
  useEffect(()=>{if(audioRef.current) audioRef.current.playbackRate=playbackRate;},[playbackRate]);

  const pxPerSec=PX_PER_SEC*zoom;
  useEffect(()=>{pxPerSecRef.current=pxPerSec;},[pxPerSec]);

  // skip deleted regions during playback
  useEffect(()=>{
    if(!isPlaying||!deletedRanges.length) return;
    const sorted=[...deletedRanges].sort((a,b)=>a.start-b.start);
    const id=setInterval(()=>{
      const ct=audioRef.current?.currentTime; if(ct==null) return;
      for(const r of sorted)
        if(ct>=r.start-0.04&&ct<r.end){ audioRef.current.currentTime=r.end; break; }
    },30);
    return()=>clearInterval(id);
  },[isPlaying,deletedRanges]);

  // canvas draws
  useEffect(()=>{ drawRuler(rulerRef.current,duration,pxPerSec,scrollLeft); },[duration,pxPerSec,scrollLeft,containerWidth]);
  useEffect(()=>{
    if(peaks) drawWaveform(waveRef.current,peaks,duration,currentTime,pxPerSec,scrollLeft,deletedRanges,selection,transcript,snapIndicator);
  },[peaks,duration,currentTime,pxPerSec,scrollLeft,deletedRanges,selection,transcript,snapIndicator,containerWidth]);

  // auto-scroll playhead
  useEffect(()=>{
    if(!isPlaying||!timelineWrapRef.current||!duration) return;
    const playPx=currentTime*pxPerSec, sl=timelineWrapRef.current.scrollLeft, cw=containerWidth;
    if(playPx<sl+40||playPx>sl+cw-80) timelineWrapRef.current.scrollLeft=Math.max(0,playPx-cw*.25);
  },[currentTime,isPlaying,pxPerSec,duration,containerWidth]);

  // auto-scroll transcript
  const activeSegIdx=transcript.findIndex(s=>currentTime>=s.start&&currentTime<s.end);
  useEffect(()=>{
    if(activeSegIdx<0||!transcriptRef.current) return;
    const el=transcriptRef.current.children[activeSegIdx];
    if(el) el.scrollIntoView({behavior:'smooth',block:'nearest'});
  },[activeSegIdx]);

  // ─── snap helper ────────────────────────────────────────────────
  const getSnap = useCallback((t) => {
    const range=SNAP_PX/pxPerSecRef.current;
    for(const seg of transcriptSnap.current) {
      if(Math.abs(t-seg.start)<range) return seg.start;
      if(Math.abs(t-seg.end)<range)   return seg.end;
    }
    return null; // no snap
  },[]);

  // drag selection (window-level)
  useEffect(()=>{
    if(!isDragging) return;
    const onMove=e=>{
      const rect=waveRef.current?.getBoundingClientRect(); if(!rect) return;
      const raw=Math.max(0,Math.min(durationRef.current,(e.clientX-rect.left+scrollLeftRef.current)/pxPerSecRef.current));
      const snapped=getSnap(raw);
      const t=snapped!==null?snapped:raw;
      setSnapIndicator(snapped);
      setSelection({ start:Math.min(dragStart,t), end:Math.max(dragStart,t) });
    };
    const onUp=()=>{ setIsDragging(false); setSnapIndicator(null); };
    window.addEventListener('mousemove',onMove);
    window.addEventListener('mouseup',onUp);
    return()=>{ window.removeEventListener('mousemove',onMove); window.removeEventListener('mouseup',onUp); };
  },[isDragging,dragStart,getSnap]);

  // keyboard — the listener is attached once and always calls the latest
  // handler (avoids stale closures over seek/undo/selection).
  const keyHandlerRef=useRef(null);
  useEffect(()=>{
    const h=e=>keyHandlerRef.current?.(e);
    window.addEventListener('keydown',h);
    return()=>window.removeEventListener('keydown',h);
  },[]);

  // ═══════════════════════════════════════════
  // PLAYBACK
  // ═══════════════════════════════════════════
  const seek=useCallback(t=>{
    const c=Math.max(0,Math.min(duration||0,t));
    if(audioRef.current) audioRef.current.currentTime=c;
    setCurrentTime(c);
  },[duration]);

  const handlePlayPause=useCallback(()=>{
    if(!audioRef.current||!audioUrl) return;
    if(isPlaying){audioRef.current.pause();setIsPlaying(false);}
    else{audioRef.current.play().then(()=>setIsPlaying(true)).catch(err=>{ if(err?.name!=='AbortError') toast('Playback error: '+(err?.message||err),'error'); });}
  },[isPlaying,audioUrl,toast]);

  const handleStop=()=>{ audioRef.current?.pause(); seek(0); setIsPlaying(false); };

  // ═══════════════════════════════════════════
  // FILE
  // ═══════════════════════════════════════════
  // Clears all per-file state. Bumps loadIdRef so in-flight decode or
  // transcription results for the previous file are ignored.
  const resetAll=()=>{
    loadIdRef.current++;
    const a=audioRef.current;
    if(a){ a.pause(); if(a.hasAttribute('src')){ a.removeAttribute('src'); a.load(); } } // fully release the old media
    if(audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
    audioUrlRef.current='';
    setAudioFile(null); setAudioUrl('');
    setTranscript([]); setPeaks(null); peaksRef.current=null; setCurrentTime(0); setDuration(0);
    setIsPlaying(false); setIsTranscribing(false); setZoom(1); setScrollLeft(0); scrollLeftRef.current=0;
    setDeletedRanges([]); setUndoStack([]); setSelection(null); setSnapIndicator(null);
    setEditingId(null); setContextMenu(null);
    audioBufferRef.current=null;
    if(timelineWrapRef.current) timelineWrapRef.current.scrollLeft=0;
  };

  const loadFile=async file=>{
    if(!file) return;
    if(!isAudioFile(file)) { toast(`"${file.name}" does not look like an audio file`,'error'); return; }
    resetAll();
    const myId=loadIdRef.current;
    const url=URL.createObjectURL(file);
    audioUrlRef.current=url;
    setAudioFile(file); setAudioUrl(url);
    if(file.size>LARGE_FILE_MB*1e6) toast(`Large file (${(file.size/1e6).toFixed(0)} MB): it is decoded fully in memory, so editing may be slow`,'warn');
    try {
      const {peaks:p,audioBuffer}=await decodeFile(file);
      if(loadIdRef.current!==myId) return; // a newer file was loaded meanwhile
      setPeaks(p); peaksRef.current=p; audioBufferRef.current=audioBuffer;
    } catch(err) {
      if(loadIdRef.current===myId) toast('Could not decode this file: '+(err?.message||'unsupported format'),'error');
    }
  };
  const onFileChosen=e=>{ const f=e.target.files?.[0]; e.target.value=''; loadFile(f); }; // reset so the same file can be chosen again
  const onDropFile=e=>{ e.preventDefault(); setIsDragOver(false); const f=e.dataTransfer.files?.[0]; if(f) loadFile(f); };

  // revoke the current object URL on unmount
  useEffect(()=>()=>{ if(audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current); },[]);

  // ═══════════════════════════════════════════
  // TIMELINE INTERACTION
  // ═══════════════════════════════════════════
  const handleWaveMouseDown=useCallback(e=>{
    if(e.button!==0) return;
    const rect=e.currentTarget.getBoundingClientRect();
    const raw=Math.max(0,Math.min(durationRef.current,(e.clientX-rect.left+scrollLeftRef.current)/pxPerSecRef.current));
    const snapped=getSnap(raw);
    const t=snapped!==null?snapped:raw;
    setDragStart(t); setSelection({start:t,end:t}); setIsDragging(true);
  },[getSnap]);

  const handleWaveMouseUp=useCallback(e=>{
    setIsDragging(false); setSnapIndicator(null);
    setSelection(sel=>{
      if(!sel||sel.end-sel.start<0.05) {
        const rect=waveRef.current?.getBoundingClientRect(); if(!rect) return null;
        const t=Math.max(0,Math.min(durationRef.current,(e.clientX-rect.left+scrollLeftRef.current)/pxPerSecRef.current));
        seek(t); return null;
      }
      return sel;
    });
  },[seek]);

  const handleTimelineScroll=useCallback(e=>{ scrollLeftRef.current=e.target.scrollLeft; setScrollLeft(e.target.scrollLeft); },[]);
  // Ctrl/Cmd+wheel zoom. React's onWheel is passive, so preventDefault() there
  // is ignored and the browser page zooms too; use a native listener instead.
  useEffect(()=>{
    const el=containerRef.current; if(!el) return;
    const onWheel=e=>{ if(!e.ctrlKey&&!e.metaKey) return; e.preventDefault(); setZoom(z=>Math.max(.05,Math.min(50,z*(e.deltaY<0?1.15:.87)))); };
    el.addEventListener('wheel',onWheel,{passive:false});
    return()=>el.removeEventListener('wheel',onWheel);
  },[]);

  // Zoom to fit selection
  const zoomToSelection=()=>{
    if(!selection||!containerRef.current) return;
    const visW=containerWidth-60;
    const selDur=selection.end-selection.start;
    if(selDur<0.1) return;
    const newZoom=(visW/selDur)/PX_PER_SEC*0.9;
    setZoom(Math.max(0.05,Math.min(50,newZoom)));
    setTimeout(()=>{
      if(timelineWrapRef.current)
        timelineWrapRef.current.scrollLeft=selection.start*PX_PER_SEC*newZoom-30;
    },50);
  };

  // ═══════════════════════════════════════════
  // TRANSCRIPT
  // ═══════════════════════════════════════════
  const handleTranscribe=async()=>{
    if(!audioFile){toast('Upload audio first','error');return;}
    if(!groqKey.trim()){toast('Groq API key missing','error');setShowSettings(true);return;}
    if(audioFile.size>GROQ_MAX_MB*1e6) toast(`File is ${(audioFile.size/1e6).toFixed(0)} MB; Groq may reject files over ${GROQ_MAX_MB} MB`,'warn');
    const myId=loadIdRef.current;
    setIsTranscribing(true);
    try{
      const fd=new FormData();
      fd.append('file',audioFile); fd.append('model',groqModel);
      fd.append('response_format','verbose_json'); if(sttLang!=='auto') fd.append('language',sttLang);
      fd.append('timestamp_granularities[]','segment');
      const res=await fetch('https://api.groq.com/openai/v1/audio/transcriptions',{method:'POST',headers:{Authorization:`Bearer ${groqKey.trim()}`},body:fd});
      if(!res.ok){
        const e=await res.json().catch(()=>({}));
        if(res.status===401) throw new Error('Groq rejected the API key (401). Check it in Settings.');
        if(res.status===413) throw new Error(`File too large for Groq (limit about ${GROQ_MAX_MB} MB on the free tier).`);
        if(res.status===429) throw new Error('Groq rate limit reached (429). Try again later.');
        throw new Error(e.error?.message||`HTTP ${res.status}`);
      }
      const data=await res.json();
      if(loadIdRef.current!==myId) return; // file changed while transcribing
      const segs=segmentsFromWhisper(data, durationRef.current);
      if(!segs.length){toast('No speech found in the transcription','warn');return;}
      // Snap all segment boundaries to actual silence in the waveform.
      // This corrects Whisper's imprecise timestamps so segment edges
      // visually align with natural pauses — and makes all cuts sample-clean.
      const snapped = snapToSilence(segs, peaksRef.current, durationRef.current);
      setTranscript(snapped);
      setDeletedRanges([]); setUndoStack([]);
      toast(`Done — ${snapped.length} segments`,'success');
    }catch(err){ if(loadIdRef.current===myId) toast('Transcription error: '+err.message,'error'); }
    finally{ if(loadIdRef.current===myId) setIsTranscribing(false); }
  };

  // ═══════════════════════════════════════════
  // DELETION LOGIC
  // ═══════════════════════════════════════════
  const deletedRangesRef=useRef([]);
  useEffect(()=>{ deletedRangesRef.current=deletedRanges; },[deletedRanges]);

  const deleteRange=useCallback((range,label='range')=>{
    if(!range||range.end-range.start<0.001) return;
    const affected=transcriptSnap.current.filter(s=>s.start>=range.start-0.001&&s.end<=range.end+0.001);
    // Snapshot the cut list: once ranges are merged, the new range can no
    // longer be found by value, so undo restores the previous list instead.
    const prevDeleted=deletedRangesRef.current;
    setUndoStack(u=>[...u,{segs:affected,prevDeleted,label}]);
    setTranscript(t=>t.filter(s=>!(s.start>=range.start-0.001&&s.end<=range.end+0.001)));
    const next=mergeRanges([...prevDeleted,range]);
    deletedRangesRef.current=next; // keep in sync immediately for rapid repeated cuts
    setDeletedRanges(next);
    setSelection(null);
  },[]);

  // Segment delete — cut from seg.start all the way to next.start.
  //
  // Why: Whisper's end-timestamps can be 50–500ms early (varies per segment).
  // Any fixed padding guess will sometimes be too short. The ONLY reliable
  // boundary is next.start — everything between the deleted segment and the
  // next one (trailing speech, silence, noise) should be removed with it.
  //
  // If there is no following segment (last chunk), we pad 500ms and cut to
  // end-of-file — again more reliable than trying to guess Whisper's offset.
  const deleteSegment=useCallback(seg=>{
    const segs=transcriptSnap.current;
    const idx=segs.findIndex(s=>s.id===seg.id);
    const next=segs[idx+1];
    // Cut from seg.start to:
    // - if next exists: next.start + 200ms (covers any tail spillover)
    // - if last segment: seg.end + 500ms
    const end=next
      ? Math.min(durationRef.current, next.start + NEXT_SEG_PAD)
      : Math.min(durationRef.current, seg.end + LAST_SEG_PAD);
    deleteRange({start:seg.start,end},`"${seg.text.slice(0,20)}…"`);
  },[deleteRange]);

  // Smart deletion for selections: if selection exactly matches a transcript segment,
  // use deleteSegment (which removes the tail). Otherwise fallback to raw deleteRange.
  const handleDeleteSelection = useCallback(() => {
    if (!selection || selection.end - selection.start < 0.05) return;
    const segs = transcriptSnap.current;
    let matchedSeg = null;
    // Check if the selection exactly snaps to a segment (allowing 0.05s tolerance)
    for (const seg of segs) {
      if (Math.abs(selection.start - seg.start) < 0.05 && Math.abs(selection.end - seg.end) < 0.05) {
        matchedSeg = seg;
        break;
      }
    }
    if (matchedSeg) {
      deleteSegment(matchedSeg);
    } else {
      deleteRange(selection);
    }
  }, [selection, deleteSegment, deleteRange]);

  const handleUndo=useCallback(()=>{
    if(!undoStack.length){toast('Nothing to undo','info');return;}
    const last=undoStack[undoStack.length-1];
    setUndoStack(u=>u.slice(0,-1));
    if(last.segs.length) setTranscript(t=>[...t,...last.segs].sort((a,b)=>a.start-b.start));
    deletedRangesRef.current=last.prevDeleted;
    setDeletedRanges(last.prevDeleted);
    toast('Undone','success');
  },[undoStack,toast]);

  // ═══════════════════════════════════════════
  // SAVE
  // ═══════════════════════════════════════════
  const saveEditedAudio=async()=>{
    if(!audioBufferRef.current){toast('No audio loaded','error');return;}
    if(!deletedRanges.length){toast('No cuts to apply','info');return;}
    setIsSaving(true);
    try{
      // let React paint the "Saving..." state before the heavy synchronous work
      await new Promise(r=>setTimeout(r,30));
      const buf=audioBufferRef.current, dur=buf.duration;
      const keep=keepRangesFrom(deletedRanges,dur);
      if(!keep.length){toast('All audio deleted','warn');return;}
      const spliced=spliceBuffer(buf,keep);
      if(!spliced){toast('Splice failed','error');return;}
      const blob=encodeWAV(spliced);
      const base=(audioFile?.name||'audio').replace(/\.[^.]+$/,'');
      downloadBlob(blob,`${base}_edited.wav`);
      toast(`Saved: ${base}_edited.wav  (${(blob.size/1e6).toFixed(1)} MB)`,'success');
    }catch(err){toast('Save error: '+err.message,'error');}
    finally{setIsSaving(false);}
  };

  // export transcript
  // When there are cuts, timestamps are mapped onto the edited timeline so
  // they line up with the saved "_edited.wav".
  const dl=(c,n)=>downloadBlob(new Blob([c],{type:'text/plain;charset=utf-8'}),n);
  const exportName=ext=>{
    const base=(audioFile?.name||'transcript').replace(/\.[^.]+$/,'');
    return `${base}${deletedRanges.length?'_edited':''}.${ext}`;
  };
  const tmap=t=>deletedRanges.length?toEditedTime(t,deletedRanges):t;
  const exportSRT=()=>dl(transcript.map((s,i)=>`${i+1}\n${fmtSRT(tmap(s.start))} --> ${fmtSRT(tmap(s.end))}\n${s.text}\n`).join('\n'),exportName('srt'));
  const exportTXT=()=>dl(transcript.map(s=>`${fmt(tmap(s.start))}: ${s.text}`).join('\n'),exportName('txt'));

  keyHandlerRef.current=e=>{
    const el=document.activeElement, tag=el?.tagName;
    if(tag==='INPUT'||tag==='TEXTAREA'||tag==='SELECT'||el?.isContentEditable) return;
    if(!audioUrl) return;
    // Nudge selection end with Shift+Alt+Arrow (10 ms). Checked first so it
    // does not also trigger the Shift+Arrow 10 s seek below.
    if(selection&&e.shiftKey&&e.altKey&&(e.code==='ArrowRight'||e.code==='ArrowLeft')) {
      e.preventDefault();
      const NUDGE=0.01;
      if(e.code==='ArrowRight') setSelection(s=>s?{...s,end:Math.min(duration,s.end+NUDGE)}:s);
      else setSelection(s=>s?{...s,end:Math.max(s.start+0.05,s.end-NUDGE)}:s);
      return;
    }
    if(e.code==='Space')      { e.preventDefault(); if(!e.repeat) handlePlayPause(); return; }
    if(e.code==='ArrowLeft')  { e.preventDefault(); seek(Math.max(0,currentTime-(e.shiftKey?10:5))); return; }
    if(e.code==='ArrowRight') { e.preventDefault(); seek(Math.min(duration,currentTime+(e.shiftKey?10:5))); return; }
    if(e.code==='Home')       { e.preventDefault(); seek(0); return; }
    if(e.code==='End')        { e.preventDefault(); seek(duration); return; }
    if(e.code==='Escape')     { setSelection(null); setContextMenu(null); return; }
    if((e.ctrlKey||e.metaKey)&&e.code==='KeyZ') { e.preventDefault(); handleUndo(); return; }
    if(e.ctrlKey||e.metaKey||e.altKey) return; // leave browser shortcuts (e.g. Ctrl +/-) alone
    if(e.key==='+'||e.key==='=') { e.preventDefault(); setZoom(z=>Math.min(50,z*1.5)); return; }
    if(e.key==='-')           { e.preventDefault(); setZoom(z=>Math.max(.05,z/1.5)); return; }
    // Delete or Backspace (Mac keyboards have no Delete key) cuts the selection
    if((e.code==='Delete'||e.code==='Backspace')&&selection&&selection.end-selection.start>0.05) { e.preventDefault(); handleDeleteSelection(); }
  };

  // ═══════════════════════════════════════════
  // COMPUTED STATS
  // ═══════════════════════════════════════════
  const totalW       = Math.max(duration*pxPerSec, containerWidth);
  const mistakeCount = transcript.filter(s=>s.text.includes('غلط')).length;
  const hasPending   = deletedRanges.length>0;
  const selSize      = selection?selection.end-selection.start:0;
  const hasSelection = selSize>0.05;
  const totalCutSec  = deletedRanges.reduce((a,r)=>a+(r.end-r.start),0);
  const newDuration  = duration-totalCutSec;

  const handleSegRightClick=(e,seg)=>{e.preventDefault();setContextMenu({x:e.clientX,y:e.clientY,segment:seg});};

  // ═══════════════════════════════════════════
  // RENDER
  // ═══════════════════════════════════════════
  return (
    <div style={{height:'100vh',display:'flex',flexDirection:'column',background:T.bg,color:T.text,fontFamily:'"Vazirmatn","Inter",system-ui,sans-serif',overflow:'hidden',userSelect:'none'}}>
      <style>{`
        *,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
        ::-webkit-scrollbar{width:5px;height:5px}
        ::-webkit-scrollbar-track{background:transparent}
        ::-webkit-scrollbar-thumb{background:${T.border};border-radius:3px}
        input[type=range]{-webkit-appearance:none;appearance:none;height:3px;border-radius:2px;background:${T.border};cursor:pointer;outline:none}
        input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:11px;height:11px;border-radius:50%;background:${T.accent}}
        @keyframes wl-slideIn{from{opacity:0;transform:translateX(16px)}to{opacity:1;transform:translateX(0)}}
        @keyframes wl-spin{to{transform:rotate(360deg)}}
        .wl-seg:hover{border-color:${T.borderStrong} !important}
      `}</style>

      {/* HEADER */}
      <header style={{height:46,flexShrink:0,display:'flex',alignItems:'center',padding:'0 12px',background:T.panel,borderBottom:`1px solid ${T.border}`,zIndex:20,gap:8}}>
        <div style={{display:'flex',alignItems:'center',gap:8,paddingRight:14,borderRight:`1px solid ${T.border}`}}>
          <div style={{width:26,height:26,borderRadius:7,background:`linear-gradient(135deg,${T.accent},${T.amber})`,display:'flex',alignItems:'center',justifyContent:'center',fontSize:13}}>〜</div>
          <span style={{fontWeight:700,fontSize:14,letterSpacing:'-0.4px'}}>Waveline</span>
        </div>
        {audioFile&&<span style={{fontSize:12,color:T.muted,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',maxWidth:200}}>{audioFile.name}</span>}

        {/* edit stats badge */}
        {hasPending&&(
          <span style={{fontSize:11,color:T.error,background:T.error+'18',border:`1px solid ${T.error}33`,borderRadius:6,padding:'2px 8px',display:'flex',alignItems:'center',gap:5}}>
            <Scissors size={9}/> {fmtDur(totalCutSec)} cut · {fmtDur(newDuration)} remaining
          </span>
        )}

        <div style={{flex:1}}/>

        {hasPending&&(
          <button onClick={saveEditedAudio} disabled={isSaving}
            style={{display:'flex',alignItems:'center',gap:7,padding:'5px 14px',background:T.error,border:'none',borderRadius:7,color:'#fff',cursor:'pointer',fontWeight:700,fontSize:13,fontFamily:'inherit',opacity:isSaving?.7:1}}>
            {isSaving?<><span style={{width:12,height:12,border:'2px solid rgba(255,255,255,.3)',borderTopColor:'#fff',borderRadius:'50%',animation:'wl-spin .8s linear infinite',display:'inline-block'}}/> Saving...</>:<><Save size={13}/> Save Edited Audio</>}
          </button>
        )}

        {transcript.length>0&&(
          <div style={{display:'flex',gap:5}}>
            <button onClick={exportSRT} style={{display:'flex',alignItems:'center',gap:5,padding:'4px 10px',background:T.raised,border:`1px solid ${T.border}`,borderRadius:6,color:T.textSec,cursor:'pointer',fontSize:12,fontFamily:'inherit'}}><Download size={11}/> SRT</button>
            <button onClick={exportTXT} style={{display:'flex',alignItems:'center',gap:5,padding:'4px 10px',background:T.raised,border:`1px solid ${T.border}`,borderRadius:6,color:T.textSec,cursor:'pointer',fontSize:12,fontFamily:'inherit'}}><Download size={11}/> TXT</button>
          </div>
        )}
        <IconBtn onClick={()=>setShowSettings(s=>!s)} title="Settings" active={showSettings}><Settings size={15}/></IconBtn>
      </header>

      {/* SETTINGS */}
      {showSettings&&(
        <div style={{flexShrink:0,background:T.surface,borderBottom:`1px solid ${T.border}`,padding:'8px 14px',display:'flex',alignItems:'center',gap:10,flexWrap:'wrap'}}>
          <span style={{fontSize:12,color:T.textSec,whiteSpace:'nowrap'}}>Groq API Key</span>
          <input type="password" aria-label="Groq API key" autoComplete="off" value={groqKey} onChange={e=>setGroqKey(e.target.value)} placeholder="gsk_..." dir="ltr"
            style={{flex:1,maxWidth:440,padding:'5px 10px',background:T.raised,border:`1px solid ${T.border}`,borderRadius:6,color:T.text,fontSize:13,outline:'none',fontFamily:'monospace'}}/>
          <select aria-label="Transcription model" value={groqModel} onChange={e=>setGroqModel(e.target.value)}
            style={{padding:'5px 8px',background:T.raised,border:`1px solid ${T.border}`,borderRadius:6,color:T.text,fontSize:12,fontFamily:'inherit'}}>
            <option value="whisper-large-v3">Whisper large v3 (most accurate)</option>
            <option value="whisper-large-v3-turbo">Whisper large v3 turbo (faster, cheaper)</option>
          </select>
          <select aria-label="Spoken language" value={sttLang} onChange={e=>setSttLang(e.target.value)}
            style={{padding:'5px 8px',background:T.raised,border:`1px solid ${T.border}`,borderRadius:6,color:T.text,fontSize:12,fontFamily:'inherit'}}>
            <option value="fa">Persian</option>
            <option value="en">English</option>
            <option value="auto">Detect automatically</option>
          </select>
          <button onClick={async()=>{
              const k=groqKey.trim(); if(!k){setKeyCheck({ok:false,text:'Enter a key first'});return;}
              setKeyCheck({ok:null,text:'Testing…'});
              try{
                const r=await fetch('https://api.groq.com/openai/v1/models',{headers:{Authorization:`Bearer ${k}`}});
                if(r.status===401) return setKeyCheck({ok:false,text:'Groq rejected this key (401)'});
                if(!r.ok) return setKeyCheck({ok:false,text:`Groq answered HTTP ${r.status}`});
                const ids=((await r.json()).data||[]).map(m=>m.id);
                setKeyCheck(ids.includes(groqModel)?{ok:true,text:'Key works; model available'}:{ok:false,text:`Key works, but ${groqModel} isn't offered to it`});
              }catch{setKeyCheck({ok:false,text:'Could not reach Groq'});}
            }}
            style={{padding:'5px 12px',background:'transparent',border:`1px solid ${T.border}`,borderRadius:6,color:T.textSec,cursor:'pointer',fontSize:12,fontFamily:'inherit'}}>Test</button>
          <button onClick={()=>{const k=groqKey.trim();setGroqKey(k);if(k)localStorage.setItem('groq_key',k);else localStorage.removeItem('groq_key');localStorage.setItem('groq_model',groqModel);localStorage.setItem('stt_lang',sttLang);toast(k?'Saved (stored in this browser only)':'Key removed','success');setShowSettings(false);setKeyCheck(null);}}
            style={{padding:'5px 14px',background:T.accent,border:'none',borderRadius:6,color:'#fff',cursor:'pointer',fontWeight:600,fontSize:13,fontFamily:'inherit'}}>Save</button>
          <a href="https://console.groq.com/keys" target="_blank" rel="noreferrer" style={{fontSize:11,color:T.accent,textDecoration:'none'}}>Get key ↗</a>
          {keyCheck&&<span role="status" style={{fontSize:12,color:keyCheck.ok===true?'#3fb950':keyCheck.ok===false?'#f85149':T.textSec}}>{keyCheck.text}</span>}
        </div>
      )}

      {/* MAIN */}
      <div style={{flex:1,display:'flex',overflow:'hidden'}}>
        <div style={{flex:1,display:'flex',flexDirection:'column',overflow:'hidden',minWidth:0}}>

          {/* TRANSPORT */}
          <div style={{height:52,flexShrink:0,display:'flex',alignItems:'center',gap:4,padding:'0 12px',background:T.surface,borderBottom:`1px solid ${T.border}`}}>
            {!audioUrl?(
              <div style={{display:'flex',alignItems:'center',gap:10}}>
                <button onClick={()=>fileInputRef.current?.click()}
                  style={{display:'flex',alignItems:'center',gap:8,padding:'7px 16px',background:T.accent,border:'none',borderRadius:8,color:'#fff',cursor:'pointer',fontWeight:600,fontSize:14,fontFamily:'inherit'}}>
                  <Upload size={15}/> Upload Audio
                </button>
                <span style={{fontSize:12,color:T.muted}}>MP3 · WAV · M4A · FLAC</span>
              </div>
            ):(
              <>
                <IconBtn onClick={handleStop} title="Stop (Home)"><Square size={14}/></IconBtn>
                <IconBtn onClick={()=>seek(Math.max(0,currentTime-5))} title="Back 5s (←)"><SkipBack size={14}/></IconBtn>
                <button onClick={handlePlayPause}
                  style={{width:34,height:34,borderRadius:'50%',flexShrink:0,background:isPlaying?T.amber:T.accent,border:'none',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',color:isPlaying?T.bg:'#fff',transition:'background .15s'}}
                  title="Play/Pause (Space)" aria-label={isPlaying?'Pause':'Play'}>
                  {isPlaying?<Pause size={15}/>:<Play size={15} fill="currentColor"/>}
                </button>
                <IconBtn onClick={()=>seek(Math.min(duration,currentTime+5))} title="Forward 5s (→)"><SkipForward size={14}/></IconBtn>

                <div style={{width:1,height:22,background:T.border,margin:'0 6px',flexShrink:0}}/>
                <span style={{fontSize:12,fontFamily:'"SF Mono","Fira Code",monospace',color:T.amber,minWidth:100}} dir="ltr">{fmtMs(currentTime)} / {fmt(duration)}</span>
                <div style={{width:1,height:22,background:T.border,margin:'0 6px',flexShrink:0}}/>

                <IconBtn onClick={()=>setIsMuted(m=>!m)} title="Mute">
                  {isMuted||volume===0?<VolumeX size={14}/>:<Volume2 size={14}/>}
                </IconBtn>
                <input type="range" min="0" max="1" step="0.02" value={isMuted?0:volume}
                  onChange={e=>{setVolume(parseFloat(e.target.value));setIsMuted(false);}}
                  style={{width:64,accentColor:T.accent}} title="Volume" aria-label="Volume"/>
                <div style={{width:1,height:22,background:T.border,margin:'0 6px',flexShrink:0}}/>

                {[0.5,0.75,1,1.25,1.5,2].map(r=>(
                  <button key={r} type="button" onClick={()=>setPlaybackRate(r)} aria-pressed={playbackRate===r} aria-label={`Playback speed ${r}x`}
                    style={{padding:'3px 7px',background:playbackRate===r?T.accentDim:'none',border:`1px solid ${playbackRate===r?T.accent:'transparent'}`,borderRadius:5,color:playbackRate===r?T.accent:T.muted,cursor:'pointer',fontSize:11,fontFamily:'monospace',transition:'all .1s'}}>
                    {r}×
                  </button>
                ))}

                <div style={{flex:1}}/>

                {/* Delete selection — use smart handler */}
                {hasSelection&&(
                  <div style={{display:'flex',gap:4,animation:'wl-slideIn .15s ease'}}>
                    <button onClick={handleDeleteSelection}
                      style={{display:'flex',alignItems:'center',gap:6,padding:'5px 12px',background:T.error+'22',border:`1px solid ${T.error}66`,borderRadius:7,color:T.error,cursor:'pointer',fontSize:12,fontWeight:700,fontFamily:'inherit'}}>
                      <Scissors size={12}/> Cut {fmtDur(selSize)} (Del)
                    </button>
                    <IconBtn onClick={zoomToSelection} title="Zoom to selection"><ZoomIn size={13}/></IconBtn>
                  </div>
                )}

                {undoStack.length>0&&(
                  <IconBtn onClick={handleUndo} title={`Undo: ${undoStack[undoStack.length-1]?.label||'last cut'} (Ctrl+Z)`} style={{color:T.warn}}>
                    <RotateCcw size={14}/><span style={{fontSize:11,color:T.warn}}>Undo</span>
                  </IconBtn>
                )}

                <div style={{width:1,height:22,background:T.border,margin:'0 6px',flexShrink:0}}/>
                <IconBtn onClick={()=>setZoom(z=>Math.max(.05,z/1.5))} title="Zoom out (-)"><ZoomOut size={14}/></IconBtn>
                <span style={{fontSize:11,color:T.muted,minWidth:36,textAlign:'center',fontFamily:'monospace'}}>{zoom<1?`${Math.round(zoom*100)}%`:`${zoom.toFixed(1)}×`}</span>
                <IconBtn onClick={()=>setZoom(z=>Math.min(50,z*1.5))} title="Zoom in (+)"><ZoomIn size={14}/></IconBtn>
                <div style={{width:1,height:22,background:T.border,margin:'0 6px',flexShrink:0}}/>
                <IconBtn onClick={()=>fileInputRef.current?.click()} title="New file"><Upload size={14}/></IconBtn>
                <IconBtn danger onClick={()=>{ if(deletedRanges.length&&!window.confirm('Remove this file? Unsaved cuts will be lost.')) return; resetAll(); }} title="Remove file">
                  <Trash2 size={14}/>
                </IconBtn>
              </>
            )}
          </div>

          {/* TIMELINE */}
          <div ref={containerRef} style={{flex:1,display:'flex',flexDirection:'column',overflow:'hidden',background:T.bg}}
            onDragOver={e=>{e.preventDefault();setIsDragOver(true);}}
            onDragLeave={()=>setIsDragOver(false)}
            onDrop={onDropFile}>

            {!audioUrl?(
              <div style={{flex:1,display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',gap:16,margin:24,borderRadius:16,cursor:'pointer',border:`2px dashed ${isDragOver?T.accent:T.border}`,background:isDragOver?T.accentDim+'30':'transparent',transition:'all .2s'}}
                role="button" tabIndex={0} aria-label="Choose an audio file or drop one here"
                onClick={()=>fileInputRef.current?.click()}
                onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();fileInputRef.current?.click();}}}>
                <div style={{width:72,height:72,borderRadius:'50%',background:T.surface,display:'flex',alignItems:'center',justifyContent:'center',border:`1px solid ${T.border}`}}>
                  <Upload size={30} style={{color:T.accent}}/>
                </div>
                <div style={{textAlign:'center'}}>
                  <p style={{fontWeight:600,marginBottom:6,fontSize:15}}>Drop audio file here</p>
                  <p style={{fontSize:12,color:T.muted}}>or click to browse  ·  MP3, WAV, M4A, FLAC</p>
                </div>
              </div>
            ):(
              <div style={{flex:1,display:'flex',flexDirection:'column',overflow:'hidden'}}>
                <div style={{flex:1,display:'flex',overflow:'hidden'}}>

                  {/* labels */}
                  <div style={{width:60,flexShrink:0,background:T.panel,borderRight:`1px solid ${T.border}`,display:'flex',flexDirection:'column'}}>
                    <div style={{height:28,borderBottom:`1px solid ${T.border}`,display:'flex',alignItems:'center',paddingLeft:8}}><span style={{fontSize:9,color:T.muted,textTransform:'uppercase',letterSpacing:1}}>Time</span></div>
                    <div style={{height:90,borderBottom:`1px solid ${T.border}`,display:'flex',alignItems:'center',justifyContent:'center'}}><span style={{fontSize:9,color:T.muted,writingMode:'vertical-rl'}}>WAVE</span></div>
                    <div style={{flex:1,display:'flex',alignItems:'center',justifyContent:'center'}}><span style={{fontSize:9,color:T.muted,writingMode:'vertical-rl'}}>SEGS</span></div>
                  </div>

                  {/* scrollable */}
                  <div ref={timelineWrapRef} onScroll={handleTimelineScroll} style={{flex:1,overflowX:'auto',overflowY:'hidden'}}>
                    <div style={{width:totalW,position:'relative'}}>

                      {/* RULER */}
                      <canvas ref={rulerRef} aria-hidden="true"
                        style={{width:Math.max(1,containerWidth-60),height:28,display:'block',cursor:'col-resize',position:'sticky',left:0,zIndex:3}}
                        onClick={e=>{if(!duration)return;const rect=e.currentTarget.getBoundingClientRect();seek((e.clientX-rect.left+scrollLeftRef.current)/pxPerSecRef.current);}}/>

                      {/* WAVEFORM */}
                      <canvas ref={waveRef} role="img" aria-label="Waveform. Drag to select a range, click to seek, right-click a segment for options."
                        style={{width:Math.max(1,containerWidth-60),height:90,display:'block',cursor:isDragging?'crosshair':'text',position:'sticky',left:0,zIndex:3,borderBottom:`1px solid ${T.border}`}}
                        onMouseDown={handleWaveMouseDown}
                        onMouseUp={handleWaveMouseUp}
                        onContextMenu={e=>{
                          e.preventDefault();
                          if(!duration) return;
                          const rect=e.currentTarget.getBoundingClientRect();
                          const t=(e.clientX-rect.left+scrollLeftRef.current)/pxPerSecRef.current;
                          const near=transcript.find(s=>t>=s.start-0.1&&t<=s.end+0.1);
                          if(near) setContextMenu({x:e.clientX,y:e.clientY,segment:near});
                        }}/>

                      {/* SEGMENT TRACK */}
                      <div style={{height:44,position:'relative',background:T.surface,borderBottom:`1px solid ${T.border}`}}>
                        {transcript.map((seg,i)=>{
                          const left=seg.start*pxPerSec, width=Math.max(2,(seg.end-seg.start)*pxPerSec-2);
                          const isAct=i===activeSegIdx, isMis=seg.text.includes('غلط');
                          const color=T.trackColors[i%T.trackColors.length];
                          return (
                            <button key={seg.id} onClick={()=>seek(seg.start)} onContextMenu={e=>handleSegRightClick(e,seg)} title={seg.text}
                              style={{position:'absolute',left,top:6,height:32,width,background:isAct?color:color+'66',border:`1px solid ${isMis?T.error:color}`,borderRadius:4,cursor:'context-menu',overflow:'hidden',display:'flex',alignItems:'center',padding:'0 4px',gap:2,outline:isAct?`2px solid ${color}`:'none',outlineOffset:1}}>
                              {isMis&&<span style={{fontSize:9,flexShrink:0}}>⚠</span>}
                              {width>40&&<span style={{fontSize:9,color:'#fff',overflow:'hidden',whiteSpace:'nowrap',textOverflow:'ellipsis',direction:'rtl'}}>{seg.text}</span>}
                            </button>
                          );
                        })}
                        {/* Deleted overlays */}
                        {deletedRanges.map((r,i)=>(
                          <div key={i} style={{position:'absolute',left:r.start*pxPerSec,width:Math.max(2,(r.end-r.start)*pxPerSec),top:0,bottom:0,background:'rgba(239,68,68,.14)',borderLeft:'2px solid rgba(239,68,68,.7)',borderRight:'2px solid rgba(239,68,68,.7)',display:'flex',alignItems:'center',justifyContent:'center',pointerEvents:'none'}}>
                            <span style={{fontSize:8,color:T.error,fontWeight:700}}>✂</span>
                          </div>
                        ))}
                        {/* Playhead — absolute position in scrollable space */}
                        <div style={{position:'absolute',top:0,bottom:0,left:currentTime*pxPerSec,width:2,background:T.playhead,pointerEvents:'none',zIndex:4}}/>
                      </div>

                    </div>
                  </div>
                </div>

                {/* ACTION BAR */}
                <div style={{flexShrink:0,height:46,display:'flex',alignItems:'center',gap:8,padding:'0 14px',background:T.panel,borderTop:`1px solid ${T.border}`}}>
                  <button onClick={handleTranscribe} disabled={isTranscribing||transcript.length>0}
                    style={{display:'flex',alignItems:'center',gap:8,padding:'6px 18px',borderRadius:8,border:'none',fontFamily:'inherit',cursor:transcript.length>0?'default':'pointer',background:transcript.length>0?T.success+'22':isTranscribing?T.raised:`linear-gradient(135deg,${T.accent},${T.accentDim})`,color:transcript.length>0?T.success:T.text,fontWeight:600,fontSize:13}}>
                    {isTranscribing?<><span style={{width:13,height:13,border:'2px solid rgba(255,255,255,.2)',borderTopColor:T.text,borderRadius:'50%',animation:'wl-spin .8s linear infinite',display:'inline-block',flexShrink:0}}/> Transcribing...</>
                     :transcript.length>0?<><AlignLeft size={13}/> {transcript.length} segments</>
                     :<><Mic size={14}/> Transcribe with Groq</>}
                  </button>

                  {transcript.length>0&&<>
                    {mistakeCount>0&&(
                      <button onClick={()=>{const m=transcript.find(s=>s.text.includes('غلط'));if(m)seek(m.start);}}
                        style={{display:'flex',alignItems:'center',gap:6,padding:'6px 12px',background:T.error+'18',border:`1px solid ${T.error}44`,borderRadius:7,color:T.error,cursor:'pointer',fontSize:12,fontFamily:'inherit'}}>
                        <Search size={12}/> {mistakeCount} mistake{mistakeCount>1?'s':''}
                      </button>
                    )}
                    <button onClick={()=>{setTranscript([]);setDeletedRanges([]);setUndoStack([]);setSelection(null);}}
                      style={{display:'flex',alignItems:'center',gap:5,padding:'6px 12px',background:T.raised,border:`1px solid ${T.border}`,borderRadius:7,color:T.textSec,cursor:'pointer',fontSize:12,fontFamily:'inherit'}}>
                      <Trash2 size={12}/> Clear
                    </button>
                  </>}

                  <div style={{flex:1}}/>
                  <span style={{fontSize:10,color:T.muted}}>Drag waveform · Del/Backspace to cut · Snap to segments · Ctrl+Z undo · Ctrl+Scroll zoom</span>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* TRANSCRIPT PANEL */}
        {audioUrl&&(
          <div style={{width:320,flexShrink:0,display:'flex',flexDirection:'column',borderLeft:`1px solid ${T.border}`,background:T.panel}}>
            <div style={{height:46,flexShrink:0,display:'flex',alignItems:'center',justifyContent:'space-between',padding:'0 14px',borderBottom:`1px solid ${T.border}`}}>
              <span style={{fontSize:12,fontWeight:700}}>Transcript</span>
              <div style={{display:'flex',alignItems:'center',gap:8}}>
                {hasPending&&<span style={{fontSize:10,color:T.error,display:'flex',alignItems:'center',gap:3}}><Scissors size={9}/>{deletedRanges.length}</span>}
                {transcript.length>0&&<span style={{fontSize:11,color:T.muted,fontFamily:'monospace'}}>{transcript.length}</span>}
              </div>
            </div>

            {hasPending&&(
              <div style={{padding:'6px 12px',background:T.error+'10',borderBottom:`1px solid ${T.error}30`,display:'flex',alignItems:'center',gap:6,flexWrap:'wrap'}}>
                <Scissors size={11} style={{color:T.error,flexShrink:0}}/>
                <span style={{fontSize:11,color:T.error}}>{fmtDur(totalCutSec)} cut · {fmtDur(newDuration)} remaining</span>
              </div>
            )}

            <div ref={transcriptRef} dir="rtl" style={{flex:1,overflowY:'auto',padding:10,display:'flex',flexDirection:'column',gap:5}}>
              {transcript.length===0?(
                <div style={{flex:1,display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',gap:10,color:T.muted,padding:30,textAlign:'center'}}>
                  <Mic size={28} style={{opacity:.3}}/>
                  <p style={{fontSize:13}}>{isTranscribing?'Transcribing…':'Transcript will appear here'}</p>
                </div>
              ):transcript.map((seg,i)=>{
                const isAct=i===activeSegIdx, isMis=seg.text.includes('غلط');
                const color=T.trackColors[i%T.trackColors.length];
                return(
                  <div key={seg.id} className="wl-seg" onClick={()=>seek(seg.start)} onContextMenu={e=>handleSegRightClick(e,seg)}
                    role="button" tabIndex={0} aria-current={isAct?'true':undefined} aria-label={`${fmt(seg.start)}: ${seg.text}`}
                    onKeyDown={e=>{if(e.target!==e.currentTarget)return;if(e.key==='Enter'){e.preventDefault();seek(seg.start);}}}
                    style={{padding:'9px 11px',borderRadius:8,cursor:'pointer',background:isAct?T.raised:T.bg,border:`1px solid ${isAct?color:isMis?T.error+'55':T.border}`,transition:'border-color .15s,background .15s',userSelect:'text'}}>
                    <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:5}}>
                      <span style={{fontSize:10,fontFamily:'monospace',color,letterSpacing:'.3px'}} dir="ltr">{fmt(seg.start)} → {fmt(seg.end)}</span>
                      <div style={{display:'flex',gap:2}} onClick={e=>e.stopPropagation()}>
                        {editingId===seg.id?(
                          <>
                            <IconBtn onClick={()=>{setTranscript(t=>t.map(s=>s.id===seg.id?{...s,text:editingText}:s));setEditingId(null);}} title="Save"><Check size={11} style={{color:T.success}}/></IconBtn>
                            <IconBtn onClick={()=>setEditingId(null)} title="Cancel"><X size={11}/></IconBtn>
                          </>
                        ):(
                          <>
                            <IconBtn onClick={()=>{setEditingId(seg.id);setEditingText(seg.text);}} title="Edit"><Edit3 size={11}/></IconBtn>
                            <IconBtn danger onClick={()=>deleteSegment(seg)} title="Delete & cut audio"><Scissors size={11}/></IconBtn>
                          </>
                        )}
                      </div>
                    </div>
                    {editingId===seg.id?(
                      <textarea autoFocus value={editingText} onChange={e=>setEditingText(e.target.value)}
                        onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();setTranscript(t=>t.map(s=>s.id===seg.id?{...s,text:editingText}:s));setEditingId(null);}if(e.key==='Escape')setEditingId(null);}}
                        rows={3} style={{width:'100%',padding:'6px 8px',background:T.surface,border:`1px solid ${T.accent}66`,borderRadius:6,color:T.text,fontSize:13,resize:'vertical',outline:'none',fontFamily:'inherit',lineHeight:1.6,direction:'rtl'}}/>
                    ):(
                      <p style={{fontSize:13,lineHeight:1.65,color:isMis?T.error:T.text,wordBreak:'break-word'}}>{seg.text}</p>
                    )}
                    {isAct&&<div style={{marginTop:6,height:2,borderRadius:1,background:`linear-gradient(90deg,${color},transparent)`}}/>}
                  </div>
                );
              })}
            </div>

            {hasPending&&(
              <div style={{flexShrink:0,padding:10,borderTop:`1px solid ${T.border}`,background:T.surface}}>
                <button onClick={saveEditedAudio} disabled={isSaving}
                  style={{width:'100%',display:'flex',alignItems:'center',justifyContent:'center',gap:8,padding:'9px 0',background:T.error,border:'none',borderRadius:8,color:'#fff',cursor:'pointer',fontWeight:700,fontSize:14,fontFamily:'inherit'}}>
                  {isSaving?<><span style={{width:14,height:14,border:'2px solid rgba(255,255,255,.3)',borderTopColor:'#fff',borderRadius:'50%',animation:'wl-spin .8s linear infinite',display:'inline-block'}}/> Saving...</>:<><Save size={15}/> Save Edited Audio (.wav)</>}
                </button>
                <p style={{fontSize:10,color:T.muted,textAlign:'center',marginTop:5}}>
                  {deletedRanges.length} cut{deletedRanges.length>1?'s':''} · {undoStack.length>0?'Ctrl+Z to undo last':''} · {CROSSFADE_MS}ms crossfade applied
                </p>
              </div>
            )}
          </div>
        )}
      </div>

      {contextMenu&&(
        <ContextMenu menu={contextMenu} onClose={()=>setContextMenu(null)}
          onJump={()=>seek(contextMenu.segment.start)}
          onEdit={()=>{setEditingId(contextMenu.segment.id);setEditingText(contextMenu.segment.text);}}
          onDelete={()=>deleteSegment(contextMenu.segment)}/>
      )}

      <input ref={fileInputRef} type="file" accept="audio/*,.m4a,.mp3,.wav,.flac,.ogg,.opus,.webm" onChange={onFileChosen} style={{display:'none'}} aria-hidden="true" tabIndex={-1}/>
      <Toast toasts={toasts} onDismiss={dismissToast}/>
      <audio ref={audioRef} src={audioUrl||undefined} crossOrigin="anonymous" preload="metadata"/>
    </div>
  );
}

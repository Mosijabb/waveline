import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  Play, Pause, Square, SkipBack, SkipForward,
  Upload, Trash2, Settings, Download, Search,
  ZoomIn, ZoomOut, Volume2, VolumeX,
  Edit3, Check, X, Mic, Scissors, RotateCcw, Save,
  AlignLeft
} from 'lucide-react';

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
const CROSSFADE_MS  = 8;     // ms of linear fade at each splice point

// ═══════════════════════════════════════════
// UTILS
// ═══════════════════════════════════════════
const fmt = s => {
  if (!Number.isFinite(s)||s<0) return '0:00';
  return `${Math.floor(s/60)}:${Math.floor(s%60).toString().padStart(2,'0')}`;
};
const fmtMs = s => {
  if (!Number.isFinite(s)||s<0) return '0:00.0';
  return `${Math.floor(s/60)}:${(s%60).toFixed(1).padStart(4,'0')}`;
};
const fmtDur = s => {
  if (!Number.isFinite(s)||s<0) return '0s';
  if (s<60) return `${s.toFixed(1)}s`;
  return `${Math.floor(s/60)}m ${(s%60).toFixed(0)}s`;
};
const fmtSRT = s => {
  const h=Math.floor(s/3600),m=Math.floor((s%3600)/60),sc=Math.floor(s%60),ms=Math.round((s%1)*1000);
  return [h,m,sc].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms).padStart(3,'0');
};

// ═══════════════════════════════════════════
// AUDIO: decode + peaks
// ═══════════════════════════════════════════
const decodeFile = async (file, numPts=4000) => {
  const ab=await file.arrayBuffer();
  const actx=new (window.AudioContext||window.webkitAudioContext)();
  const buf=await actx.decodeAudioData(ab);
  await actx.close();
  const ch=buf.getChannelData(0), block=Math.floor(ch.length/numPts);
  const peaks=new Float32Array(numPts);
  for (let i=0;i<numPts;i++) {
    let max=0, base=i*block;
    for (let j=0;j<block;j++) { const v=Math.abs(ch[base+j]); if(v>max) max=v; }
    peaks[i]=max;
  }
  return { peaks, audioBuffer: buf };
};

// ═══════════════════════════════════════════
// AUDIO: splice with cross-fade at cut points
// This fixes the "click" at every edit boundary
// ═══════════════════════════════════════════
const spliceBuffer = (orig, keepRanges) => {
  const sr=orig.sampleRate, nCh=orig.numberOfChannels;
  const dur=orig.length/sr;
  // Conservative rounding:
  //   start = Math.ceil  → never start keeping BEFORE the cut truly ends
  //   end   = Math.floor → never keep PAST where the next cut begins
  // Both lose at most 1 sample (0.023 ms at 44.1 kHz) — completely inaudible.
  const ranges = keepRanges
    .map(r => ({
      start: r.start <= 0.0001     ? 0           : Math.ceil(r.start * sr),
      end:   r.end   >= dur-0.0001 ? orig.length : Math.floor(r.end * sr),
    }))
    .filter(r => r.end > r.start);
  if (!ranges.length) return null;

  const total = ranges.reduce((a,r)=>a+(r.end-r.start),0);
  const fadeSamples = Math.max(1, Math.round(CROSSFADE_MS * sr / 1000)); // e.g. 8ms → 353 samples

  const channels = [];
  for (let ch=0; ch<nCh; ch++) {
    const src=orig.getChannelData(ch), dst=new Float32Array(total);
    let off=0;
    for (let ri=0; ri<ranges.length; ri++) {
      const r=ranges[ri], len=r.end-r.start;
      dst.set(src.subarray(r.start,r.end), off);
      const fade=Math.min(fadeSamples, Math.floor(len/4));
      // Fade-in at start of segment (except the very first one)
      if (ri>0 && fade>0)
        for (let i=0;i<fade;i++) dst[off+i] *= i/fade;
      // Fade-out at end of segment (except the very last one)
      if (ri<ranges.length-1 && fade>0)
        for (let i=0;i<fade;i++) dst[off+len-1-i] *= i/fade;
      off+=len;
    }
    channels.push(dst);
  }
  return { channels, sampleRate: sr, length: total, numberOfChannels: nCh };
};

// ═══════════════════════════════════════════
// AUDIO: encode WAV
// ═══════════════════════════════════════════
const encodeWAV = ({ channels, sampleRate, length, numberOfChannels: nCh }) => {
  const data=length*nCh*2, ab=new ArrayBuffer(44+data), v=new DataView(ab);
  const s=(o,t)=>t.split('').forEach((c,i)=>v.setUint8(o+i,c.charCodeAt(0)));
  s(0,'RIFF'); v.setUint32(4,36+data,true); s(8,'WAVE'); s(12,'fmt ');
  v.setUint32(16,16,true); v.setUint16(20,1,true); v.setUint16(22,nCh,true);
  v.setUint32(24,sampleRate,true); v.setUint32(28,sampleRate*nCh*2,true);
  v.setUint16(32,nCh*2,true); v.setUint16(34,16,true);
  s(36,'data'); v.setUint32(40,data,true);
  let off=44;
  for (let i=0;i<length;i++)
    for (let ch=0;ch<nCh;ch++) {
      v.setInt16(off, Math.round(Math.max(-1,Math.min(1,channels[ch][i]))*0x7FFF), true);
      off+=2;
    }
  return new Blob([ab],{type:'audio/wav'});
};

// ═══════════════════════════════════════════
// SNAP SEGMENT BOUNDARIES TO SILENCE
//
// Whisper timestamps land mid-audio. This function moves every boundary
// to the lowest-amplitude (quietest) point within the gap between two
// adjacent segments, so segment edges visually fall at natural silences.
//
// It also scans inward from each segment's own start/end to trim any
// leading/trailing silence that Whisper included inside the segment.
// ═══════════════════════════════════════════
const snapToSilence = (segs, peaks, dur) => {
  if (!segs.length || !peaks || !dur) return segs;
  const n   = peaks.length;
  const toI = t => Math.min(n-1, Math.max(0, Math.round(t/dur*n)));
  const toT = i => (i/n)*dur;

  // Find the index of minimum amplitude between two peak indices
  const minInRange = (a, b) => {
    if (b <= a) return a;
    let minV = Infinity, minI = a;
    for (let i = a; i <= b && i < n; i++) {
      if (peaks[i] < minV) { minV = peaks[i]; minI = i; }
    }
    return minI;
  };

  // Trim leading silence: scan forward from idx until amplitude >= threshold
  const firstAbove = (fromI, toI_, thr) => {
    for (let i = fromI; i <= toI_; i++) if (peaks[i] >= thr) return Math.max(fromI, i-1);
    return toI_;
  };

  // Trim trailing silence: scan backward from idx until amplitude >= threshold
  const lastAbove = (fromI, toI_, thr) => {
    for (let i = toI_; i >= fromI; i--) if (peaks[i] >= thr) return Math.min(toI_, i+1);
    return fromI;
  };

  const SPEECH_THR = 0.03; // amplitude below this = silence
  const result = segs.map(s => ({...s}));

  for (let i = 0; i < result.length; i++) {
    const seg = result[i];
    const next = result[i+1];

    // 1. Tighten this segment's own start: skip any leading silence Whisper included
    const maxTrimStart = toI(Math.min(seg.end - 0.05, seg.start + 0.4)); // look up to 400ms in
    const speechStart  = firstAbove(toI(seg.start), maxTrimStart, SPEECH_THR);
    result[i].start    = toT(speechStart);

    // 2. Tighten this segment's own end: skip trailing silence Whisper included
    const minTrimEnd = toI(Math.max(seg.start + 0.05, seg.end - 0.4)); // look up to 400ms back
    const speechEnd  = lastAbove(minTrimEnd, toI(seg.end), SPEECH_THR);
    result[i].end    = toT(speechEnd);

    // 3. Snap the boundary between this and next segment to the deepest silence in the gap
    if (next) {
      const gapA = toI(result[i].end);
      const gapB = toI(next.start);
      if (gapB > gapA) {
        const silI = minInRange(gapA, gapB);
        result[i].end   = toT(silI);
        result[i+1].start = toT(silI);
      }
    }
  }

  return result;
};

// ═══════════════════════════════════════════
// CANVAS: ruler
// ═══════════════════════════════════════════
const drawRuler = (canvas, duration, pxPerSec, scrollLeft) => {
  if (!canvas||!duration) return;
  const ctx=canvas.getContext('2d'), W=canvas.width, H=canvas.height;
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
  const ctx=canvas.getContext('2d'), W=canvas.width, H=canvas.height, midY=H/2;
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
  if(!toasts.length) return null;
  return (
    <div style={{position:'fixed',bottom:20,right:20,zIndex:9999,display:'flex',flexDirection:'column',gap:8,pointerEvents:'none'}}>
      {toasts.map(t=>(
        <div key={t.id} style={{pointerEvents:'all',display:'flex',alignItems:'center',gap:10,padding:'10px 14px',borderRadius:8,maxWidth:360,
          background:t.type==='error'?'#2A0E0E':t.type==='success'?'#0D2018':t.type==='warn'?'#1E1500':T.raised,
          border:`1px solid ${t.type==='error'?'#7A1A1A':t.type==='success'?'#1A5A30':t.type==='warn'?'#5A3800':T.border}`,
          color:T.text,fontSize:13,boxShadow:'0 4px 20px rgba(0,0,0,0.5)',animation:'wl-slideIn .2s ease'}}>
          <span style={{flex:1}}>{t.msg}</span>
          <button onClick={()=>onDismiss(t.id)} style={{background:'none',border:'none',color:T.muted,cursor:'pointer',fontSize:17,lineHeight:1}}>×</button>
        </div>
      ))}
    </div>
  );
}

function IconBtn({ onClick, title, children, active, danger, style: sx={}, disabled }) {
  const [hov,setHov]=useState(false);
  return (
    <button onClick={onClick} title={title} disabled={disabled}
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

  // keyboard
  useEffect(()=>{
    const h=e=>{
      const tag=document.activeElement?.tagName;
      if(tag==='INPUT'||tag==='TEXTAREA') return;
      if(e.code==='Space')      { e.preventDefault(); handlePlayPause(); }
      if(e.code==='ArrowLeft')  { e.preventDefault(); seek(Math.max(0,currentTime-(e.shiftKey?10:5))); }
      if(e.code==='ArrowRight') { e.preventDefault(); seek(Math.min(duration,currentTime+(e.shiftKey?10:5))); }
      if(e.code==='Home')       { e.preventDefault(); seek(0); }
      if(e.code==='End')        { e.preventDefault(); seek(duration); }
      if(e.code==='Escape')     { setSelection(null); setContextMenu(null); }
      if((e.ctrlKey||e.metaKey)&&e.code==='KeyZ') { e.preventDefault(); handleUndo(); }
      if(e.key==='+'||e.key==='=') { e.preventDefault(); setZoom(z=>Math.min(50,z*1.5)); }
      if(e.key==='-')           { e.preventDefault(); setZoom(z=>Math.max(.05,z/1.5)); }
      if(e.code==='Delete'&&selection&&selection.end-selection.start>0.05) { e.preventDefault(); deleteRange(selection); }
      // Nudge selection boundaries with Shift+arrow (10ms precision)
      if(selection&&e.shiftKey&&e.altKey) {
        const NUDGE=0.01;
        if(e.code==='ArrowRight') { e.preventDefault(); setSelection(s=>s?{...s,end:Math.min(duration,s.end+NUDGE)}:s); }
        if(e.code==='ArrowLeft')  { e.preventDefault(); setSelection(s=>s?{...s,end:Math.max(s.start+0.05,s.end-NUDGE)}:s); }
      }
    };
    window.addEventListener('keydown',h);
    return()=>window.removeEventListener('keydown',h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[currentTime,duration,isPlaying,undoStack,selection]);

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
    else{audioRef.current.play().then(()=>setIsPlaying(true)).catch(()=>{});}
  },[isPlaying,audioUrl]);

  const handleStop=()=>{ audioRef.current?.pause(); seek(0); setIsPlaying(false); };

  // ═══════════════════════════════════════════
  // FILE
  // ═══════════════════════════════════════════
  const loadFile=async file=>{
    if(!file) return;
    if(audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioFile(file); setAudioUrl(URL.createObjectURL(file));
    setTranscript([]); setPeaks(null); setCurrentTime(0); setDuration(0);
    setIsPlaying(false); setZoom(1); setScrollLeft(0); scrollLeftRef.current=0;
    setDeletedRanges([]); setUndoStack([]); setSelection(null); setSnapIndicator(null);
    audioBufferRef.current=null;
    if(timelineWrapRef.current) timelineWrapRef.current.scrollLeft=0;
    try {
      const {peaks:p,audioBuffer}=await decodeFile(file);
      setPeaks(p); peaksRef.current=p; audioBufferRef.current=audioBuffer;
    } catch(err) { toast('Decode error: '+err.message,'error'); }
  };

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
  const handleWheel=useCallback(e=>{ if(!e.ctrlKey&&!e.metaKey) return; e.preventDefault(); setZoom(z=>Math.max(.05,Math.min(50,z*(e.deltaY<0?1.15:.87)))); },[]);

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
    if(!groqKey){toast('Groq API key missing','error');setShowSettings(true);return;}
    setIsTranscribing(true);
    try{
      const fd=new FormData();
      fd.append('file',audioFile); fd.append('model','whisper-large-v3');
      fd.append('response_format','verbose_json'); fd.append('language','fa');
      fd.append('timestamp_granularities[]','segment');
      const res=await fetch('https://api.groq.com/openai/v1/audio/transcriptions',{method:'POST',headers:{Authorization:`Bearer ${groqKey}`},body:fd});
      if(!res.ok){const e=await res.json().catch(()=>({}));throw new Error(e.error?.message||`HTTP ${res.status}`);}
      const data=await res.json();
      let segs=[];
      if(Array.isArray(data.segments)&&data.segments.length)
        segs=data.segments.filter(s=>s.text?.trim()).map((s,i)=>({id:i,text:s.text.trim(),start:s.start,end:s.end}));
      else {
        const parts=data.text.split(/([؟!.]+)/g),sents=[];
        for(let i=0;i<parts.length;i+=2){const t=(parts[i]||'').trim();if(t.length>3)sents.push(t+(parts[i+1]||''));}
        const step=(duration||60)/Math.max(sents.length,1);
        segs=sents.map((t,i)=>({id:i,text:t.trim(),start:i*step,end:(i+1)*step}));
      }
      // Snap all segment boundaries to actual silence in the waveform.
      // This corrects Whisper's imprecise timestamps so segment edges
      // visually align with natural pauses — and makes all cuts sample-clean.
      const snapped = snapToSilence(segs, peaksRef.current, durationRef.current);
      setTranscript(segs); setDeletedRanges([]); setUndoStack([]);
      toast(`Done — ${snapped.length} segments`,'success');
    }catch(err){toast('Transcription error: '+err.message,'error');}
    finally{setIsTranscribing(false);}
  };

  // ═══════════════════════════════════════════
  // DELETION LOGIC
  // ═══════════════════════════════════════════
  const mergeRanges=ranges=>{
    const sorted=[...ranges].sort((a,b)=>a.start-b.start), out=[];
    for(const r of sorted)
      if(out.length&&r.start<=out[out.length-1].end+0.001) out[out.length-1].end=Math.max(out[out.length-1].end,r.end);
      else out.push({...r});
    return out;
  };

  const deleteRange=useCallback((range,label='range')=>{
    if(!range||range.end-range.start<0.001) return;
    const affected=transcriptSnap.current.filter(s=>s.start>=range.start-0.001&&s.end<=range.end+0.001);
    setUndoStack(u=>[...u,{segs:affected,range,label}]);
    setTranscript(t=>t.filter(s=>!(s.start>=range.start-0.001&&s.end<=range.end+0.001)));
    setDeletedRanges(d=>mergeRanges([...d,range]));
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

    if (!next || !audioBufferRef.current) {
      const end = next ? next.start : Math.min(durationRef.current, seg.end+1.0);
      deleteRange({start:seg.start, end},`"${seg.text.slice(0,20)}…"`);
      return;
    }

    const buf = audioBufferRef.current;
    const sr = buf.sampleRate;
    const ch = buf.getChannelData(0);

    // Compute RMS energy in 10ms windows
    const windowSize = Math.floor(sr * 0.01); // 10ms
    const searchStart = Math.floor(next.start * sr);
    const searchEnd = Math.ceil(Math.min(next.start + 2.0, durationRef.current) * sr);

    let maxRMS = 0;
    let maxRMSIdx = searchStart;

    for (let i = searchStart; i < searchEnd - windowSize; i += windowSize) {
      let sum = 0;
      for (let j = 0; j < windowSize; j++) {
        sum += ch[i+j] * ch[i+j];
      }
      const rms = Math.sqrt(sum / windowSize);
      if (rms > maxRMS) {
        maxRMS = rms;
        maxRMSIdx = i;
      }
    }

    // Cut **before** the loudest point in next segment
    // This ensures we remove all of deleted segment + keep all of next segment
    const cutEnd = Math.max(seg.end + 0.01, (maxRMSIdx - windowSize) / sr);

    deleteRange({start:seg.start, end:cutEnd},`"${seg.text.slice(0,20)}…"`);
  },[deleteRange]);

  const handleUndo=useCallback(()=>{
    if(!undoStack.length){toast('Nothing to undo','info');return;}
    const last=undoStack[undoStack.length-1];
    setUndoStack(u=>u.slice(0,-1));
    if(last.segs.length) setTranscript(t=>[...t,...last.segs].sort((a,b)=>a.start-b.start));
    setDeletedRanges(d=>mergeRanges(d.filter(r=>!(Math.abs(r.start-last.range.start)<0.001&&Math.abs(r.end-last.range.end)<0.001))));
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
      const buf=audioBufferRef.current, dur=buf.duration;
      const sorted=[...deletedRanges].sort((a,b)=>a.start-b.start);
      const keep=[]; let cur=0;
      for(const d of sorted){if(d.start>cur+0.001)keep.push({start:cur,end:d.start});cur=Math.max(cur,d.end);}
      if(cur<dur-0.001)keep.push({start:cur,end:dur});
      if(!keep.length){toast('All audio deleted','warn');return;}
      const spliced=spliceBuffer(buf,keep);
      if(!spliced){toast('Splice failed','error');return;}
      const blob=encodeWAV(spliced);
      const base=(audioFile?.name||'audio').replace(/\.[^.]+$/,'');
      const a=document.createElement('a');
      a.href=URL.createObjectURL(blob); a.download=`${base}_edited.wav`; a.click();
      toast(`Saved: ${base}_edited.wav  (${(blob.size/1e6).toFixed(1)} MB)`,'success');
    }catch(err){toast('Save error: '+err.message,'error');}
    finally{setIsSaving(false);}
  };

  // export transcript
  const dl=(c,n)=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([c],{type:'text/plain'}));a.download=n;a.click();};
  const exportSRT=()=>dl(transcript.map((s,i)=>`${i+1}\n${fmtSRT(s.start)} --> ${fmtSRT(s.end)}\n${s.text}\n`).join('\n'),'transcript.srt');
  const exportTXT=()=>dl(transcript.map(s=>`${fmt(s.start)}: ${s.text}`).join('\n'),'transcript.txt');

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
        @import url('https://fonts.googleapis.com/css2?family=Vazirmatn:wght@300;400;500;700&display=swap');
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
        <div style={{flexShrink:0,background:T.surface,borderBottom:`1px solid ${T.border}`,padding:'8px 14px',display:'flex',alignItems:'center',gap:10}}>
          <span style={{fontSize:12,color:T.textSec,whiteSpace:'nowrap'}}>Groq API Key</span>
          <input type="password" value={groqKey} onChange={e=>setGroqKey(e.target.value)} placeholder="gsk_..." dir="ltr"
            style={{flex:1,maxWidth:440,padding:'5px 10px',background:T.raised,border:`1px solid ${T.border}`,borderRadius:6,color:T.text,fontSize:13,outline:'none',fontFamily:'monospace'}}/>
          <button onClick={()=>{localStorage.setItem('groq_key',groqKey);toast('Saved','success');setShowSettings(false);}}
            style={{padding:'5px 14px',background:T.accent,border:'none',borderRadius:6,color:'#fff',cursor:'pointer',fontWeight:600,fontSize:13,fontFamily:'inherit'}}>Save</button>
          <a href="https://console.groq.com/keys" target="_blank" rel="noreferrer" style={{fontSize:11,color:T.accent,textDecoration:'none'}}>Get key ↗</a>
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
                <input ref={fileInputRef} type="file" accept="audio/*" onChange={e=>loadFile(e.target.files?.[0])} style={{display:'none'}}/>
              </div>
            ):(
              <>
                <IconBtn onClick={handleStop} title="Stop (Home)"><Square size={14}/></IconBtn>
                <IconBtn onClick={()=>seek(Math.max(0,currentTime-5))} title="Back 5s (←)"><SkipBack size={14}/></IconBtn>
                <button onClick={handlePlayPause}
                  style={{width:34,height:34,borderRadius:'50%',flexShrink:0,background:isPlaying?T.amber:T.accent,border:'none',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',color:isPlaying?T.bg:'#fff',transition:'background .15s'}}
                  title="Play/Pause (Space)">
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
                  style={{width:64,accentColor:T.accent}} title="Volume"/>
                <div style={{width:1,height:22,background:T.border,margin:'0 6px',flexShrink:0}}/>

                {[0.5,0.75,1,1.25,1.5,2].map(r=>(
                  <button key={r} onClick={()=>setPlaybackRate(r)}
                    style={{padding:'3px 7px',background:playbackRate===r?T.accentDim:'none',border:`1px solid ${playbackRate===r?T.accent:'transparent'}`,borderRadius:5,color:playbackRate===r?T.accent:T.muted,cursor:'pointer',fontSize:11,fontFamily:'monospace',transition:'all .1s'}}>
                    {r}×
                  </button>
                ))}

                <div style={{flex:1}}/>

                {/* Delete selection */}
                {hasSelection&&(
                  <div style={{display:'flex',gap:4,animation:'wl-slideIn .15s ease'}}>
                    <button onClick={()=>deleteRange(selection)}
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
                <IconBtn danger onClick={()=>{URL.revokeObjectURL(audioUrl);setAudioUrl('');setAudioFile(null);setTranscript([]);setPeaks(null);setCurrentTime(0);setDuration(0);setDeletedRanges([]);setUndoStack([]);setSelection(null);audioBufferRef.current=null;}} title="Remove">
                  <Trash2 size={14}/>
                </IconBtn>
                <input ref={fileInputRef} type="file" accept="audio/*" onChange={e=>loadFile(e.target.files?.[0])} style={{display:'none'}}/>
              </>
            )}
          </div>

          {/* TIMELINE */}
          <div ref={containerRef} style={{flex:1,display:'flex',flexDirection:'column',overflow:'hidden',background:T.bg}}
            onWheel={handleWheel}
            onDragOver={e=>{e.preventDefault();setIsDragOver(true);}}
            onDragLeave={()=>setIsDragOver(false)}
            onDrop={e=>{e.preventDefault();setIsDragOver(false);const f=e.dataTransfer.files?.[0];if(f&&f.type.startsWith('audio/'))loadFile(f);}}>

            {!audioUrl?(
              <div style={{flex:1,display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',gap:16,margin:24,borderRadius:16,cursor:'pointer',border:`2px dashed ${isDragOver?T.accent:T.border}`,background:isDragOver?T.accentDim+'30':'transparent',transition:'all .2s'}}
                onClick={()=>fileInputRef.current?.click()}
                onDragOver={e=>{e.preventDefault();setIsDragOver(true);}}
                onDragLeave={()=>setIsDragOver(false)}
                onDrop={e=>{e.preventDefault();setIsDragOver(false);const f=e.dataTransfer.files?.[0];if(f)loadFile(f);}}>
                <div style={{width:72,height:72,borderRadius:'50%',background:T.surface,display:'flex',alignItems:'center',justifyContent:'center',border:`1px solid ${T.border}`}}>
                  <Upload size={30} style={{color:T.accent}}/>
                </div>
                <div style={{textAlign:'center'}}>
                  <p style={{fontWeight:600,marginBottom:6,fontSize:15}}>Drop audio file here</p>
                  <p style={{fontSize:12,color:T.muted}}>or click to browse  ·  MP3, WAV, M4A, FLAC</p>
                </div>
                <input ref={fileInputRef} type="file" accept="audio/*" onChange={e=>loadFile(e.target.files?.[0])} style={{display:'none'}}/>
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
                      <canvas ref={rulerRef} height={28} width={Math.max(1,containerWidth-60)}
                        style={{display:'block',cursor:'col-resize',position:'sticky',left:0,zIndex:3}}
                        onClick={e=>{if(!duration)return;const rect=e.currentTarget.getBoundingClientRect();seek((e.clientX-rect.left+scrollLeftRef.current)/pxPerSecRef.current);}}/>

                      {/* WAVEFORM */}
                      <canvas ref={waveRef} height={90} width={Math.max(1,containerWidth-60)}
                        style={{display:'block',cursor:isDragging?'crosshair':'text',position:'sticky',left:0,zIndex:3,borderBottom:`1px solid ${T.border}`}}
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
                  <span style={{fontSize:10,color:T.muted}}>Drag waveform · Del to cut · Snap to segments · Ctrl+Z undo · Ctrl+Scroll zoom</span>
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

      <Toast toasts={toasts} onDismiss={dismissToast}/>
      <audio ref={audioRef} src={audioUrl} crossOrigin="anonymous" preload="metadata"/>
    </div>
  );
}

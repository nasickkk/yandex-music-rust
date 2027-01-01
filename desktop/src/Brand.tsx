import {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {brandClick,initialClicks} from './brand-trigger';

function playBlast(ctx:AudioContext,volume:number){
  const rate=ctx.sampleRate;
  const buffer=ctx.createBuffer(1,Math.ceil(rate*1.65),rate);
  const data=buffer.getChannelData(0);
  // Original synthetic effect: rising granular hiss, then falling broadband
  // noise and a low-frequency impact. No game asset is copied.
  let seed=123456789,low=0,previous=0;
  for(let i=0;i<data.length;i++){
    const t=i/rate;
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const noise=seed/2147483648-1;
    low+=0.08*(noise-low);
    const high=noise-previous;previous=noise;
    if(t<0.7){
      const rise=Math.pow(t/0.7,1.3);
      data[i]=0.16*high*rise*(0.8+0.2*Math.sin(t*90));
    }else{
      const d=t-0.7;
      const attack=Math.min(1,d/0.009);
      const envelope=attack*Math.exp(-d*6.8);
      const impact=Math.sin(2*Math.PI*(85*d-22*d*d))*Math.exp(-d*9);
      data[i]=Math.max(-1,Math.min(1,envelope*(0.68*low+0.18*noise+0.32*impact)));
    }
  }
  const source=ctx.createBufferSource(),gain=ctx.createGain();
  source.buffer=buffer;gain.gain.value=0.55*Math.max(0,Math.min(1,volume));
  source.connect(gain);gain.connect(ctx.destination);
  source.onended=()=>{source.disconnect();gain.disconnect();};
  source.start();
}

// Hand-drawn vector letterforms, independent of installed fonts.
export function NocturnWordmark(){
  return <svg viewBox="0 0 304 78" role="img" aria-label="NOCTURN" xmlns="http://www.w3.org/2000/svg">
    <g fill="currentColor">
      <path d="M4 13H14L35 48V13H44V65H34L13 30V65H4Z M46 9L34 16L45 13Z"/>
      <path fillRule="evenodd" d="M55 13H83L92 22V56L83 65H55L47 56V22ZM61 22L57 26V52L61 56H77L82 51V27L77 22Z"/>
      <path d="M105 13H134L142 21V30H132V25L128 22H111L107 27V51L111 56H128L132 51V47H142V56L133 65H105L97 56V22Z"/>
      <path d="M146 13H185L179 22H170V65H160V22H146Z"/>
      <path d="M188 13H198V51L203 56H214L219 51V13H229V56L220 65H197L188 56Z"/>
      <path fillRule="evenodd" d="M234 13H260L269 22V36L260 44L273 65H261L248 45H244V65H234ZM244 22V36H255L259 32V26L255 22Z"/>
      <path d="M275 13H284L299 43V13H308V65H299L284 36V65H275Z" transform="translate(-5 0) scale(.99 1)"/>
    </g>
    <path d="M4 72H203L219 69H294" fill="none" stroke="var(--accent,#f4cb55)" strokeWidth="2"/>
    <path d="M4 6H68M236 6H299" fill="none" stroke="currentColor" opacity=".45"/>
  </svg>;
}
export function Brand({volume,external}:{volume:number;external:boolean}){
  const clicks=useRef(initialClicks);
  const audio=useRef<AudioContext|null>(null);
  const timers=useRef<number[]>([]);
  const [phase,setPhase]=useState<'idle'|'hiss'|'blast'>('idle');
  useEffect(()=>()=>{timers.current.forEach(clearTimeout);void audio.current?.close().catch(()=>{});},[]);
  function click(){
    if(external)return;
    const result=brandClick(clicks.current,performance.now());clicks.current=result.state;
    if(!result.trigger)return;
    timers.current.forEach(clearTimeout);timers.current=[];
    setPhase('hiss');
    try{
      if(volume>0){
        const ctx=audio.current??new AudioContext();audio.current=ctx;
        void ctx.resume().then(()=>{if(ctx.state==='running')playBlast(ctx,volume);}).catch(()=>{});
      }
    }catch{/* Visual effect remains available when Web Audio is unavailable. */}
    timers.current.push(window.setTimeout(()=>setPhase('blast'),700));
    timers.current.push(window.setTimeout(()=>setPhase('idle'),3100));
  }
  return <><button type="button" className="brand nocturn-brand" aria-label="NOCTURN" onClick={click}><NocturnWordmark/></button>
    {phase!=='idle'&&createPortal(<div className={'nocturn-egg '+phase} aria-hidden="true">
      <div className="egg-shockwave"/><div className="egg-text">ПОШЁЛ<br/>НАХУЙ</div>
    </div>,document.body)}</>;
}

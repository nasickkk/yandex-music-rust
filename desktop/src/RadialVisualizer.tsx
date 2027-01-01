import {useEffect,useRef} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {TrackCover} from './TrackCover';

type Props={attempt:number;playing:boolean;accent:string;cover?:string|null;title:string;artist:string;onToggle:()=>void;canToggle:boolean};
export function RadialVisualizer({attempt,playing,accent,cover,title,artist,onToggle,canToggle}:Props){
  const canvas=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    const el=canvas.current;if(!el)return;
    const context=el.getContext('2d');if(!context)return;
    const ctx:CanvasRenderingContext2D=context;
    let live=true,visible=true,pending=false,level=0,smooth=0,frame=0,last=0;
    const history=new Float32Array(72);
    let cursor=0,phase=0,width=0,height=0,ratio=1;
    const reduced=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const resize=new ResizeObserver(()=>{
      const rect=el.getBoundingClientRect();ratio=Math.min(window.devicePixelRatio||1,2);
      width=rect.width;height=rect.height;
      el.width=Math.max(1,Math.round(width*ratio));el.height=Math.max(1,Math.round(height*ratio));
      ctx.setTransform(ratio,0,0,ratio,0,0);
    });resize.observe(el);
    const intersection=new IntersectionObserver(entries=>{visible=!!entries[0]?.isIntersecting;});
    intersection.observe(el);
    const timer=window.setInterval(()=>{
      if(!playing||!visible||document.hidden){level=0;return;}
      if(pending)return;
      pending=true;
      void invoke<number>('bass_level',{attempt}).then(v=>{if(live)level=Number.isFinite(v)?Math.min(1,Math.max(0,v*3)):0;})
        .catch(()=>{if(live)level=0;}).finally(()=>{pending=false;});
    },50);
    function draw(now:number){
      if(!live)return;
      frame=requestAnimationFrame(draw);
      if(!visible||document.hidden||now-last<(reduced?100:33))return;
      const dt=last?Math.min((now-last)/1000,0.12):0.033;last=now;
      const target=playing?level:0;
      const speed=target>smooth?18:5;
      smooth+=(target-smooth)*(1-Math.exp(-dt*speed));
      if(!playing&&smooth<0.003)smooth=0;
      if(!reduced){cursor=(cursor+1)%history.length;history[cursor]=smooth;phase+=dt*(0.6+smooth*1.1);}
      ctx.clearRect(0,0,width,height);
      const cx=width/2,cy=height/2,outer=Math.min(width,height)*0.46;
      if(outer<12)return;
      const inner=outer*0.35;
      ctx.lineJoin='round';
      for(let ring=0;ring<12;ring++){
        const fraction=ring/11;
        const delayed=reduced?smooth:history[(cursor-ring*5+history.length)%history.length];
        const radius=inner+(outer-inner)*fraction;
        const strength=delayed*(outer*0.075)*(1-fraction*0.55);
        ctx.beginPath();
        for(let i=0;i<=120;i++){
          const a=i/120*Math.PI*2;
          const wobble=(Math.sin(a*5+phase*2-fraction*5)+0.5*Math.sin(a*9-phase-fraction*8)+0.25*Math.sin(a*13+phase*0.7))*strength;
          const r=radius+wobble;
          const x=cx+Math.cos(a)*r,y=cy+Math.sin(a)*r;
          if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);
        }
        ctx.closePath();ctx.strokeStyle=accent;ctx.globalAlpha=(0.10+delayed*0.58)*(1-fraction*0.55);
        ctx.lineWidth=0.8+delayed*1.7;ctx.stroke();
      }
      ctx.globalAlpha=1;
    }
    frame=requestAnimationFrame(draw);
    return()=>{live=false;cancelAnimationFrame(frame);clearInterval(timer);resize.disconnect();intersection.disconnect();};
  },[attempt,playing,accent]);
  return <section className="radial-visualizer" aria-label="Круговой визуализатор басов">
    <div className="radial-stage"><canvas ref={canvas} aria-hidden="true"/>
      <button className="radial-center" onClick={onToggle} disabled={!canToggle} aria-label={playing?'Пауза':'Воспроизвести'}>
        <TrackCover url={cover} className="cover radial-cover"/><span className="radial-play">{playing?'Ⅱ':'▶'}</span>
      </button>
    </div>
    <div className="radial-caption"><strong>{title||'Выберите композицию'}</strong><span className="muted">{artist||'Волны реагируют на басы нативного проигрывателя'}</span></div>
  </section>;
}

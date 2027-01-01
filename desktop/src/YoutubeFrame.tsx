import {useEffect,useRef,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';

export type ExternalView = {generation:number;attempt:number;videoId:string;url:string};
export type ExternalReply<T> = {effect:'none'|'manual'|'pause'|'close'|'advance'|'fallback';next:T|null};
const playerEvents = new Set(['Ready','Playing','Paused','AutoplayBlocked','Hidden','Ended','Error']);

export function YoutubeFrame<T>({view,onTerminal,onFailure}:{view:ExternalView;onTerminal:(reply:ExternalReply<T>,halt:boolean)=>void;onFailure:(message:string)=>void}) {
  const host=useRef<HTMLDivElement>(null);
  const callbacks=useRef({onTerminal,onFailure});
  callbacks.current={onTerminal,onFailure};
  const action=useRef<(event:string,halt?:boolean)=>void>(()=>{});
  const [status,setStatus]=useState('Подключение YouTube…');
  const [blocked,setBlocked]=useState(false);
  useEffect(()=>{
    const target=host.current;
    if(!target)return;
    const url=new URL(view.url);
    const origin=url.origin;
    const ticket={generation:view.generation,attempt:view.attempt};
    const frame=document.createElement('iframe');
    frame.title='YouTube — альтернативная версия';
    frame.setAttribute('sandbox','allow-scripts allow-same-origin allow-presentation');
    frame.allow="fullscreen; encrypted-media; picture-in-picture 'none'";
    frame.referrerPolicy='strict-origin-when-cross-origin';
    frame.src=url.href;
    frame.className='youtube-frame';
    let disposed=false,closing=false,started=false,ready=false,visible=false;
    let queue=Promise.resolve();
    const send=(type:string)=>frame.contentWindow?.postMessage({type,ticket},origin);
    const request=(event:string)=>invoke<ExternalReply<T>>('yandex_wave_external_event',{...ticket,event});
    const timer=window.setTimeout(()=>{if(!ready)enqueue('Error');},20000);
    const observer=new IntersectionObserver(entries=>{
      visible=(entries[0]?.intersectionRatio || 0)>0.5;
      if(!visible){send('pause');enqueue('Hidden');}
    },{threshold:[0,0.5,0.51,1]});
    function removeFrame(){
      observer.disconnect();
      window.clearTimeout(timer);
      window.removeEventListener('message',onMessage);
      document.removeEventListener('visibilitychange',onVisibility);
      frame.remove();
    }
    function enqueue(event:string,halt=false){
      if(disposed || closing)return;
      queue=queue.then(async()=>{
        if(disposed || closing)return;
        if(event==='Ready'){ready=true;window.clearTimeout(timer);setStatus('Нажмите Play в видеоплеере.');}
        if(event==='Playing')setStatus('YouTube · воспроизведение');
        if(event==='Paused')setStatus('YouTube · пауза');
        const result=await request(event);
        if(disposed)return;
        if(result.effect==='manual')setStatus('Автозапуск недоступен. Нажмите Play.');
        if(result.effect==='pause')send('pause');
        if(result.effect==='close'){
          closing=true;setBlocked(true);
          // No native source can start until this host removes the frame.
          removeFrame();
          const terminal=await request('Closed');
          if(!disposed)callbacks.current.onTerminal(terminal,halt);
        }
      }).catch(e=>{
        closing=true;setBlocked(true);removeFrame();
        if(!disposed){
          setStatus('Ошибка переключения. Перезапустите приложение, если источник заблокирован.');
          callbacks.current.onFailure(String(e));
        }
      });
    }
    function onMessage(e:MessageEvent){
      if(disposed || closing || e.origin!==origin || e.source!==frame.contentWindow)return;
      if(e.data?.type==='youtube-bridge-ready' && !started){
        started=true;
        frame.contentWindow?.postMessage({type:'start',ticket,videoId:view.videoId,eligible:true},origin);
        return;
      }
      if(e.data?.type!=='youtube-event' || e.data.ticket?.generation!==ticket.generation ||
          e.data.ticket?.attempt!==ticket.attempt || !playerEvents.has(e.data.event))return;
      // Child page cannot acknowledge its own destruction.
      enqueue(e.data.event);
      if(e.data.event==='Playing' && (!visible || document.visibilityState!=='visible')) {send('pause');enqueue('Hidden');}
    }
    function onVisibility(){if(document.visibilityState!=='visible'){send('pause');enqueue('Hidden');}}
    action.current=enqueue;
    window.addEventListener('message',onMessage);
    document.addEventListener('visibilitychange',onVisibility);
    target.appendChild(frame);
    observer.observe(frame);
    return ()=>{disposed=true;action.current=()=>{};removeFrame();};
  },[view.generation,view.attempt,view.videoId,view.url]);
  return <section className="youtube-panel">
    <h2>YouTube · альтернативная версия</h2>
    <div ref={host} className="youtube-host"/>
    <p className="muted" role="status">{status}</p>
    <div className="catalog-pages">
      <button disabled={blocked} onClick={()=>action.current('Skip')}>Следующий трек</button>
      <button disabled={blocked} onClick={()=>action.current('Error')}>Воспроизвести оригинал</button>
      <button disabled={blocked} onClick={()=>action.current('Skip',true)}>Остановить волну</button>
    </div>
  </section>;
}

import { allowedHostMessage, sameTicket, stateEvent, validStart } from './bridge.mjs';

// This page is NOT bundled into the privileged Tauri UI. Host deployment,
// real app identification and iframe isolation must be configured first.
const allowedParents = new Set(['http://tauri.localhost','https://tauri.localhost','http://127.0.0.1:1420']);
const parentOrigin = (()=>{try {return new URL(document.referrer).origin;} catch {return '';}})();
const status = document.getElementById('status');
const stage = document.getElementById('stage');
let ticket, player, visible = false, disposed = false, initialized = false, observer;
const send = (event) => {
  if(ticket && allowedParents.has(parentOrigin))
    window.parent.postMessage({type:'youtube-event',ticket,event},parentOrigin);
};
const isVisible = () => visible && document.visibilityState === 'visible'
  && stage.clientWidth >= 200 && stage.clientHeight >= 200;

function pauseIfHidden() {
  if (!isVisible() && player) {
    player.pauseVideo?.();
    send('Hidden');
  }
}
function dispose() {
  disposed = true;
  observer?.disconnect();
  try { player?.destroy(); } catch {}
  player = undefined;
  stage.replaceChildren();
  status.textContent = 'Плеер закрыт.';
  // This is diagnostic only; the trusted host must independently remove
  // the frame and acknowledge teardown before allowing another source.
  send('Destroyed');
}

function loadApi() {
  return new Promise((resolve,reject)=>{
    if (window.YT?.Player) { resolve(window.YT); return; }
    const script=document.createElement('script');
    script.src='https://www.youtube.com/iframe_api';
    const timer=setTimeout(()=>reject(new Error('timeout')),15000);
    window.onYouTubeIframeAPIReady=()=>{clearTimeout(timer);resolve(window.YT);};
    script.onerror=()=>{clearTimeout(timer);reject(new Error('api unavailable'));};
    document.head.appendChild(script);
  });
}

async function start(message) {
  if (initialized || disposed) return;
  initialized = true;
  ticket = message.ticket;
  status.textContent='Загрузка YouTube…';
  observer = new IntersectionObserver(entries=>{
    visible=entries[0]?.intersectionRatio > 0.5;
    pauseIfHidden();
  },{threshold:[0,0.5,0.51,1]});
  observer.observe(stage);
  try {
    const YT=await loadApi();
    if(disposed)return;
    player=new YT.Player('player',{
      width:'100%',height:'100%',videoId:message.videoId,
      playerVars:{autoplay:0,controls:1,playsinline:1,origin:location.origin},
      events:{
        onReady:()=>{if(disposed)return;status.textContent='YouTube: нажмите Play в видеоплеере.';send('Ready');},
        onStateChange:e=>{
          if(disposed)return;
          if(e.data===1 && !isVisible()){e.target.pauseVideo();send('Hidden');return;}
          const event=stateEvent(e.data);if(event)send(event);
        },
        onAutoplayBlocked:()=>{status.textContent='Автозапуск заблокирован. Нажмите Play.';send('AutoplayBlocked');},
        onError:()=>{status.textContent='YouTube не разрешил воспроизведение.';send('Error');}
      }
    });
  } catch {
    if(!disposed){status.textContent='Не удалось загрузить YouTube.';send('Error');}
  }
}

if (window.parent === window || !allowedParents.has(parentOrigin)) {
  status.textContent = 'Не настроен доверенный хост. Воспроизведение отключено.';
} else {
  window.addEventListener('message',e=>{
    if(!allowedHostMessage(e,window.parent,parentOrigin))return;
    if(validStart(e.data))void start(e.data);
    else if(sameTicket(e.data?.ticket,ticket)) {
      if(e.data.type==='close')dispose();
      else if(e.data.type==='pause')player?.pauseVideo?.();
    }
  });
  document.addEventListener('visibilitychange',pauseIfHidden);
  window.addEventListener('pagehide',dispose,{once:true});
  window.parent.postMessage({type:'youtube-bridge-ready'},parentOrigin);
}

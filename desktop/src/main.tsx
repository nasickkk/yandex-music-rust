import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import './style.css';
import { YandexCatalog } from './YandexCatalog';
import { Library, type LibraryTrack } from './Library';
import { AudioSettings } from './AudioSettings';
import { Appearance, defaults, type AppearanceState } from './Appearance';
import { TrackCover, useCurrentCover } from './TrackCover';
import { RadialVisualizer } from './RadialVisualizer';
import { YoutubeFrame, type ExternalView, type ExternalReply } from './YoutubeFrame';

type RepeatMode='off'|'all'|'one';
type QueueState={tracks:LibraryTrack[];selectedId:number|null;repeatMode:RepeatMode};
type RemoteTrack = {id:string;title:string;artists:string;coverUrl?:string|null};
type WaveRun = {generation:number;attempt:number;source:'local'|'yandex'};
type WaveNext = {generation:number;batchId:string;track:RemoteTrack;source:'local'|'yandex'|'youtube';audio:AudioStatus;notice:string|null;external:ExternalView|null};
type Replacement = { originalTrackId: string; sourceKind: 'youtube' | 'local'; sourceId: string };
type AudioStatus = {attempt: number; phase: 'idle' | 'playing' | 'paused' | 'ended'; position: number; duration: number | null; volume: number};
type AudioAction = {type:'play';path:string} | {type:'pause'|'resume'|'stop'|'status'} | {type:'seek';seconds:number} | {type:'volume';value:number};
const clock = (seconds: number) => {const t = Math.max(0, Math.floor(seconds)); return Math.floor(t/60)+':'+String(t%60).padStart(2,'0');};
const name = (path: string) => path.split(/[/\\]/).pop() || path;
const message = (e: unknown) => e instanceof Error ? e.message : String(e);

function App() {
  const [page, setPage] = useState<'local' | 'versions' | 'yandex' | 'library' | 'queue' | 'settings' | 'appearance' | 'visualizer'>('local');
  const [files, setFiles] = useState<string[]>([]);
  const [libraryVersion,setLibraryVersion] = useState(0);
  const [queue,setQueue]=useState<QueueState>({tracks:[],selectedId:null,repeatMode:'off'});
  const [queueAttempt,setQueueAttempt]=useState<number>();
  const queueRevision=useRef(0);
  useEffect(()=>{let active=true;const before=queueRevision.current;invoke<QueueState>('queue_read').then(q=>{if(active&&before===queueRevision.current)setQueue(q);}).catch(e=>{if(active)setError(message(e));});return()=>{active=false;};},[libraryVersion]);
  function libraryChanged(){setLibraryVersion(v=>v+1);}
  useEffect(()=>{let active=true;invoke<LibraryTrack[]>('library_list',{playlist:null}).then(rows=>{if(active)setFiles(rows.filter(t=>t.sourceKind==='local').map(t=>t.sourceId));}).catch(e=>{if(active)setError(message(e));});return()=>{active=false;};},[libraryVersion]);
  const [current, setCurrent] = useState<string>();
  const [remote, setRemote] = useState<RemoteTrack>();
  const [appearance,setAppearance]=useState<AppearanceState>({style:defaults,background:null});
  const cover=useCurrentCover(remote,current);
  useEffect(()=>{let alive=true;invoke<AppearanceState>('appearance_read').then(v=>{if(alive)setAppearance(v);}).catch(e=>{if(alive)setError(message(e));});return()=>{alive=false;};},[]);
  const [waveRun, setWaveRun] = useState<WaveRun>();
  const [external, setExternal] = useState<ExternalView>();
  const [waveNotice, setWaveNotice] = useState('');
  const [catalogVisited, setCatalogVisited] = useState(false);
  const [entries, setEntries] = useState<Replacement[]>([]);
  const [track, setTrack] = useState('');
  const [kind, setKind] = useState<Replacement['sourceKind']>('youtube');
  const [source, setSource] = useState('');
  const [youtubeCheck, setYoutubeCheck] = useState<{id:string;eligible:boolean;reason:string}>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [audio, setAudio] = useState<AudioStatus>({attempt:0,phase:'idle',position:0,duration:null,volume:1});
  const [audioBusy, setAudioBusy] = useState(false);
  const [compact,setCompact]=useState(false);
  const [mediaError,setMediaError]=useState('');
  const mediaAction=useRef<(action:string)=>void>(()=>{});
  useEffect(()=>{let alive=true;let unlisten:(()=>void)|undefined;listen<string>('system-media-action',e=>{if(alive)mediaAction.current(e.payload);}).then(fn=>{if(alive)unlisten=fn;else fn();}).catch(e=>{if(alive)setMediaError(message(e));});return()=>{alive=false;unlisten?.();};},[]);
  useEffect(()=>{invoke<AudioStatus>('audio_command',{action:{type:'status'}}).then(s=>{if(!control.current && revision.current===0)setAudio(s);}).catch(e=>setError(message(e)));},[]);
  const control = useRef(false);
  const polling = useRef(false);
  const revision = useRef(0);
  const handledEnd = useRef(0);
  const feedbackObserved = useRef('');
  const feedbackPending = useRef(false);
  const [feedbackError,setFeedbackError] = useState('');

  async function audioAction(action: AudioAction) {
    if (control.current || external) return;
    control.current = true;
    revision.current++;
    setAudioBusy(true);
    setError('');
    try {
      const result = action.type==='volume' ? await invoke<AudioStatus>('sound_volume',{value:action.value}) : await invoke<AudioStatus>('audio_command', {action});
      setAudio(result);
      if (action.type === 'play') {setQueueAttempt(undefined);setCurrent(action.path);setRemote(undefined);setWaveRun(undefined);setWaveNotice('');}
      if (action.type === 'stop') {setQueueAttempt(undefined);setWaveRun(undefined);setWaveNotice('');}
      return result;
    } catch (e) { setError(message(e)); }
    finally { control.current = false; setAudioBusy(false); }
  }

  async function playRemote(track: RemoteTrack) {
    if (control.current || external) return;
    control.current = true;
    revision.current++;
    setAudioBusy(true);setError('');
    try {
      const result = await invoke<AudioStatus>('yandex_play_track',{trackId:track.id});
      setAudio(result);setQueueAttempt(undefined);setCurrent(undefined);setRemote(track);setWaveRun(undefined);setWaveNotice('');
    } catch (e) { setError(message(e)); }
    finally {control.current=false;setAudioBusy(false);}
  }

  function acceptWave(result:WaveNext) {
    setQueueAttempt(undefined);
    setAudio(result.audio);setCurrent(undefined);setRemote(result.track);
    if(result.external && compact){setCompact(false);void invoke('compact_window',{compact:false}).catch(e=>setError(message(e)));}
    setExternal(result.external || undefined);
    if(result.source==='youtube')setWaveRun(undefined);
    else setWaveRun({generation:result.generation,attempt:result.audio.attempt,source:result.source});
    setWaveNotice(result.notice || '');
    setFeedbackError('');
  }
  function externalTerminal(reply:ExternalReply<WaveNext>,halt:boolean) {
    const generation=external?.generation;
    setExternal(undefined);setWaveRun(undefined);
    if(reply.next)acceptWave(reply.next);
    else if(reply.effect==='advance' && !halt && generation!==undefined)void playWave(generation);
    else setWaveNotice('Волна остановлена.');
  }
  async function playWave(generation: number, expectedAttempt: number|null = null, skip = false) {
    if (control.current) return;
    control.current = true;
    revision.current++;
    setAudioBusy(true);setError('');setWaveNotice('');
    try {
      const result = await invoke<WaveNext>('yandex_wave_next',{generation,expectedAttempt,skip});
      acceptWave(result);
    } catch (e) {setError(message(e));setWaveRun(undefined);}
    finally {control.current=false;setAudioBusy(false);}
  }

  async function playQueue(track:LibraryTrack, list?:LibraryTrack[]) {
    if(control.current||external)return;
    control.current=true;revision.current++;queueRevision.current++;
    setAudioBusy(true);setError('');setQueueAttempt(undefined);
    try {
      if(list){
        const q=await invoke<QueueState>('queue_replace',{ids:list.map(t=>t.id),selected:track.id,repeat:queue.repeatMode});
        setQueue(q);
      } else {
        await invoke('queue_select',{id:track.id});setQueue(q=>({...q,selectedId:track.id}));
      }
      const result=track.sourceKind==='local'
        ?await invoke<AudioStatus>('audio_command',{action:{type:'play',path:track.sourceId}})
        :await invoke<AudioStatus>('yandex_play_track',{trackId:track.sourceId});
      setAudio(result);setQueueAttempt(result.attempt);setWaveRun(undefined);setWaveNotice('');setFeedbackError('');
      if(track.sourceKind==='local'){setCurrent(track.sourceId);setRemote(undefined);}
      else{setCurrent(undefined);setRemote({id:track.sourceId,title:track.title,artists:track.artists});}
    }catch(e){setError(message(e));}
    finally{control.current=false;setAudioBusy(false);}
  }
  function queueNext(delta:number,automatic=false):LibraryTrack|undefined{
    const index=queue.tracks.findIndex(t=>t.id===queue.selectedId);
    if(index<0)return delta>0?queue.tracks[0]:undefined;
    if(automatic&&queue.repeatMode==='one')return queue.tracks[index];
    const next=index+delta;
    if(queue.repeatMode==='all'&&queue.tracks.length)return queue.tracks[(next+queue.tracks.length)%queue.tracks.length];
    return queue.tracks[next];
  }
  async function editQueue(shuffle:boolean){
    if(control.current||external)return;
    control.current=true;queueRevision.current++;setAudioBusy(true);setError('');
    try{
      if(shuffle){
        const tracks=[...queue.tracks];
        for(let i=tracks.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[tracks[i],tracks[j]]=[tracks[j],tracks[i]];}
        setQueue(await invoke<QueueState>('queue_replace',{ids:tracks.map(t=>t.id),selected:queue.selectedId,repeat:queue.repeatMode}));
      }else{
        const repeat:RepeatMode=queue.repeatMode==='off'?'all':queue.repeatMode==='all'?'one':'off';
        await invoke('queue_repeat',{repeat});setQueue(q=>({...q,repeatMode:repeat}));
      }
    }catch(e){setError(message(e));}
    finally{control.current=false;setAudioBusy(false);}
  }

  useEffect(() => {
    if (external || (!current && !remote)) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      if (control.current || polling.current) return;
      const before = revision.current;
      polling.current = true;
      try {
        const result = await invoke<AudioStatus>('audio_command', {action:{type:'status'}});
        if (cancelled || before !== revision.current) return;
        setAudio(result);
        if(queueAttempt!==undefined&&(result.attempt!==queueAttempt||result.phase==='idle'))setQueueAttempt(undefined);
        if (waveRun && (result.attempt !== waveRun.attempt || result.phase === 'idle')) {
          setWaveRun(undefined);setWaveNotice('');return;
        }
        if (waveRun?.source === 'yandex' && result.attempt === waveRun.attempt &&
            result.phase === 'playing' && result.position > 0) {
          const key=waveRun.generation+':'+waveRun.attempt;
          if (!feedbackPending.current && feedbackObserved.current !== key) {
            feedbackPending.current=true;
            void invoke<boolean>('yandex_wave_observe',{generation:waveRun.generation,expectedAttempt:waveRun.attempt})
              .then(done=>{if(done)feedbackObserved.current=key;})
              .catch(()=>{feedbackObserved.current=key;if(!cancelled && before===revision.current)setFeedbackError('Обратная связь Яндексу не подтверждена.');})
              .finally(()=>{feedbackPending.current=false;});
          }
        }
        if (result.phase === 'ended' && result.attempt !== handledEnd.current) {
          handledEnd.current = result.attempt;
          const next = current ? files[files.indexOf(current)+1] : undefined;
          if (waveRun && result.attempt===waveRun.attempt) void playWave(waveRun.generation,waveRun.attempt);
          else if (queueAttempt===result.attempt) {const track=queueNext(1,true);if(track)void playQueue(track);}
          else if (next) void audioAction({type:'play',path:next});
        }
      } catch (e) {
        if (!cancelled && before === revision.current) setError(message(e));
      } finally { polling.current = false; }
    }, 350);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [current, remote, files, waveRun, external, queue, queueAttempt]);

  async function refresh() { setEntries(await invoke<Replacement[]>('list_replacements')); }
  useEffect(() => { refresh().catch(e => setError(message(e))); }, []);

  async function pick(multiple: boolean) {
    return await open({ multiple, directory: false, filters: [{name:'Аудиофайлы', extensions:['mp3','flac','wav','ogg','m4a','aac']}] });
  }
  async function addFiles() {
    setError('');
    try {
      const result = await pick(true);
      const selected = typeof result === 'string' ? [result] : result || [];
      if (!selected.length) return;
      const ids=await invoke<number[]>('library_add',{tracks:selected.map(sourceId=>({sourceKind:'local',sourceId,title:'',artists:''}))});
      const rows=await invoke<LibraryTrack[]>('library_list',{playlist:null});
      setFiles(rows.filter(t=>t.sourceKind==='local').map(t=>t.sourceId));
      libraryChanged();
      const first=rows.find(t=>t.id===ids[0]);
      if (!current && !remote && first) await audioAction({type:'play',path:first.sourceId});
    } catch (e) { setError(message(e)); }
  }
  async function scanFolder(){
    const path=await open({directory:true,multiple:false});if(typeof path!=='string')return;
    setBusy(true);setError('');try{const report=await invoke<{imported:number;skipped:number;truncated:boolean}>('library_scan_folder',{path});libraryChanged();setScanNotice('Обработано аудиофайлов: '+report.imported+'; пропущено: '+report.skipped+(report.truncated?'; достигнут лимит сканирования.':'.'));}finally{setBusy(false);}
  }
  const [scanNotice,setScanNotice]=useState('');
  function step(delta: number) {
    if(queueAttempt!==undefined){const t=queueNext(delta);if(t)void playQueue(t);return;}
    const next = files[files.indexOf(current || '') + delta];
    if (next) void audioAction({type:'play',path:next});
  }
  function play(path: string) {
    if (current === path && audio.phase === 'paused') void audioAction({type:'resume'});
    else void audioAction({type:'play',path});
  }
  async function checkYoutube() {
    const id=source.trim();
    setBusy(true);setError('');setYoutubeCheck(undefined);
    try {
      const result=await invoke<{eligible:boolean;reason:string}>('youtube_check',{videoId:id});
      setYoutubeCheck({id,...result});
    } catch (e) {setError(message(e));}
    finally {setBusy(false);}
  }
  async function save(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try {
      await invoke('save_replacement', {entry:{originalTrackId:track.trim(), sourceKind:kind, sourceId:source.trim()}});
      await refresh(); setTrack(''); setSource('');
    } catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  async function remove(originalTrackId: string) {
    setBusy(true); setError('');
    try { await invoke('remove_replacement', {originalTrackId}); await refresh(); }
    catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  function transport(action:string){
    if(control.current||external)return;
    if(action==='pause'){if(audio.phase==='playing')void audioAction({type:'pause'});return;}
    if(action==='stop'){if(audio.phase!=='idle')void audioAction({type:'stop'});return;}
    if(action==='next'){if(waveRun)void playWave(waveRun.generation,waveRun.attempt,true);else step(1);return;}
    if(action==='previous'){if(!waveRun)step(-1);return;}
    if(action==='toggle'&&audio.phase==='playing'){void audioAction({type:'pause'});return;}
    if(action==='play'&&audio.phase==='playing')return;
    if(action!=='play'&&action!=='toggle')return;
    if(audio.phase==='paused'){void audioAction({type:'resume'});return;}
    if(queueAttempt!==undefined || (!current&&!remote)){
      const t=queue.tracks.find(t=>t.id===queue.selectedId)||queue.tracks[0];if(t){void playQueue(t);return;}
    }
    if(remote)void playRemote(remote);else if(current)void audioAction({type:'play',path:current});
  }
  mediaAction.current=transport;
  const mediaPosition=Math.floor(audio.position);
  const mediaPhase=external?'idle':audio.phase;
  const mediaTitle=remote?.title || (current?name(current):'');
  const mediaArtist=remote?.artists || '';
  useEffect(()=>{
    let active=true;
    invoke('media_publish',{now:{attempt:audio.attempt,title:mediaTitle,artist:mediaArtist,phase:mediaPhase,position:mediaPosition,duration:audio.duration}})
      .then(()=>{if(active)setMediaError('');}).catch(()=>{if(active)setMediaError('Системное управление Windows недоступно.');});
    return()=>{active=false;};
  },[audio.attempt,mediaTitle,mediaArtist,mediaPhase,mediaPosition,audio.duration]);
  async function toggleCompact(){
    if(external||control.current)return;
    try{await invoke('compact_window',{compact:!compact});setCompact(!compact);}
    catch(e){setCompact(false);setError(message(e));}
  }
  return <div className={'shell'+(compact&&!external?' compact':'')+(appearance.background?' custom-wallpaper':'')} style={{'--accent':appearance.style.accent,'--wallpaper-blur':appearance.style.blur+'px','--wallpaper-dim':appearance.style.dim/100,'--glass-opacity':appearance.style.glass/100} as React.CSSProperties}>
    {appearance.background&&<div aria-hidden="true" className="wallpaper" style={{backgroundImage:'url("'+appearance.background+'")'}}/>}
    <aside><div className="brand"><span className="logo">≈</span> Music<span className="accent">++</span></div>
      <p className="muted small">БИБЛИОТЕКА</p>
      <button className={page==='yandex'?'nav active':'nav'} onClick={()=>{setCatalogVisited(true);setPage('yandex');}}>Яндекс Музыка</button>
      <button className={page==='library'?'nav active':'nav'} onClick={()=>setPage('library')}>Моя библиотека</button>
      <button className={page==='queue'?'nav active':'nav'} onClick={()=>setPage('queue')}>Очередь воспроизведения</button>
      <button className={page==='local'?'nav active':'nav'} onClick={()=>setPage('local')}>Локальная музыка</button>
      <button className={page==='versions'?'nav active':'nav'} onClick={()=>setPage('versions')}>Альтернативные версии</button>
      <button className={page==='settings'?'nav active':'nav'} onClick={()=>setPage('settings')}>Настройки звука</button>
      <button disabled={!!external||audioBusy} onClick={()=>void toggleCompact()}>Мини-плеер</button>
      {mediaError&&<p className="muted small">{mediaError}</p>}
      <button className={page==='visualizer'?'nav active':'nav'} onClick={()=>setPage('visualizer')}>Визуализатор</button>
      <button className={page==='appearance'?'nav active':'nav'} onClick={()=>setPage('appearance')}>Оформление</button>
      <div className="aside-note">0.1.0 · сборка разработки</div>
    </aside>
    <main>
      {error && <div className="error" role="alert">{error} <button onClick={()=>setError('')}>Закрыть</button></div>}
      {scanNotice && <p className="muted" role="status">{scanNotice}</p>}
      {waveNotice && <p className="muted" role="status">{waveNotice}</p>}
      {feedbackError && <p className="muted" role="status">{feedbackError}</p>}
      {audioBusy && <p className="muted" role="status">Подготовка воспроизведения…</p>}
      {external && <YoutubeFrame<WaveNext> key={external.generation+':'+external.attempt} view={external} onTerminal={externalTerminal} onFailure={setError}/>}
      {!compact&&!external&&(page==='yandex'||page==='visualizer')&&<RadialVisualizer attempt={audio.attempt} playing={audio.phase==='playing'&&!audioBusy} accent={appearance.style.accent} cover={cover} title={mediaTitle} artist={mediaArtist} canToggle={!audioBusy&&(!!current||!!remote||queue.tracks.length>0)} onToggle={()=>transport('toggle')}/>}
      {catalogVisited && <div hidden={page!=='yandex'}><YandexCatalog onLibraryChanged={libraryChanged} audioBusy={audioBusy || !!external} waveActive={!!waveRun || !!external} onWavePlay={playWave} onPlay={playRemote} onReplace={id=>{setTrack(id);setSource('');setPage('versions');}}/></div>}
      {page==='yandex' || page==='visualizer' ? null : page==='appearance' ? <Appearance value={appearance} onChange={setAppearance}/> : page==='settings' ? <AudioSettings/> : page==='library' ? <Library version={libraryVersion} audioBusy={audioBusy || !!external} onImport={addFiles} onScan={scanFolder} onChanged={libraryChanged} onPlay={(t,list)=>void playQueue(t,list)}/> : page==='queue' ? <>
        <header><span className="eyebrow">PLAYBACK QUEUE</span><h1>Очередь воспроизведения</h1><p>Порядок и выбранная композиция сохраняются между запусками.</p></header>
        <div className="catalog-pages"><button className="primary" disabled={audioBusy||!!external||!queue.tracks.length} onClick={()=>{const t=queue.tracks.find(t=>t.id===queue.selectedId)||queue.tracks[0];if(t)void playQueue(t);}}>Продолжить очередь</button><button disabled={audioBusy||!!external||queue.tracks.length<2} onClick={()=>void editQueue(true)}>Перемешать порядок</button><button disabled={audioBusy||!!external} onClick={()=>void editQueue(false)}>Повтор: {queue.repeatMode==='off'?'выкл.':queue.repeatMode==='all'?'все':'один'}</button></div>
        {queue.tracks.map((t,i)=><button key={t.id} className={'track '+(queue.selectedId===t.id?'selected':'')} disabled={audioBusy||!!external} onClick={()=>void playQueue(t)}><span>{i+1}</span><span>{t.title} · {t.artists}</span><span>{t.sourceKind==='local'?'Локальный':'Яндекс'}</span></button>)}
        {!queue.tracks.length&&<p className="empty">Запустите список из библиотеки.</p>}
      </> : page==='local' ? <>
        <header><span className="eyebrow">ВАША МУЗЫКА</span><h1>Локальная коллекция</h1><p>Выберите аудиофайлы и слушайте их в этом окне.</p><button className="primary" onClick={addFiles}>Добавить файлы</button></header>
        <section><h2>Очередь <small>{files.length}</small></h2>
          {files.length===0 ? <p className="empty">В очереди пока нет файлов.</p> : files.map((path,i)=><button key={path} className={'track '+(path===current?'selected':'')} onClick={()=>play(path)}><span className="muted">{String(i+1).padStart(2,'0')}</span><span>{name(path)}</span><span className="muted">{path===current?'Выбран':'Локальный'}</span></button>)}
        </section>
      </> : <>
        <header><span className="eyebrow">TRACK REPLACEMENT</span><h1>Альтернативные версии</h1><p>Сохраните соответствие оригинального ID Яндекса и альтернативного источника. Локальные версии применяются при следующей рекомендации. YouTube доступен только в настроенной сборке; иначе воспроизводится оригинал.</p></header>
        <form onSubmit={save} className="form"><label>ID трека Яндекса<input required value={track} onChange={e=>setTrack(e.target.value)} placeholder="ID трека"/></label>
          <label>Источник<select value={kind} onChange={e=>{setKind(e.target.value as Replacement['sourceKind']);setSource('');}}><option value="youtube">YouTube — ID видео</option><option value="local">Локальный файл</option></select></label>
          {kind==='youtube' ? <><label>ID видео (11 символов)<input required value={source} onChange={e=>{setSource(e.target.value);setYoutubeCheck(undefined);}} maxLength={11}/></label>
          <button type="button" disabled={busy || !/^[A-Za-z0-9_-]{11}$/.test(source.trim())} onClick={()=>void checkYoutube()}>Проверить видео через YouTube Data API</button>
          {youtubeCheck?.id===source.trim() && <p className="muted" role="status">{youtubeCheck.eligible?'Встраивание разрешено по метаданным; работа плеера ещё не проверена.':({video_unavailable:'Видео недоступно.',embedding_not_allowed:'Встраивание запрещено.',made_for_kids_not_supported:'Детские видео пока не поддерживаются.',made_for_kids_unknown:'Статус видео не подтверждён.'} as Record<string,string>)[youtubeCheck.reason] || 'Видео не прошло проверку.'}</p>}</> : <div><button type="button" onClick={async()=>{try{const p=await pick(false);if(typeof p==='string')setSource(p);}catch(e){setError(message(e));}}}>Выбрать файл</button> <span className="muted">{source?name(source):'Не выбран'}</span></div>}
          <button className="primary" disabled={busy || !track.trim() || !source.trim()}>Сохранить привязку</button>
        </form>
        <section><h2>Сохранённые привязки <small>{entries.length}</small></h2>{entries.length===0 && <p className="empty">Привязок нет.</p>}
        {entries.map(e=><div className="entry" key={e.originalTrackId}><span>Яндекс · {e.originalTrackId}</span><span className="muted">{e.sourceKind==='local'?name(e.sourceId):'YouTube · '+e.sourceId}</span><button disabled={busy} onClick={()=>remove(e.originalTrackId)}>Удалить</button></div>)}</section>
      </>}
    </main>
    <footer>{compact&&!external&&<div className="compact-top"><button onClick={()=>void toggleCompact()}>Развернуть</button>{error&&<span className="muted small" role="alert">{error}</span>}</div>}<div className="now"><TrackCover url={cover}/><div><strong>{remote?remote.title:current?name(current):'Ничего не выбрано'}</strong><p className="muted small">{external?'Моя волна · YouTube':waveRun?'Моя волна · '+(waveRun.source==='local'?'Локальная версия':'Яндекс Музыка'):remote?'Яндекс Музыка · '+remote.artists:'Нативный аудиодвижок'} · {audio.phase==='playing'?'Воспроизведение':audio.phase==='paused'?'Пауза':audio.phase==='ended'?'Завершено':'Остановлено'}</p></div></div>
      {external ? <p className="muted">Управление в видимом YouTube-плеере</p> : <div className="controls"><button aria-label="Предыдущий трек" disabled={audioBusy || (queueAttempt!==undefined?!queueNext(-1):!current || files.indexOf(current)<=0)} onClick={()=>step(-1)}>‹</button>
      <div className="native-controls"><div className="transport">
        <button aria-label={audio.phase==='playing'?'Пауза':'Воспроизвести'} disabled={audioBusy || (!current && !remote)} onClick={()=>{if(audio.phase==='playing')void audioAction({type:'pause'});else if(audio.phase==='paused')void audioAction({type:'resume'});else if(queueAttempt!==undefined){const t=queue.tracks.find(t=>t.id===queue.selectedId);if(t)void playQueue(t);}else if(remote)void playRemote(remote);else if(current)void audioAction({type:'play',path:current});}}>{audio.phase==='playing'?'Ⅱ':'▶'}</button>
        <button aria-label="Остановить" disabled={audioBusy || (!current && !remote) || audio.phase==='idle'} onClick={()=>void audioAction({type:'stop'})}>■</button>
        <label className="volume"><span>Громкость</span><input aria-label="Громкость" type="range" min={0} max={1} step={0.05} value={audio.volume} disabled={audioBusy} onChange={e=>void audioAction({type:'volume',value:Number(e.target.value)})}/></label>
      </div><div className="timeline"><span>{clock(audio.position)}</span><input aria-label="Позиция воспроизведения" type="range" min={0} max={audio.duration || 1} step={0.1} value={Math.min(audio.position,audio.duration || 1)} disabled={audioBusy || !audio.duration || !['playing','paused'].includes(audio.phase)} onChange={e=>void audioAction({type:'seek',seconds:Number(e.target.value)})}/><span>{audio.duration===null?'—':clock(audio.duration)}</span></div></div>
      <button aria-label="Следующий трек" disabled={audioBusy || (!waveRun && (queueAttempt!==undefined?!queueNext(1):!current || files.indexOf(current)>=files.length-1))} onClick={()=>{if(waveRun)void playWave(waveRun.generation,waveRun.attempt,true);else step(1);}}>›</button></div>}</footer>
  </div>;
}
createRoot(document.getElementById('root')!).render(<App/>);

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { TrackCover } from './TrackCover';

type Profile = {displayName: string | null; login: string | null; hasPlus: boolean; serviceAvailable: boolean};
type Track = {id: string; title: string; artists: string; albumTitle: string | null; durationMs: number | null; coverUrl?:string|null};
type RadioPage = {generation:number;batchId:string;tracks:Track[]};
type AccessStatus = {access:'full'|'preview'|'unavailable';previewMs:number|null;streamReady:boolean};
type LikedPage={tracks:Track[];page:number;total:number};
type RemotePlaylist={owner:string;kind:string;title:string;count:number|null};
type Page = {tracks: Track[]; page: number; lastPage: number};
const msg = (e: unknown) => e instanceof Error ? e.message : String(e);
const duration = (ms: number | null) => ms===null?'—':Math.floor(ms/60000)+':'+String(Math.floor(ms/1000)%60).padStart(2,'0');

export function YandexCatalog({onReplace,onPlay,audioBusy,waveActive,onWavePlay,onLibraryChanged}:{onLibraryChanged:()=>void;onReplace:(id:string)=>void;onPlay:(track:Track)=>Promise<void>;audioBusy:boolean;waveActive:boolean;onWavePlay:(generation:number)=>Promise<void>}) {
  const [profile,setProfile] = useState<Profile|null>(null);
  const [busy,setBusy] = useState(true);
  const [error,setError] = useState('');
  const [query,setQuery] = useState('');
  const [searched,setSearched] = useState('');
  const [result,setResult] = useState<Page|null>(null);
  const [radio,setRadio] = useState<RadioPage|null>(null);
  const [access,setAccess] = useState<{id:string;status:AccessStatus}|null>(null);
  const [liked,setLiked]=useState<LikedPage|null>(null);
  const [playlists,setPlaylists]=useState<RemotePlaylist[]|null>(null);
  const [playlistTracks,setPlaylistTracks]=useState<{title:string;tracks:Track[]}|null>(null);
  const [notice,setNotice]=useState('');
  const secret = useRef<HTMLInputElement>(null);
  const lock = useRef(true);
  useEffect(()=>{
    let cancelled=false;
    invoke<Profile|null>('yandex_profile').then(p=>{if(!cancelled)setProfile(p);})
      .catch(e=>{if(!cancelled)setError(msg(e));})
      .finally(()=>{if(!cancelled){lock.current=false;setBusy(false);}});
    return ()=>{cancelled=true;};
  },[]);
  async function run(task:()=>Promise<void>){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{await task();}catch(e){setError(msg(e));}
    finally{lock.current=false;setBusy(false);}
  }
  async function login(e:FormEvent){
    e.preventDefault();
    if(lock.current || !secret.current)return;
    const token=secret.current.value.trim();
    secret.current.value='';
    await run(async()=>{
      setProfile(await invoke<Profile>('yandex_login',{token}));
      setResult(null);setSearched('');setRadio(null);setAccess(null);setLiked(null);setPlaylists(null);setPlaylistTracks(null);setNotice('');
    });
  }
  function logout(){
    void run(async()=>{
      await invoke('yandex_logout');setProfile(null);setResult(null);setSearched('');setRadio(null);setAccess(null);setLiked(null);setPlaylists(null);setPlaylistTracks(null);setNotice('');
    });
  }
  function search(text:string,page:number){
    const q=text.trim();
    if(!q)return;
    void run(async()=>{
      const data=await invoke<Page>('yandex_search',{query:q,page});
      setSearched(q);setResult(data);
    });
  }
  function wave(start:boolean){
    void run(async()=>{
      if (!start && !radio) return;
      const data=await invoke<RadioPage>(start?'yandex_wave_start':'yandex_wave_more',
        start?{}:{generation:radio!.generation});
      setRadio(data);setAccess(null);
    });
  }
  function checkAccess(id:string){
    void run(async()=>{
      setAccess(null);
      const status=await invoke<AccessStatus>('yandex_playback_check',{trackId:id});
      setAccess({id,status});
    });
  }
  function loadLiked(page:number){
    void run(async()=>setLiked(await invoke<LikedPage>('yandex_liked_page',{page})));
  }
  function changeLike(id:string,likedValue:boolean){
    void run(async()=>{
      await invoke('yandex_set_like',{trackId:id,liked:likedValue});
      if(liked)setLiked(await invoke<LikedPage>('yandex_liked_page',{page:liked.page}));
      setNotice(likedValue?'Добавлено в избранное Яндекса.':'Удалено из избранного Яндекса.');
    });
  }
  function saveTrack(t:Track){
    void run(async()=>{
      await invoke('library_add',{tracks:[{sourceKind:'yandex',sourceId:t.id,title:t.title,artists:t.artists}]});
      onLibraryChanged();setNotice('Трек сохранён в локальной библиотеке.');
    });
  }
  function showPlaylist(p:RemotePlaylist){
    void run(async()=>setPlaylistTracks({title:p.title,tracks:await invoke<Track[]>('yandex_playlist_tracks',{owner:p.owner,kind:p.kind})}));
  }
  function row(t:Track,i:number,likedRow=false){
    return <div className="entry" key={t.id+':'+i}><div className="catalog-track-title"><TrackCover url={t.coverUrl} className="cover track-cover"/><div><strong>{t.title || t.id}</strong><p className="muted small">{t.artists} · {duration(t.durationMs)}</p></div></div><div className="catalog-actions">
      <button disabled={busy||audioBusy} onClick={()=>void onPlay(t)}>Слушать</button>
      <button disabled={busy} onClick={()=>changeLike(t.id,!likedRow)}>{likedRow?'Убрать лайк':'Лайк Яндекс'}</button>
      <button disabled={busy} onClick={()=>saveTrack(t)}>В мою библиотеку</button>
      <button disabled={busy||audioBusy} onClick={()=>onReplace(t.id)}>Привязать версию</button>
    </div></div>;
  }
  return <>
    <header><span className="eyebrow">YANDEX MUSIC</span><h1>Каталог Яндекса</h1>
      <p>Подключите собственный аккаунт и найдите оригинальные треки для привязки альтернативных версий.</p>
    </header>
    {error && <div className="error" role="alert">{error}</div>}
    <section>
      <h2>Аккаунт</h2>
      {profile ? <>
        <p><strong>{profile.displayName || profile.login || 'Аккаунт Яндекса'}</strong></p>
        <p className="muted">{profile.hasPlus?'Яндекс Плюс активен':'Плюс не подтверждён'} · {profile.serviceAvailable?'Сервис доступен':'Сервис недоступен для аккаунта'}</p>
      </> : <form className="form" onSubmit={login}>
        <label>OAuth-токен<input ref={secret} type="password" autoComplete="off" spellCheck={false} required disabled={busy}/></label>
        <p className="muted small">Только токен, полученный законным способом для собственного аккаунта. Пароль Яндекса не нужен. Токен сохраняется в хранилище учётных данных Windows. Вход через браузер ещё не реализован.</p>
        <button className="primary" disabled={busy || audioBusy}>Подключить аккаунт</button>
      </form>}
      <button disabled={busy || audioBusy} onClick={logout}>Удалить сохранённую авторизацию</button>
    </section>
    {notice&&<p className="muted" role="status">{notice}</p>}
    {profile && <section>
      <h2>Избранное и плейлисты Яндекса</h2>
      <div className="catalog-pages">
        <button disabled={busy} onClick={()=>loadLiked(0)}>Загрузить избранное</button>
        <button disabled={busy} onClick={()=>void run(async()=>setPlaylists(await invoke<RemotePlaylist[]>('yandex_own_playlists')))}>Загрузить мои плейлисты</button>
      </div>
      {liked&&<><h3>Избранное · {liked.total}</h3>{liked.tracks.map((t,i)=>row(t,i,true))}
        <div className="catalog-pages"><button disabled={busy||liked.page===0} onClick={()=>loadLiked(liked.page-1)}>Назад</button><button disabled={busy||(liked.page+1)*50>=liked.total} onClick={()=>loadLiked(liked.page+1)}>Далее</button></div></>}
      {playlists&&<><h3>Мои плейлисты Яндекса</h3>{playlists.length===0&&<p className="empty">Плейлистов нет.</p>}
        {playlists.map(p=><button key={p.owner+':'+p.kind} disabled={busy} onClick={()=>showPlaylist(p)}>{p.title} · {p.count??'—'}</button>)}</>}
      {playlistTracks&&<><h3>{playlistTracks.title}</h3>{playlistTracks.tracks.map((t,i)=>row(t,i))}</>}
    </section>}
    {profile && <section>
      <h2>Моя волна</h2>
      <p className="muted">Рекомендации из оригинальной радиосессии Яндекса. Запустите очередь рекомендаций. После завершения трека приложение продолжит текущую радиосессию и применит доступную локальную альтернативу. Яндекс получает события подтверждённого воспроизведения оригинальных треков; альтернативные версии не учитываются как прослушивание оригинала.</p>
      <div className="catalog-pages">
        <button className="primary" disabled={busy || audioBusy || waveActive} onClick={()=>wave(true)}>{radio?'Новая сессия':'Получить рекомендации'}</button>
        <button disabled={busy || audioBusy || !radio} onClick={()=>wave(false)}>Добавить порцию в очередь</button>
        <button className="primary" disabled={busy || audioBusy || waveActive || !radio} onClick={()=>{if(radio)void onWavePlay(radio.generation);}}>{waveActive?'Волна играет':'Слушать / продолжить волну'}</button>
      </div>
      {radio && <>
        <p className="muted small">Треков в порции: {radio.tracks.length}</p>
        {radio.tracks.length===0 && <p className="empty">Новых треков в этой порции нет. Можно продолжить очередь или запросить следующую порцию.</p>}
        {radio.tracks.map(t=><div className="entry" key={t.id}>
          <div className="catalog-track-title"><TrackCover url={t.coverUrl} className="cover track-cover"/><div><strong>{t.title || t.id}</strong><p className="muted small">{t.artists} · {duration(t.durationMs)}</p></div></div>
          <button disabled={busy} onClick={()=>checkAccess(t.id)}>Проверить доступ</button>
          <div className="catalog-actions"><button disabled={busy || audioBusy} onClick={()=>void onPlay(t)}>Отдельно</button><button disabled={busy || audioBusy} onClick={()=>onReplace(t.id)}>Привязать версию</button><button disabled={busy} onClick={()=>saveTrack(t)}>В мою библиотеку</button></div>
        </div>)}
      </>}
      {access && <p role="status">Трек {access.id}: {access.status.access==='preview'?'доступно только превью ('+duration(access.status.previewMs)+')':access.status.access==='unavailable'?'недоступен':access.status.streamReady?'полный незашифрованный поток доступен':'полный доступ, но подходящий поток не найден'}. </p>}
    </section>}
    {profile && <section>
      <h2>Поиск треков</h2>
      <form className="form" onSubmit={e=>{e.preventDefault();search(query,0);}}>
        <label>Название или исполнитель<input value={query} onChange={e=>setQuery(e.target.value)} maxLength={200} required/></label>
        <button className="primary" disabled={busy || !query.trim()}>Найти</button>
      </form>
      {result && <><p className="muted">Запрос: {searched} · Страница {result.page+1}</p>
        {result.tracks.length===0 && <p className="empty">На этой странице нет треков.</p>}
        {result.tracks.map((t,i)=><div className="entry" key={t.id+':'+i}>
          <div className="catalog-track-title"><TrackCover url={t.coverUrl} className="cover track-cover"/><div><strong>{t.title || t.id}</strong><p className="muted small">{t.artists} · {duration(t.durationMs)}</p></div></div>
          <span className="muted">ID: {t.id}</span><div className="catalog-actions"><button disabled={busy || audioBusy} onClick={()=>void onPlay(t)}>Слушать</button><button disabled={busy || audioBusy} onClick={()=>onReplace(t.id)}>Привязать версию</button></div>
        </div>)}
        <div className="catalog-pages"><button disabled={busy || result.page===0} onClick={()=>search(searched,result.page-1)}>Назад</button>
          <button disabled={busy || result.page>=result.lastPage} onClick={()=>search(searched,result.page+1)}>Далее</button></div>
      </>}
      <p className="muted small">Воспроизведение доступно только для полного незашифрованного потока.</p>
    </section>}
    {busy && <p className="muted" role="status">Выполняется запрос…</p>}
  </>;
}

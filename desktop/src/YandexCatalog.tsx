import { useEffect, useRef, useState, type FormEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';

type Profile = {displayName: string | null; login: string | null; hasPlus: boolean; serviceAvailable: boolean};
type Track = {id: string; title: string; artists: string; albumTitle: string | null; durationMs: number | null};
type Page = {tracks: Track[]; page: number; lastPage: number};
const msg = (e: unknown) => e instanceof Error ? e.message : String(e);
const duration = (ms: number | null) => ms===null?'—':Math.floor(ms/60000)+':'+String(Math.floor(ms/1000)%60).padStart(2,'0');

export function YandexCatalog({onReplace}:{onReplace:(id:string)=>void}) {
  const [profile,setProfile] = useState<Profile|null>(null);
  const [busy,setBusy] = useState(true);
  const [error,setError] = useState('');
  const [query,setQuery] = useState('');
  const [searched,setSearched] = useState('');
  const [result,setResult] = useState<Page|null>(null);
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
      setResult(null);setSearched('');
    });
  }
  function logout(){
    void run(async()=>{
      await invoke('yandex_logout');setProfile(null);setResult(null);setSearched('');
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
        <button className="primary" disabled={busy}>Подключить аккаунт</button>
      </form>}
      <button disabled={busy} onClick={logout}>Удалить сохранённую авторизацию</button>
    </section>
    {profile && <section>
      <h2>Поиск треков</h2>
      <form className="form" onSubmit={e=>{e.preventDefault();search(query,0);}}>
        <label>Название или исполнитель<input value={query} onChange={e=>setQuery(e.target.value)} maxLength={200} required/></label>
        <button className="primary" disabled={busy || !query.trim()}>Найти</button>
      </form>
      {result && <><p className="muted">Запрос: {searched} · Страница {result.page+1}</p>
        {result.tracks.length===0 && <p className="empty">На этой странице нет треков.</p>}
        {result.tracks.map((t,i)=><div className="entry" key={t.id+':'+i}>
          <div><strong>{t.title || t.id}</strong><p className="muted small">{t.artists} · {duration(t.durationMs)}</p></div>
          <span className="muted">ID: {t.id}</span><button disabled={busy} onClick={()=>onReplace(t.id)}>Привязать версию</button>
        </div>)}
        <div className="catalog-pages"><button disabled={busy || result.page===0} onClick={()=>search(searched,result.page-1)}>Назад</button>
          <button disabled={busy || result.page>=result.lastPage} onClick={()=>search(searched,result.page+1)}>Далее</button></div>
      </>}
      <p className="muted small">Воспроизведение каталога пока не подключено.</p>
    </section>}
    {busy && <p className="muted" role="status">Выполняется запрос…</p>}
  </>;
}

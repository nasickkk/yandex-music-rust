import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import './style.css';
import { YandexCatalog } from './YandexCatalog';

type Replacement = { originalTrackId: string; sourceKind: 'youtube' | 'local'; sourceId: string };
const name = (path: string) => path.split(/[/\\]/).pop() || path;
const message = (e: unknown) => e instanceof Error ? e.message : String(e);

function App() {
  const [page, setPage] = useState<'local' | 'versions' | 'yandex'>('local');
  const [files, setFiles] = useState<string[]>([]);
  const [current, setCurrent] = useState<string>();
  const [entries, setEntries] = useState<Replacement[]>([]);
  const [track, setTrack] = useState('');
  const [kind, setKind] = useState<Replacement['sourceKind']>('youtube');
  const [source, setSource] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);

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
      setFiles(old => [...new Set([...old, ...selected])]);
      if (!current && selected.length) setCurrent(selected[0]);
    } catch (e) { setError(message(e)); }
  }
  function step(delta: number) {
    const next = files[files.indexOf(current || '') + delta];
    if (next) setCurrent(next);
  }
  function play(path: string) {
    setError('');
    if (current === path) audio.current?.play().catch(e => setError(message(e)));
    else setCurrent(path);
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
  return <div className="shell">
    <aside><div className="brand"><span className="logo">≈</span> Music<span className="accent">++</span></div>
      <p className="muted small">БИБЛИОТЕКА</p>
      <button className={page==='yandex'?'nav active':'nav'} onClick={()=>setPage('yandex')}>Яндекс Музыка</button>
      <button className={page==='local'?'nav active':'nav'} onClick={()=>setPage('local')}>Локальная музыка</button>
      <button className={page==='versions'?'nav active':'nav'} onClick={()=>setPage('versions')}>Альтернативные версии</button>
      <div className="aside-note">0.1.0 · сборка разработки</div>
    </aside>
    <main>
      {error && <div className="error" role="alert">{error} <button onClick={()=>setError('')}>Закрыть</button></div>}
      {page==='yandex' ? <YandexCatalog onReplace={id=>{setTrack(id);setSource('');setPage('versions');}}/> : page==='local' ? <>
        <header><span className="eyebrow">ВАША МУЗЫКА</span><h1>Локальная коллекция</h1><p>Выберите аудиофайлы и слушайте их в этом окне.</p><button className="primary" onClick={addFiles}>Добавить файлы</button></header>
        <section><h2>Очередь <small>{files.length}</small></h2>
          {files.length===0 ? <p className="empty">В очереди пока нет файлов.</p> : files.map((path,i)=><button key={path} className={'track '+(path===current?'selected':'')} onClick={()=>play(path)}><span className="muted">{String(i+1).padStart(2,'0')}</span><span>{name(path)}</span><span className="muted">{path===current?'Выбран':'Локальный'}</span></button>)}
        </section>
      </> : <>
        <header><span className="eyebrow">TRACK REPLACEMENT</span><h1>Альтернативные версии</h1><p>Сохраните соответствие оригинального ID Яндекса и альтернативного источника. Применение в «Моей волне» требует будущего API-адаптера.</p></header>
        <form onSubmit={save} className="form"><label>ID трека Яндекса<input required value={track} onChange={e=>setTrack(e.target.value)} placeholder="ID трека"/></label>
          <label>Источник<select value={kind} onChange={e=>{setKind(e.target.value as Replacement['sourceKind']);setSource('');}}><option value="youtube">YouTube — ID видео</option><option value="local">Локальный файл</option></select></label>
          {kind==='youtube' ? <label>ID видео (11 символов)<input required value={source} onChange={e=>setSource(e.target.value)} maxLength={11}/></label> : <div><button type="button" onClick={async()=>{try{const p=await pick(false);if(typeof p==='string')setSource(p);}catch(e){setError(message(e));}}}>Выбрать файл</button> <span className="muted">{source?name(source):'Не выбран'}</span></div>}
          <button className="primary" disabled={busy || !track.trim() || !source.trim()}>Сохранить привязку</button>
        </form>
        <section><h2>Сохранённые привязки <small>{entries.length}</small></h2>{entries.length===0 && <p className="empty">Привязок нет.</p>}
        {entries.map(e=><div className="entry" key={e.originalTrackId}><span>Яндекс · {e.originalTrackId}</span><span className="muted">{e.sourceKind==='local'?name(e.sourceId):'YouTube · '+e.sourceId}</span><button disabled={busy} onClick={()=>remove(e.originalTrackId)}>Удалить</button></div>)}</section>
      </>}
    </main>
    <footer><div className="now"><span className="cover">♫</span><div><strong>{current?name(current):'Ничего не выбрано'}</strong><p className="muted small">Локальное воспроизведение</p></div></div>
      <div className="controls"><button aria-label="Предыдущий трек" disabled={!current || files.indexOf(current)<=0} onClick={()=>step(-1)}>‹</button>
      <audio ref={audio} key={current || 'empty'} controls autoPlay={!!current} preload="metadata" src={current?convertFileSrc(current):undefined} onEnded={()=>step(1)} onError={()=>{if(current)setError('Не удалось воспроизвести файл: формат, доступ или кодек не поддерживается.');}}/>
      <button aria-label="Следующий трек" disabled={!current || files.indexOf(current)>=files.length-1} onClick={()=>step(1)}>›</button></div></footer>
  </div>;
}
createRoot(document.getElementById('root')!).render(<App/>);

import {useEffect,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';

export type LibraryTrack={id:number;sourceKind:'local'|'yandex';sourceId:string;title:string;artists:string;favorite:boolean};
type Playlist={id:number;title:string;count:number};
type Props={version:number;audioBusy:boolean;onPlay:(track:LibraryTrack,queue:LibraryTrack[])=>void;onImport:()=>Promise<void>;onScan:()=>Promise<void>;onChanged:()=>void};
export function Library({version,audioBusy,onPlay,onImport,onScan,onChanged}:Props){
  const [tracks,setTracks]=useState<LibraryTrack[]>([]);
  const [playlists,setPlaylists]=useState<Playlist[]>([]);
  const [selected,setSelected]=useState<number|null>(null);
  const [target,setTarget]=useState('');
  const [title,setTitle]=useState('');
  const [favorites,setFavorites]=useState(false);
  const [filter,setFilter]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  async function refresh(){
    const [t,p]=await Promise.all([invoke<LibraryTrack[]>('library_list',{playlist:selected}),invoke<Playlist[]>('library_playlists')]);
    setTracks(t);setPlaylists(p);
  }
  useEffect(()=>{let active=true;Promise.all([invoke<LibraryTrack[]>('library_list',{playlist:selected}),invoke<Playlist[]>('library_playlists')])
    .then(([t,p])=>{if(active){setTracks(t);setPlaylists(p);}}).catch(e=>{if(active)setError(String(e));});
    return()=>{active=false;};},[selected,version]);
  async function run(task:()=>Promise<unknown>){if(busy)return;setBusy(true);setError('');try{await task();await refresh();onChanged();}catch(e){setError(String(e));}finally{setBusy(false);}}
  const shown=tracks.filter(t=>(!favorites||t.favorite)&& (t.title+' '+t.artists).toLowerCase().includes(filter.toLowerCase()));
  return <>
    <header><span className="eyebrow">MUSIC LIBRARY</span><h1>Моя библиотека</h1><p>Локальные файлы и сохранённые треки Яндекса. Плейлисты и избранное здесь хранятся на компьютере.</p>
    <button className="primary" disabled={busy||audioBusy} onClick={()=>void run(onImport)}>Добавить файлы</button> <button disabled={busy||audioBusy} onClick={()=>void run(onScan)}>Сканировать папку</button></header>
    {error&&<p role="alert" className="error">{error}</p>}
    <section><h2>Плейлисты</h2><form className="form" onSubmit={e=>{e.preventDefault();void run(async()=>{await invoke('library_create_playlist',{title});setTitle('');});}}>
      <label>Название<input value={title} onChange={e=>setTitle(e.target.value)} maxLength={100}/></label>
      <button disabled={busy||!title.trim()}>Создать</button>
    </form>
    <div className="catalog-pages"><button onClick={()=>{setSelected(null);setFavorites(false);}}>Все треки</button><button onClick={()=>{setSelected(null);setFavorites(true);}}>Избранное</button>
    {playlists.map(p=><button key={p.id} onClick={()=>{setSelected(p.id);setFavorites(false);}}>{p.title} · {p.count}</button>)}</div>
    {selected!==null&&<div className="catalog-actions"><button disabled={busy||!title.trim()} onClick={()=>void run(async()=>{await invoke('library_rename_playlist',{id:selected,title});setTitle('');})}>Переименовать (название выше)</button>
      <button disabled={busy} onClick={()=>{if(window.confirm('Удалить плейлист? Треки останутся в библиотеке.'))void run(async()=>{await invoke('library_delete_playlist',{id:selected});setSelected(null);});}}>Удалить плейлист</button></div>}
    </section>
    <section><h2>{favorites?'Избранное':selected===null?'Все треки':playlists.find(p=>p.id===selected)?.title||'Плейлист'} · {shown.length}</h2>
      <label>Поиск<input value={filter} onChange={e=>setFilter(e.target.value)}/></label>
      <label>Добавить в плейлист<select value={target} onChange={e=>setTarget(e.target.value)}><option value="">Выберите плейлист</option>{playlists.map(p=><option key={p.id} value={p.id}>{p.title}</option>)}</select></label>
      <button className="primary" disabled={busy||audioBusy||!shown.length} onClick={()=>onPlay(shown[0],shown)}>Слушать список</button>
      {shown.length===0&&<p className="empty">Треков нет.</p>}
      {shown.map(t=><div className="entry" key={t.id}><div><strong>{t.title}</strong><p className="muted small">{t.artists||'—'} · {t.sourceKind==='local'?'Локальный':'Яндекс'}</p></div><div className="catalog-actions">
        <button disabled={audioBusy||busy} onClick={()=>onPlay(t,shown)}>Слушать</button>
        <button disabled={busy} onClick={()=>void run(()=>invoke('library_favorite',{id:t.id,favorite:!t.favorite}))}>{t.favorite?'Убрать из избранного':'В избранное'}</button>
        <button disabled={busy||!target} onClick={()=>void run(()=>invoke('library_playlist_add',{playlist:Number(target),track:t.id}))}>В плейлист</button>
        <button disabled={busy} onClick={()=>{if(selected!==null)void run(()=>invoke('library_playlist_remove',{playlist:selected,track:t.id}));else if(window.confirm('Удалить запись из библиотеки? Файл не удаляется.'))void run(()=>invoke('library_remove',{id:t.id}));}}>Удалить</button>
      </div></div>)}
    </section>
  </>;
}

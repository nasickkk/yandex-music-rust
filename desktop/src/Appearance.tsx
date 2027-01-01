import {useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {open} from '@tauri-apps/plugin-dialog';

export type Style={blur:number;dim:number;glass:number;accent:string};
export type AppearanceState={style:Style;background:string|null};
export const defaults:Style={blur:12,dim:48,glass:70,accent:'#f4cb55'};
const controls=[{key:'blur',title:'Размытие фона',min:0,max:40,suffix:' px'},{key:'dim',title:'Затемнение',min:0,max:85,suffix:'%'},{key:'glass',title:'Непрозрачность панелей',min:35,max:95,suffix:'%'}] as const;
export function Appearance({value,onChange}:{value:AppearanceState;onChange:(v:AppearanceState)=>void}){
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState('');
  const [error,setError]=useState('');
  function style(next:Style){onChange({...value,style:next});setStatus('Предпросмотр. Нажмите «Сохранить оформление».');}
  async function run(task:()=>Promise<void>){if(busy)return;setBusy(true);setError('');try{await task();}catch(e){setError(String(e));}finally{setBusy(false);}}
  function importImage(){void run(async()=>{
    const path=await open({multiple:false,directory:false,filters:[{name:'Изображения',extensions:['jpg','jpeg','png','webp']}]});
    if(typeof path!=='string')return;
    const background=await invoke<string>('appearance_import',{path});onChange({...value,background});setStatus('Фон сохранён на компьютере.');
  });}
  return <>
    <header><span className="eyebrow">PERSONALIZATION</span><h1>Оформление</h1><p>Собственная картинка, мягкое размытие и полупрозрачные панели в стиле матового стекла. Настройки не отправляются в сеть.</p></header>
    {error&&<p className="error" role="alert">{error}</p>}
    <section><h2>Фоновое изображение</h2>
      <div className="wallpaper-preview" style={value.background?{backgroundImage:'url("'+value.background+'")'}:undefined}/>
      <div className="catalog-pages"><button className="primary" disabled={busy} onClick={importImage}>Выбрать картинку</button>
      <button disabled={busy||!value.background} onClick={()=>void run(async()=>{await invoke('appearance_clear');onChange({...value,background:null});setStatus('Фон удалён.');})}>Убрать фон</button></div>
      <p className="muted small">JPG, PNG, WebP · до 24 МиБ · размер сохранённой копии до 1920 пикселей.</p>
    </section>
    <section className="appearance-controls"><h2>Матовое стекло</h2>
      {controls.map(c=><label key={c.key}><span>{c.title}</span><strong>{value.style[c.key]}{c.suffix}</strong>
      <input type="range" min={c.min} max={c.max} value={value.style[c.key]} disabled={busy} onChange={e=>style({...value.style,[c.key]:Number(e.target.value)})}/></label>)}
      <label>Цвет акцента<input type="color" value={value.style.accent} disabled={busy} onChange={e=>style({...value.style,accent:e.target.value})}/></label>
      <div className="catalog-actions"><button disabled={busy} onClick={()=>style({...defaults})}>Стандартные параметры</button>
      <button className="primary" disabled={busy} onClick={()=>void run(async()=>{await invoke('appearance_save',{style:value.style});setStatus('Оформление сохранено.');})}>Сохранить оформление</button></div>
      {status&&<p className="muted" role="status">{status}</p>}
    </section>
  </>;
}

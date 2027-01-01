import {useEffect,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';

type Settings={enabled:boolean;gains:number[]};
const bands=['60 Гц','250 Гц','1 кГц','4 кГц','12 кГц'];
const presets:{title:string;gains:number[]}[]=[
  {title:'Ровный',gains:[0,0,0,0,0]},
  {title:'Бас',gains:[6,3,0,-1,-1]},
  {title:'Вокал',gains:[-3,-1,4,3,0]},
  {title:'Рок',gains:[4,2,-1,3,4]},
  {title:'Электроника',gains:[5,1,-2,2,4]},
];
export function AudioSettings(){
  const [settings,setSettings]=useState<Settings>({enabled:false,gains:[0,0,0,0,0]});
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  useEffect(()=>{
    let active=true;
    invoke<Settings>('sound_read').then(s=>{if(active)setSettings(s);})
      .catch(e=>{if(active)setError(String(e));}).finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[]);
  async function save(){
    if(busy||loading)return;
    setBusy(true);setError('');setNotice('');
    try{setSettings(await invoke<Settings>('sound_save',{settings}));setNotice('Настройки сохранены и применены.');}
    catch(e){setError(String(e));}finally{setBusy(false);}
  }
  function change(next:Settings){setSettings(next);setNotice('');}
  return <>
    <header><span className="eyebrow">AUDIO SETTINGS</span><h1>Настройки звука</h1>
      <p>Пятиполосный эквалайзер для нативного проигрывателя. Не применяется к YouTube.</p></header>
    {error&&<p className="error" role="alert">{error}</p>}
    <section><h2>Эквалайзер</h2>
      <label className="eq-toggle"><input type="checkbox" checked={settings.enabled} disabled={loading||busy} onChange={e=>change({...settings,enabled:e.target.checked})}/> Включить эквалайзер</label>
      <div className="catalog-pages">{presets.map(p=><button key={p.title} disabled={loading||busy} onClick={()=>change({enabled:true,gains:[...p.gains]})}>{p.title}</button>)}</div>
      <div className="eq-bands">{bands.map((band,i)=><label className="eq-band" key={band}>
        <strong>{band}</strong><span>{settings.gains[i]>0?'+':''}{settings.gains[i]} дБ</span>
        <input aria-label={band} type="range" min={-12} max={12} step={1} value={settings.gains[i]} disabled={loading||busy} onChange={e=>change({...settings,gains:settings.gains.map((g,j)=>j===i?Number(e.target.value):g)})}/>
      </label>)}</div>
      <p className="muted small">При усилении частот применяется запас по уровню; общая громкость может уменьшиться. Сохранение применяет изменения к текущему нативному треку без его перезапуска.</p>
      <div className="catalog-actions"><button disabled={loading||busy} onClick={()=>change({enabled:false,gains:[0,0,0,0,0]})}>Сбросить</button><button className="primary" disabled={loading||busy} onClick={()=>void save()}>Применить и сохранить</button></div>
      {notice&&<p role="status">{notice}</p>}
    </section>
  </>;
}

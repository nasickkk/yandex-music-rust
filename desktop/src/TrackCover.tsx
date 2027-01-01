import {useEffect,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
export function TrackCover({url,className='cover'}:{url?:string|null;className?:string}){
  const [failed,setFailed]=useState(false);
  useEffect(()=>setFailed(false),[url]);
  return <span className={className}>{url&&!failed?<img src={url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={()=>setFailed(true)}/>:<span aria-hidden="true">♫</span>}</span>;
}
export function useCurrentCover(remote?:{id:string;coverUrl?:string|null},local?:string){
  const [image,setImage]=useState<string|null>(null);
  const id=remote?.id;
  const url=remote?.coverUrl;
  useEffect(()=>{
    let active=true;setImage(url||null);
    if(url)return;
    const request=local?invoke<string|null>('local_cover',{path:local}):id?invoke<string|null>('yandex_cover',{trackId:id}):null;
    request?.then(value=>{if(active)setImage(value);}).catch(()=>{});
    return()=>{active=false;};
  },[id,url,local]);
  return image;
}

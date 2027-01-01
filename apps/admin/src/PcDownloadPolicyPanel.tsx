import { useToast } from '@/ezhub/toast';
import {useEffect,useRef,useState} from 'react';
import {privateAdminApi,type PcDownloadPolicy} from '@/api';
import {Button} from '@/ui';
import {describe} from '@/errors';

export function PcDownloadPolicyPanel({pcId}:{pcId:string}):JSX.Element {
  const toast=useToast();
  const [policy,setPolicy]=useState<PcDownloadPolicy|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const active=useRef(false),readPending=useRef(false),writePending=useRef(false);
  const generation=useRef(0),revision=useRef(0);

  async function refresh(){
    if(!active.current||readPending.current||writePending.current)return;
    const g=generation.current,r=revision.current;
    readPending.current=true;
    const isCurrent=()=>active.current&&generation.current===g&&revision.current===r;
    try{
      const result=await privateAdminApi.pcDownloadPolicy(pcId);
      if(isCurrent()){setPolicy(result);setError('');}
    }catch(e){if(isCurrent())setError(describe(e));}
    finally{if(generation.current===g)readPending.current=false;}
  }

  async function update(value:boolean){
    // A background read must never swallow a user's write, nor overwrite its result.
    if(!active.current||writePending.current)return;
    const g=generation.current;
    revision.current++;
    writePending.current=true;
    setBusy(true);setError('');
    const isCurrent=()=>active.current&&generation.current===g;
    try{
      const result=await privateAdminApi.setPcDownloadPolicy(pcId,value);
      if(isCurrent()){setPolicy(result);toast(result.allowGuestDownloads?'Скачивания разрешены':'Скачивания запрещены','success');}
    }catch(e){if(isCurrent()){setError(describe(e));toast('Не удалось изменить скачивания','error');}}
    finally{
      if(generation.current===g){writePending.current=false;if(active.current)setBusy(false);}
    }
  }

  useEffect(()=>{
    generation.current++;active.current=true;
    readPending.current=false;writePending.current=false;
    setPolicy(null);setError('');setBusy(false);
    void refresh();
    const interval=setInterval(()=>{if(!document.hidden)void refresh();},5000);
    return ()=>{active.current=false;generation.current++;clearInterval(interval)};
  },[pcId]);

  return <section className="my-4 rounded-lg border border-accent/10 p-3" aria-label="Разрешение скачиваний">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h3 className="font-display text-hi">Скачивания на этом ПК</h3>
        <p aria-live="polite" className="text-sm text-muted">{error?'Состояние не подтверждено':busy?'Сохранение…':policy===null?'Получение настройки…':policy.allowGuestDownloads?'Гостям разрешены скачивания':'Гостям запрещены скачивания'}</p></div>
      {policy&&!error&&<Button variant={policy.allowGuestDownloads?'secondary':'primary'} disabled={busy} onClick={()=>void update(!policy.allowGuestDownloads)}>{busy?'Сохранение…':policy.allowGuestDownloads?'Запретить скачивания':'Разрешить скачивания'}</Button>}
      {error&&<Button variant="secondary" disabled={busy} onClick={()=>void refresh()}>Повторить</Button>}
    </div>
    <p className="mt-2 text-xs text-muted">Только для гостей этого ПК. Настройка применяется после связи клиента с сервером; открытый браузер может потребовать перезапуска.</p>
    {error&&<p role="alert" className="mt-2 text-sm text-danger-ink">{error}</p>}
  </section>;
}

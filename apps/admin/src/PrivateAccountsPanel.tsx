import { useToast } from '@/ezhub/toast';
import { Skeleton } from '@/components/ui/skeleton';
import { useState, type FormEvent } from 'react';
import { privateAccountsApi, type PrivateAccount, type PrivateAccountEdit } from '@/api';
import { describe } from '@/errors';
import { Badge, Button, Input, Note, PageHeader, Section, Table } from '@/ui';
import { OwnerPage } from '@/pages/ownerKit';
import { SearchIcon } from '@/icons';

const usernamePattern=/^[a-z0-9][a-z0-9_.-]{2,31}$/;
const roleLabel=(role:PrivateAccount['role'])=>role==='cashier'?'Кассир':role==='admin'?'Администратор приложения':'Игрок';

function AccountEditor({account,onSaved,allowFlexibleAccounts,cashiersEnabled,currentAdminUsername}:{account?:PrivateAccount;onSaved:()=>Promise<void>;currentAdminUsername:string;allowFlexibleAccounts:boolean;cashiersEnabled:boolean}):JSX.Element{
  const toast=useToast();
  const [username,setUsername]=useState(account?.username??'');
  const [displayName,setDisplayName]=useState(account?.displayName??account?.username??'');
  const [role,setRole]=useState<PrivateAccount['role']>(account?.role??(allowFlexibleAccounts?'member':'cashier'));
  const [active,setActive]=useState(account?.exists?account.active!==false:true);
  const [password,setPassword]=useState('');
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const exists=!!account?.exists, root=username.trim().toLowerCase()==='admin';
  const name=username.trim().toLowerCase(),title=displayName.trim()||name;
  const self=exists&&name===currentAdminUsername;
  const roleLocked=root||self||!allowFlexibleAccounts;
  const valid=usernamePattern.test(name)&&title.length<=80&&(!password?exists:password.length<=64);
  async function save(e:FormEvent){
    e.preventDefault();if(!valid||busy)return;
    if(exists&&!window.confirm('Сохранить изменения для '+name+'? При изменении прав или пароля активные сеансы этого аккаунта будут завершены.'))return;
    setBusy(true);setNotice('');
    try{
      const body:PrivateAccountEdit={username:name,displayName:title,role:root?'admin':role,active:root?true:active,action:exists?'edit':'create',...(password?{password}:{})};
      await privateAccountsApi.update(body);
      setNotice('Сохранено');toast(exists?'Пользователь обновлён':'Пользователь создан','success');
      if(!account){setUsername('');setDisplayName('');setRole(allowFlexibleAccounts?'member':'cashier');setActive(true);}
      // Changing the currently signed-in admin password revokes the console session.
      await onSaved().catch(()=>undefined);
    }catch(err){setNotice(describe(err));toast('Не удалось сохранить пользователя','error');}
    finally{setPassword('');setBusy(false);}
  }
  async function remove(){
    if(!exists||root||self||busy)return;
    if(!window.confirm('Удалить '+name+'? Все его сеансы будут завершены, а история сохранится. Логин можно будет использовать для нового аккаунта.'))return;
    setBusy(true);setNotice('');try{await privateAccountsApi.remove(name);toast('Пользователь удалён','success');await onSaved();}catch(err){setNotice(describe(err));toast('Не удалось удалить пользователя','error');}finally{setBusy(false);setPassword('');}
  }
  return <form onSubmit={save} className="grid min-w-0 grid-cols-1 gap-x-6 gap-y-4 md:grid-cols-2">
    <label className="flex min-w-0 flex-col gap-2 text-sm font-medium text-dim">Логин
      <Input className="h-12 text-[15px]" autoComplete="off" aria-label="Логин" value={username} onChange={e=>setUsername(e.target.value)} readOnly={!!account} placeholder="player.name" required pattern="[a-zA-Z0-9][a-zA-Z0-9_.-]{2,31}" maxLength={32}/>
      {account&&<span className="text-xs font-normal text-muted">Логин уже создан и остаётся неизменным.</span>}
    </label>
    <label className="flex min-w-0 flex-col gap-2 text-sm font-medium text-dim">Отображаемое имя
      <Input className="h-12 text-[15px]" aria-label="Отображаемое имя" value={displayName} onChange={e=>setDisplayName(e.target.value)} maxLength={80} placeholder={name||'Имя игрока'}/>
    </label>
    <label className="flex min-w-0 flex-col gap-2 text-sm font-medium text-dim">Роль
      <select aria-label={'Роль '+name} className="focus-ring h-12 w-full rounded-md border border-accent/20 bg-bg px-3 text-[15px] text-text" value={root?'admin':role} disabled={roleLocked||busy} onChange={e=>setRole(e.target.value as PrivateAccount['role'])}>
        <option value="member">Игрок</option><option value="admin">Администратор приложения</option>{(cashiersEnabled||role==='cashier')&&<option value="cashier">Кассир (только веб-панель)</option>}
      </select>
    </label>
    <label className="flex min-w-0 flex-col gap-2 text-sm font-medium text-dim">{exists?'Новый пароль':'Пароль'}
      <Input className="h-12 text-[15px]" aria-label={'Пароль '+name} type="password" autoComplete="new-password" placeholder={exists?'Не менять (необязательно)':'Введите пароль'} required={!exists} maxLength={64} value={password} disabled={busy} onChange={e=>setPassword(e.target.value)}/>
      {exists&&<span className="text-xs font-normal text-muted">Оставьте пустым, чтобы сохранить текущий пароль. Старый пароль не отображается.</span>}
    </label>
    <label className="flex items-center gap-2 text-sm text-text"><input type="checkbox" checked={root||active} disabled={root||self||busy} onChange={e=>setActive(e.target.checked)}/> Аккаунт активен</label>
    <Button type="submit" variant="primary" className="h-12 justify-self-stretch" disabled={!valid||busy} aria-label={exists?'Сохранить '+name:'Создать аккаунт'}>{busy?'Сохранение…':exists?'Сохранить':'Создать'}</Button>
    {exists&&allowFlexibleAccounts&&!root&&!self&&<Button type="button" variant="danger" disabled={busy} onClick={()=>void remove()} className="md:col-span-2 justify-self-start">Удалить аккаунт</Button>}
    {account?.signedIn&&<p className="text-xs text-accent md:col-span-2">Сейчас используется на ПК.</p>}
    {root&&<p className="text-xs text-muted md:col-span-2">Главного администратора нельзя отключить или лишить роли.</p>}
    {notice&&<p role="status" className="text-xs text-muted md:col-span-2">{notice}</p>}
  </form>;
}

export function PrivateAccountsPanel({accounts,onSaved,canManage,rootEditable,currentAdminUsername,allowFlexibleAccounts,cashiersEnabled}:{accounts:PrivateAccount[]|null;onSaved:()=>Promise<void>;canManage:boolean;rootEditable:boolean;currentAdminUsername:string;allowFlexibleAccounts:boolean;cashiersEnabled:boolean}):JSX.Element{
  const [q,setQ]=useState(''),[selected,setSelected]=useState<string|null>(null),[create,setCreate]=useState(false);
  const [roleFilter,setRoleFilter]=useState<PrivateAccount['role'] | ''>('');
  const [sessionFilter,setSessionFilter]=useState(false);
  const query=q.trim().toLowerCase();
  const visible=accounts?.filter(a=>(!roleFilter || a.role===roleFilter)&&(!sessionFilter || a.signedIn)&&(a.username+' '+(a.displayName??'')).toLowerCase().includes(query))??[];
  const current=accounts?.find(a=>a.username===selected);
  return <OwnerPage wide>
    <PageHeader title="Настройки пользователей" caption="Аккаунты игроков и права доступа" actions={<>
      <div className="relative w-72 max-w-full"><SearchIcon size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"/><Input type="search" className="pl-10" aria-label="Поиск аккаунтов" placeholder="Имя или логин" value={q} onChange={e=>setQ(e.target.value)}/></div>
      <select aria-label="Фильтр по роли" className="h-11 rounded-md border border-input bg-card px-2 text-sm"
        value={roleFilter} onChange={event=>setRoleFilter(event.target.value as typeof roleFilter)}>
        <option value="">Все роли</option><option value="member">Игроки</option><option value="admin">Администраторы</option>
        {(cashiersEnabled||accounts?.some(account=>account.role==='cashier'))&&<option value="cashier">Кассиры</option>}
      </select>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={sessionFilter}
        onChange={event=>setSessionFilter(event.target.checked)}/> Активные сессии</label>
      {canManage&&(allowFlexibleAccounts||cashiersEnabled)&&<Button variant="primary" onClick={()=>{setCreate(true);setSelected(null);}}>{allowFlexibleAccounts?'+ Новый пользователь':'+ Новый кассир'}</Button>}
    </>}/>
    <p className="text-sm text-muted">Игрок запускает приложения и запрашивает разрешение на скачивание. Администратор управляет всеми настройками; кассир работает только с веб-панелью клуба и не может менять аккаунты или войти на Windows как администратор. Защищённый admin нельзя отключить или лишить роли.</p>
    {!canManage&&<Note tone="warn">Создание аккаунтов и изменение ролей доступны только учётной записи admin.</Note>}
    {(create||current)&&<Section variant="solid" title={create?'Новый пользователь':'Изменение пользователя · '+current?.username} actions={<Button size="sm" variant="ghost" onClick={()=>{setSelected(null);setCreate(false);}}>Закрыть</Button>}>
      {canManage&&(current?.username!=='admin'||rootEditable)?<AccountEditor key={create?'new':[current?.id,current?.username,current?.role,current?.active,current?.displayName].join(':')} account={create?undefined:current} onSaved={onSaved} allowFlexibleAccounts={allowFlexibleAccounts} cashiersEnabled={cashiersEnabled} currentAdminUsername={currentAdminUsername}/>:<div><strong className="text-hi">{current?.displayName??current?.username}</strong><p className="text-sm text-muted">{current&&roleLabel(current.role)}</p></div>}
    </Section>}
    <div className="grid grid-cols-1 items-start gap-4">
      <Section title="Пользователи" bodyClassName="p-2">
        {accounts===null?<div role="status" aria-label="Загрузка пользователей" className="grid gap-2 p-2"><Skeleton className="h-9 w-full"/><Skeleton className="h-9 w-full"/></div>:<Table rows={visible} rowKey={a=>a.username} selectedKey={selected} onRowClick={a=>{setSelected(a.username);setCreate(false);}} empty="Пользователи не найдены" columns={[
          {key:'name',title:'Имя',render:a=><span><strong className="text-hi">{a.displayName??a.username}</strong><span className="block text-xs text-muted">{a.username}</span></span>},
          {key:'role',title:'Роль',render:a=><Badge tone={a.role==='admin'?'accent':'muted'}>{roleLabel(a.role)}</Badge>},
          {key:'status',title:'Статус',render:a=><span className="text-sm text-muted">{a.exists?(a.active===false?'Отключён':a.signedIn?'Активная сессия':'Активен'):'Не создан'}</span>},
        ]}/>}
      </Section>

    </div>
  </OwnerPage>;
}

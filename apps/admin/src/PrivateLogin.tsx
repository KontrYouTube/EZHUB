import { useEffect, useState, type FormEvent } from 'react';
import { LogoMark } from '@/icons';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { ThemeButton, type EzHubTheme } from '@/ezhub/theme';
import { AdminAmbientBackdrop } from '@/ezhub/AdminAmbientBackdrop';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { privateAdminApi, setToken, type PrivateAdminIdentity } from '@/api';
import { describe } from '@/errors';

export function PrivateLogin({onDone, theme}:{onDone:(staff:PrivateAdminIdentity)=>void;theme:EzHubTheme}):JSX.Element {
  const [bootstrap,setBootstrap]=useState<boolean|null>(null);
  const [username,setUsername]=useState('admin');
  const [password,setPassword]=useState('');
  const [pin,setPin]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const load=()=>{setError('');void privateAdminApi.bootstrapStatus().then(r=>setBootstrap(r.required)).catch(err=>setError(describe(err)));};
  useEffect(load,[]);
  async function submit(e:FormEvent){
    e.preventDefault();if(busy||bootstrap===null||!password)return;
    setBusy(true);setError('');
    try{
      const r=bootstrap?await privateAdminApi.bootstrap(pin,password):await privateAdminApi.login(password,username.trim());
      if(!['admin','cashier'].includes(r.staff.role)||!r.staff.active)throw new Error('Недостаточно прав администратора');
      setToken(r.token);onDone(r.staff);
    }catch(err){setError(describe(err));}
    finally{setPin('');setPassword('');setBusy(false);}
  }
  return <div className="ez-login relative">
    <AdminAmbientBackdrop />
    <div className="absolute right-4 top-4"><ThemeButton {...theme} /></div>
    <Card className="w-full max-w-sm gap-4 rounded-2xl py-6">
      <CardHeader className="gap-3 px-6">
        <div className="flex items-center gap-2.5"><span className="ez-brand-mark"><LogoMark size={22}/></span><span className="text-lg font-semibold tracking-tight">EZHUB</span></div>
        <h1 className="text-2xl font-semibold tracking-tight">Вход в панель управления</h1>
        <CardDescription>{bootstrap ? 'Введите PIN владельца и задайте пароль для admin.' : 'Войдите с учётной записью администратора или кассира.'}</CardDescription>
      </CardHeader>
      <CardContent className="px-6">
      {bootstrap===null?<div className="flex flex-col gap-3">{error ? <><p role="alert" className="text-danger-ink text-sm">{error}</p><Button variant="outline" onClick={load}>Повторить</Button></> : <div role="status" aria-label="Проверка сервера"><Skeleton className="h-10 w-full"/></div>}</div>:<form onSubmit={submit} className="flex w-full flex-col gap-4">
        <label className="flex w-full flex-col gap-2 text-sm text-muted">Аккаунт<Input className="h-11" value={bootstrap?'admin':username} readOnly={!!bootstrap} onChange={e=>setUsername(e.target.value)} required autoComplete="username" aria-label="Аккаунт администратора или кассира"/></label>
        {bootstrap&&<label className="flex w-full flex-col gap-2 text-sm text-muted">PIN первоначальной настройки<Input className="h-11" value={pin} onChange={e=>setPin(e.target.value)} type="password" autoComplete="off" required/></label>}
        <label className="flex w-full flex-col gap-2 text-sm text-muted">Пароль<Input className="h-11" aria-label="Пароль администратора" value={password} type="password" autoComplete={bootstrap?'new-password':'current-password'} required maxLength={64} onChange={e=>setPassword(e.target.value)}/></label>
        {error&&<p role="alert" className="text-danger-ink text-sm">{error}</p>}
        <Button type="submit" size="lg" className="h-11 w-full" disabled={busy||!password||(bootstrap&&!pin)}>{busy?'Проверка…':bootstrap?'Создать admin':'Войти'}</Button>
      </form>}
      </CardContent>
    </Card>
  </div>;
}

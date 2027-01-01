import { expect, test } from '@playwright/test';

test('unified admin signs in once and manages devices, accounts and per-device download policy', async ({ page }) => {
  const admin = {id:'fixture-admin',name:'admin',role:'admin',active:true};
  const names=['ez1','ez2','ez3','ez4','ez5','admin'];
  let created=false;
  let allowGuestDownloads=false;
  let credentials=false;
  let policy={version:1,processAllowlist:{mode:'deny',patterns:['cmd.exe']},usb:{allowStorage:false,allowHid:true}};
  const request={id:'fixture-dl',pcId:'fixture-pc',pcName:'EZ5',pcNumber:5,userId:'fixture-user',username:'ez1',sessionId:'fixture-session',fileName:'report.pdf',extension:'pdf',sizeBytes:1234,domain:'example.org',lanIpv4:'192.168.10.23',tailscaleIpv4:'100.80.20.30',status:'pending',createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+120000).toISOString(),decidedAt:null,consumedAt:null,decisionBy:null};
  await page.route('**/api/v1/admin/**', async route => {
    const path=new URL(route.request().url()).pathname;
    const reply=(json:unknown)=>route.fulfill({json,status:200});
    if(path.endsWith('/private-bootstrap')) return reply({required:false});
    if(path.endsWith('/private-login')){
      expect(route.request().postDataJSON()).toMatchObject({username:'admin',password:'fixture-admin-password'});
      credentials=true;return reply({token:'fixture-token',staff:admin,shift:null});
    }
    if(path.endsWith('/me')) return reply({staff:admin,shift:null});
    if(path.endsWith('/club')) return reply({branding:{clubName:'EZHUB',wallpaperUrl:null,logoUrl:null}});
    if(path.endsWith('/policy')){if(route.request().method()==='PUT'){policy=route.request().postDataJSON();}return reply({policy,custom:true});}
    if(path.endsWith('/overview')) return reply({seats:[{pc:{id:'fixture-pc',name:'EZ5',number:5,status:'busy'},user:{displayName:'ez1'}}],calls:[],club:{free:0,total:1}});
    if(path.endsWith('/pcs')) return reply({items:[{id:'fixture-pc',name:'EZ5',number:5,status:'busy',approved:true,homeDownloadPolicy:true,agentVersion:'1.0.35',shellVersion:'1.0.35',lastHeartbeatAt:new Date().toISOString(),network:{lanIpv4:'192.168.10.23',tailscaleIpv4:'100.80.20.30',adapters:[{name:'Ethernet',type:'ethernet',status:'up',ipv4Addresses:['192.168.10.23']}]}}],zones:[]});
    if(path.endsWith('/pcs/fixture-pc/download-policy')){
      if(route.request().method()==='PATCH') allowGuestDownloads=route.request().postDataJSON().allowGuestDownloads;
      return reply({ allowGuestDownloads,configVersion:2 });
    }
    if(path.endsWith('/private-events'))return reply({items:[{id:'evt',at:request.createdAt,action:'sessionOpen',username:'ez1',pcName:'EZ5'}]});
    if(path.endsWith('/private-accounts')){
      if(route.request().method()==='POST'){expect(route.request().postDataJSON()).toMatchObject({username:'ez1',password:'fixture-private-123',role:'member',action:'create'});created=true;return reply({id:'fixture-ez1',username:'ez1',role:'member'});}
      return reply({manageable:true,items:names.map(username=>({username,id:null,role:username==='admin'?'admin':'member',exists:created&&username==='ez1',passwordSet:created&&username==='ez1'}))});
    }
    return route.fulfill({status:404,json:{error:{code:'notFound'}}});
  });
  await page.goto('/');
  await expect(page.getByRole('heading',{name:'Вход в панель управления'})).toBeVisible();
  await page.getByLabel('Пароль администратора').fill('fixture-admin-password');
  await page.getByRole('button',{name:'Войти'}).click();
  await expect.poll(()=>credentials).toBe(true);
  await expect(page.getByRole('heading',{name:'Игровые компьютеры'})).toBeVisible();
  for(let i=1;i<=5;i++)await expect(page.getByRole('heading',{name:'EZ'+i,exact:true})).toBeVisible();
  await expect(page.getByText('Тарифы и цены',{exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Зал и устройства',exact:true}).click();
  await page.getByRole('button',{name:/EZ5/}).click();
  await expect(page.getByText('192.168.10.23',{exact:true}).first()).toBeVisible();
  await expect(page.getByText('100.80.20.30',{exact:true})).toBeVisible();
  page.on('dialog',async d=>d.accept());
  await page.getByRole('button',{name:'Разрешить скачивания',exact:true}).click();
  await expect.poll(()=>allowGuestDownloads).toBe(true);
  await expect(page.getByText('Гостям разрешены скачивания')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button',{name:'Настройки пользователей',exact:true}).click();
  await page.getByRole('button',{name:/^ez1/i}).click();
  await page.getByLabel('Пароль ez1').fill('fixture-private-123');
  await page.getByRole('button',{name:'Создать аккаунт'}).click();
  await expect.poll(()=>created).toBe(true);
  await expect(page.getByLabel('Пароль ez1')).toHaveValue('');
  await page.getByRole('button',{name:'Журнал событий',exact:true}).click();
  await expect(page.getByRole('cell',{name:'Вход в аккаунт',exact:true})).toBeVisible();
  await page.getByRole('searchbox',{name:'Поиск событий'}).fill('несуществующее');
  await expect(page.getByText('События не найдены.')).toBeVisible();
  await page.getByRole('button',{name:'Настройки',exact:true}).click();
  await expect(page.getByText('Steam',{exact:true})).toBeVisible();
  await page.getByText('Steam',{exact:true}).locator('..').getByRole('button',{name:'Добавить запрет'}).click();
  await expect.poll(()=>policy.processAllowlist.patterns).toEqual(['cmd.exe','steam.exe']);
});

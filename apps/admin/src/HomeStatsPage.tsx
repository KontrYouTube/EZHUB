import { Line, LineChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { ChartContainer, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart';
import { Card, CardContent, CardHeader, CardDescription } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useEffect, useState } from 'react';
import { homeStatsApi, type HomeUsageRow, type HomeUsageReport, type HallPc } from '@/api';
import { describe } from '@/errors';
import { Button,KpiCard,Note,PageHeader,Section,Table } from '@/ui';
import { OwnerPage,PeriodChips } from '@/pages/ownerKit';

const number=new Intl.NumberFormat('ru-RU');
function duration(ms:number):string {
  if(ms<60_000)return String(Math.floor(ms/1000))+' с';
  const m=Math.floor(ms/60_000),h=Math.floor(m/60);
  return h ? h+' ч '+(m%60)+' мин' : m+' мин';
}

export function HomeStatsPage({pcs=[]}:{pcs?:HallPc[]}):JSX.Element {
  const [days,setDays]=useState(7),[data,setData]=useState<HomeUsageReport|null>(null),[error,setError]=useState(''),[reload,setReload]=useState(0);
  const [pcId,setPcId]=useState('');
  useEffect(()=>{
    let active=true;setData(null);setError('');
    homeStatsApi.usage(days,pcId).then(d=>{if(pcId&&d.pcId!==pcId)throw Error("Сервер ещё не поддерживает статистику по ПК");if(active)setData(d)}).catch(e=>{if(active)setError(describe(e))});
    return ()=>{active=false};
  },[days,reload,pcId]);
  const [sort,setSort]=useState<'time'|'launches'>('time');
  const items=[...(data?.items??[])].sort((a,b)=>sort==='time'?b.durationMs-a.durationMs||b.launches-a.launches:b.launches-a.launches||b.durationMs-a.durationMs),launches=items.reduce((n,r)=>n+r.launches,0),elapsed=items.reduce((n,r)=>n+r.durationMs,0);
  const [reduceMotion,setReduceMotion]=useState(()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(()=>{
    const query=window.matchMedia('(prefers-reduced-motion: reduce)');
    const update=()=>setReduceMotion(query.matches);
    query.addEventListener('change',update);
    return ()=>query.removeEventListener('change',update);
  },[]);
  const metric=(item:HomeUsageRow)=>sort==='time'?item.durationMs:item.launches;
  const metricText=(item:HomeUsageRow)=>sort==='time'?duration(item.durationMs):number.format(item.launches);
  const max=Math.max(1,...items.map(metric));
  const chartRows=items.slice(0,6).map(item=>({
    title:item.title, value:sort==='time' ? item.durationMs / 3600000 : item.launches,
  }));
  const chartLabel=sort==='time' ? 'Время работы, ч' : 'Запуски';
  function ranking(title:string,rows:HomeUsageRow[]){
    return <Section title={title} bodyClassName="p-2">
      <Table rows={rows} rowKey={g=>g.id} empty="Пока нет данных за выбранный период" columns={[
        {key:'title',title:'Название',render:g=><div className="min-w-0"><span className="font-medium">{g.title}</span><div className="mt-1 h-1 bg-accent/10 rounded-full"><div className="h-1 bg-accent/80 rounded-full" style={{width:(100*metric(g)/max)+'%'}}/></div></div>},
        {key:'launches',title:'Запуски',num:true,render:g=>number.format(g.launches)},
        {key:'duration',title:'Время работы',num:true,render:g=>duration(g.durationMs)},
      ]}/>
    </Section>;
  }
  return <OwnerPage wide>
    <PageHeader title="Статистика" caption="Популярность приложений и игр" actions={<div className="flex flex-wrap items-center gap-2"><select aria-label="Компьютер" className="h-10 rounded-md border border-input bg-card px-2 text-sm" value={pcId} onChange={e=>setPcId(e.target.value)}><option value="">Весь зал</option>{pcs.filter(p=>p.approved===true).sort((a,b)=>a.number-b.number).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select><PeriodChips value={days} onChange={setDays}/><Button variant="secondary" onClick={()=>setReload(v=>v+1)}>Обновить</Button></div>}/>
    {error&&<Note tone="err">{error}</Note>}
    {!data&&!error&&<div role="status" aria-label="Загрузка статистики" className="grid gap-4"><div data-ez-layout-grid="stats-kpi" className="grid grid-cols-1 gap-3 sm:grid-cols-3">{[0,1,2].map(id=><Skeleton key={id} className="h-24 w-full rounded-xl"/>)}</div><Skeleton className="h-96 w-full rounded-xl"/></div>}
    {data&&<>
      {items.length===0&&<Note>Нет подтверждённых наблюдений. Проверьте, что Agent 1.1 подключён и есть активная игровая сессия. Короткие запуски между проверками могут не попасть в статистику.</Note>}
      <div data-ez-layout-grid="stats-kpi" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <KpiCard compact label="Приложения и игры" value={number.format(items.length)}/>
        <KpiCard compact label="Запуски" value={number.format(launches)}/>
        <KpiCard compact label="Суммарное время работы" value={duration(elapsed)}/>
      </div>
      <figure aria-label="Популярность приложений и игр" className="m-0 min-w-0">
        <Card className="ez-stats-card">
          <CardHeader className="flex flex-wrap justify-between gap-3 border-b border-border pb-4">
            <div>
              <h2 className="text-lg font-semibold">Популярность приложений и игр</h2>
              <CardDescription>Топ-6 за выбранные {data.days} дн. · фактические данные агента</CardDescription>
            </div>
            <div className="ez-metric-switch" role="group" aria-label="Сортировка">
              <Button variant={sort==='time'?'primary':'secondary'} aria-pressed={sort==='time'} onClick={()=>setSort('time')}>По времени</Button>
              <Button variant={sort==='launches'?'primary':'secondary'} aria-pressed={sort==='launches'} onClick={()=>setSort('launches')}>По запускам</Button>
            </div>
          </CardHeader>
          <CardContent>
            {chartRows.length ? <div className="grid min-w-0 gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
              <div className="min-w-0">
                <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground"><span className="ez-chart-dot"/>{chartLabel}</div>
                <ChartContainer config={{value:{label:chartLabel,color:'rgb(var(--c-primary))'}}} className="h-64 w-full">
                  <LineChart accessibilityLayer data={chartRows} margin={{top:12,right:12,left:0,bottom:8}}>
                    <CartesianGrid vertical={false} stroke="rgb(var(--ez-border))" strokeDasharray="4 4"/>
                    <XAxis dataKey="title" tickLine={false} axisLine={false} tickMargin={10} tickFormatter={name=>name.length>13?name.slice(0,12)+'…':name}/>
                    <YAxis tickLine={false} axisLine={false} tickMargin={4} allowDecimals={sort==='time'} tickFormatter={value=>number.format(value)}/>
                    <ChartTooltip isAnimationActive={!reduceMotion}
                      cursor={{stroke:'rgb(var(--ez-muted-foreground) / .65)',strokeWidth:1,strokeDasharray:'4 4'}}
                      content={<ChartTooltipContent className="ez-chart-tooltip" formatter={(value)=><div className="flex w-full items-center gap-2">
                        <span className="ez-chart-dot" aria-hidden="true"/>
                        <span className="text-muted-foreground">{chartLabel}</span>
                        <span className="ml-auto font-medium tabular-nums">{sort==='time'?duration(Math.round(Number(value)*3600000)):number.format(Number(value))}</span>
                      </div>}/>}/>
                    <Line dataKey="value" type="linear" stroke="rgb(var(--c-primary))" strokeWidth={1.75}
                      dot={chartRows.length===1?{r:4,fill:'rgb(var(--c-primary))',strokeWidth:0}:false}
                      activeDot={{r:4,fill:'rgb(var(--c-primary))',stroke:'rgb(var(--ez-background))',strokeWidth:1.5}}
                      isAnimationActive={!reduceMotion} animationBegin={320} animationDuration={700} animationEasing="ease-out"/>
                  </LineChart>
                </ChartContainer>
              </div>
              <ol className="ez-chart-ranking space-y-3" aria-label="Значения на графике">
                {items.slice(0,6).map((item,index)=><li key={item.id} className="min-w-0">
                  <div className="flex items-baseline justify-between gap-2 text-sm">
                    <span className="min-w-0 truncate" title={item.title}><span className="mr-2 text-xs text-muted-foreground">{index+1}</span>{item.title}</span>
                    <span className="shrink-0 font-semibold tabular-nums" data-metric-value>{metricText(item)}</span>
                  </div>
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-accent/10"><div className="ez-chart-meter h-full rounded-full" style={{width:(100*metric(item)/max)+'%'}}/></div>
                </li>)}
              </ol>
            </div>:<p className="py-10 text-center text-muted-foreground">Пока нет данных за выбранный период</p>}
          </CardContent>
        </Card>
      </figure>
      <div data-ez-layout-grid="stats-tables" className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        {ranking('Популярные приложения',items.filter(r=>r.kind==='app'))}
        {ranking('Популярные игры',items.filter(r=>r.kind==='game'))}
      </div>
      <Note>Время работы считается по подтверждённым наблюдениям агента в игровых сессиях EZHUB. Это время открытого приложения, а не активность клавиатуры или мыши. Короткие запуски между проверками и офлайн-периоды не учитываются; время нескольких приложений может пересекаться. Данные копятся после обновления агента; историческая статистика без привязки к ПК доступна только для всего зала.</Note>
    </>}
  </OwnerPage>;
}

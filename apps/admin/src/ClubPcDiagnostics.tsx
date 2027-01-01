import type {HallPc} from '@/api';
import {Badge} from '@/ui';

const updateErrors:Record<string,string>={
  downloadFailed:'Не удалось скачать обновление',manifestInvalid:'Некорректный манифест',signatureInvalid:'Подпись пакета не прошла проверку',
  hashMismatch:'Контрольная сумма не совпала',storageUnavailable:'Хранилище обновлений недоступно',
  installerUnavailable:'Нет проверенного установщика',applyFailed:'Установка не завершилась',rollbackFailed:'Не удалось восстановить предыдущую версию',
  versionMismatch:'Версии после обновления не совпали',canceled:'Обновление отменено',networkError:'Ошибка сети'
};
export type Check={title:string;detail:string;level:'ok'|'warn'|'unknown'};
/** Diagnose only observable states, never infer the physical cause of a lost heartbeat. */
export function diagnosePc(pc:HallPc, stale=false):Check[]{
  if(stale)return [{title:'Нет актуальных данных',detail:'Обновите связь с сервером админки.',level:'unknown'}];
  const offline=pc.status==='offline';
  const checks:Check[]=[offline
    ?{title:'Agent не отправляет heartbeat',detail:'Причина неизвестна: проверьте питание, сеть и службу ClubShellAgent. Сон и выключение удалённо не различаются.',level:'warn'}
    :{title:'Agent на связи',detail:'Последний heartbeat получен сервером.',level:'ok'}];
  if(offline){
    checks.push({title:'Shell / электропитание',detail:'Текущее состояние неизвестно, пока ПК не появится в сети.',level:'unknown'});
    return checks;
  }
  if(pc.shellConnected===false)checks.push({title:'Shell не подключён',detail:'Agent онлайн, но нет связи с оболочкой. Проверьте запуск EZHUB под Player; не перезагружайте активного игрока.',level:'warn'});
  else checks.push({title:'Связь Shell',detail:pc.shellConnected===true?'Оболочка подключена.':'Версия ещё не сообщает состояние.',level:pc.shellConnected===true?'ok':'unknown'});
  if(pc.agentVersion&&pc.shellVersion&&pc.agentVersion!==pc.shellVersion)checks.push({title:'Версии не совпадают',detail:'Проверьте результат подписанного обновления.',level:'warn'});
  if(pc.kioskAlert)checks.push({title:'Проблема гостевого профиля',detail:'Agent сообщил о проблеме Player. Проверьте профиль под независимым администратором.',level:'warn'});
  if(pc.readinessState==='notReady'||pc.readinessState==='preparing')checks.push({title:'ПК не готов к входу',detail:'Проверьте подготовку библиотеки игр.',level:'warn'});
  if(pc.acSleepPolicy==='failed')checks.push({title:'Политика сна не применена',detail:'Проверьте активную схему питания Windows.',level:'warn'});
  else checks.push({title:'Сон и гибернация от сети',detail:pc.acSleepPolicy==='applied'?'Agent подтвердил установку таймеров в 0; дисплей не менялся.':'Нет отчёта от Agent 1.1.',level:pc.acSleepPolicy==='applied'?'ok':'unknown'});
  if((pc.offlineQueue??0)>0)checks.push({title:'Очередь синхронизации',detail:pc.offlineQueue+' записей ждут отправки.',level:'warn'});
  if(pc.lastUpdateError)checks.push({title:'Последняя ошибка обновления',detail:(updateErrors[pc.lastUpdateError]??'Неизвестная ошибка')+'. Откройте раздел «Обновления».',level:'warn'});
  if(pc.maintenanceEnabled)checks.push({title:'Обслуживание',detail:'Новые входы игроков заблокированы; действующие сессии не завершаются.',level:'ok'});
  return checks;
}
export function ClubPcDiagnostics({pc,stale=false}:{pc:HallPc;stale?:boolean}):JSX.Element{
  return <section className="my-3 rounded-lg border border-accent/15 p-3"><h3 className="mb-2 font-semibold text-sm text-hi">Умная диагностика</h3>
    <ul className="space-y-2">{diagnosePc(pc,stale).map(x=><li key={x.title} className="border-b border-accent/10 pb-2 last:border-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-2"><Badge tone={x.level==='ok'?'live':x.level==='warn'?'warn':'muted'}>{x.level==='ok'?'ОК':x.level==='warn'?'Внимание':'Неизвестно'}</Badge><span className="text-sm font-medium">{x.title}</span></div>
      <p className="mt-1 text-xs leading-relaxed text-muted">{x.detail}</p></li>)}</ul></section>;
}

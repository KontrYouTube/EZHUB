const hour=60*60_000,day=24*hour;
/** New, explicitly issued persistent console tokens; legacy expired sessions never become valid again. */
export function consoleSessionCutoffs(token:string,strict:boolean,cashier:boolean,at=Date.now()):[string,string]{
  const remembered=strict&&(cashier?token.startsWith('pcash_remember_v1_'):token.startsWith('pa_remember_v1_'));
  const maxAge=remembered?90*day:(strict||cashier?day:7*day);
  const maxIdle=remembered?30*day:(strict||cashier?hour:12*hour);
  return [new Date(at-maxAge).toISOString(),new Date(at-maxIdle).toISOString()];
}

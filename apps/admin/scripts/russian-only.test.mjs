import test from 'node:test';
import assert from 'node:assert/strict';
import { currentLang,dateLocale,inLang,LANGS,setLang,t } from '../src/i18n.ts';

test('Russian only, including previously stored or requested English and Uzbek',()=>{
 let reads=0;
 globalThis.localStorage={getItem:()=>{reads++;return 'en';}};
 globalThis.document={documentElement:{lang:'en'}};
 setLang('uz');
 assert.equal(document.documentElement.lang,'ru');
 assert.deepEqual(LANGS,['ru']);
 assert.equal(currentLang(),'ru');
 assert.equal(dateLocale(),'ru-RU');
 assert.equal(inLang('en',()=>t('оплата|Карта')),'Карта');
 assert.equal(inLang('uz',()=>dateLocale()),'ru-RU');
 assert.equal(t('ПК {n}',{n:5}),'ПК 5');
 assert.equal(reads,0);
});

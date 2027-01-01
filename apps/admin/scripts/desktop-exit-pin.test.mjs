import test from 'node:test';
import assert from 'node:assert/strict';
import {validDesktopExitPin,desktopExitPinStatusOnly} from '../src/desktopExitPinState.ts';

test('PIN must have exactly five ASCII digits, including leading zeroes, and match confirmation',()=>{
 assert.equal(validDesktopExitPin('01234','01234'),true);
 for(const pin of ['1234','123456','12a45','１２３４５','123 4',' 12345','12345\n',''])assert.equal(validDesktopExitPin(pin,pin),false);
 assert.equal(validDesktopExitPin('12345','92345'),false);
});
test('only PIN enabled and update time may be retained, never credentials from the response',()=>{
 const r=desktopExitPinStatusOnly({enabled:true,updatedAt:'2026-12-26T18:00:00Z',pin:'fixture-not-secret',password:'fixture-password'});
 assert.deepEqual(r,{enabled:true,updatedAt:'2026-12-26T18:00:00Z'});
 assert(!JSON.stringify(r).includes('fixture'));
 assert.deepEqual(desktopExitPinStatusOnly({enabled:false}),{enabled:false,updatedAt:null});
});

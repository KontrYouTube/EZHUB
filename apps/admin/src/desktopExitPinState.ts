import type { DesktopExitPinStatus } from '@/api';

/** The desktop exit PIN is exactly five ASCII digits; leading zeroes are meaningful. */
export function validDesktopExitPin(pin:string,confirmation:string):boolean {
 return /^[0-9]{5}$/.test(pin)&&pin===confirmation;
}

/** Never retain any additional response properties, including a mistakenly returned secret. */
export function desktopExitPinStatusOnly(value:DesktopExitPinStatus):DesktopExitPinStatus {
 return {enabled:value.enabled===true,updatedAt:value.updatedAt??null};
}

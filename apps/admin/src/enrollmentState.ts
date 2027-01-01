import type { EnrollmentKeyMetadata } from '@/api';

/** Keep only the server's public metadata, even if a response accidentally contains additional fields. */
export function metadataOnly(item:EnrollmentKeyMetadata):EnrollmentKeyMetadata{
 const {id,number,createdAt,expiresAt,revokedAt,consumedAt,pcId,completedAt,status,discardedAt}=item;
 return {id,number,createdAt,expiresAt,revokedAt,consumedAt,pcId,completedAt,status,...(discardedAt!==undefined?{discardedAt}:{})};
}
export function enrollmentStatusAt(k:EnrollmentKeyMetadata,now:number):EnrollmentKeyMetadata['status']{
 return (k.status==='issued'||k.status==='pending')&&Date.parse(k.expiresAt)<=now?'expired':k.status;
}
export function enrollmentSeatBlocked(number:number,occupied:readonly number[],items:readonly EnrollmentKeyMetadata[],now:number):boolean{
 return occupied.includes(number)||items.some(x=>x.number===number&&['issued','pending'].includes(enrollmentStatusAt(x,now)));
}


/** UX eligibility alone is never authorization. Server must verify device unapproved and never credentialed. */
export function canDiscardEnrollment(k:EnrollmentKeyMetadata,now:number):boolean{
 const s=enrollmentStatusAt(k,now);
 return (s==='revoked'||s==='expired')&&Boolean(k.pcId)&&k.completedAt===null&&!k.discardedAt;
}
/** An expired, unresolved claim can be revoked to release its seat before explicit cleanup. */
export function canRevokeEnrollment(k:EnrollmentKeyMetadata,now:number):boolean{
 const s=enrollmentStatusAt(k,now);
 return !k.completedAt&&!k.revokedAt&&!k.discardedAt&&(s==='issued'||(s==='expired'&&Boolean(k.pcId)));
}
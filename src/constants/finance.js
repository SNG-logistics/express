export const accountStart='2026-10-01'
export const fundingSources=Object.freeze({KENG:'พี่เก่ง',TUI:'พี่ตุ้ย',FREIGHT:'รายรับขนส่ง'})
export function validSource(value){
  return typeof value==='string' && Object.hasOwn(fundingSources,value)
}

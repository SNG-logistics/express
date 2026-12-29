import { setTimeout as delay } from 'node:timers/promises';

export async function waitLocalDb(pool, sleep = delay, log = console.warn) {
  for (let attempt = 0; ; attempt++) {
    try {
      await pool.query('SELECT 1');
      if (attempt) log('[DB] Local MySQL ready');
      return;
    } catch (error) {
      if (!['ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET'].includes(error.code)) throw error;
      if (attempt % 6 === 0) {
        log(`[DB] ${error.code} กรุณาเปิด MySQL ใน XAMPP รอเชื่อมต่อใหม่ทุก 5 วินาที`);
      }
      await sleep(5000);
    }
  }
}

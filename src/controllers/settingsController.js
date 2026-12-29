import { protectReset } from '../services/capitalGuard.js';
import { lastClose } from '../services/accountingDays.js';
import pool from '../config/db.js';
import { listAllProhibitedItems, invalidateProhibitedItemsCache } from '../services/prohibitedItemsService.js';
import { listAllTestimonials, invalidateTestimonialsCache } from '../services/testimonialsService.js';
import bcrypt from 'bcryptjs';
import { getCompanySettings } from '../services/companySettingsService.js';
import { findBestShippingRate } from '../services/pricingService.js';

// ─── Helper: load all company_settings into a plain object ───────────────────
export async function showRates(req, res) {
    try {
        const [rates] = await pool.query('SELECT * FROM shipping_rates WHERE active = 1 ORDER BY max_weight ASC');
        const [fxRates] = await pool.query(
            'SELECT er.*, u.username AS set_by_name FROM exchange_rates er LEFT JOIN users u ON u.id = er.set_by ORDER BY er.created_at DESC LIMIT 20'
        );
        const company = await getCompanySettings();
        const flash = req.session.flash;
        delete req.session.flash;
        res.render('settings/rates', {
            user: req.session.user,
            title: 'ตั้งค่าระบบ',
            rates,
            fxRates,
            company,
            error: null,
            success: flash?.type === 'success' ? flash.message : null,
            flashError: flash?.type === 'error' ? flash.message : null,
        });
    } catch (err) {
        console.error(err);
        res.status(500).send('Error loading rates');
    }
}

export async function createRate(req, res) {
    const { name, max_weight, max_dimension, price, price_per_kg } = req.body;
    try {
        const values = {
            name: String(name || '').trim(),
            maxWeight: Number(max_weight ?? 0),
            maxDimension: Number(max_dimension || 0),
            price: Number(price ?? 0),
            pricePerKg: Number(price_per_kg || 0),
        };
        if (!String(price ?? '').trim() && !(values.pricePerKg > 0)) {
            req.session.flash = { type: 'error', message: 'กรุณากรอกราคาเริ่มต้น หรือระบุราคาต่อกิโลกรัมมากกว่า 0 บาท' };
            return res.redirect('/settings/member#rates');
        }
        if (values.maxWeight === 0 && !(values.pricePerKg >= 0.01)) {
            req.session.flash = { type: 'error', message: 'เรทไม่จำกัดน้ำหนักต้องระบุราคาต่อกิโลกรัมอย่างน้อย 0.01 บาท' };
            return res.redirect('/settings/member#rates');
        }
        if (!values.name || !Number.isFinite(values.maxWeight) || values.maxWeight < 0 ||
            !Number.isFinite(values.maxDimension) || values.maxDimension < 0 ||
            !Number.isFinite(values.price) || values.price < 0 ||
            !Number.isFinite(values.pricePerKg) || values.pricePerKg < 0) {
            throw new Error('Invalid shipping rate values');
        }
        await pool.query(
            `INSERT INTO shipping_rates
               (name, max_weight, max_dimension, price, price_per_kg)
             VALUES (?, ?, ?, ?, ?)`,
            [values.name, values.maxWeight, values.maxDimension, values.price, values.pricePerKg]
        );
        req.session.flash = { type: 'success', message: 'เพิ่มเรทราคาเรียบร้อยแล้ว' };
        res.redirect('/settings/member#rates');
    } catch (err) {
        console.error(err);
        res.status(500).send('Error creating rate');
    }
}

export async function deleteRate(req, res) {
    const { id } = req.params;
    if (!/^[1-9]\d*$/.test(id)) return res.sendStatus(400);
    try {
        const [result] = await pool.query('UPDATE shipping_rates SET active=0 WHERE id = ? AND active=1', [id]);
        req.session.flash = result.affectedRows
          ? { type: 'success', message: 'นำเรทออกจากรายการแล้ว ประวัติออเดอร์เดิมยังอยู่' }
          : { type: 'error', message: 'ไม่พบเรทนี้ หรือเรทถูกปิดไปแล้ว' };
        res.redirect('/settings/member#rates');
    } catch (err) {
        console.error(err);
        res.status(500).send('Error deleting rate');
    }
}

export async function calculatePrice(req, res) {
    const { weight, width, length, height } = req.query;
    try {
        const quote = await findBestShippingRate({
            weightKg: parseFloat(weight) || 0,
            widthCm: parseFloat(width) || 0,
            lengthCm: parseFloat(length) || 0,
            heightCm: parseFloat(height) || 0,
        });
        res.json(quote);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Internal error calculating price' });
    }
}

// ─── Exchange Rate Manager ────────────────────────────────────────────────────

export async function setExchangeRate(req, res) {
    const { pair, rate, note } = req.body;
    const parsedRate = parseFloat(rate);
    if (!parsedRate || parsedRate <= 0) {
        req.session.flash = { type: 'error', message: 'อัตราแลกเปลี่ยนไม่ถูกต้อง' };
        return res.redirect('/settings/member#fx');
    }
    try {
        await pool.query(
            'INSERT INTO exchange_rates (pair, rate, set_by, note) VALUES (?, ?, ?, ?)',
            [pair || 'THB_LAK', parsedRate, req.session.user?.id || null, note || null]
        );
        req.session.flash = { type: 'success', message: `บันทึกอัตราแลกเปลี่ยน ${pair || 'THB_LAK'} = ${parsedRate.toLocaleString()} สำเร็จ` };
        res.redirect('/settings/member#fx');
    } catch (err) {
        console.error(err);
        req.session.flash = { type: 'error', message: err.message };
        res.redirect('/settings/member#fx');
    }
}

// API: get latest exchange rate (accessible by staff)
export async function getLatestRate(req, res) {
    const { pair = 'THB_LAK' } = req.query;
    try {
        const [[row]] = await pool.query(
            'SELECT rate, created_at FROM exchange_rates WHERE pair = ? ORDER BY created_at DESC LIMIT 1',
            [pair]
        );
        res.json({ pair, rate: row?.rate || null, updated_at: row?.created_at || null });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
}

// ─── Danger Zone (Clear Test Data) ────────────────────────────────────────────

export async function clearExpenseRecords(conn) {
    if ((await conn.query('SELECT id FROM ledger_entries LIMIT 1'))[0].length) throw new RangeError('ไม่อนุญาตให้ลบรายจ่าย');
    await conn.beginTransaction();
    try {
        await conn.query('SELECT id FROM account_wallets ORDER BY id FOR UPDATE');
        await protectReset(conn);
        if (await lastClose(conn)) throw new RangeError('ไม่สามารถล้างรายจ่ายเมื่อมีการปิดยอดแล้ว');
        await conn.query("DELETE FROM ledger_entries WHERE entry_type = 'EXPENSE'");
        await conn.query('DELETE FROM expenses');
        await conn.commit();
    } catch (err) {
        await conn.rollback();
        throw err;
    }
}

export async function clearTestData(req, res) {
    let conn;
    const { admin_password, clear_orders, clear_trips, clear_payments, clear_expenses, clear_crm } = req.body;
    const userId = req.session.user?.id;

    if (!admin_password) {
        req.session.flash = { type: 'error', message: 'กรุณากรอกรหัสผ่านเพื่อยืนยัน' };
        return res.redirect('/settings/rates');
    }

    if (!clear_orders && !clear_trips && !clear_payments && !clear_expenses && !clear_crm) {
        req.session.flash = { type: 'error', message: 'กรุณาเลือกหัวข้อที่ต้องการล้างข้อมูลอย่างน้อย 1 รายการ' };
        return res.redirect('/settings/rates');
    }

    try {
        // Verify password
        const [[user]] = await pool.query('SELECT password_hash FROM users WHERE id = ?', [userId]);
        if (!user) {
            req.session.flash = { type: 'error', message: 'ไม่พบผู้ใช้งานนี้' };
            return res.redirect('/settings/rates');
        }

        const isMatch = await bcrypt.compare(admin_password, user.password_hash);
        if (!isMatch) {
            req.session.flash = { type: 'error', message: 'รหัสผ่านแอดมินไม่ถูกต้อง ไม่อนุญาตให้ล้างข้อมูล' };
            return res.redirect('/settings/rates');
        }

        conn = await pool.getConnection();
        if([clear_trips,clear_orders,clear_expenses,clear_payments].includes('1'))
            throw new RangeError('ไม่อนุญาตให้ล้างข้อมูลการเงินหรือรายการที่เกี่ยวข้อง');
        // Disable foreign keys to safely truncate
        if ([clear_trips,clear_orders,clear_expenses].includes('1')) await protectReset(conn);
        if ([clear_trips,clear_orders,clear_expenses].includes('1') && await lastClose(conn)) {
            throw new RangeError('ไม่สามารถล้างข้อมูลที่เกี่ยวข้องกับยอดที่ปิดแล้ว');
        }
        await conn.query('SET FOREIGN_KEY_CHECKS = 0');

        const clearedItems = [];

        // 1. Clear CRM Chats
        if (clear_crm === '1') {
            const crmTables = [
                'crm_messages',
                'crm_conversation_tags',
                'crm_internal_notes',
                'crm_assignments',
                'crm_cases',
                'crm_conversations'
            ];
            for (const table of crmTables) {
                try {
                    await conn.query(`TRUNCATE TABLE ${table}`);
                } catch (e) {
                    console.warn(`Warning: Could not truncate CRM table ${table}`, e.message);
                }
            }
            clearedItems.push('ประวัติแชทลูกค้า CRM');
        }

        // 2. Clear Payments & COD
        // Note: If clear_orders is checked, payments must also be cleared since payments has order_id NOT NULL
        const actualClearPayments = (clear_payments === '1' || clear_orders === '1');
        if (actualClearPayments) {
            const paymentTables = [
                'payments',
                'cod_settlements'
            ];
            for (const table of paymentTables) {
                try {
                    await conn.query(`TRUNCATE TABLE ${table}`);
                } catch (e) {
                    console.warn(`Warning: Could not truncate payment table ${table}`, e.message);
                }
            }
            clearedItems.push('ยอดเงินชำระ & COD');
        }

        // 3. Clear Expenses
        if (clear_expenses === '1') {
            await clearExpenseRecords(conn);
            clearedItems.push('ยอดเงินรายจ่าย');
        }

        // 4. Clear Trips
        if (clear_trips === '1') {
            await conn.query('UPDATE ledger_entries SET trip_id = NULL WHERE trip_id IS NOT NULL');
            const tripTables = [
                'trips',
                'trip_orders'
            ];
            for (const table of tripTables) {
                try {
                    await conn.query(`TRUNCATE TABLE ${table}`);
                } catch (e) {
                    console.warn(`Warning: Could not truncate trip table ${table}`, e.message);
                }
            }
            // If orders are NOT cleared, update order's trip_id reference to NULL
            if (clear_orders !== '1') {
                try {
                    await conn.query('UPDATE orders SET trip_id = NULL');
                } catch (e) {
                    console.warn('Warning: Could not clear trip_id in orders', e.message);
                }
            }
            // If expenses are NOT cleared, update expense's trip_id reference to NULL
            if (clear_expenses !== '1') {
                try {
                    await conn.query('UPDATE expenses SET trip_id = NULL');
                } catch (e) {
                    console.warn('Warning: Could not clear trip_id in expenses', e.message);
                }
            }
            // Reset space bookings' trip_id references to NULL
            try {
                await conn.query('UPDATE space_bookings SET trip_id = NULL');
            } catch (e) {
                console.warn('Warning: Could not clear trip_id in space_bookings', e.message);
            }

            clearedItems.push('ข้อมูลรอบรถ');
        }

        // 5. Clear Orders
        if (clear_orders === '1') {
            await conn.query('UPDATE ledger_entries SET order_id = NULL WHERE order_id IS NOT NULL');
            const orderTables = [
                'orders',
                'order_status_logs',
                'order_flags',
                'dispatch_assignments',
                'branch_deliveries',
                'delivery_events',
                'trip_orders',
                'branch_revenue'
            ];
            for (const table of orderTables) {
                try {
                    await conn.query(`TRUNCATE TABLE ${table}`);
                } catch (e) {
                    console.warn(`Warning: Could not truncate order table ${table}`, e.message);
                }
            }
            // Clean up order references in other tables
            try {
                await conn.query('UPDATE partner_quotations SET order_id = NULL');
            } catch (e) {
                console.warn('Warning: Could not clear order_id in partner_quotations', e.message);
            }
            try {
                await conn.query('UPDATE crm_cases SET related_order_id = NULL');
            } catch (e) {
                console.warn('Warning: Could not clear related_order_id in crm_cases', e.message);
            }

            clearedItems.push('ข้อมูลออเดอร์');
        }



        let msg = 'ล้างข้อมูลการทดสอบที่เลือกสำเร็จ: ' + clearedItems.join(', ');
        if (clear_orders === '1' && clear_payments !== '1') {
            msg += ' (หมายเหตุ: ลบยอดเงินชำระ & COD อัตโนมัติเนื่องจากอิงตามออเดอร์ที่ถูกลบ)';
        }

        req.session.flash = { type: 'success', message: msg };
        res.redirect('/settings/rates');

    } catch (err) {
        console.error('Clear Test Data Error:', err);
        
        req.session.flash = { type: 'error', message: 'เกิดข้อผิดพลาดในการล้างข้อมูล: ' + err.message };
        res.redirect('/settings/rates');
    } finally {
        if (conn) {
            try {
                await conn.query('SET FOREIGN_KEY_CHECKS = 1');
                conn.release();
            } catch {
                conn.destroy();
            }
        }
    }
}

// ─── Company Profile ─────────────────────────────────────────────────────────

export async function updateCompanyProfile(req, res) {
    const userId = req.session.user?.id || null;
    try {
        // รับ fields ทั้งสองฝั่ง (TH + LA) + shared
        const allowed = [
            'company_name',    'company_address',    'company_phone',    'company_tax_id',    'company_email',
            'company_name_th', 'company_address_th', 'company_phone_th', 'company_tax_id_th', 'company_email_th',
            'company_name_la', 'company_address_la', 'company_phone_la', 'company_tax_id_la', 'company_email_la',
        ];
        for (const key of allowed) {
            if (key in req.body) {
                await pool.query(
                    'INSERT INTO company_settings (setting_key, setting_value, updated_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value), updated_by=VALUES(updated_by)',
                    [key, req.body[key] ?? '', userId]
                );
            }
        }
        req.session.flash = { type: 'success', message: '✅ บันทึกข้อมูลบริษัทเรียบร้อยแล้ว / ບັນທຶກຂໍ້ມູນສຳເລັດ' };
        res.redirect('/settings/member#company');
    } catch (err) {
        console.error('[COMPANY] updateCompanyProfile error:', err);
        req.session.flash = { type: 'error', message: 'เกิดข้อผิดพลาด: ' + err.message };
        res.redirect('/settings/member#company');
    }
}

/**
 * POST /settings/purchase-agent
 *
 * The buy-on-behalf service fee: MAX(minimum, product cost × percent). Both
 * numbers already drove every quote and the customer estimator, but nothing in
 * the app could change them — they existed only in the seed script, so the
 * owner could not run a launch promotion without editing the database.
 */
export async function updatePurchaseAgentSettings(req, res) {
    const userId = req.session.user?.id || null;
    const back = '/settings/member#purchaseAgent';

    // Blank is rejected rather than treated as zero: "I left it empty" and "I am
    // making it free" are different intentions and must not be guessed at.
    const read = (raw, label, max) => {
        if (raw === undefined || raw === null || String(raw).trim() === '') {
            throw new Error(`กรุณากรอก${label}`);
        }
        const value = Number(raw);
        if (!Number.isFinite(value) || value < 0) throw new Error(`${label}ต้องเป็นตัวเลขไม่ติดลบ`);
        if (max !== undefined && value > max) throw new Error(`${label}ต้องไม่เกิน ${max}`);
        return value;
    };

    try {
        const feeMin = read(req.body.fee_min_lak, 'ค่าบริการขั้นต่ำ');
        const feePct = read(req.body.fee_pct, 'เปอร์เซ็นต์ค่าบริการ', 100);

        for (const [key, value] of [
            ['purchase_agent_fee_min_lak', String(feeMin)],
            ['purchase_agent_fee_pct', String(feePct)],
        ]) {
            await pool.query(
                'INSERT INTO company_settings (setting_key, setting_value, updated_by) VALUES (?, ?, ?) '
                + 'ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value), updated_by=VALUES(updated_by)',
                [key, value, userId]
            );
        }

        req.session.flash = {
            type: 'success',
            message: feeMin === 0 && feePct === 0
                ? '✅ บันทึกแล้ว — เปิดโปรโมชั่นฟรีค่าบริการสั่งซื้อแทน'
                : `✅ บันทึกแล้ว — ค่าบริการ: ขั้นต่ำ ${feeMin.toLocaleString('en-US')} LAK หรือ ${feePct}% แล้วแต่จำนวนใดมากกว่า`,
        };
        res.redirect(back);
    } catch (err) {
        console.error('[Settings] updatePurchaseAgentSettings:', err.message);
        req.session.flash = { type: 'error', message: err.message };
        res.redirect(back);
    }
}

export async function uploadCompanyLogo(req, res) {
    const userId  = req.session.user?.id || null;
    const logoKey = req.body.logo_target === 'la' ? 'company_logo_la' : 'company_logo';
    try {
        if (!req.file) {
            req.session.flash = { type: 'error', message: 'กรุณาเลือกไฟล์รูปโลโก้' };
            return res.redirect('/settings/member#company');
        }
        const logoUrl = '/uploads/logo/' + req.file.filename;
        await pool.query(
            'INSERT INTO company_settings (setting_key, setting_value, updated_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value), updated_by=VALUES(updated_by)',
            [logoKey, logoUrl, userId]
        );
        // Ensure the key exists in DB for first-time LA logo
        if (logoKey === 'company_logo_la') {
            await pool.query(
                'INSERT IGNORE INTO company_settings (setting_key, setting_value) VALUES (?, ?)',
                ['company_logo_la', logoUrl]
            );
        }
        req.session.flash = { type: 'success', message: '✅ อัปโหลดโลโก้เรียบร้อยแล้ว' };
        res.redirect('/settings/member#company');
    } catch (err) {
        console.error('[COMPANY] uploadCompanyLogo error:', err);
        req.session.flash = { type: 'error', message: 'เกิดข้อผิดพลาด: ' + err.message };
        res.redirect('/settings/member#company');
    }
}

// ─── Prohibited / restricted goods ────────────────────────────────────────────
// Customs practice changes, and the person who learns it is at the counter, not
// at a keyboard with a deploy pipeline. The list is data, editable here, so a
// correction reaches customers the same day.

export async function showProhibitedItems(req, res) {
    try {
        const items = await listAllProhibitedItems();
        const flash = req.session.flash;
        delete req.session.flash;
        res.render('settings/prohibited', {
            user: req.session.user,
            title: 'ของที่รับ / ไม่รับ',
            banned: items.filter(i => i.category === 'BANNED'),
            askFirst: items.filter(i => i.category === 'ASK_FIRST'),
            flash,
        });
    } catch (err) {
        console.error('[Settings] showProhibitedItems:', err);
        res.status(500).send(err.message);
    }
}

export async function createProhibitedItem(req, res) {
    const { category, label_th, label_lo, note_th, note_lo, sort_order } = req.body;
    try {
        if (!['BANNED', 'ASK_FIRST'].includes(category)) {
            throw new Error('หมวดหมู่ไม่ถูกต้อง');
        }
        if (!label_th?.trim() || !label_lo?.trim()) {
            // Both languages are required because a customer reading in Lao must
            // never be shown a blank where a restriction should be.
            throw new Error('ต้องกรอกชื่อรายการทั้งภาษาไทยและภาษาลาว');
        }
        await pool.query(
            `INSERT INTO prohibited_items
               (category, label_th, label_lo, note_th, note_lo, sort_order)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [
                category, label_th.trim(), label_lo.trim(),
                note_th?.trim() || null, note_lo?.trim() || null,
                Number(sort_order) || 0,
            ]
        );
        invalidateProhibitedItemsCache();
        req.session.flash = { type: 'success', message: 'เพิ่มรายการแล้ว' };
    } catch (err) {
        req.session.flash = { type: 'error', message: err.message };
    }
    res.redirect('/settings/member#prohibited');
}

export async function updateProhibitedItem(req, res) {
    const { id } = req.params;
    const { label_th, label_lo, note_th, note_lo, sort_order, active } = req.body;
    try {
        if (!label_th?.trim() || !label_lo?.trim()) {
            throw new Error('ต้องกรอกชื่อรายการทั้งภาษาไทยและภาษาลาว');
        }
        await pool.query(
            `UPDATE prohibited_items
                SET label_th = ?, label_lo = ?, note_th = ?, note_lo = ?,
                    sort_order = ?, active = ?
              WHERE id = ?`,
            [
                label_th.trim(), label_lo.trim(),
                note_th?.trim() || null, note_lo?.trim() || null,
                Number(sort_order) || 0, active ? 1 : 0, id,
            ]
        );
        invalidateProhibitedItemsCache();
        req.session.flash = { type: 'success', message: 'บันทึกแล้ว' };
    } catch (err) {
        req.session.flash = { type: 'error', message: err.message };
    }
    res.redirect('/settings/member#prohibited');
}

export async function deleteProhibitedItem(req, res) {
    try {
        await pool.query('DELETE FROM prohibited_items WHERE id = ?', [req.params.id]);
        invalidateProhibitedItemsCache();
        req.session.flash = { type: 'success', message: 'ลบรายการแล้ว' };
    } catch (err) {
        req.session.flash = { type: 'error', message: err.message };
    }
    res.redirect('/settings/member#prohibited');
}

// ─── Customer proof ───────────────────────────────────────────────────────────
// Photos and words customers sent us. Nothing here is invented, and nothing
// reaches a public page without recorded permission — publishing someone who
// never agreed would damage the exact trust this feature exists to build.

export async function showTestimonials(req, res) {
    try {
        const rows = await listAllTestimonials();
        const flash = req.session.flash;
        delete req.session.flash;
        res.render('settings/testimonials', {
            user: req.session.user,
            title: 'หลักฐานจากลูกค้า',
            rows,
            flash,
        });
    } catch (err) {
        console.error('[Settings] showTestimonials:', err);
        res.status(500).send(err.message);
    }
}

/** Consent is resolved here, not trusted from whatever the form posted. */
function consentFields(req, existing = null) {
    const given = req.body.consent_given ? 1 : 0;
    if (!given) return { given: 0, note: null, by: null, at: null };
    // Keep the original attribution once consent has been recorded — re-saving
    // the row must not rewrite who obtained it or when.
    if (existing?.consent_given) {
        return {
            given: 1,
            note: req.body.consent_note?.trim() || existing.consent_note,
            by: existing.consent_by,
            at: existing.consent_at,
        };
    }
    return {
        given: 1,
        note: req.body.consent_note?.trim() || null,
        by: req.session.user?.id ?? null,
        at: new Date(),
    };
}

export async function createTestimonial(req, res) {
    try {
        const { display_name, message, source_ref, sort_order, status } = req.body;
        if (!display_name?.trim()) throw new Error('ต้องระบุชื่อที่จะแสดง');

        const consent = consentFields(req);
        // Published without consent is the one combination that must never
        // persist, so it is downgraded here rather than rejected — the staff
        // member keeps their typing and sees why it stayed a draft.
        const safeStatus = consent.given && status === 'published' ? 'published' : 'draft';

        await pool.query(
            `INSERT INTO testimonials
               (display_name, message, photo_path, source_ref,
                consent_given, consent_note, consent_by, consent_at, status, sort_order)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                display_name.trim(), message?.trim() || null,
                req.file ? '/uploads/testimonials/' + req.file.filename : null,
                source_ref?.trim() || null,
                consent.given, consent.note, consent.by, consent.at,
                safeStatus, Number(sort_order) || 0,
            ]
        );
        invalidateTestimonialsCache();
        req.session.flash = safeStatus === 'published'
            ? { type: 'success', message: 'เพิ่มและเผยแพร่แล้ว' }
            : { type: 'success', message: 'บันทึกเป็นฉบับร่าง — ต้องยืนยันว่าขออนุญาตลูกค้าแล้วจึงเผยแพร่ได้' };
    } catch (err) {
        req.session.flash = { type: 'error', message: err.message };
    }
    res.redirect('/settings/member#testimonials');
}

export async function updateTestimonial(req, res) {
    const { id } = req.params;
    try {
        const [[existing]] = await pool.query('SELECT * FROM testimonials WHERE id = ?', [id]);
        if (!existing) throw new Error('ไม่พบรายการนี้');

        const { display_name, message, source_ref, sort_order, status } = req.body;
        if (!display_name?.trim()) throw new Error('ต้องระบุชื่อที่จะแสดง');

        const consent = consentFields(req, existing);
        const safeStatus = consent.given && status === 'published' ? 'published'
            : status === 'hidden' ? 'hidden' : 'draft';

        await pool.query(
            `UPDATE testimonials
                SET display_name = ?, message = ?, source_ref = ?,
                    consent_given = ?, consent_note = ?, consent_by = ?, consent_at = ?,
                    status = ?, sort_order = ?
                    ${req.file ? ', photo_path = ?' : ''}
              WHERE id = ?`,
            req.file
                ? [display_name.trim(), message?.trim() || null, source_ref?.trim() || null,
                   consent.given, consent.note, consent.by, consent.at,
                   safeStatus, Number(sort_order) || 0,
                   '/uploads/testimonials/' + req.file.filename, id]
                : [display_name.trim(), message?.trim() || null, source_ref?.trim() || null,
                   consent.given, consent.note, consent.by, consent.at,
                   safeStatus, Number(sort_order) || 0, id]
        );
        invalidateTestimonialsCache();
        req.session.flash = { type: 'success', message: 'บันทึกแล้ว' };
    } catch (err) {
        req.session.flash = { type: 'error', message: err.message };
    }
    res.redirect('/settings/member#testimonials');
}

export async function deleteTestimonial(req, res) {
    try {
        await pool.query('DELETE FROM testimonials WHERE id = ?', [req.params.id]);
        invalidateTestimonialsCache();
        req.session.flash = { type: 'success', message: 'ลบแล้ว' };
    } catch (err) {
        req.session.flash = { type: 'error', message: err.message };
    }
    res.redirect('/settings/member#testimonials');
}

// ─── Home promo banner ────────────────────────────────────────────────────────
// The 16:9 image on the portal home page, linking to the online product
// catalogue. Stored as a company setting so marketing can swap it for a
// campaign without a deploy.

export async function uploadHomeBanner(req, res) {
    try {
        if (!req.file) throw new Error('กรุณาเลือกไฟล์รูปแบนเนอร์');
        await pool.query(
            `INSERT INTO company_settings (setting_key, setting_value, updated_by)
             VALUES ('home_banner_path', ?, ?)
             ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by)`,
            ['/uploads/banner/' + req.file.filename, req.session.user?.id ?? null]
        );
        req.session.flash = { type: 'success', message: 'อัปเดตแบนเนอร์หน้าแรกแล้ว' };
    } catch (err) {
        req.session.flash = { type: 'error', message: err.message };
    }
    res.redirect('/settings/member#banner');
}

export async function removeHomeBanner(req, res) {
    try {
        // Clearing the value rather than deleting the row keeps the setting's
        // history (and updated_by) intact; the home page treats empty as absent.
        await pool.query(
            `UPDATE company_settings SET setting_value = '', updated_by = ?
              WHERE setting_key = 'home_banner_path'`,
            [req.session.user?.id ?? null]
        );
        req.session.flash = { type: 'success', message: 'เอาแบนเนอร์ออกแล้ว' };
    } catch (err) {
        req.session.flash = { type: 'error', message: err.message };
    }
    res.redirect('/settings/member#banner');
}

// ─── Horoscope banner (same pattern as the home banner, linking to
// /member/horoscope instead of /online) ────────────────────────────────────

export async function uploadHoroscopeBanner(req, res) {
    try {
        if (!req.file) throw new Error('กรุณาเลือกไฟล์รูปแบนเนอร์');
        await pool.query(
            `INSERT INTO company_settings (setting_key, setting_value, updated_by)
             VALUES ('horoscope_banner_path', ?, ?)
             ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by)`,
            ['/uploads/banner/' + req.file.filename, req.session.user?.id ?? null]
        );
        req.session.flash = { type: 'success', message: 'อัปเดตแบนเนอร์ดูดวงแล้ว' };
    } catch (err) {
        req.session.flash = { type: 'error', message: err.message };
    }
    res.redirect('/settings/member#banner');
}

export async function removeHoroscopeBanner(req, res) {
    try {
        await pool.query(
            `UPDATE company_settings SET setting_value = '', updated_by = ?
              WHERE setting_key = 'horoscope_banner_path'`,
            [req.session.user?.id ?? null]
        );
        req.session.flash = { type: 'success', message: 'เอาแบนเนอร์ดูดวงออกแล้ว' };
    } catch (err) {
        req.session.flash = { type: 'error', message: err.message };
    }
    res.redirect('/settings/member#banner');
}

// ─── Corner popup (floating bottom-right image on every customer page) ───────

export async function savePopup(req, res) {
    const userId = req.session.user?.id ?? null;
    try {
        if (req.file) {
            await pool.query(
                `INSERT INTO company_settings (setting_key, setting_value, updated_by)
                 VALUES ('popup_image_path', ?, ?)
                 ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by)`,
                ['/uploads/popup/' + req.file.filename, userId]
            );
        }
        await pool.query(
            `INSERT INTO company_settings (setting_key, setting_value, updated_by)
             VALUES ('popup_link_url', ?, ?)
             ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by)`,
            [(req.body.popup_link_url || '').trim(), userId]
        );
        req.session.flash = { type: 'success', message: 'บันทึกป๊อปอัปเรียบร้อยแล้ว' };
    } catch (err) {
        req.session.flash = { type: 'error', message: err.message };
    }
    res.redirect('/settings/member#popup');
}

export async function removePopup(req, res) {
    try {
        await pool.query(
            `UPDATE company_settings SET setting_value = '', updated_by = ?
              WHERE setting_key IN ('popup_image_path', 'popup_link_url')`,
            [req.session.user?.id ?? null]
        );
        req.session.flash = { type: 'success', message: 'เอาป๊อปอัปออกแล้ว' };
    } catch (err) {
        req.session.flash = { type: 'error', message: err.message };
    }
    res.redirect('/settings/member#popup');
}

// ─── Member-facing UI settings hub ─────────────────────────────────────────
// Everything a customer eventually sees (rates, FX, home banner, company
// profile, prohibited items, testimonials, online products, shops
// directory) collected into one page instead of scattered across a
// multi-tab settings page, two standalone pages, and two unrelated admin
// sections. Reuses the exact same queries each individual show*/adminList*
// controller already runs — no new business logic, just gathered in one
// pass so every tab has its data on first paint.
export async function showMemberSettings(req, res) {
    try {
        const [
            [rates],
            [fxRates],
            company,
            prohibitedItems,
            testimonialRows,
            [products],
            [shops],
        ] = await Promise.all([
            pool.query('SELECT * FROM shipping_rates WHERE active = 1 ORDER BY max_weight ASC'),
            pool.query(
                'SELECT er.*, u.username AS set_by_name FROM exchange_rates er LEFT JOIN users u ON u.id = er.set_by ORDER BY er.created_at DESC LIMIT 20'
            ),
            getCompanySettings(),
            listAllProhibitedItems(),
            listAllTestimonials(),
            pool.query('SELECT * FROM online_products ORDER BY sort_order ASC, id DESC'),
            pool.query(
                `SELECT s.*,
                        COUNT(r.id) AS total_reviews,
                        COUNT(CASE WHEN r.status = 'pending' THEN 1 END) AS pending_reviews
                 FROM directory_shops s
                 LEFT JOIN shop_reviews r ON r.shop_id = s.id
                 GROUP BY s.id
                 ORDER BY s.sort_order ASC, s.id DESC`
            ),
        ]);

        const flash = req.session.flash;
        delete req.session.flash;

        res.render('settings/member', {
            user: req.session.user,
            title: 'ตั้งค่าหน้า Member',
            rates,
            fxRates,
            company,
            banned: prohibitedItems.filter(i => i.category === 'BANNED'),
            askFirst: prohibitedItems.filter(i => i.category === 'ASK_FIRST'),
            testimonialRows,
            products,
            shops,
            flash,
        });
    } catch (err) {
        console.error('[Settings] showMemberSettings:', err);
        res.status(500).send('Error loading member settings');
    }
}

import { normalizeRole } from '../middleware/auth.js';
import bcrypt from 'bcryptjs';
import pool from '../config/db.js';
import { withTransaction } from '../services/orderWorkflowService.js';

/** Roles that can be assigned via the Create User form */
const ALLOWED_CREATE_ROLES = new Set([
  'owner', 'accounting',
  'staff', 'dispatcher', 'warehouse_th', 'warehouse_la',
  'customs', 'finance', 'manager', 'branch_operator', 'rider',
  'customer_service', 'driver_support', 'admin',
  'crm_admin', 'crm_supervisor', 'crm_agent', 'sales_agent',
  'logistics_support', 'finance_support'
]);

const MIN_PASSWORD_LENGTH = 8;

// ─── List ─────────────────────────────────────────────────────────────────────

export async function index(req, res) {
  try {
    const [users] = await pool.query(
      `SELECT u.id, u.username, u.role, u.name, u.phone, u.status, u.created_at,
              u.branch_id, b.name AS branch_name
       FROM users u LEFT JOIN branches b ON b.id=u.branch_id
       ORDER BY u.status ASC, u.created_at DESC`
    );
    const [branches] = await pool.query("SELECT id, branch_code, name FROM branches WHERE status='active' ORDER BY name");
    res.render('users/index', {
      users: users.map(u => ({...u, role: normalizeRole(u.role) || ''})),
      user: req.session.user,
      title: 'จัดการผู้ใช้งาน',
      allowedRoles: [...ALLOWED_CREATE_ROLES].filter(r => r !== 'owner' || req.session.user.role === 'owner'),
      branches,
      error: null,
    });
  } catch (err) {
    console.error('[Users.index]', err);
    res.status(500).send('Error loading users');
  }
}

// ─── Create ───────────────────────────────────────────────────────────────────

export async function create(req, res) {
  const { username, password, name, role, phone, branch_id } = req.body;

  // Input validation
  if (![username,password,name].every(v => typeof v === 'string' && v.trim()) || (phone != null && typeof phone !== 'string')) {
    req.session.flash = { type: 'error', message: 'กรุณากรอกข้อมูลให้ครบถ้วน' };
    return res.redirect('/users');
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    req.session.flash = {
      type: 'error',
      message: `รหัสผ่านต้องมีอย่างน้อย ${MIN_PASSWORD_LENGTH} ตัวอักษร`,
    };
    return res.redirect('/users');
  }

  // Role whitelist — prevent invalid roles
  if (!ALLOWED_CREATE_ROLES.has(role)) return fail(req,res,'??????????????????????????');
  const safeRole = role;
  const branchRequired = ['branch_operator', 'rider'].includes(safeRole);
  const branchId = branch_id ? Number(branch_id) : null;
  if ((branchRequired || branch_id) && (!Number.isInteger(branchId) || branchId <= 0)) {
    req.session.flash = { type: 'error', message: 'Role นี้ต้องเลือกสาขา' };
    return res.redirect('/users');
  }
  if (safeRole === 'rider' && !phone?.trim()) {
    req.session.flash = { type: 'error', message: 'Rider ต้องระบุเบอร์โทร' };
    return res.redirect('/users');
  }

  // Only the owner can create another 'owner' account (system owner).
  const creatorRole = req.session.user?.role;
  if (safeRole === 'owner' && creatorRole !== 'owner') {
    req.session.flash = { type: 'error', message: 'เฉพาะเจ้าของระบบ (Owner) เท่านั้นที่สร้างบัญชี Owner ได้' };
    return res.redirect('/users');
  }
  // Only owner/admin can create 'manager' or 'admin' accounts
  if (['admin', 'manager'].includes(safeRole) && !['owner', 'admin'].includes(creatorRole)) {
    req.session.flash = { type: 'error', message: `เฉพาะ Owner/Admin เท่านั้นที่สามารถสร้างบัญชี ${safeRole} ได้` };
    return res.redirect('/users');
  }

  try {
    const passwordHash = await bcrypt.hash(password, 12); // cost=12 (not 10)
    await withTransaction(async (conn) => {
      const [[actor]]=await conn.query("SELECT role FROM users WHERE id=? AND status='active' FOR UPDATE",[req.session.user.id]);
      if (!actor || actor.role!==creatorRole || !['owner','admin'].includes(actor.role)) throw new Error('Permission denied');
      if (branchId) {
        const [[branch]] = await conn.query("SELECT id FROM branches WHERE id=? AND status='active'", [branchId]);
        if (!branch) throw new Error('ไม่พบสาขาที่เลือก');
      }
      const [result] = await conn.query(
        `INSERT INTO users (username, password_hash, name, phone, role, status, branch_id)
         VALUES (?, ?, ?, ?, ?, 'active', ?)`,
        [username.trim(), passwordHash, name.trim(), phone?.trim() || null, safeRole, branchId]
      );
      const [[saved]]=await conn.query('SELECT role FROM users WHERE id=?',[result.insertId]);
      if (saved?.role!==safeRole) throw new Error('Role schema mismatch');
      await conn.query("INSERT INTO user_access_history(actor_id,user_id,action,new_role,new_status) VALUES(?,?,'create',?,'active')",[req.session.user.id,result.insertId,safeRole]);
      if (safeRole === 'rider') {
        await conn.query(
          `INSERT INTO riders (user_id, branch_id, name, phone, vehicle_type)
           VALUES (?, ?, ?, ?, 'motorcycle')`,
          [result.insertId, branchId, name.trim(), phone.trim()]
        );
      }
    });
    req.session.flash = { type: 'success', message: `เพิ่มผู้ใช้ ${username} เรียบร้อย (role: ${safeRole})` };
    res.redirect('/users');
  } catch (err) {
    console.error('[Users.create]', err.code);
    req.session.flash = {
      type: 'error',
      message: err.code === 'ER_DUP_ENTRY' ? `Username "${username}" มีอยู่แล้ว` : 'เกิดข้อผิดพลาด',
    };
    res.redirect('/users');
  }
}

// ─── Reset Password ───────────────────────────────────────────────────────────

export async function resetPassword(req, res) {
  const { new_password } = req.body;

  if (typeof new_password !== 'string' || new_password.length < MIN_PASSWORD_LENGTH) {
    req.session.flash = {
      type: 'error',
      message: `รหัสผ่านต้องมีอย่างน้อย ${MIN_PASSWORD_LENGTH} ตัวอักษร`,
    };
    return res.redirect('/users');
  }

  return change(req,res,'reset',new_password);
}

function fail(req,res,message) {
  req.session.flash={type:'error',message};
  return res.redirect('/users');
}

export const update=(req,res)=>change(req,res,'edit');
export const destroy=(req,res)=>change(req,res,'disable');

async function change(req,res,action,password) {
  const actor=req.session.user;
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id)||id<1) return fail(req,res,'ไม่พบผู้ใช้');
  if(action!=='reset' && Number(actor.id)===id) return fail(req,res,'ไม่สามารถเปลี่ยนสิทธิ์หรือปิดบัญชีตัวเอง');
  const reject=message=>{throw Object.assign(new Error(message),{notice:message})};
  try {
    const hash=action==='reset'?await bcrypt.hash(password,12):null;
    await withTransaction(async conn=>{
      const [[operator]]=await conn.query("SELECT role FROM users WHERE id=? AND status='active' FOR UPDATE",[actor.id]);
      const owner=operator?.role==='owner';
      if(!owner && (operator?.role!=='admin'||action==='edit')) reject('ไม่มีสิทธิ์ดำเนินการ');
      const [[u]]=await conn.query('SELECT id, role, status, branch_id, name, phone FROM users WHERE id=? FOR UPDATE',[id]);
      if(!u) reject('ไม่พบผู้ใช้');
      if(!owner && (!u.role || u.role==='owner')) reject('เฉพาะเจ้าของระบบเท่านั้น');
      let role=u.role,status=u.status;
      if(action==='reset') {
        await conn.query('UPDATE users SET password_hash=? WHERE id=?',[hash,id]);
      } else {
        let {name,phone,branch_id:branch}=u;
        if(action==='edit'){
          const b=req.body;
          role=b.role;
          status=b.status;
          if(!ALLOWED_CREATE_ROLES.has(role) || (role==='owner')!==(u.role==='owner')) reject('เลือกสิทธิ์ให้ถูกต้อง ห้ามเปลี่ยนสถานะเจ้าของระบบ');
          if(!['active','inactive'].includes(status)) reject('เลือกสถานะให้ถูกต้อง');
          if(typeof b.name!=='string'||!b.name.trim()||typeof b.phone!=='string'||typeof b.branch_id!=='string') reject('ข้อมูลไม่ครบ');
          name=b.name.trim(); phone=b.phone.trim()||null;
          branch=b.branch_id===''?null:Number(b.branch_id);
          if(branch!==null){
            if(!Number.isSafeInteger(branch)||branch<1) reject('สาขาไม่ถูกต้อง');
            const [[found]]=await conn.query("SELECT id FROM branches WHERE id=? AND status='active'",[branch]);
            if(!found) reject('ไม่พบสาขาที่เปิดใช้งาน');
          }
          if(role==='branch_operator'&&!branch) reject('กรุณาเลือกสาขา');
          if(role==='rider'&&!phone) reject('ไรเดอร์ต้องมีเบอร์โทร');
        } else status='inactive';
        const [[rider]]=await conn.query('SELECT id,status FROM riders WHERE user_id=? FOR UPDATE',[id]);
        if(rider?.status==='busy' && (role==='rider'||u.role==='rider')) reject('ไรเดอร์มีงานค้าง กรุณาตรวจสอบงานก่อน');
        if(role==='rider'){
          if(!rider && !branch) reject('กรุณาเลือกสาขาสำหรับไรเดอร์ใหม่');
          if(rider) await conn.query('UPDATE riders SET name=?,phone=?,branch_id=?,status=? WHERE user_id=?',[name,phone,branch,status,id]);
          else await conn.query("INSERT INTO riders(user_id,name,phone,branch_id,status,vehicle_type) VALUES(?,?,?,?,?,'motorcycle')",[id,name,phone,branch,status]);
        }else if(rider) await conn.query("UPDATE riders SET status='inactive' WHERE user_id=?",[id]);
        await conn.query("UPDATE users SET name=?,phone=?,branch_id=?,role=?,status=?,deactivated_at=IF(?='active',NULL,COALESCE(deactivated_at,NOW())) WHERE id=?",[name,phone,branch,role,status,status,id]);
      }
      const [[saved]]=await conn.query('SELECT role,status FROM users WHERE id=?',[id]);
      if(saved.role!==role || saved.status!==status) reject('??????????????????????????? ??????????????????');
      await conn.query('INSERT INTO user_access_history(actor_id,user_id,action,old_role,new_role,old_status,new_status) VALUES(?,?,?,?,?,?,?)',[actor.id,id,action,u.role,role,u.status,status]);
      await conn.query("DELETE FROM sessions WHERE JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(data),data,'{}'),'$.user.id'))=?",[String(id)]);
    });
    req.session.flash={type:'success',message:'บันทึกแล้ว ผู้ใช้ต้องเข้าสู่ระบบใหม่'};
    return res.redirect('/users');
  } catch(e) {
    if(!e.notice) console.error('[users.change]',e.code);
    return fail(req,res,e.notice || (e.code==='ER_NO_SUCH_TABLE'?'กรุณาตรวจโครงสร้างฐานและติดตั้ง user_access_history.sql':'บันทึกไม่ได้ กรุณาตรวจสอบข้อมูล'));
  }
}

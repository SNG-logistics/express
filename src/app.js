// NOTE: dotenv is loaded by src/config/db.js via 'import dotenv/config'
// which is evaluated before this file's code runs (ESM module hoisting).

import express from 'express';
import session from 'express-session';
import { portalHosts, createSessions } from './middleware/portalHosts.js';
import MySQLStoreFactory from 'express-mysql-session';
import helmet from 'helmet';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import expressLayouts from 'express-ejs-layouts';
import csrf from 'csurf';

import authRoutes from './routes/auth.js';
import {slip} from './controllers/books053.js';
import {fundingSources} from './constants/finance.js'
import {financeGuard,permissions} from './middleware/financePolicy.js'
import {requireLogin} from './middleware/auth.js';
import dashboardRoutes from './routes/dashboard.js';
import orderRoutes from './routes/orders.js';
import scannerRoutes from './routes/scanner.js';
import tripRoutes from './routes/trips.js';
import customsRoutes from './routes/customs.js';
import codRoutes from './routes/cod.js';
import billingRoutes from './routes/billing.js';
import customersRoutes from './routes/customers.js';
import usersRoutes from './routes/users.js';
import branchRoutes from './routes/branches.js';
import dispatchRoutes from './routes/dispatch.js';
import whatsappRoutes from './routes/whatsapp.js'; // Enabled WhatsApp
import settingsRoutes from './routes/settings.js';
import partnerRoutes from './routes/partner.js';
import accountingRoutes from './routes/accounting.js';
import expensesRoutes from './routes/expenses.js';
import spaceBookingRoutes from './routes/spaceBooking.js';
import riderRoutes from './routes/rider.js';
import riderAdminRoutes from './routes/riders.js';
import crmRoutes from './routes/crm.js';           // ─ Omnichannel CRM
import webhookRoutes from './routes/webhooks.js';   // ─ FB + LINE webhooks (public)
import webhookSimRoutes from './routes/webhookSim.js'; // ─ Dev simulator (blocked in prod)
import { setIo } from './services/channelService.js'; // ─ Socket.io ref
import { startSlaChecker } from './services/automationService.js'; // ─ SLA engine
import { startNotificationWorker } from './services/notificationService.js';
import { createServer } from 'http';                // ─ Socket.io needs raw http server
import { Server as SocketIO } from 'socket.io';    // ─ Real-time CRM inbox
import * as tracking from './controllers/trackingController.js';
import publicRoutes from './routes/public.js';
import memberRoutes from './routes/member.js';
import { memberRoot } from './controllers/memberController.js';
import shopsDirectoryRoutes from './routes/shopsDirectory.js';
import onlineProductsRoutes from './routes/onlineProducts.js';
import horoscopeRoutes from './routes/horoscope.js';

import { i18nMiddleware } from './middleware/i18n.js';
import { themeMiddleware } from './middleware/theme.js';
import pool from './config/db.js';
const localOnly = process.env.NODE_ENV === 'development' && process.env.SNG_LOCAL_ONLY === '1';
if (localOnly) {
  if (!['localhost','127.0.0.1','::1'].includes(process.env.DB_HOST || '127.0.0.1')) {
    throw new Error('SNG_LOCAL_ONLY requires a local DB_HOST');
  }
  const { waitLocalDb } = await import('./config/waitLocalDb.js');
  await waitLocalDb(pool);
}
import { getCompanySettings } from './services/companySettingsService.js';
import { companyPhone, companyEmail, telHref } from './utils/companyContact.js';

// ─── DB Init (idempotent table guard) ───────────────────────────────────────
async function initDb() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS shipping_rates (
          id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
          name VARCHAR(100) NOT NULL,
          max_weight DECIMAL(10,2) NOT NULL,
          max_dimension INT NOT NULL DEFAULT 0 COMMENT 'Sum of W+L+H in cm',
          price DECIMAL(10,2) NOT NULL,
          active TINYINT(1) NOT NULL DEFAULT 1,
          created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    // Guard: ensure cod_settlements.order_id has a UNIQUE key
    await pool.query(`
      CREATE TABLE IF NOT EXISTS cod_settlements (
          id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
          order_id BIGINT UNSIGNED NOT NULL,
          cod_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
          collected_at TIMESTAMP NULL,
          remitted_at TIMESTAMP NULL,
          remitted_to VARCHAR(180),
          status ENUM('PENDING','COLLECTED','REMITTED') NOT NULL DEFAULT 'PENDING',
          note TEXT,
          created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT fk_cod_order_app FOREIGN KEY (order_id) REFERENCES orders(id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    // Add UNIQUE KEY on cod_settlements.order_id if not already present
    const [indexes] = await pool.query(`
      SELECT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'cod_settlements'
        AND INDEX_NAME = 'uq_cod_order'
      LIMIT 1
    `);
    if (indexes.length === 0) {
      try {
        await pool.query(`ALTER TABLE cod_settlements ADD UNIQUE KEY uq_cod_order (order_id)`);
        console.log('[DB] Added UNIQUE KEY uq_cod_order on cod_settlements.');
      } catch (e) {
        // May fail if duplicate rows already exist — warn, do not crash
        console.warn('[DB] Could not add UNIQUE KEY on cod_settlements:', e.message);
      }
    }

    // Create exchange_rates table (THB <-> LAK)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS exchange_rates (
          id          INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
          pair        VARCHAR(10) NOT NULL DEFAULT 'THB_LAK' COMMENT 'e.g. THB_LAK',
          rate        DECIMAL(12,4) NOT NULL COMMENT 'How many LAK per 1 THB',
          set_by      INT UNSIGNED NULL,
          note        VARCHAR(255) NULL,
          created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    // partner_quotations is defined ONLY by database migrations now
    // (migrate_007 production sync baseline + migrate_029 reconcile +
    // migrate_030 purchase-agent core). The stale inline CREATE TABLE that
    // used to live here was removed — it had drifted from the migration
    // definition (quote_no VARCHAR(30)/no-unique vs VARCHAR(50)/UNIQUE) and
    // acting as a second source of truth could silently recreate a wrong
    // schema on a fresh install. Run `npm run migrate-db` on new deploys.
    // Keep this placeholder comment (initDb must still log completion).

    console.log('[DB] initDb complete.');
  } catch (err) {
    console.error('[DB] initDb error:', err.code, err.message || err.errors?.[0]?.message);
    // Do not crash startup — app may still work for most features
  }
}

// ─── App Setup ───────────────────────────────────────────────────────────────
const app = express();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '../views'));
app.use(expressLayouts);
app.set('layout', 'layouts/main');

// Cache-busting query param for /css/portal.css — without this, any browser
// or intermediate proxy that already cached the file keeps serving stale
// CSS after an edit, since express.static sends no strong cache-invalidation
// signal on its own. Derived from the file's own mtime so it updates itself
// on every edit with no manual version bump required.
try {
  app.locals.assetVersion = fs.statSync(path.join(__dirname, '../public/css/portal.css')).mtimeMs.toString(36);
} catch {
  app.locals.assetVersion = Date.now().toString(36);
}

// ─── Force UTF-8 charset on all HTML responses ────────────────────────────────
app.use((_req, res, next) => {
  res.charset = 'utf-8';
  next();
});


// ─── Security Headers ───────────────────────────────────────────────────────
app.use(helmet({
  // Keep Origin on same-site form POSTs without sharing referrers across hosts.
  referrerPolicy: { policy: 'same-origin' },
  contentSecurityPolicy: false,  // EJS inline scripts; enable when migrating to external JS
  crossOriginEmbedderPolicy: false, // allow image loading
}));

// ─── Webhook routes FIRST (before body-parser consumes stream) ─────────────
// LINE/FB webhooks need raw body for signature verify — must be before express.json
const portals = portalHosts(process.env);
app.use(portals.route);
app.use((req,res,next) => req.customerPortal ? next() : webhookRoutes(req,res,next));

app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(express.json({ limit: '1mb' }));
const servePublic = express.static(path.join(__dirname, '../public'));
// Existing expense receipts must pass the same staff checks as new evidence.
app.use((req,res,next)=>{
  let pathname;
  try { pathname=path.posix.normalize(decodeURIComponent(req.path).replaceAll('\\','/')); }
  catch { return res.sendStatus(400); }
  if(/^\/uploads\/expenses(?:\/|$)/i.test(pathname)){
    return sessionMiddleware(req,res,(err)=>{
      if(err) return next(err);
      const user=req.session?.user;
      if(!user || !permissions(user).view)
        return res.sendStatus(403);
      res.set({'Cache-Control':'private, no-store','Content-Disposition':'attachment','X-Content-Type-Options':'nosniff'});
      servePublic(req,res,()=>res.sendStatus(404));
    });
  }
  return servePublic(req,res,next);
});


const isProduction = process.env.NODE_ENV === 'production';

// Trust proxy for secure cookies behind Nginx/Plesk
app.set('trust proxy', 1);

// ─── Session Store (MySQL-backed, survives restarts) ────────────────────────
const MySQLStore = MySQLStoreFactory(session);
const sessionStore = new MySQLStore({
  clearExpired: true,
  checkExpirationInterval: 900000, // 15 min
  expiration: 86400000,            // 1 day
  createDatabaseTable: true,
  schema: {
    tableName: 'sessions',
    columnNames: { session_id: 'session_id', expires: 'expires', data: 'data' }
  }
}, pool);

// ─── Session Secret ─────────────────────────────────────────────────────────
const sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret || sessionSecret.startsWith('change_me')) {
  if (isProduction) {
    console.error('[FATAL] SESSION_SECRET is not set or is a placeholder. Refusing to start in production.');
    process.exit(1);
  }
  console.warn('[SECURITY] SESSION_SECRET is not configured — using insecure default for local dev only.');
}

const sessionMiddleware = createSessions(sessionStore, sessionSecret, isProduction);
app.use(sessionMiddleware);
app.use(async (req,res,next) => {
  if (!res.locals.isMemberSubdomain || !req.session.customer) return next();
  try {
    const {id,phone} = req.session.customer;
    const [[account]] = await pool.query(
      "SELECT id FROM customer_accounts WHERE id=? AND phone=? AND status='active' LIMIT 1",
      [id,phone]);
    if (!account || !phone) {
      return req.session.destroy(err => err ? next(err) : res.redirect('/login'));
    }
    next();
  } catch (err) { next(err); }
});

app.use(i18nMiddleware);

// ─── Public portal light/dark theme toggle ───────────────────────────────────
app.use(themeMiddleware);

// ─── Contact-detail helpers ──────────────────────────────────────────────────
// Views pick the phone/email for the language being read rather than reaching
// into company_settings themselves; see src/utils/companyContact.js for why
// that is not a plain property lookup.
app.use((req, res, next) => {
  res.locals.companyPhone = companyPhone;
  res.locals.companyEmail = companyEmail;
  res.locals.telHref = telHref;
  next();
});

// ─── Bottom-right corner popup (customer portal only) ────────────────────────
// Site-wide (rendered from views/customer/layout.ejs, not any one controller),
// so it's computed once here instead of wiring every customer-facing
// controller to fetch it individually. A targeted 2-key query rather than
// the full getCompanySettings() fetch, since this runs on every customer
// request and only 2 of its ~20+ rows are relevant here.
app.use(async (req, res, next) => {
  if (!res.locals.isMemberSubdomain) {
    res.locals.popup = null;
    return next();
  }
  try {
    const [rows] = await pool.query(
      `SELECT setting_key, setting_value FROM company_settings
        WHERE setting_key IN ('popup_image_path', 'popup_link_url')`
    );
    const map = Object.fromEntries(rows.map(r => [r.setting_key, r.setting_value]));
    res.locals.popup = map.popup_image_path
      ? { image: map.popup_image_path, link: map.popup_link_url || null }
      : null;
  } catch (err) {
    console.error('[Popup] lookup failed:', err.message);
    res.locals.popup = null;
  }
  next();
});

// Paths that must NOT be CSRF-protected (JSON APIs / external webhooks)
// Parse bounded finance attachments only after authentication. CSRF then reads the body.
app.post('/accounting/entries',requireLogin,financeGuard.post,slip);
app.post('/accounting/entries/:id/edit',requireLogin,financeGuard.manage,slip);
const CSRF_SKIP = ['/webhooks/', '/dev/webhook-sim/send'];

app.use((req, res, next) => {
  const skip = CSRF_SKIP.some(prefix => req.path.startsWith(prefix));
  if (skip) return next();
  return csrf({
    value: (req) =>
      req.body?._csrf
      || req.query?._csrf
      || req.headers['x-csrf-token']
      || req.headers['x-xsrf-token'],
  })(req, res, next);
});


app.use((req, res, next) => {
  res.locals.csrfToken = typeof req.csrfToken === 'function' ? req.csrfToken() : '';
  res.locals.flash = req.session.flash || null;
  res.locals.portalCurrentUser = req.session.customer || null;
  delete req.session.flash;
  next();
});

app.use((req, res, next) => {
  const user = req.session.user || null;
  const role = user?.role || null;
  const financeAccess=res.locals.financeAccess=permissions(user);
  res.locals.currentUser = user;
  res.locals.title = res.locals.title || 'sng logistics';

  // ── UI gating helpers ─────────────────────────────────────────────────
  // Available in every EJS template as `can.createOrder`, `can.viewCod`, etc.
  // owner = system owner: wildcard, true for every capability.
  const has = (...roles) => role !== null && (role === 'owner' || roles.includes(role));

  res.locals.currentPath = req.path;   // used by sidebar for active detection
  res.locals.userRole = role;
  res.locals.can = {
    // Orders — create/edit/write
    createOrder:       has('admin','manager','dispatcher','warehouse_th','warehouse_la','staff'),
    editOrder:         has('admin','manager','dispatcher'),
    closeOrder:        has('admin','manager'),
    returnOrder:       has('admin','manager','dispatcher'),
    addPayment:        has('admin','manager','finance','dispatcher'),
    deletePayment:     has('admin','manager','finance'),
    // Orders — delivery field actions
    markDelivered:     has('admin','manager','dispatcher','driver_support','branch_operator'),
    // Orders — read access (broader)
    viewOrder:         has('admin','manager','dispatcher','warehouse_th','warehouse_la',
                           'finance','customer_service','driver_support','branch_operator'),
    // Trips
    createTrip:        has('admin','manager','dispatcher'),
    closeTrip:         has('admin','manager'),
    cancelTrip:        has('admin'),  // ยกเลิกรอบรถ — admin สูงสุดเท่านั้น
    retroAttachOrder:  has('admin','manager'),  // เพิ่มออเดอร์เข้ารอบรถย้อนหลัง (ติดรถมาไม่ได้สแกน) — ห้าม dispatcher
    // COD — accounting sees the page read-only (write buttons below stay off)
    viewCod:           has('admin','manager','finance','dispatcher','accounting'),
    collectCod:        has('admin','manager','finance','dispatcher','driver_support'),
    remitCod:          has('admin','manager','finance'),
    setCodAmount:      has('admin','manager','dispatcher'),
    // Customs
    viewCustoms:       has('admin','manager','dispatcher','customs'),
    processCustoms:    has('admin','manager','customs'),
    customsClear:      has('admin','manager','customs'),  // used in customs/create.ejs inline buttons
    // matches POST /orders/:id/flags/:flagId/resolve exactly (src/routes/orders.js)
    resolveFlag:       has('admin','manager','dispatcher','warehouse_th'),
    // Scanner
    useScanner:        has('admin','manager','dispatcher','warehouse_th','warehouse_la','branch_operator','driver_support'),
    // Customers
    editCustomer:      has('admin','manager','dispatcher'),
    deleteCustomer:    has('admin','manager'),
    viewCustomerInfo:  has('admin','manager','dispatcher','customer_service'),
    // Financial visibility — accounting (บัญชี) is read-only for investor reporting
    viewFinancials: financeAccess.view,
    viewRevenue:       has('admin','manager','finance','accounting'),
    viewCostBreakdown: has('admin','manager','finance','accounting'),
    // Dispatch
    manageDispatch:    has('admin','manager','dispatcher','warehouse_la','warehouse_th'),
    // Users & system
    manageUsers:       has('admin'),
    manageRates:       has('admin'),
    manageBranches:    has('admin','manager'),
    // Branch portal
    branchPortal:      has('admin','manager','branch_operator'),
    // ร้านฝากส่ง
    manageFreight:         has('admin','manager','dispatcher','finance','staff'),
    collectFreightPayment: has('admin','manager','finance'),  // รับชำระเงิน — เข้มกว่า manageFreight
    // Expenses — accounting is read-only (view/export only, no add/delete)
    addExpense: financeAccess.expense,
    deleteExpense: financeAccess.manage,
    // ─── CRM ──────────────────────────────────────────────────────────────
    // View the CRM section in sidebar + access /crm routes
    viewCrm:           has('admin','manager','crm_admin','crm_supervisor','crm_agent',
                           'sales_agent','logistics_support','finance_support'),
    // CRM Admin — full control: settings, automation, all teams, merge customers
    manageCrm:         has('admin','crm_admin'),
    // CRM Supervisor — assign/reassign, team reports, SLA oversight
    superviseCrm:      has('admin','crm_admin','crm_supervisor'),
    // Use the inbox (reply, note, tag, close conversations)
    useInbox:          has('admin','crm_admin','crm_supervisor','crm_agent',
                           'sales_agent','logistics_support','finance_support'),

    // ─── Sidebar top-level link gating (previously ungated → leaked to every role)
    // Dashboard home — everyone except rider (riders use /rider as their home).
    // Financial widgets inside stay gated by viewFinancials/viewRevenue.
    viewDashboard:     role !== null && role !== 'rider',
    // Orders list — aligns with ROLES_READ (route guard on /orders)
    viewOrders:        has('admin','manager','dispatcher','warehouse_th','warehouse_la',
                           'finance','customer_service','driver_support','branch_operator','staff'),
    // Trips list — aligns with ROLES_READ (route guard on /trips)
    viewTrips:         has('admin','manager','dispatcher','warehouse_th','warehouse_la',
                           'finance','customer_service','driver_support','branch_operator','staff'),
    // Customers list — aligns with ROLES_CUSTOMER_VIEW (route guard on /customers)
    viewCustomers:     has('admin','manager','dispatcher','warehouse_th','warehouse_la',
                           'finance','staff','customs','customer_service'),
    // Partner / quotation — aligns with partner route guard
    viewPartner:       has('admin','manager','staff','branch_operator'),
    // Online products catalog — aligns with /admin/products route guard
    manageProducts:    has('admin','manager','staff'),
  };

  next();
});


// ─── Request Logger (dev) ────────────────────────────────────────────────────
app.use((req, res, next) => {
  if (req.method === 'POST' || req.path.startsWith('/orders')) {
    const orig = res.redirect.bind(res);
    res.redirect = function(...args) {
      const url = args.at(-1);
      console.log(`[REQ] ${req.method} ${req.path} → redirect to ${url}`);
      return orig(...args);
    };
    console.log(`[REQ] ${req.method} ${req.path} | body keys: ${Object.keys(req.body || {}).join(', ')}`);
  }
  next();
});

// ─── Routes ──────────────────────────────────────────────────────────────────

const portal = express.Router();
portal.use(shopsDirectoryRoutes, onlineProductsRoutes, horoscopeRoutes, memberRoutes, publicRoutes);
portal.get('/track', tracking.trackLanding);
portal.get('/track/:ref', tracking.trackOrder);
portal.use((req,res) => res.status(404).render('customer/404', {layout:'customer/layout',title:'SNG Express'}));

app.get('/', (req,res) => {
  if (res.locals.isMemberSubdomain) {
    return memberRoot(req, res);
  }
  return res.redirect(req.session?.user ? '/dashboard' : '/login');
});
// End customer requests here, including unrecognised paths and verbs.
app.use((req,res,next) => req.customerPortal ? portal(req,res,next) : next());

app.locals.revenueEnabled=false;
app.use(authRoutes);
app.use(dashboardRoutes);
app.use(customersRoutes);
app.use(orderRoutes);
app.use(scannerRoutes);
app.use(tripRoutes);
app.use(customsRoutes);
app.use(codRoutes);
app.use(billingRoutes);
app.use(usersRoutes);
app.use(whatsappRoutes); // Enabled WhatsApp
app.use(settingsRoutes);
app.use(branchRoutes);  // ─ Branch Hub Network
app.use(dispatchRoutes);
app.use(partnerRoutes);  // ─ Partner Quotation System
app.locals.fundingSources=fundingSources;
app.locals.financeV2Enabled=false;
app.get('/accounting/v2/:page?',(req,res)=>res.redirect(req.params.page==='trips'?'/accounting/trips'+(/^[1-9]\d*$/.test(req.query.trip_id)?'?trip_id='+Number(req.query.trip_id):''):'/accounting/overview'));
app.use('/accounting', accountingRoutes);
app.use('/expenses', expensesRoutes);
app.use(spaceBookingRoutes); // ─ ร้านฝากส่ง (Space Booking)
app.use(riderRoutes);        // ─ Rider Mode (last-mile delivery)
app.use(riderAdminRoutes);   // ─ HQ (main-warehouse) rider management
// webhookRoutes already mounted above (before body-parser) — do NOT re-mount
// app.use(webhookRoutes);
app.use(webhookSimRoutes);   // ─ Dev webhook simulator (prod-blocked)
app.use(crmRoutes);          // ─ Omnichannel CRM


app.use(shopsDirectoryRoutes);
app.use(onlineProductsRoutes);
app.post('/api/fix-db', (req, res) => {
  if (req.session?.user?.role !== 'admin') return res.status(404).send('Not found');
  const nodePath = process.execPath;
  const scriptPath = path.join(__dirname, '../scripts/migrate_db.js');
  exec(`"${nodePath}" "${scriptPath}"`, { env: process.env }, (err, stdout, stderr) => {
    if (err) return res.send(`<pre style="color:red">Error: ${err.message}\n\n${stderr}</pre>`);
    res.send(`<pre style="color:green">Success!\n${stdout}</pre>`);
  });
});

// Business Card — public page, no auth required
app.get('/business-card', async (req, res) => {
  const company = await getCompanySettings();
  res.render('business-card', { layout: false, title: 'นามบัตร | SNG Express', company });
});

// Order Guide — printable PDF guide, no auth required
app.get('/order-guide', async (req, res) => {
  const company = await getCompanySettings();
  res.render('order-guide', { layout: false, title: 'คู่มือสั่งสินค้าออนไลน์ | SNG Express', company });
});

// System Manual — Role-based workflow guide
app.get('/system-manual', (req, res) => {
  res.render('system-manual', { 
    title: 'คู่มือการทำงานระบบ SNG Logistics',
    user: req.session.user || null
  });
});

// System Manual — Print/PDF version (standalone, no layout)
app.get('/system-manual/print', (req, res) => {
  res.render('system-manual-print', { 
    layout: false,
    title: 'คู่มือการทำงานระบบ SNG Logistics'
  });
});


// Global 404 Handler
app.use('*', (req, res) => {
  if (req.session?.user) return res.redirect('/dashboard');
  res.status(404).render('customer/404', { title: 'ไม่พบหน้านี้ | SNG Express', layout: 'customer/layout' });
});

// ─── Error Handlers (MUST be after routes) ───────────────────────────────────
// CSRF error → friendly flash + redirect
app.use((err, req, res, next) => {
  if (err.code === 'EBADCSRFTOKEN') {
    console.error(`[CSRF ERROR] ${req.method} ${req.path} | Referrer: ${req.get('Referrer') || 'none'}`);
    req.session.flash = { type: 'error', message: 'Session หมดอายุ กรุณาลองใหม่' };
    if (res.locals.isMemberSubdomain) return res.status(403).send('Session expired. Reload this form.');
    const ref = req.get('Referrer');
    const target = ref && URL.canParse(ref) ? new URL(ref) : null;
    return res.redirect(target?.origin === portals.staffOrigin ? target.href : '/orders/new');
  }
  return next(err);
});

// Generic error handler — NEVER leak internal error details to client
app.use((err, req, res, _next) => {
  console.error('[APP ERROR]', err);
  const detail = err?.message || err?.code || err?.name || 'Unknown error';
  const userMessage = isProduction
    ? 'Internal Server Error'
    : `Internal Server Error: ${detail}`;
  res.status(500).send(userMessage);
});


// ─── Boot ─────────────────────────────────────────────────────────────────────
// NOTE: No process.argv check — Phusion Passenger (Plesk) requires the app to
//       ALWAYS call app.listen() regardless of how it is invoked.
const PORT = process.env.PORT || 3000;

export default app;

// ─── Socket.io Real-time Server ───────────────────────────────────────────────
const httpServer = createServer(app);
const io = new SocketIO(httpServer, {
  serveClient: false,
  cors: {
    origin: portals.staffOrigin,
    methods: ['GET', 'POST'],
    credentials: true,
  },
  transports: ['polling'],  // WebSocket blocked by Apache proxy on Hostinger — use polling
});

io.engine.use((req,res,next) => {
  if (!portals.staffSocket(req)) return res.writeHead(403).end();
  // Engine.IO intercepts /socket.io/* before Express, including the CRM client.
  if (req.method === 'GET' && req.url.split('?')[0] === '/socket.io/socket.io.js') {
    res.setHeader('Content-Type','application/javascript; charset=utf-8');
    return fs.createReadStream(path.join(__dirname,'../node_modules/socket.io/client-dist/socket.io.js'))
      .on('error', () => { res.statusCode = 500; res.end(); }).pipe(res);
  }
  next();
});
io.engine.use(sessionMiddleware);
io.use((socket, next) => {
  if (socket.request.session?.user) return next();
  const error = new Error('Authentication required');
  error.data = { code: 'AUTH_REQUIRED' };
  return next(error);
});

io.on('connection', (socket) => {
  const sessionUser = socket.request.session.user;
  const crmRoles = ['admin','manager','crm_admin','crm_supervisor','crm_agent',
    'sales_agent','logistics_support','finance_support'];
  // CRM agents join a shared room for inbox updates
  socket.on('crm:join', () => {
    if (!crmRoles.includes(sessionUser.role)) return;
    socket.join('crm:inbox');
    // Supervisors also join the supervisors-only alert room
    if (['admin','crm_admin','crm_supervisor'].includes(sessionUser.role)) {
      socket.join('crm:supervisors');
    }
    console.log(`[Socket.io] Client ${socket.id} joined crm:inbox (role: ${sessionUser.role})`);
  });

  // Agent joins a specific conversation room for typing indicators
  socket.on('crm:join_conversation', ({ conversationId }) => {
    if (crmRoles.includes(sessionUser.role) && /^\d+$/.test(String(conversationId))) {
      socket.join(`crm:conv:${conversationId}`);
    }
  });

  // Typing indicator relay
  socket.on('crm:typing', ({ conversationId, isTyping }) => {
    if (crmRoles.includes(sessionUser.role) && /^\d+$/.test(String(conversationId))) {
      socket.to(`crm:conv:${conversationId}`).emit('crm:typing', {
        agentName: sessionUser.name || sessionUser.username,
        isTyping: Boolean(isTyping),
      });
    }
  });

  socket.on('disconnect', () => {
    console.log(`[Socket.io] Client ${socket.id} disconnected`);
  });
});

// Pass io to channel service so inbound messages can emit events
setIo(io);

try {
  await initDb();
  startSlaChecker(io); // Phase 5 — periodic SLA breach check
  startNotificationWorker();
} catch (err) {
  console.error('⚠️ [DB] Warning: DB initialization or worker startup failed:', err.message);
}

httpServer.listen(...(localOnly ? [Number(PORT), '127.0.0.1'] : [PORT]), () => {
  console.log(`✅ SNG Logistics + CRM running at http://localhost:${PORT}`);
  console.log(`   NODE_ENV : ${process.env.NODE_ENV || 'development'}`);
  console.log(`   DB_HOST  : ${process.env.DB_HOST}`);
  console.log(`   Socket.io: enabled (CRM real-time inbox)`);
});

import session from 'express-session';
const CUSTOMER_DIRECT_PATHS = ['/', '/home', '/track', '/calculate', '/buy', '/online', '/shops', '/api/public', '/member'];
const MAIN_HOST_BOUNCE_PATHS = CUSTOMER_DIRECT_PATHS.filter(p => p !== '/');
const MEMBER_BARE_PATHS = [
  '/register', '/verify', '/verify/resend', '/login', '/logout', '/forgot-password', '/reset-password',
  '/profile', '/orders', '/account', '/quote-request', '/quote-requests', '/horoscope',
];
function isCustomerDirectPath(path) {
  return CUSTOMER_DIRECT_PATHS.some(p => path === p || (p !== '/' && path.startsWith(p + '/')));
}

// Same prefix-match as isCustomerDirectPath above — an exact-only check here
// missed every sub-path, e.g. a customer redirected to
// /quote-requests/123/quotation (accept/reject a quote) or following a link to
// /orders/SNG-.../sticker: neither equals a bare MEMBER_BARE_PATHS entry, so
// neither got '/member' restored, and both fell through to the customer 404 —
// even though the flash message just above it said the action had succeeded.
function isMemberBarePath(path) {
  return MEMBER_BARE_PATHS.some(p => path === p || path.startsWith(p + '/'));
}

function shouldBounceFromMainHost(path) {
  return MAIN_HOST_BOUNCE_PATHS.some(p => path === p || path.startsWith(p + '/'));
}


import { randomBytes } from 'node:crypto';

export function createSessions(store, secret, secure) {
  const key = secret || randomBytes(32).toString('hex');
  const make = (scope) => session({
    store, secret: scope + ':' + key,
    name: (secure ? '__Host-' : '') + 'sng.' + scope,
    resave: false, saveUninitialized: false,
    cookie: { path: '/', secure, httpOnly: true, sameSite: 'lax', maxAge: 86400000 }
  });
  const staff = make('staff'), customer = make('customer');
  return (req,res,next) => (req.customerPortal ? customer : staff)(req,res,next);
}

const asset = /^\/(?:css\/portal\.css|images\/(?:sng-logo-nav|snglogo)\.png|favicon\/[\w.-]+|favicon\.ico|manifest\.webmanifest|sw\.js|uploads\/(?:products|shops|logo|testimonials|banner|popup)\/[\w.-]+\.(?:jpe?g|png|gif|webp|avif))$/i;
const clean = p => p.startsWith('/') && !/\/\/|\\|%(?:2f|5c|2e|00)|(?:^|\/)\.{1,2}(?:\/|$)/i.test(p);

export function portalHosts(env) {
  const prod = env.NODE_ENV === 'production';
  const base = prod ? 'sngexprees.com' : 'localhost:' + (env.PORT || '3000');
  const mainHost = env.SNG_STAFF_HOST || base;
  const memberHost = env.SNG_CUSTOMER_HOST || 'mem.' + base;
  const legacyHost = env.SNG_LEGACY_HOST || 'member.' + base;
  const hosts = [mainHost,memberHost,legacyHost];
  if (new Set(hosts).size !== 3 || hosts.some(h => !/^[a-z0-9.-]+(:\d+)?$/.test(h) ||
      (!prod && !/^(?:[a-z0-9-]+\.)*localhost:\d+$/.test(h)))) throw Error('Invalid SNG host configuration');
  const scheme = prod ? 'https://' : 'http://';
  const staffOrigin = scheme + mainHost;
  const hostOf = req => (req.headers.host || '').toLowerCase().replace(prod ? /:443$/ : /:80$/, '');
  const staffSocket = req => hostOf(req) === mainHost &&
    (!req.headers.origin || req.headers.origin === staffOrigin);

  function route(req,res,next) {
    const host = hostOf(req);
    if (!hosts.includes(host)) return res.sendStatus(421);
    if (!clean(req.path) || !req.originalUrl.startsWith('/')) return res.sendStatus(400);
    const read = ['GET','HEAD'].includes(req.method);
    const customer = host === memberHost;
    const origin = req.headers.origin;
    if (origin && origin !== scheme+host && (!read || req.path.startsWith('/api/'))) {
      return res.sendStatus(403);
    }
    if (host === legacyHost || (!customer && shouldBounceFromMainHost(req.path.toLowerCase()))) {
      if (!read) return res.sendStatus(403);
      return res.redirect(302, scheme + memberHost + req.originalUrl);
    }
    req.customerPortal = customer;
    Object.assign(res.locals,{isMemberSubdomain:customer, mainHost, memberHost});
    if (!customer) return next();
    if (read && asset.test(req.path)) return next();
    res.set('Cache-Control','private, no-store');
    if (isMemberBarePath(req.path)) {
      req.url = '/member' + req.url;
    } else if (!isCustomerDirectPath(req.path)) return res.sendStatus(404);
    if (req.path.startsWith('/api/') &&
        !/^\/api\/public\/(shipping-quote|purchase-estimate)\/?$/.test(req.path)) return res.sendStatus(404);
    const redirect = res.redirect.bind(res);
    res.redirect = (a,b) => {
      const url = typeof a === 'number' ? b : a;
      if (typeof url !== 'string' || !clean(url.split('?')[0])) return res.sendStatus(400);
      const target = url.replace(/^\/member(?=\/|$)/,'') || '/';
      return redirect(typeof a === 'number' ? a : 302,target);
    };
    next();
  }
  return {route,staffOrigin,staffSocket};
}

// A tiny "staging app" with deliberate bugs, for trying BugOff locally.
// Test logins (demo values only):
//   qa@demo.test    / demo-pass    regular customer
//   admin@demo.test / admin-pass   admin: also sees /admin, which has its own planted bugs
import http from 'node:http';

const PORT = Number(process.env.DEMO_PORT || 5050);
const USERS = {
  'qa@demo.test': { password: 'demo-pass', role: 'customer' },
  'admin@demo.test': { password: 'admin-pass', role: 'admin' },
};
const layout = (title, body, extraHead = '', user = null) => `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>body{font-family:system-ui;margin:0}nav{display:flex;gap:16px;padding:16px;background:#222}nav a{color:#fff}main{padding:24px}</style>${extraHead}</head>
<body><nav><a href="/">Home</a><a href="/products">Products</a><a href="/pricing">Pricing</a><a href="/about-us">About</a><a href="/account">Account</a>${user?.role === 'admin' ? '<a href="/admin">Admin</a>' : ''}<a href="/logout">Log out</a></nav><main>${body}</main></body></html>`;

const pages = {
  '/': (req, user) => layout('Demo Shop', `<h1>Welcome to Demo Shop</h1>
    <img src="/static/hero.png" alt="Hero banner">
    <p>Everything you need.</p><a href="/products">Browse products</a>`, '', user),
  '/products': (req, user) => layout('Products', `<h1>Products</h1>
    <div class="product-grid" style="display:flex;gap:16px;min-width:960px">
      <div style="width:300px">Widget</div><div style="width:300px">Gadget</div><div style="width:300px">Gizmo</div></div>
    <img src="/static/widget.png">
    <button class="add-cart"><svg width="16" height="16"></svg></button>`, '', user),
  '/pricing': () => null, // 500
  '/account': (req, user) => layout('Account', `<h1>Your account</h1><p>Signed in as ${user.email}</p>
    <input type="text" placeholder="Nickname">
    <script>fetch('/api/profile').then(r => r.json()).then(p => document.title = p.name.first);</script>`, '', user),
  // Admin only. Planted bugs: the export link returns 500, and the search box has no label.
  '/admin': (req, user) => layout('Admin', `<h1>Admin</h1><p>12 orders today.</p>
    <a href="/admin/export">Export orders (CSV)</a>
    <input type="search" placeholder="Find an order">`, '', user),
  '/login': () => layout('Log in', `<h1>Log in</h1><form method="post" action="/login">
    <label>Email <input type="email" name="email"></label>
    <label>Password <input type="password" name="password"></label><button>Sign in</button></form>`),
};

http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const email = /(?:^|;\s*)session=([^;]+)/.exec(req.headers.cookie || '')?.[1];
  const user = USERS[decodeURIComponent(email ?? '')] ? { email: decodeURIComponent(email), ...USERS[decodeURIComponent(email)] } : null;
  const send = (status, html, headers = {}) => { res.writeHead(status, { 'content-type': 'text/html', ...headers }); res.end(html); };

  if (url.pathname === '/login' && req.method === 'POST') {
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', () => {
      const p = new URLSearchParams(body);
      const u = USERS[p.get('email')];
      if (u && u.password === p.get('password')) send(302, '', { location: '/account', 'set-cookie': `session=${encodeURIComponent(p.get('email'))}; Path=/; HttpOnly` });
      else send(401, layout('Log in', '<p>Wrong email or password</p>' + pages['/login']()));
    });
    return;
  }
  if (url.pathname === '/api/profile') { res.writeHead(500, { 'content-type': 'application/json' }); return res.end('{"error":"db timeout"}'); }
  if (url.pathname === '/static/hero.png') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64')); }
  if (url.pathname === '/account' && !user) return send(302, '', { location: '/login' });
  if (url.pathname.startsWith('/admin') && !user) return send(302, '', { location: '/login' });
  if (url.pathname.startsWith('/admin') && user.role !== 'admin') return send(403, layout('Forbidden', '<h1>403</h1><p>Admins only.</p>', '', user));
  if (url.pathname === '/admin/export') return send(500, '<h1>Internal Server Error</h1>');
  if (url.pathname === '/logout') return send(302, '', { location: '/', 'set-cookie': 'session=; Path=/; Max-Age=0' });
  if (url.pathname === '/pricing') return send(500, '<h1>Internal Server Error</h1>');
  const page = pages[url.pathname];
  if (!page) return send(404, layout('Not found', '<h1>404</h1>'));
  send(200, page(req, user));
}).listen(PORT, '127.0.0.1', () => console.log(`Demo site with known bugs: http://127.0.0.1:${PORT}  (logins qa@demo.test / demo-pass, admin@demo.test / admin-pass)`));

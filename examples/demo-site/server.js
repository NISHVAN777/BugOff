// A tiny "staging app" with deliberate bugs, for trying BugOff locally.
// Test login: qa@demo.test / demo-pass   (demo values only)
import http from 'node:http';

const PORT = Number(process.env.DEMO_PORT || 5050);
const layout = (title, body, extraHead = '') => `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>body{font-family:system-ui;margin:0}nav{display:flex;gap:16px;padding:16px;background:#222}nav a{color:#fff}main{padding:24px}</style>${extraHead}</head>
<body><nav><a href="/">Home</a><a href="/products">Products</a><a href="/pricing">Pricing</a><a href="/about-us">About</a><a href="/account">Account</a><a href="/logout">Log out</a></nav><main>${body}</main></body></html>`;

const pages = {
  '/': () => layout('Demo Shop', `<h1>Welcome to Demo Shop</h1>
    <img src="/static/hero.png" alt="Hero banner">
    <p>Everything you need.</p><a href="/products">Browse products</a>`),
  '/products': () => layout('Products', `<h1>Products</h1>
    <div class="product-grid" style="display:flex;gap:16px;min-width:960px">
      <div style="width:300px">Widget</div><div style="width:300px">Gadget</div><div style="width:300px">Gizmo</div></div>
    <img src="/static/widget.png">
    <button class="add-cart"><svg width="16" height="16"></svg></button>`),
  '/pricing': () => null, // 500
  '/account': (req) => layout('Account', `<h1>Your account</h1><p>Signed in as qa@demo.test</p>
    <input type="text" placeholder="Nickname">
    <script>fetch('/api/profile').then(r => r.json()).then(p => document.title = p.name.first);</script>`),
  '/login': () => layout('Log in', `<h1>Log in</h1><form method="post" action="/login">
    <label>Email <input type="email" name="email"></label>
    <label>Password <input type="password" name="password"></label><button>Sign in</button></form>`),
};

http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const authed = /session=ok/.test(req.headers.cookie || '');
  const send = (status, html, headers = {}) => { res.writeHead(status, { 'content-type': 'text/html', ...headers }); res.end(html); };

  if (url.pathname === '/login' && req.method === 'POST') {
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', () => {
      const p = new URLSearchParams(body);
      if (p.get('email') === 'qa@demo.test' && p.get('password') === 'demo-pass') send(302, '', { location: '/account', 'set-cookie': 'session=ok; Path=/; HttpOnly' });
      else send(401, layout('Log in', '<p>Wrong email or password</p>' + pages['/login']()));
    });
    return;
  }
  if (url.pathname === '/api/profile') { res.writeHead(500, { 'content-type': 'application/json' }); return res.end('{"error":"db timeout"}'); }
  if (url.pathname === '/static/hero.png') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64')); }
  if (url.pathname === '/account' && !authed) return send(302, '', { location: '/login' });
  if (url.pathname === '/logout') return send(302, '', { location: '/', 'set-cookie': 'session=; Path=/; Max-Age=0' });
  if (url.pathname === '/pricing') return send(500, '<h1>Internal Server Error</h1>');
  const page = pages[url.pathname];
  if (!page) return send(404, layout('Not found', '<h1>404</h1>'));
  send(200, page(req));
}).listen(PORT, '127.0.0.1', () => console.log(`Demo site with known bugs: http://127.0.0.1:${PORT}  (login qa@demo.test / demo-pass)`));

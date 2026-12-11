import type { createAuth } from "./auth.ts";
import { listSignInCompanies } from "./company.ts";

type Auth = ReturnType<typeof createAuth>;

const screens = {
  "/sign-in": {
    title: "Sign in to Stockroom",
    body: `<form>
      <p><label>Email <input name="email" type="email" autocomplete="username" required></label></p>
      <p><label>Password <input name="password" type="password" autocomplete="current-password" minlength="8" required></label></p>
      <button name="action" value="sign-in">Sign in</button>
      <button class="secondary" name="action" value="sign-up">Create test account</button>
    </form>`,
  },
  "/select-company": {
    title: "Choose your company",
    body: `<form><p><label>Company <select name="company" required></select></label></p><button>Continue</button></form>`,
  },
  "/accept-invitation": {
    title: "Accept a Stockroom invitation",
    body: `<p>Sign in with the verified email address that was invited.</p><form>
      <p><label>Email <input name="email" type="email" autocomplete="username" required></label></p>
      <p><label>Password <input name="password" type="password" autocomplete="current-password" required></label></p>
      <button>Sign in and accept</button>
    </form>`,
  },
  "/consent": {
    title: "Connect Stockroom",
    body: `<p>Return authorization to <strong id="connector-origin"></strong>.</p>
      <p>The connector can use Stockroom tools in your selected company. Inventory data is scoped to that company.</p>
      <form><button name="action" value="allow">Allow</button> <button class="secondary" name="action" value="deny">Deny</button></form>`,
  },
};

const connectionStyles = `
  :root { font: 16px/1.55 system-ui, sans-serif; color: #152c28; background: #edf3ee; }
  body { margin: 0; min-height: 100svh; display: grid; place-items: center; padding: 1rem; box-sizing: border-box; }
  main { width: min(100%, 30rem); box-sizing: border-box; padding: clamp(1.25rem, 6vw, 2.5rem); background: white; border: 1px solid #ccd9d0; border-radius: 1rem; box-shadow: 0 12px 32px #17362d12; }
  h1 { margin: 0 0 1.5rem; font-size: clamp(1.7rem, 6vw, 2.25rem); line-height: 1.2; letter-spacing: -.025em; }
  p { margin: 0 0 1rem; overflow-wrap: anywhere; }
  label { display: grid; gap: .375rem; font-weight: 600; }
  input, select, button { box-sizing: border-box; min-height: 2.75rem; border-radius: .5rem; font: inherit; }
  input, select { width: 100%; border: 1px solid #839b90; background: white; color: #152c28; padding: .5rem .75rem; }
  button { background: #135548; color: white; border: 1px solid #135548; padding: .5rem 1rem; font-weight: 600; cursor: pointer; margin: .25rem .25rem .25rem 0; }
  button.secondary { color: #135548; background: white; }
  button:disabled { opacity: .65; cursor: wait; }
  :focus-visible { outline: 3px solid #137468; outline-offset: 3px; }
  [role="status"] { margin: 1rem 0 0; }
  [role="status"]:empty { display: none; }
`;

const browserScript = String.raw`
const form = document.querySelector('form');
const status = document.querySelector('[role="status"]');
const page = location.pathname;
const oauthQuery = location.search.slice(1);
const queryParams = new URLSearchParams(oauthQuery);

async function request(path, data) {
  const response = await fetch(path, data ? {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(data),
  } : { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error('Stockroom request failed');
  return response.json();
}

function follow(result) {
  if (result.redirect !== true || typeof result.url !== 'string') throw new Error('Missing OAuth redirect');
  const target = new URL(result.url, location.origin);
  const local = target.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname);
  if (target.protocol !== 'https:' && !local) throw new Error('Unexpected OAuth redirect');
  location.assign(target.href);
}

async function loadCompanies() {
  const { companies } = await request('/connect/companies', {});
  const select = form.elements.namedItem('company');
  select.add(new Option('Select a company', '', true, true));
  for (const company of companies) select.add(new Option(company.name, company.id));
}

if (page === '/select-company') {
  loadCompanies().catch(() => { status.textContent = 'Could not load companies. Reconnect from your MCP client.'; });
}
if (page === '/consent') {
  try {
    const callback = new URL(queryParams.get('redirect_uri'));
    document.querySelector('#connector-origin').textContent = callback.host || callback.protocol;
  } catch {
    document.querySelector('#connector-origin').textContent = 'the requesting connector';
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (page !== '/accept-invitation' && !queryParams.has('sig')) {
    status.textContent = 'Start the connection again from your MCP client.';
    return;
  }
  const expires = Number(queryParams.get('exp'));
  if (page !== '/accept-invitation' && expires > 0 && expires * 1000 <= Date.now()) {
    status.textContent = 'This connection request expired. Start a new connection from your MCP client.';
    return;
  }
  const fields = new FormData(form);
  const action = event.submitter?.value;
  const buttons = form.querySelectorAll('button');
  for (const button of buttons) button.disabled = true;
  status.textContent = 'Working…';
  try {
    if (page === '/accept-invitation') {
      const invitationId = queryParams.get('invitation');
      if (!invitationId) throw new Error('Missing invitation');
      await request('/api/auth/sign-in/email', { email: fields.get('email'), password: fields.get('password') });
      await request('/api/auth/organization/accept-invitation', { invitationId });
      form.hidden = true;
      status.textContent = 'Invitation accepted. Reconnect from your MCP client and select the new company.';
    } else if (page === '/sign-in') {
      const email = fields.get('email');
      const password = fields.get('password');
      const data = { email, password, oauth_query: oauthQuery };
      if (action === 'sign-up') data.name = 'Stockroom learner';
      follow(await request('/api/auth/' + (action === 'sign-up' ? 'sign-up/email' : 'sign-in/email'), data));
    } else if (page === '/select-company') {
      follow(await request('/api/auth/oauth2/continue', { postLogin: true, oauth_query: oauthQuery, organizationId: fields.get('company') }));
    } else {
      follow(await request('/api/auth/oauth2/consent', { accept: action === 'allow', oauth_query: oauthQuery }));
    }
  } catch {
    status.textContent = page === '/accept-invitation'
      ? 'Could not accept this invitation. Check the link and sign in with the matching verified email.'
      : page === '/sign-in'
      ? 'Could not sign in. Check your email and password. If you already created this account, use Sign in.'
      : 'Could not continue the connection. Start a new connection from your MCP client.';
    for (const button of buttons) button.disabled = false;
  }
});
`;

export async function serveConnectionPage(request: Request, auth: Auth, database: D1Database): Promise<Response | null> {
  const { pathname, origin } = new URL(request.url);
  const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };

  if (pathname === "/connect/companies") {
    if (request.method !== "POST") return new Response(null, { status: 405, headers });
    if (request.headers.get("Origin") !== origin) return new Response(null, { status: 403, headers });
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session) return Response.json({ error: "sign_in_required" }, { status: 401, headers });
    const companies = await listSignInCompanies(database, session.user.id);
    return Response.json({ companies }, { headers });
  }

  if (request.method !== "GET") return null;
  if (pathname === "/connect/browser.js") {
    return new Response(browserScript, { headers: { ...headers, "Content-Type": "text/javascript; charset=utf-8" } });
  }
  if (pathname === "/connect/browser.css") {
    return new Response(connectionStyles, { headers: { ...headers, "Content-Type": "text/css; charset=utf-8" } });
  }

  const screen = Object.hasOwn(screens, pathname) ? screens[pathname as keyof typeof screens] : undefined;
  if (!screen) return null;
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${screen.title}</title><link rel="stylesheet" href="/connect/browser.css"><script src="/connect/browser.js" defer></script></head><body><main><h1>${screen.title}</h1>${screen.body}<p role="status"></p></main></body></html>`, {
    headers: {
      ...headers, "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    },
  });
}

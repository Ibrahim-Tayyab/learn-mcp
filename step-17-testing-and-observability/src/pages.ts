// Minimal sign-in and consent pages for the OAuth flow.
//
// When Claude or ChatGPT starts the authorize flow without a session,
// Better Auth redirects the browser to /sign-in with the signed authorize
// query in the URL. After the user signs in, this page resumes the flow by
// POSTing that query back to /api/auth/oauth2/continue. The consent page
// works the same way against /api/auth/oauth2/consent.
//
// These pages are deliberately plain: they are part of the auth machinery,
// not a product UI. A real deployment would style them and add the
// company's own sign-in options (SSO, social providers).

const STYLE = `<style>
body{font-family:system-ui,sans-serif;max-width:420px;margin:4rem auto;padding:0 1rem;color:#1a1a1a}
h1{font-size:1.25rem} label{display:block;margin:.75rem 0 .25rem}
input{width:100%;padding:.5rem;box-sizing:border-box}
button{margin-top:1rem;padding:.6rem 1.2rem;cursor:pointer}
button.secondary{background:none;border:1px solid #888;margin-left:.5rem}
p.hint{color:#555;font-size:.9rem} p.error{color:#b00020}
</style>`;

export function signInPage(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Sign in — Stockroom MCP</title>${STYLE}</head><body>
<h1>Sign in to Stockroom</h1>
<p class="hint">Sign in to connect Claude or ChatGPT to the Stockroom notes server. Your notes belong to your company; only you can see them.</p>
<form id="form">
<label for="email">Email</label>
<input id="email" name="email" type="email" required autocomplete="email">
<label for="password">Password</label>
<input id="password" name="password" type="password" required autocomplete="current-password">
<p class="error" id="error"></p>
<button type="submit">Sign in</button>
<button type="button" class="secondary" id="signup">Create account</button>
</form>
<script>
const errorEl = document.getElementById("error");
async function resumeFlow() {
  // The authorize query arrived as this page's query string. Hand it back
  // so the OAuth flow continues where it left off.
  const oauth_query = location.search.slice(1);
  if (!oauth_query) return false;
  const res = await fetch("/api/auth/oauth2/continue", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ oauth_query }),
  });
  const data = await res.json().catch(() => ({}));
  if (data.url) { location.href = data.url; return true; }
  return false;
}
async function submit(path) {
  errorEl.textContent = "";
  const email = document.getElementById("email").value;
  const password = document.getElementById("password").value;
  const name = email.split("@")[0];
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(path.includes("sign-up") ? { email, password, name } : { email, password }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { errorEl.textContent = data.message || "Sign-in failed."; return; }
  if (!(await resumeFlow())) {
    errorEl.textContent = "";
    document.body.innerHTML = "<h1>Signed in</h1><p>You can close this tab and return to Claude or ChatGPT.</p>";
  }
}
document.getElementById("form").addEventListener("submit", (e) => { e.preventDefault(); submit("/api/auth/sign-in/email"); });
document.getElementById("signup").addEventListener("click", () => submit("/api/auth/sign-up/email"));
</script></body></html>`;
}

export function consentPage(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Connect — Stockroom MCP</title>${STYLE}</head><body>
<h1>Connect to Stockroom?</h1>
<p class="hint" id="detail">An AI app is asking to use the Stockroom notes server on your behalf. It will be able to list, read, create and delete <em>your</em> notes, and (if you are a company admin) list your company's members. It cannot see other users' notes or other companies.</p>
<div id="picker" hidden>
<label for="company">Connect as which company?</label>
<select id="company"></select>
<p class="hint">The app will only see this company's data. You can change the company by connecting again and picking another one here.</p>
</div>
<p class="error" id="error"></p>
<button id="approve">Allow</button>
<button class="secondary" id="deny">Deny</button>
<script>
const errorEl = document.getElementById("error");
const pickerEl = document.getElementById("picker");
const companyEl = document.getElementById("company");
// The company the token will speak for. Loaded from the org plugin;
// when the list cannot be read (or has one entry) the server falls back
// to the user's first company, so consent still works.
async function loadCompanies() {
  try {
    const res = await fetch("/api/auth/organization/list", { credentials: "same-origin" });
    if (!res.ok) return;
    const data = await res.json().catch(() => ({}));
    const orgs = Array.isArray(data) ? data : (Array.isArray(data.data) ? data.data : []);
    if (orgs.length === 0) return;
    for (const org of orgs) {
      const opt = document.createElement("option");
      opt.value = org.id;
      opt.textContent = org.name || org.id;
      companyEl.appendChild(opt);
    }
    if (orgs.length > 1) pickerEl.hidden = false;
  } catch { /* consent works without the picker; the server falls back */ }
}
async function decide(accept) {
  errorEl.textContent = "";
  if (accept && companyEl.options.length > 0) {
    // Pin the picked company into the session first, so the access
    // token issued after consent speaks for that company.
    const res = await fetch("/api/auth/organization/set-active", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ organizationId: companyEl.value }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      errorEl.textContent = data.message || "Could not select that company.";
      return;
    }
  }
  const res = await fetch("/api/auth/oauth2/consent", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ accept, oauth_query: location.search.slice(1) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { errorEl.textContent = data.message || "Could not record your choice."; return; }
  if (data.url) location.href = data.url;
}
document.getElementById("approve").addEventListener("click", () => decide(true));
document.getElementById("deny").addEventListener("click", () => decide(false));
const q = new URLSearchParams(location.search);
const client = q.get("client_id");
const scope = q.get("scope");
if (client || scope) {
  document.getElementById("detail").textContent =
    "Client " + (client || "unknown") + " is asking for scopes: " + (scope || "(none)") +
    ". It will be able to list, read, create and delete your notes, and (if you are a company admin) list your company's members. It cannot see other users' notes or other companies.";
}
loadCompanies();
</script></body></html>`;
}

export function acceptInvitePage(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Accept invitation — Stockroom MCP</title>${STYLE}</head><body>
<h1>Accept a company invitation</h1>
<p class="hint">Invitations sent to your email address are listed below. Accepting one makes you a member of that company; the next time you connect an AI app you can pick the new company on the consent page.</p>
<p class="error" id="error"></p>
<ul id="invites"></ul>
<p class="hint" id="empty" hidden>No pending invitations for your account.</p>
<p class="hint">Not signed in? <a href="/sign-in">Sign in first</a>, then come back here.</p>
<script>
const errorEl = document.getElementById("error");
const listEl = document.getElementById("invites");
async function load() {
  const res = await fetch("/api/auth/organization/list-user-invitations", { credentials: "same-origin" });
  if (!res.ok) {
    if (res.status === 401) { errorEl.textContent = "Sign in first, then come back here."; return; }
    errorEl.textContent = "Could not load your invitations.";
    return;
  }
  const data = await res.json().catch(() => ({}));
  const invites = Array.isArray(data) ? data : (Array.isArray(data.data) ? data.data : []);
  const pending = invites.filter((i) => i.status === "pending");
  if (pending.length === 0) { document.getElementById("empty").hidden = false; return; }
  for (const invite of pending) {
    const li = document.createElement("li");
    li.textContent = "Company " + (invite.organizationId || "unknown") + " — role " + (invite.role || "member") +
      (invite.expiresAt ? " — expires " + new Date(invite.expiresAt).toLocaleString() : "");
    const btn = document.createElement("button");
    btn.textContent = "Accept";
    btn.addEventListener("click", async () => {
      errorEl.textContent = "";
      btn.disabled = true;
      const res = await fetch("/api/auth/organization/accept-invitation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ invitationId: invite.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { errorEl.textContent = data.message || "Could not accept the invitation."; btn.disabled = false; return; }
      li.textContent = "Accepted — you are now a member of company " + (invite.organizationId || "unknown") + ".";
    });
    li.appendChild(document.createTextNode(" "));
    li.appendChild(btn);
    listEl.appendChild(li);
  }
}
load();
</script></body></html>`;
}

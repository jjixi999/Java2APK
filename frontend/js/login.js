const status = document.getElementById('status');
const home = (d) => { location.href = d.mustChangePassword ? '/app.html#account' : d.admin ? '/admin.html' : '/app.html'; };
const post = async (url, body) => {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Sign-in failed');
  return data;
};

document.getElementById('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  status.textContent = 'Signing in…';
  try { home(await post('/api/auth/login', { email: document.getElementById('email').value, password: document.getElementById('password').value })); } catch (err) { status.textContent = err.message; }
});

async function init() {
  const current = await fetch('/api/auth/me');
  if (current.ok) return home(await current.json());
  const { googleClientId, nonce } = await (await fetch('/api/auth/config')).json();
  if (!googleClientId) return null;
  const script = document.createElement('script');
  script.src = 'https://accounts.google.com/gsi/client';
  script.onerror = () => { status.textContent = 'Could not load Google sign-in.'; };
  script.onload = () => {
    window.google.accounts.id.initialize({
      client_id: googleClientId, nonce,
      callback: async ({ credential }) => {
        try { home(await post('/api/auth/google', { credential })); } catch (err) { status.textContent = err.message; setTimeout(() => location.reload(), 4000); }
      },
    });
    const box = document.getElementById('google');
    window.google.accounts.id.renderButton(box, { theme: 'outline', size: 'large', text: 'continue_with', width: Math.min(360, box.parentElement.clientWidth - 52) });
  };
  document.head.append(script);
  return null;
}
init().catch(() => { status.textContent = 'Server unavailable. Try again shortly.'; });

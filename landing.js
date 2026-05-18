// Krausen — landing.js
(() => {
  const form = document.getElementById('signup-form');
  const status = document.getElementById('signup-status');
  if (!form) return;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('email-input').value.trim();
    if (!email) return;
    status.textContent = 'Pouring you in…';
    try {
      const r = await fetch('/api/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, source: 'landing' }),
      });
      if (!r.ok) throw new Error(await r.text());
      status.textContent = "You're on the list. First digest goes out Sunday.";
      document.getElementById('email-input').value = '';
      if (window.posthog) posthog.capture('subscribe_landing', { source: 'landing' });
    } catch (err) {
      status.textContent = "Couldn't sign you up. Try again in a minute.";
    }
  });
})();

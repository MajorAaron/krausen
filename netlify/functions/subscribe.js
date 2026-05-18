// Krausen — subscribe.js
// Adds an email to the shared `subscribers` table in Turso.

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method not allowed' };

  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return { statusCode: 400, body: 'Bad JSON' }; }

  const email = String(body.email || '').trim().toLowerCase();
  const source = String(body.source || 'landing').slice(0, 32);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { statusCode: 400, body: 'Invalid email' };

  const url = process.env.TURSO_DB_URL;
  const token = process.env.TURSO_DB_TOKEN;
  const slug = process.env.IDEA_SLUG || 'krausen';
  if (!url || !token) return { statusCode: 500, body: 'DB not configured' };
  const httpUrl = url.replace(/^libsql:\/\//, 'https://') + '/v2/pipeline';

  try {
    const resp = await fetch(httpUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requests: [
          {
            type: 'execute',
            stmt: {
              sql:
                'INSERT INTO subscribers (email, idea_slug, source, created_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP) ON CONFLICT(email, idea_slug) DO UPDATE SET source = excluded.source',
              args: [
                { type: 'text', value: email },
                { type: 'text', value: slug },
                { type: 'text', value: source },
              ],
            },
          },
          { type: 'close' },
        ],
      }),
    });

    if (!resp.ok) {
      const t = await resp.text();
      return { statusCode: 502, body: 'DB error: ' + t.slice(0, 200) };
    }

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ok: true, email }),
    };
  } catch (err) {
    return { statusCode: 500, body: 'Subscribe error: ' + err.message };
  }
};

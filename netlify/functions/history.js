// Krausen — history.js
// Returns the most recent public batches analyzed.

exports.handler = async (event) => {
  const limit = Math.min(20, parseInt((event.queryStringParameters && event.queryStringParameters.limit) || '5', 10) || 5);
  const url = process.env.TURSO_DB_URL;
  const token = process.env.TURSO_DB_TOKEN;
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
                'SELECT beer_style, og, target_fg, days_in_fermenter, created_at FROM krausen_batches ORDER BY id DESC LIMIT ?',
              args: [{ type: 'integer', value: String(limit) }],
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

    const data = await resp.json();
    const rows = data?.results?.[0]?.response?.result?.rows || [];
    const cols = data?.results?.[0]?.response?.result?.cols || [];
    const colNames = cols.map(c => c.name);

    const batches = rows.map(r => {
      const obj = {};
      r.forEach((cell, i) => { obj[colNames[i]] = cell.value; });
      // Format created_at to a friendly relative-ish string
      if (obj.created_at) {
        const d = new Date(obj.created_at.replace(' ', 'T') + 'Z');
        if (!isNaN(d)) {
          const now = new Date();
          const mins = Math.round((now - d) / 60000);
          if (mins < 1) obj.created_at = 'just now';
          else if (mins < 60) obj.created_at = mins + 'm ago';
          else if (mins < 60 * 24) obj.created_at = Math.round(mins / 60) + 'h ago';
          else obj.created_at = Math.round(mins / (60 * 24)) + 'd ago';
        }
      }
      return obj;
    });

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ batches }),
    };
  } catch (err) {
    return { statusCode: 500, body: 'History error: ' + err.message };
  }
};

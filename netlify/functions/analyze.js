// Krausen — analyze.js
// Receives a batch + gravity readings, asks Gemini for an analysis,
// logs the analysis to Turso (krausen_batches table), returns JSON.

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method not allowed' };
  }

  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return { statusCode: 400, body: 'Bad JSON' };
  }

  const { style, og, target_fg, yeast, readings } = body;
  if (!style || !og || !target_fg || !readings) {
    return { statusCode: 400, body: 'Missing required fields' };
  }

  const parsedReadings = parseReadings(readings);
  if (parsedReadings.length < 2) {
    return { statusCode: 400, body: 'Need at least 2 gravity readings' };
  }

  const daysInFermenter = parsedReadings[parsedReadings.length - 1].day - parsedReadings[0].day;

  const prompt = buildPrompt({ style, og, target_fg, yeast, readings: parsedReadings });

  let analysis;
  try {
    const aiResp = await callGemini(prompt);
    analysis = parseAiJson(aiResp);
  } catch (err) {
    return { statusCode: 502, body: 'AI service unavailable: ' + err.message };
  }

  // Sanity backfill in case the model omits a field
  analysis.predicted_fg = analysis.predicted_fg ?? estimateFG(parsedReadings, target_fg);
  analysis.attenuation_pct = analysis.attenuation_pct ?? Math.round(((og - analysis.predicted_fg) / (og - 1)) * 100);
  analysis.abv_estimate = analysis.abv_estimate ?? +(((og - analysis.predicted_fg) * 131.25).toFixed(1));
  analysis.fermentation_health = analysis.fermentation_health || classifyHealth(parsedReadings, og, target_fg);
  analysis.days_to_package = analysis.days_to_package ?? estimateDaysToPackage(parsedReadings, target_fg, analysis.predicted_fg);
  analysis.off_flavor_risk = analysis.off_flavor_risk || 'Low';
  analysis.summary = analysis.summary || 'Batch analysis complete.';
  analysis.recommendations = Array.isArray(analysis.recommendations) ? analysis.recommendations : [];

  // Log to Turso (best-effort, non-blocking-style)
  try {
    await logBatch({
      beer_style: style,
      og,
      target_fg,
      readings_json: JSON.stringify(parsedReadings),
      ai_analysis: JSON.stringify(analysis),
      days_in_fermenter: daysInFermenter,
    });
  } catch (e) {
    // swallow — analysis still returned
  }

  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(analysis),
  };
};

function parseReadings(text) {
  return String(text)
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
    .map(l => {
      const parts = l.split(/[,\s]+/).map(s => s.trim()).filter(Boolean);
      const day = Number(parts[0]);
      const grav = Number(parts[1]);
      const temp = parts[2] ? Number(parts[2]) : null;
      if (Number.isFinite(day) && Number.isFinite(grav)) return { day, gravity: grav, temp_f: temp };
      return null;
    })
    .filter(Boolean)
    .sort((a, b) => a.day - b.day);
}

function estimateFG(readings, target_fg) {
  const last = readings[readings.length - 1];
  const prev = readings[readings.length - 2];
  if (!prev) return last.gravity;
  const dropLast = prev.gravity - last.gravity;
  if (dropLast <= 0.001) return +last.gravity.toFixed(3);
  // assume one more half-step
  return +(Math.max(target_fg, last.gravity - dropLast * 0.4)).toFixed(3);
}

function estimateDaysToPackage(readings, target_fg, predicted_fg) {
  const last = readings[readings.length - 1];
  const prev = readings[readings.length - 2];
  if (!prev) return 14;
  const dropPerDay = (prev.gravity - last.gravity) / Math.max(1, last.day - prev.day);
  if (dropPerDay <= 0.0005) return 0; // already stable
  const remaining = last.gravity - predicted_fg;
  const days = Math.max(0, Math.round(remaining / Math.max(0.0008, dropPerDay)));
  return Math.min(21, days + 3);
}

function classifyHealth(readings, og, target_fg) {
  const last = readings[readings.length - 1];
  const dayCount = last.day;
  const drop = og - last.gravity;
  const target_drop = og - target_fg;
  const ratio = drop / target_drop;
  if (dayCount >= 7 && ratio < 0.65) return 'Stuck';
  if (ratio > 0.92 && (last.gravity - target_fg) <= 0.003) return 'Healthy — ready soon';
  if (ratio > 0.7) return 'On track';
  return 'Slow start — watch it';
}

function buildPrompt({ style, og, target_fg, yeast, readings }) {
  const readingsStr = readings.map(r => `Day ${r.day}: SG ${r.gravity.toFixed(3)}${r.temp_f != null ? ` at ${r.temp_f}°F` : ''}`).join('\n');
  return `You are an expert homebrew fermentation consultant. Analyze the batch below and return ONLY valid JSON, no commentary.

BATCH:
- Style: ${style}
- Original Gravity (OG): ${og}
- Target Final Gravity (FG): ${target_fg}
- Yeast: ${yeast || 'not specified'}

GRAVITY READINGS:
${readingsStr}

Return a JSON object with these exact keys:
{
  "predicted_fg": number (e.g. 1.012),
  "attenuation_pct": integer percent (e.g. 76),
  "abv_estimate": number to 1 decimal (e.g. 6.6),
  "fermentation_health": one of ["Healthy", "On track", "Slow", "Stuck", "Vigorous", "Ready"],
  "days_to_package": integer (0-28),
  "off_flavor_risk": one of ["Low", "Moderate", "High"],
  "summary": string (2-3 sentences, plain language for a homebrewer, comment on the gravity curve shape and temperature if noteworthy),
  "recommendations": array of 2-4 specific action items (e.g. "Raise fermenter temp 2-3°F for a diacetyl rest", "Take another reading in 48 hours", "Dry hop on day 10 if active fermentation has stopped")
}

Be opinionated and useful. If it's stuck, say so. If it's healthy, say so. Recommendations should be specific to the readings provided.`;
}

async function callGemini(prompt) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY missing');

  const resp = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.4,
          responseMimeType: 'application/json',
        },
      }),
    }
  );

  if (!resp.ok) {
    const t = await resp.text();
    throw new Error('Gemini ' + resp.status + ': ' + t.slice(0, 200));
  }
  const data = await resp.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  return text;
}

function parseAiJson(text) {
  if (!text) return {};
  // Strip code fences if present
  const cleaned = text.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/i, '').trim();
  try { return JSON.parse(cleaned); } catch {
    // Try to grab first {...} block
    const m = cleaned.match(/\{[\s\S]*\}/);
    if (m) try { return JSON.parse(m[0]); } catch {}
    return {};
  }
}

async function logBatch(row) {
  const url = process.env.TURSO_DB_URL;
  const token = process.env.TURSO_DB_TOKEN;
  if (!url || !token) return;

  const httpUrl = url.replace(/^libsql:\/\//, 'https://') + '/v2/pipeline';

  await fetch(httpUrl, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      requests: [
        {
          type: 'execute',
          stmt: {
            sql:
              'INSERT INTO krausen_batches (beer_style, og, target_fg, readings_json, ai_analysis, days_in_fermenter) VALUES (?, ?, ?, ?, ?, ?)',
            args: [
              { type: 'text', value: String(row.beer_style) },
              { type: 'float', value: Number(row.og) },
              { type: 'float', value: Number(row.target_fg) },
              { type: 'text', value: String(row.readings_json) },
              { type: 'text', value: String(row.ai_analysis) },
              { type: 'integer', value: String(row.days_in_fermenter ?? 0) },
            ],
          },
        },
        { type: 'close' },
      ],
    }),
  });
}

// Krausen — Batch Analyzer client
(() => {
  const form = document.getElementById('batch-form');
  const btn = document.getElementById('analyze-btn');
  const result = document.getElementById('result');
  const sampleBtn = document.getElementById('load-sample');
  const readingsEl = document.getElementById('readings');
  const newBatchBtn = document.getElementById('new-batch');
  const shareTwitter = document.getElementById('share-twitter');
  const shareCopy = document.getElementById('share-copy');
  const subForm = document.getElementById('subscribe-form');
  const subStatus = document.getElementById('subscribe-status');

  const SAMPLE = `0, 1.062, 66
2, 1.038, 67
4, 1.020, 68
6, 1.016, 68
8, 1.014, 68
10, 1.014, 68`;

  let lastAnalysis = null;

  sampleBtn?.addEventListener('click', () => {
    document.getElementById('style').value = 'American IPA';
    document.getElementById('og').value = '1.062';
    document.getElementById('target_fg').value = '1.012';
    document.getElementById('yeast').value = 'Safale US-05';
    readingsEl.value = SAMPLE;
  });

  newBatchBtn?.addEventListener('click', () => {
    result.classList.add('hidden');
    window.scrollTo({top:0, behavior:'smooth'});
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    btn.classList.add('is-loading');
    btn.disabled = true;

    const payload = {
      style: document.getElementById('style').value.trim(),
      og: parseFloat(document.getElementById('og').value),
      target_fg: parseFloat(document.getElementById('target_fg').value),
      yeast: document.getElementById('yeast').value.trim(),
      readings: readingsEl.value.trim(),
    };

    try {
      const resp = await fetch('/api/analyze', {
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body: JSON.stringify(payload),
      });
      if(!resp.ok){
        const txt = await resp.text();
        throw new Error(txt || 'Server error');
      }
      const data = await resp.json();
      renderResult(data);
      lastAnalysis = data;
      if (window.posthog) posthog.capture('batch_analyzed', { style: payload.style });
      loadRecent();
    } catch(err){
      alert('Could not analyze right now: ' + (err.message || err));
    } finally {
      btn.classList.remove('is-loading');
      btn.disabled = false;
    }
  });

  function tone(text){
    const s = (text||'').toLowerCase();
    if (/excellent|healthy|on track|nominal|ready/.test(s)) return 'good';
    if (/stuck|infected|severe|high risk|warning|critical/.test(s)) return 'bad';
    if (/slow|watch|monitor|caution|moderate/.test(s)) return 'warn';
    return '';
  }

  function renderResult(d){
    const setStat = (id, val, cls) => {
      const el = document.getElementById(id);
      el.textContent = val ?? '—';
      el.className = 'stat-value ' + (cls || tone(val));
    };
    setStat('r-fg', d.predicted_fg ? Number(d.predicted_fg).toFixed(3) : '—');
    setStat('r-att', d.attenuation_pct ? d.attenuation_pct + '%' : '—');
    setStat('r-abv', d.abv_estimate ? d.abv_estimate + '%' : '—');
    setStat('r-health', d.fermentation_health || '—');
    setStat('r-days', (d.days_to_package ?? '—') + (typeof d.days_to_package === 'number' ? ' days' : ''));
    setStat('r-risk', d.off_flavor_risk || '—');

    document.getElementById('r-summary').innerHTML = `<p>${escapeHtml(d.summary||'')}</p>`;
    const actions = (d.recommendations || []).map(r => `<li>${escapeHtml(r)}</li>`).join('') || '<li>No actions needed — batch looks on track.</li>';
    document.getElementById('r-actions').innerHTML = actions;

    result.classList.remove('hidden');
    result.scrollIntoView({behavior:'smooth', block:'start'});
  }

  function escapeHtml(s){return String(s||'').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}

  shareTwitter?.addEventListener('click', () => {
    if(!lastAnalysis) return;
    const t = `My ${document.getElementById('style').value || 'batch'} is ${lastAnalysis.fermentation_health}. Predicted FG ${Number(lastAnalysis.predicted_fg).toFixed(3)}, ${lastAnalysis.abv_estimate}% ABV. Analyzed in seconds by Krausen.`;
    const url = `https://twitter.com/intent/tweet?text=${encodeURIComponent(t)}&url=${encodeURIComponent(location.href)}`;
    window.open(url, '_blank');
  });

  shareCopy?.addEventListener('click', async () => {
    if(!lastAnalysis) return;
    const txt = [
      `Krausen batch report — ${document.getElementById('style').value}`,
      `Predicted FG: ${lastAnalysis.predicted_fg}`,
      `Attenuation: ${lastAnalysis.attenuation_pct}%`,
      `ABV est: ${lastAnalysis.abv_estimate}%`,
      `Health: ${lastAnalysis.fermentation_health}`,
      `Days to package: ${lastAnalysis.days_to_package}`,
      `Off-flavor risk: ${lastAnalysis.off_flavor_risk}`,
      '',
      lastAnalysis.summary,
      '',
      'Get your own at krausen.majorsolutions.studio'
    ].join('\n');
    try { await navigator.clipboard.writeText(txt); shareCopy.textContent = 'Copied!'; setTimeout(()=>shareCopy.textContent='Copy result',1500); }
    catch { alert('Could not copy'); }
  });

  subForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('email').value.trim();
    if(!email) return;
    subStatus.textContent = 'Signing up…';
    try {
      const r = await fetch('/api/subscribe', {
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body: JSON.stringify({email, source:'tool'}),
      });
      if(!r.ok) throw new Error(await r.text());
      subStatus.textContent = "You're on the list. First digest goes out Sunday evening.";
      document.getElementById('email').value = '';
      if (window.posthog) posthog.capture('subscribe_tool', {source:'tool'});
    } catch(err){
      subStatus.textContent = "Couldn't sign you up. Try again in a minute.";
    }
  });

  async function loadRecent(){
    try {
      const r = await fetch('/api/history?limit=5');
      if(!r.ok) throw new Error('no history');
      const data = await r.json();
      const list = document.getElementById('recent-list');
      if(!data.batches || !data.batches.length){
        list.innerHTML = '<li class="muted">Be the first to analyze a batch today.</li>';
        return;
      }
      list.innerHTML = data.batches.map(b => `
        <li>
          <span><strong>${escapeHtml(b.beer_style)}</strong> · OG ${Number(b.og).toFixed(3)} → ${Number(b.target_fg).toFixed(3)}</span>
          <span class="meta">${escapeHtml(b.created_at||'')}</span>
        </li>
      `).join('');
    } catch(e){
      document.getElementById('recent-list').innerHTML = '<li class="muted">No public batches yet.</li>';
    }
  }

  loadRecent();
})();

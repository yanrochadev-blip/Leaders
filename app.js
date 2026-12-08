const $ = id => document.getElementById(id);
const statuses = [
  'Novo',
  'Contato realizado',
  'Respondeu',
  'Reunião agendada',
  'Proposta enviada',
  'Venda fechada',
  'Não contatar'
];

let leads = [];
let current = null;
let sortCol = 'score';
let sortDir = -1;
const selectedIds = new Set();

const uid = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}[c]));
const money = n => Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

function toast(msg, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  const icon = type === 'error' ? 'bi-exclamation-triangle' : type === 'success' ? 'bi-check-circle' : 'bi-info-circle';
  el.innerHTML = `<i class="bi ${icon}"></i><span>${esc(msg)}</span>`;
  $('toastContainer').appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s';
    setTimeout(() => el.remove(), 250);
  }, 3600);
}

const contactFields = [
  ['name', 'Nome profissional / clínica', 'text', true],
  ['specialty', 'Especialidade / segmento'],
  ['city', 'Cidade / bairro'],
  ['phone', 'Telefone / WhatsApp comercial'],
  ['email', 'E-mail comercial'],
  ['site', 'Site próprio (URL)'],
  ['bio_link', 'Linktree / Bio (URL)'],
  ['instagram', 'Instagram (URL ou @)'],
  ['type', 'Tipo de oportunidade', ['A verificar', 'Sem site identificado', 'Site com melhorias']],
  ['score', 'Nota de oportunidade (0 a 10)', 'number'],
  ['status', 'Status no funil', statuses],
  ['permission', 'Contato autorizado?', ['Não verificado', 'Sim', 'Não']]
];

const auditFields = [
  ['positive', 'Pontos positivos identificados', 'textarea', false, true],
  ['negative', 'Pontos de melhoria / hipóteses', 'textarea', false, true],
  ['message', 'Mensagem comercial personalizada', 'textarea', false, true]
];

const notesFields = [
  ['proposal', 'Sugestão técnica de projeto', 'textarea', false, true],
  ['details', 'Detalhes extraídos da pesquisa', 'textarea', false, true],
  ['notes', 'Histórico / próximo passo', 'textarea', false, true],
  ['source', 'Fonte / link original da pesquisa', 'text', false, true]
];

const allFieldKeys = [...contactFields, ...auditFields, ...notesFields].map(f => f[0]);

function normalize(x) {
  const y = {};
  for (const k of allFieldKeys) y[k] = String(x[k] ?? '');
  return {
    ...y,
    id: String(x.id || uid()),
    name: y.name.trim(),
    status: statuses.includes(y.status) ? y.status : 'Novo',
    type: ['A verificar', 'Sem site identificado', 'Site com melhorias'].includes(y.type) ? y.type : 'A verificar',
    score: Math.min(10, Math.max(0, Number(y.score) || 0)),
    permission: ['Sim', 'Não'].includes(y.permission) ? y.permission : 'Não verificado',
    commercial: x.commercial && typeof x.commercial === 'object' && !Array.isArray(x.commercial) ? x.commercial : {}
  };
}

async function saveLead(lead) {
  render();
  try {
    const r = await fetch('/api/leads/upsert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(lead)
    });
    if (!r.ok) throw Error('Falha ao salvar no servidor.');
  } catch (e) {
    toast(e.message + ' Exporte um backup.', 'error');
  }
}

async function saveBulkLeads(list) {
  render();
  try {
    const r = await fetch('/api/leads/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(list)
    });
    if (!r.ok) throw Error('Falha ao salvar lote no servidor.');
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function removeLead(id) {
  leads = leads.filter(x => x.id !== id);
  selectedIds.delete(id);
  render();
  try {
    const r = await fetch('/api/leads/' + encodeURIComponent(id), { method: 'DELETE' });
    if (!r.ok) throw Error('Falha ao excluir no servidor.');
    toast('Lead excluído.', 'success');
  } catch (e) {
    toast(e.message, 'error');
  }
}

function formatWAUrl(x) {
  let n = String(x.phone || '').replace(/\D/g, '');
  if (n.length === 10 || n.length === 11) n = '55' + n;
  if (!/^55\d{10,11}$/.test(n)) return null;
  return `https://wa.me/${n}?text=${encodeURIComponent(x.message || '')}`;
}

function formatIgUrl(ig) {
  const s = String(ig || '').trim();
  if (!s) return null;
  if (s.startsWith('http')) return s;
  return 'https://instagram.com/' + s.replace(/^@/, '');
}

function calcProposalTotal(c) {
  if (!c || !c.base) return 0;
  return Number(c.base || 0) + Math.max(0, Number(c.pages || 5) - 5) * 150 + Number(c.seo || 0) + Number(c.booking || 0);
}

function updateBulkBar() {
  const count = selectedIds.size;
  $('bulkBar').classList.toggle('hidden', count === 0);
  $('selectedCount').textContent = `${count} lead(s) selecionado(s)`;
}

function render() {
  const pipelineCount = leads.filter(x => ['Respondeu', 'Reunião agendada', 'Proposta enviada'].includes(x.status)).length;
  const totalPipelineValue = leads
    .filter(x => ['Proposta enviada', 'Venda fechada'].includes(x.status))
    .reduce((acc, x) => acc + calcProposalTotal(x.commercial), 0);

  const counts = [
    ['Total de leads', leads.length, 'bi-people'],
    ['Sem site identificado', leads.filter(x => x.type === 'Sem site identificado').length, 'bi-globe2'],
    ['Em negociação', pipelineCount, 'bi-chat-dots'],
    ['Propostas / Fechados', totalPipelineValue > 0 ? money(totalPipelineValue) : leads.filter(x => x.status === 'Venda fechada').length, 'bi-trophy']
  ];

  $('stats').innerHTML = counts
    .map(([k, v, icon]) => `
      <div class="stat">
        <div>
          <span class="muted">${k}</span>
          <b>${v}</b>
        </div>
        <div class="stat-icon"><i class="bi ${icon}"></i></div>
      </div>
    `)
    .join('');

  const q = $('filter').value.toLowerCase();
  const t = $('typeFilter').value;
  const s = $('statusFilter').value;

  const list = leads
    .filter(x =>
      [x.name, x.city, x.specialty].join(' ').toLowerCase().includes(q) &&
      (!t || x.type === t) &&
      (!s || x.status === s)
    )
    .sort((a, b) => {
      const va = a[sortCol] ?? '';
      const vb = b[sortCol] ?? '';
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * sortDir;
      return String(va).localeCompare(String(vb), 'pt-BR') * sortDir;
    });

  $('rows').innerHTML = list.length
    ? list.map(x => {
        const waUrl = x.permission === 'Sim' && x.status !== 'Não contatar' ? formatWAUrl(x) : null;
        const igUrl = formatIgUrl(x.instagram);
        const checked = selectedIds.has(x.id) ? 'checked' : '';
        return `
          <tr>
            <td><input type="checkbox" class="row-check" data-id="${esc(x.id)}" ${checked} style="width:auto;margin:0"></td>
            <td>
              <strong>${esc(x.name)}</strong>
              <small>${esc(x.city)}${x.specialty ? ' · ' + esc(x.specialty) : ''}${x.phone ? ' · <i class="bi bi-telephone"></i> ' + esc(x.phone) : ''}</small>
            </td>
            <td><span class="pill ${x.type === 'Sem site identificado' ? 'info' : ''}">${esc(x.type)}</span></td>
            <td><span class="pill ${x.score >= 8 ? 'high' : x.score >= 5 ? 'medium' : ''}">${x.score}/10</span></td>
            <td><span class="pill">${esc(x.status)}</span></td>
            <td>
              <div class="row-actions">
                <button class="secondary" data-edit="${esc(x.id)}"><i class="bi bi-pencil-square"></i> Ficha</button>
                ${x.site ? `<a class="btn secondary icon-only" href="${esc(x.site)}" target="_blank" rel="noopener noreferrer" title="Abrir Site"><i class="bi bi-box-arrow-up-right"></i></a>` : ''}
                ${x.bio_link ? `<a class="btn secondary icon-only" href="${esc(x.bio_link)}" target="_blank" rel="noopener noreferrer" title="Abrir Linktree/Bio"><i class="bi bi-link-45deg"></i></a>` : ''}
                ${igUrl ? `<a class="btn secondary icon-only" href="${esc(igUrl)}" target="_blank" rel="noopener noreferrer" title="Abrir Instagram"><i class="bi bi-instagram"></i></a>` : ''}
                ${waUrl ? `<a class="btn secondary icon-only" href="${esc(waUrl)}" target="_blank" rel="noopener noreferrer" title="Abrir WhatsApp"><i class="bi bi-whatsapp"></i></a>` : ''}
              </div>
            </td>
          </tr>
        `;
      }).join('')
    : '<tr><td colspan="6" class="empty"><i class="bi bi-inbox" style="font-size:28px;display:block;margin-bottom:8px"></i>Nenhum lead encontrado. Cadastre, pesquise ou importe sua base.</td></tr>';

  updateBulkBar();

  $('lanes').innerHTML = statuses
    .map(st => {
      const laneLeads = leads.filter(x => x.status === st);
      return `
        <div class="lane" data-status="${esc(st)}">
          <div class="lane-header">
            <strong>${esc(st)}</strong>
            <span class="lane-count">${laneLeads.length}</span>
          </div>
          ${laneLeads.map(x => {
            const quoteVal = calcProposalTotal(x.commercial);
            return `
              <div class="leadcard" data-edit="${esc(x.id)}" draggable="true" tabindex="0" role="button">
                <strong>${esc(x.name)}</strong>
                <small>${esc(x.city)} · ${x.score}/10</small>
                <div class="card-badges">
                  ${x.phone ? '<span class="card-badge"><i class="bi bi-telephone"></i> Tel</span>' : ''}
                  ${x.site ? '<span class="card-badge"><i class="bi bi-globe"></i> Site</span>' : ''}
                  ${x.bio_link ? '<span class="card-badge"><i class="bi bi-link-45deg"></i> Bio</span>' : ''}
                  ${quoteVal > 0 ? `<span class="card-badge money">${money(quoteVal)}</span>` : ''}
                </div>
                <select class="lane-move" aria-label="Mover lead">
                  ${statuses.map(opt => `<option ${opt === st ? 'selected' : ''}>${esc(opt)}</option>`).join('')}
                </select>
              </div>
            `;
          }).join('')}
        </div>
      `;
    })
    .join('');
}

$('rows').addEventListener('change', e => {
  if (e.target.matches('.row-check')) {
    const id = e.target.dataset.id;
    if (e.target.checked) selectedIds.add(id);
    else selectedIds.delete(id);
    updateBulkBar();
  }
});

$('selectAll').onchange = e => {
  document.querySelectorAll('.row-check').forEach(cb => {
    cb.checked = e.target.checked;
    if (e.target.checked) selectedIds.add(cb.dataset.id);
    else selectedIds.delete(cb.dataset.id);
  });
  updateBulkBar();
};

$('bulkAuditBtn').onclick = async () => {
  const targets = leads.filter(x => selectedIds.has(x.id));
  if (!targets.length) return;
  const btn = $('bulkAuditBtn');
  const orig = btn.innerHTML;
  btn.disabled = true;
  let updated = 0;

  for (let i = 0; i < targets.length; i++) {
    btn.innerHTML = `<i class="bi bi-arrow-repeat spin"></i> Auditando ${i + 1}/${targets.length}...`;
    try {
      const r = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(targets[i])
      });
      if (r.ok) {
        const d = await r.json();
        const idx = leads.findIndex(x => x.id === targets[i].id);
        if (idx >= 0) {
          leads[idx] = normalize({ ...leads[idx], ...d, id: targets[i].id });
          updated++;
        }
      }
    } catch {}
  }

  if (updated) {
    await saveBulkLeads(leads.filter(x => selectedIds.has(x.id)));
    toast(`${updated} lead(s) auditado(s) e enriquecido(s) com sucesso!`, 'success');
  }
  btn.disabled = false;
  btn.innerHTML = orig;
};

$('bulkAuthorizeBtn').onclick = async () => {
  const targets = leads.filter(x => selectedIds.has(x.id));
  if (!targets.length) return;
  for (const x of targets) x.permission = 'Sim';
  await saveBulkLeads(targets);
  toast(`Contato autorizado para ${targets.length} lead(s)!`, 'success');
};

$('bulkDeleteBtn').onclick = async () => {
  const ids = [...selectedIds];
  if (!ids.length || !confirm(`Excluir ${ids.length} lead(s) selecionado(s)?`)) return;
  for (const id of ids) {
    await removeLead(id);
  }
  $('selectAll').checked = false;
};

function renderFieldGroup(fieldDefs, x) {
  return fieldDefs
    .map(([k, label, type = 'text', req = false, wide = false]) => {
      let inputHtml = '';
      if (Array.isArray(type)) {
        inputHtml = `<select name="${k}">${type.map(v => `<option ${v === x[k] ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>`;
      } else if (type === 'textarea') {
        inputHtml = `<textarea name="${k}">${esc(x[k])}</textarea>`;
      } else {
        inputHtml = `<input name="${k}" value="${esc(x[k])}" ${req ? 'required' : ''} ${type === 'number' ? 'type="number" min="0" max="10" step="0.1"' : ''}>`;
      }
      return `<label class="${wide ? 'wide' : ''}">${esc(label)}${inputHtml}</label>`;
    })
    .join('');
}

function switchModalTab(tabId) {
  document.querySelectorAll('#modalTabs button').forEach(b => b.classList.toggle('active', b.dataset.mtab === tabId));
  document.querySelectorAll('.modal-pane').forEach(p => p.classList.toggle('hidden', p.id !== tabId));
}

function edit(id) {
  current = id || null;
  const x = leads.find(v => v.id === id) || normalize({});
  $('editorTitle').textContent = current ? x.name : 'Novo lead';
  $('fieldsContact').innerHTML = renderFieldGroup(contactFields, x);
  $('fieldsAudit').innerHTML = renderFieldGroup(auditFields, x);
  $('fieldsNotes').innerHTML = renderFieldGroup(notesFields, x);
  $('analysisProgress').textContent = '';
  $('delete').hidden = !current;
  switchModalTab('tab-contact');
  $('editor').showModal();
}

const formData = () => Object.fromEntries(new FormData($('editForm')));

$('editForm').onsubmit = async e => {
  e.preventDefault();
  const old = leads.find(x => x.id === current) || {};
  const x = normalize({ ...old, ...formData(), id: current || uid() });
  if (!x.name) return;
  const i = leads.findIndex(y => y.id === current);
  if (i >= 0) leads[i] = x;
  else leads.push(x);
  $('editor').close();
  await saveLead(x);
  toast('Lead salvo com sucesso!', 'success');
};

$('add').onclick = () => edit();
$('close').onclick = () => $('editor').close();
$('delete').onclick = async () => {
  if (current && confirm('Tem certeza que deseja excluir este lead?')) {
    const idToRemove = current;
    $('editor').close();
    await removeLead(idToRemove);
  }
};

document.addEventListener('click', e => {
  const editTrigger = e.target.closest('[data-edit]');
  if (editTrigger && !e.target.closest('.lane-move')) {
    edit(editTrigger.dataset.edit);
    return;
  }

  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn) {
    document.querySelectorAll('main > section').forEach(s => s.classList.toggle('hidden', s.id !== tabBtn.dataset.tab));
    document.querySelectorAll('[data-tab]').forEach(n => n.classList.toggle('active', n === tabBtn));
    if (tabBtn.dataset.tab === 'search') loadHistory();
    if (tabBtn.dataset.tab === 'settings') {
      loadSettings();
      refreshQuota();
    }
    return;
  }

  const mtabBtn = e.target.closest('[data-mtab]');
  if (mtabBtn) {
    switchModalTab(mtabBtn.dataset.mtab);
    return;
  }

  const sortHeader = e.target.closest('th.sortable');
  if (sortHeader) {
    const col = sortHeader.dataset.sort;
    if (sortCol === col) sortDir *= -1;
    else {
      sortCol = col;
      sortDir = col === 'score' ? -1 : 1;
    }
    render();
  }
});

function moveLead(id, status) {
  const x = leads.find(y => y.id === id);
  if (!x || !statuses.includes(status) || x.status === status) return;
  if (x.status === 'Não contatar' && status !== 'Não contatar') {
    if (!confirm('Retirar da lista de Não Contatar? Isso não confirma autorização de contato.')) {
      render();
      return;
    }
  }
  x.status = status;
  if (status === 'Não contatar') x.permission = 'Não';
  saveLead(x);
  toast(`Movido para "${status}"`);
}

$('lanes').addEventListener('change', e => {
  if (e.target.matches('.lane-move')) {
    const card = e.target.closest('.leadcard');
    if (card) moveLead(card.dataset.edit, e.target.value);
  }
});

$('lanes').addEventListener('dragstart', e => {
  const card = e.target.closest('.leadcard');
  if (card) e.dataTransfer.setData('text/plain', card.dataset.edit);
});

$('lanes').addEventListener('dragover', e => {
  const lane = e.target.closest('.lane');
  if (lane) {
    e.preventDefault();
    lane.classList.add('drag-over');
  }
});

$('lanes').addEventListener('dragleave', e => {
  const lane = e.target.closest('.lane');
  if (lane && !lane.contains(e.relatedTarget)) lane.classList.remove('drag-over');
});

$('lanes').addEventListener('drop', e => {
  const lane = e.target.closest('.lane');
  if (lane) {
    e.preventDefault();
    lane.classList.remove('drag-over');
    moveLead(e.dataTransfer.getData('text/plain'), lane.dataset.status);
  }
});

['filter', 'typeFilter', 'statusFilter'].forEach(id => $(id).addEventListener('input', render));
$('statusFilter').innerHTML += statuses.map(v => `<option>${esc(v)}</option>`).join('');

async function copyText(t) {
  try {
    await navigator.clipboard.writeText(t);
    toast('Texto copiado para a área de transferência!', 'success');
  } catch {
    prompt('Copie o texto:', t);
  }
}

$('copyMessage').onclick = () => copyText(formData().message);

$('openWA').onclick = () => {
  const x = formData();
  if (x.status === 'Não contatar' || x.permission !== 'Sim') {
    toast('Altere "Contato autorizado?" para Sim antes de abrir o WhatsApp.', 'error');
    switchModalTab('tab-contact');
    return;
  }
  const url = formatWAUrl(x);
  if (!url) {
    toast('Informe um telefone brasileiro válido com DDD.', 'error');
    switchModalTab('tab-contact');
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
};

async function loadHistory() {
  try {
    const r = await fetch('/api/history');
    if (!r.ok) return;
    const list = await r.json();
    $('searchHistory').innerHTML = list.length
      ? list.map(h => `
          <span class="history-chip" data-seg="${esc(h.segment)}" data-city="${esc(h.city)}" data-src="${esc(h.source)}">
            <i class="bi bi-arrow-repeat"></i> ${esc(h.segment)} · ${esc(h.city)} (${h.count} leads · ${esc(h.created_at)})
          </span>
        `).join('')
      : 'Nenhuma pesquisa registrada ainda.';
  } catch {}
}

$('searchHistory').addEventListener('click', e => {
  const chip = e.target.closest('.history-chip');
  if (!chip) return;
  const f = $('searchForm');
  f.elements.segment.value = chip.dataset.seg;
  f.elements.city.value = chip.dataset.city;
  f.elements.source.value = chip.dataset.src;
  toast('Parâmetros preenchidos a partir do histórico.');
});

async function runSearch(force = false) {
  const btn = $('searchBtn');
  const statusBox = $('searchStatus');
  btn.disabled = true;
  btn.innerHTML = '<i class="bi bi-arrow-repeat spin"></i> Pesquisando...';
  statusBox.classList.remove('hidden');
  statusBox.textContent = 'Consultando fontes e verificando presença digital...';

  try {
    const fd = new FormData($('searchForm'));
    const payload = {
      ...Object.fromEntries(fd),
      verify_nominal: $('searchForm').elements.verify_nominal.checked,
      force
    };
    const r = await fetch('/api/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const d = await r.json();
    if (!r.ok) throw Error(d.error);

    if (d.cached_warning) {
      statusBox.textContent = d.message;
      if (confirm(d.message)) {
        return await runSearch(true);
      }
      return;
    }

    const newLeads = d.leads.map(normalize);
    leads.push(...newLeads);
    await saveBulkLeads(newLeads);
    statusBox.textContent = `${d.message}\n${d.warnings.join('\n')}`;
    toast(`${newLeads.length} novos leads adicionados à base!`, 'success');
    loadHistory();
  } catch (err) {
    statusBox.textContent = 'Erro: ' + err.message;
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="bi bi-search"></i> Pesquisar agora';
    refreshQuota();
  }
}

$('searchForm').onsubmit = e => {
  e.preventDefault();
  runSearch(false);
};

$('copyQuery').onclick = () => copyText(JSON.stringify(Object.fromEntries(new FormData($('searchForm'))), null, 2));

$('analyzeLead').onclick = async () => {
  const b = $('analyzeLead');
  const origHtml = b.innerHTML;
  b.disabled = true;
  b.innerHTML = '<i class="bi bi-arrow-repeat spin"></i> Analisando...';
  $('analysisProgress').textContent = 'Lendo HTML/Linktree, extraindo contatos, testando PageSpeed Mobile e gerando mensagem...';

  try {
    const r = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(formData())
    });
    const d = await r.json();
    if (!r.ok) throw Error(d.error);

    for (const k of ['positive', 'negative', 'proposal', 'message', 'phone', 'email', 'instagram', 'bio_link', 'type']) {
      const el = $('editForm').elements.namedItem(k);
      if (el && typeof d[k] === 'string' && d[k].trim()) el.value = d[k];
    }
    if (d.score !== undefined) {
      $('editForm').elements.namedItem('score').value = d.score;
    }

    $('analysisProgress').textContent = d.analysis_warning || 'Auditoria e enriquecimento concluídos com sucesso!';
    toast('Diagnóstico e contatos atualizados!', 'success');

    if (current) {
      const i = leads.findIndex(x => x.id === current);
      if (i >= 0) {
        leads[i] = normalize({ ...leads[i], ...formData(), id: current });
        await saveLead(leads[i]);
      }
    }
  } catch (e) {
    toast('Falha na análise: ' + e.message, 'error');
    $('analysisProgress').textContent = '';
  } finally {
    b.disabled = false;
    b.innerHTML = origHtml;
  }
};

$('auditSite').onclick = () => {
  const url = formData().site.trim();
  try {
    const u = new URL(url);
    if (!['http:', 'https:'].includes(u.protocol)) throw Error();
    window.open('https://pagespeed.web.dev/analysis?url=' + encodeURIComponent(u.href), '_blank', 'noopener,noreferrer');
  } catch {
    toast('Informe uma URL válida (https://...) na aba Dados & Contato.', 'error');
  }
};

// Exportar JSON
$('export').onclick = () => {
  const u = URL.createObjectURL(new Blob([JSON.stringify(leads, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = u;
  a.download = `leadfinder-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(u), 1000);
};

// Exportar Excel (.xlsx)
$('exportExcel').onclick = () => {
  if (typeof XLSX === 'undefined') {
    toast('Biblioteca Excel indisponível (verifique a internet).', 'error');
    return;
  }
  const rows = leads.map(x => ({
    'Nome': x.name,
    'Especialidade': x.specialty,
    'Cidade / Bairro': x.city,
    'Telefone / WhatsApp': x.phone,
    'E-mail': x.email,
    'Site': x.site,
    'Linktree / Bio': x.bio_link,
    'Instagram': x.instagram,
    'Oportunidade': x.type,
    'Nota': x.score,
    'Status': x.status,
    'Autorizado': x.permission,
    'Pontos Positivos': x.positive,
    'Pontos de Melhoria': x.negative,
    'Mensagem': x.message,
    'Observações': x.notes
  }));

  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Leads');
  XLSX.writeFile(wb, `leadfinder-leads-${new Date().toISOString().slice(0, 10)}.xlsx`);
  toast('Planilha Excel exportada!', 'success');
};

$('import').onclick = () => $('file').click();

const normKey = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const isInvalidVal = v => {
  const t = normKey(v);
  return !t || t === 'nao verificada' || t === 'nao verificado' || t === '-' || t === 'n/a';
};

function extractPhoneAndEmail(text) {
  const raw = String(text || '');
  const emailMatch = raw.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  const phoneMatch = raw.match(/(?:\+?55\s?)?\(?\d{2}\)?\s?9?\d{4}[-.\s]?\d{4}/);
  return {
    email: emailMatch ? emailMatch[0].toLowerCase() : '',
    phone: phoneMatch ? phoneMatch[0].trim() : ''
  };
}

function splitPosNeg(text) {
  const raw = String(text || '');
  const posMatch = raw.match(/Positivos?:\s*([\s\S]*?)(?=Negativos?:|$)/i);
  const negMatch = raw.match(/Negativos?:\s*([\s\S]*?)$/i);
  if (posMatch || negMatch) {
    return {
      positive: posMatch ? posMatch[1].trim() : '',
      negative: negMatch ? negMatch[1].trim() : ''
    };
  }
  return { positive: '', negative: raw.trim() };
}

function parseSheetWithSmartHeader(worksheet, sheetTitle = '') {
  const matrix = XLSX.utils.sheet_to_json(worksheet, { header: 1, defval: '' });
  if (!matrix.length) return [];

  let headerRowIdx = 0;
  for (let i = 0; i < Math.min(15, matrix.length); i++) {
    const rowNorm = matrix[i].map(normKey);
    if (rowNorm.some(cell => cell.startsWith('nome') || cell === 'empresa' || cell === 'clinica')) {
      headerRowIdx = i;
      break;
    }
  }

  const headers = matrix[headerRowIdx].map(h => String(h || '').trim());
  const titleHint = normKey(matrix.slice(0, headerRowIdx).flat().join(' ') + ' ' + sheetTitle);
  const sheetIsNoSite = titleHint.includes('sem site');
  const sheetCityHint = titleHint.includes('sao paulo') || titleHint.includes(' sp') ? 'São Paulo, SP' : titleHint.includes('rj') || titleHint.includes('rio de janeiro') ? 'Rio de Janeiro, RJ' : '';

  const results = [];
  for (let r = headerRowIdx + 1; r < matrix.length; r++) {
    const rowArr = matrix[r];
    if (!rowArr || !rowArr.some(c => String(c).trim() !== '')) continue;

    const mapped = {
      source: `Planilha: ${sheetTitle}`,
      city: sheetCityHint
    };
    const extraNotes = [];
    let siteRating = '';

    headers.forEach((hRaw, idx) => {
      const valRaw = String(rowArr[idx] ?? '').trim();
      if (isInvalidVal(valRaw)) return;
      const h = normKey(hRaw);

      if (h.startsWith('nome') || h === 'empresa' || h === 'clinica') {
        mapped.name = valRaw;
      } else if (h.includes('site') && (h.includes('url') || h === 'site' || h === 'website')) {
        if (valRaw.startsWith('http') || valRaw.includes('.')) mapped.site = valRaw;
      } else if (h.includes('avaliacao do site') || h === 'avaliacao') {
        siteRating = normKey(valRaw);
      } else if (h.includes('usuario') && h.includes('instagram')) {
        if (!mapped.instagram) mapped.instagram = valRaw;
      } else if (h.includes('instagram')) {
        mapped.instagram = valRaw;
      } else if (h.includes('bairro') || h.includes('cidade') || h.includes('regiao') || h.includes('endereco')) {
        mapped.city = valRaw;
      } else if (h.includes('contato') && (h.includes('whatsapp') || h.includes('telefone') || h.includes('e-mail'))) {
        const extracted = extractPhoneAndEmail(valRaw);
        if (extracted.phone) mapped.phone = extracted.phone;
        if (extracted.email) mapped.email = extracted.email;
        extraNotes.push('Contato bruto: ' + valRaw);
      } else if (h.includes('whatsapp') || h.includes('telefone') || h.includes('celular')) {
        const extracted = extractPhoneAndEmail(valRaw);
        if (extracted.phone && !mapped.phone) {
          mapped.phone = extracted.phone;
        } else {
          if (valRaw.toLowerCase().includes('linktree') || valRaw.toLowerCase().includes('beacons')) {
            mapped.negative = 'Usa botão de WhatsApp via Linktree/Bio em vez de site profissional próprio.';
          }
          extraNotes.push(`${hRaw}: ${valRaw}`);
        }
      } else if (h.includes('e-mail') || h.includes('email')) {
        const extracted = extractPhoneAndEmail(valRaw);
        if (extracted.email) mapped.email = extracted.email;
      } else if (h.includes('especialidade') || h.includes('servicos')) {
        mapped.specialty = valRaw;
      } else if (h.includes('especificacao') || h.includes('sobre a empresa') || h.includes('detalhes')) {
        mapped.details = valRaw;
        if (!mapped.specialty) mapped.specialty = 'Psicologia';
      } else if (h.includes('pontos positivos e negativos') || h.includes('gargalos')) {
        const split = splitPosNeg(valRaw);
        mapped.positive = split.positive;
        mapped.negative = split.negative;
      } else if (h.includes('pontos positivos')) {
        mapped.positive = valRaw;
      } else if (h.includes('pontos negativos') || h.includes('melhoria')) {
        mapped.negative = valRaw;
      } else if (h.includes('mensagem')) {
        mapped.message = valRaw;
      } else if (h.includes('score') || h.includes('nota') || h.includes('pontuacao')) {
        mapped.score = Number(String(valRaw).replace(',', '.')) || 0;
      } else if (h.includes('status')) {
        mapped.status = valRaw;
      } else {
        extraNotes.push(`${hRaw}: ${valRaw}`);
      }
    });

    if (!mapped.name) continue;

    if (mapped.site) {
      mapped.type = 'Site com melhorias';
      if (!mapped.score) {
        mapped.score = siteRating === 'ruim' ? 9 : siteRating === 'regular' ? 7 : siteRating === 'bom' ? 5 : 6;
      }
    } else if (sheetIsNoSite) {
      mapped.type = 'Sem site identificado';
      if (!mapped.score) mapped.score = 8;
    } else {
      mapped.type = 'A verificar';
      if (!mapped.score) mapped.score = 5;
    }

    if (extraNotes.length) {
      mapped.notes = extraNotes.join(' | ');
    }

    const normalizedLead = normalize(mapped);
    if (!normalizedLead.message) {
      normalizedLead.message = generatePersuasiveDraft('Principal', normalizedLead);
    }
    results.push(normalizedLead);
  }

  return results;
}

$('file').onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;

  try {
    const ext = f.name.split('.').pop().toLowerCase();
    let parsedLeads = [];

    if (ext === 'json') {
      const rawList = JSON.parse(await f.text());
      if (!Array.isArray(rawList)) throw Error('O JSON deve conter uma lista de leads.');
      parsedLeads = rawList.map(normalize).filter(x => x.name);
    } else if (['xlsx', 'xls', 'csv'].includes(ext)) {
      if (typeof XLSX === 'undefined') throw Error('Biblioteca de planilhas não carregada.');
      const buffer = await f.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: 'array' });
      for (const sheetName of workbook.SheetNames) {
        const sheetLeads = parseSheetWithSmartHeader(workbook.Sheets[sheetName], `${f.name} (${sheetName})`);
        parsedLeads.push(...sheetLeads);
      }
    } else {
      throw Error('Formato não suportado. Use .xlsx, .xls, .csv ou .json.');
    }

    if (!parsedLeads.length) {
      throw Error('Nenhum lead válido encontrado na planilha.');
    }

    const imported = [];
    let skipped = 0;

    for (const x of parsedLeads) {
      const phoneDigits = x.phone.replace(/\D/g, '');
      const isDuplicate = leads.some(y =>
        y.id === x.id ||
        normKey(y.name) === normKey(x.name) ||
        (phoneDigits.length >= 10 && y.phone.replace(/\D/g, '') === phoneDigits) ||
        (x.site && y.site && x.site.toLowerCase().replace(/\/$/, '') === y.site.toLowerCase().replace(/\/$/, '')) ||
        (x.instagram && y.instagram && x.instagram.toLowerCase().replace(/\/$/, '') === y.instagram.toLowerCase().replace(/\/$/, ''))
      );

      if (isDuplicate) {
        skipped++;
        continue;
      }

      leads.push(x);
      imported.push(x);
    }

    if (imported.length) {
      await saveBulkLeads(imported);
      toast(`${imported.length} lead(s) importado(s)${skipped ? ` (${skipped} duplicado(s) ignorado(s))` : ''}!`, 'success');
    } else {
      toast(skipped ? `Todos os ${skipped} leads da planilha já estavam cadastrados.` : 'Nenhum lead inédito encontrado.', 'info');
    }
  } catch (err) {
    toast('Erro ao ler arquivo: ' + err.message, 'error');
  } finally {
    e.target.value = '';
  }
};

$('demo').onclick = async () => {
  const examples = [
    {
      name: 'Clínica Exemplo A (fictícia)',
      city: 'Copacabana, RJ',
      specialty: 'Psicologia clínica',
      type: 'Sem site identificado',
      score: 9,
      positive: 'Identidade visual profissional no Instagram',
      proposal: 'Site institucional com apresentação das abordagens e agendamento direto via WhatsApp'
    },
    {
      name: 'Consultório Odontológico Exemplo B (fictício)',
      city: 'Tijuca, RJ',
      specialty: 'Odontologia estética',
      site: 'https://exemplo-odonto.com.br',
      type: 'Site com melhorias',
      score: 8,
      status: 'Proposta enviada',
      commercial: { base: 1800, pages: 6, seo: 300, booking: 250, maintenance: 150, deposit: 50 }
    }
  ];
  const added = [];
  for (const raw of examples) {
    if (!leads.some(y => y.name === raw.name)) {
      const x = normalize(raw);
      x.message = generatePersuasiveDraft('Principal', x);
      leads.push(x);
      added.push(x);
    }
  }
  if (added.length) {
    await saveBulkLeads(added);
    toast('Exemplos fictícios adicionados!', 'success');
  } else {
    toast('Os exemplos já estão carregados.');
  }
};

// Gerador de mensagens chamativas por cenário (Sem site / Só Linktree / Site com melhorias)
const tones = ['Principal (Impacto)', 'Só Linktree / Bio', 'Sem Site (Google & Credibilidade)', 'Melhoria de Site (Conversão)'];

function generatePersuasiveDraft(mode, x) {
  const name = x.name || 'sua clínica';
  const hasSite = Boolean((x.site || '').trim());
  const notesAll = `${x.bio_link || ''} ${x.notes || ''} ${x.negative || ''} ${x.source || ''}`.toLowerCase();
  const isLinktree = Boolean((x.bio_link || '').trim()) || /linktr\.ee|beacons|linktree|bio\.link/.test(notesAll);

  if (mode === 'Só Linktree / Bio' || (mode === 'Principal (Impacto)' && !hasSite && isLinktree)) {
    return `Olá, ${name}! Tudo bem? Vi o perfil de vocês e notei que hoje vocês usam um link de bio (Linktree/agregador) para atender os clientes. O problema é que esse tipo de link não aparece nas buscas do Google e não mostra todo o profissionalismo do seu trabalho. Um site próprio funciona como um consultório/vitrine aberto 24h que atrai clientes da sua região todos os dias. Posso te enviar uma prévia visual de como ficaria o site de vocês?`;
  }

  if (mode === 'Sem Site (Google & Credibilidade)' || (mode === 'Principal (Impacto)' && !hasSite)) {
    return `Olá, ${name}! Tudo bem? Encontrei o trabalho de vocês na região e vi que ainda não possuem um site próprio. Hoje, antes de agendar um atendimento, a maioria das pessoas pesquisa no Google para ter segurança — e quem não tem site acaba perdendo clientes prontos para a concorrência. Montei um protótipo rápido de como ficaria um site moderno para valorizar o atendimento de vocês. Posso te mostrar aqui sem compromisso?`;
  }

  if (mode === 'Melhoria de Site (Conversão)' || (mode === 'Principal (Impacto)' && hasSite)) {
    const negLow = (x.negative || '').toLowerCase();
    let problem = 'alguns gargalos na versão para celular que fazem clientes desistirem antes de chamar no WhatsApp';
    if (negLow.includes('lento') || negLow.includes('pagespeed mobile baixo')) {
      problem = 'que o carregamento no celular está lento — e hoje mais da metade dos visitantes fecha o site se ele demora a abrir';
    } else if (negLow.includes('whatsapp')) {
      problem = 'que falta um botão de WhatsApp rápido e visível logo no topo para converter quem entra pelo celular';
    } else if (negLow.includes('https')) {
      problem = 'que o navegador mostra alerta de "site não seguro", o que faz novos clientes perderem a confiança na hora';
    }
    return `Olá, equipe de ${name}! Tudo bem? Acessei o site de vocês e notei ${problem}. Como hoje quase todo mundo pesquisa pelo celular, pequenos ajustes no visual e na velocidade multiplicam os agendamentos. Preparei uma demonstração de como o site de vocês pode ficar muito mais moderno e rápido. Posso te enviar?`;
  }

  return `Olá, ${name}! Tudo bem? Trabalho com desenvolvimento de sites focados em gerar mais clientes e agendamentos. Preparei uma ideia visual personalizada para ${name}. Posso te mostrar sem compromisso?`;
}

$('toneButton').onclick = () => {
  const x = formData();
  $('toneOptions').replaceChildren();
  for (const t of tones) {
    const wrap = document.createElement('div');
    wrap.className = 'tonecard';
    const label = document.createElement('label');
    label.textContent = t;
    const ta = document.createElement('textarea');
    ta.value = generatePersuasiveDraft(t, x);
    const b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = '<i class="bi bi-check2"></i> Aplicar esta mensagem';
    b.onclick = () => {
      $('editForm').elements.message.value = ta.value;
      $('toneDialog').close();
      switchModalTab('tab-audit');
      toast('Mensagem aplicada!');
    };
    wrap.append(label, ta, b);
    $('toneOptions').append(wrap);
  }
  $('toneDialog').showModal();
};
$('toneClose').onclick = () => $('toneDialog').close();

function proposalData() {
  const f = Object.fromEntries(new FormData($('salesForm')));
  return {
    ...f,
    base: Math.max(0, Number(f.base) || 0),
    pages: Math.max(1, Math.min(30, Number(f.pages) || 1)),
    seo: Math.max(0, Number(f.seo) || 0),
    booking: Math.max(0, Number(f.booking) || 0),
    maintenance: Math.max(0, Number(f.maintenance) || 0),
    deposit: Math.max(0, Math.min(100, Number(f.deposit) || 0))
  };
}

function calcQuote() {
  const p = proposalData();
  const v = calcProposalTotal(p);
  $('quoteTotal').textContent = money(v);
  $('quoteBreakdown').textContent = `Entrada (${p.deposit}%): ${money((v * p.deposit) / 100)} · Saldo na entrega: ${money(v * (1 - p.deposit / 100))} · Manutenção opcional: ${money(p.maintenance)}/mês`;
}

$('salesForm').addEventListener('input', calcQuote);

function nicheDefaults(x) {
  const spec = (x.specialty || '').toLowerCase();
  if (spec.includes('odonto') || spec.includes('dent')) {
    return {
      segment: x.specialty || 'Odontologia',
      theme: 'blue',
      headline: 'Sorrisos saudáveis com tecnologia de ponta e atendimento humanizado',
      subheadline: 'Agende sua avaliação de forma rápida e conheça nossos tratamentos personalizados para toda a família.',
      services: 'Avaliação e Prevenção Completa\nEstética Dental e Clareamento a Laser\nImplantes e Reabilitação Oral\nOrtodontia Moderna'
    };
  }
  if (spec.includes('adv') || spec.includes('jur') || spec.includes('direito')) {
    return {
      segment: x.specialty || 'Advocacia Especializada',
      theme: 'dark',
      headline: 'Assessoria jurídica estratégica com segurança, agilidade e transparência',
      subheadline: 'Defesa técnica dos seus direitos com atendimento direto e acompanhamento próximo em cada etapa.',
      services: 'Consultoria Jurídica Preventiva\nAtuação Contenciosa e Processual\nAnálise de Contratos e Pareceres\nAtendimento Online e Presencial'
    };
  }
  if (spec.includes('estét') || spec.includes('arq') || spec.includes('derma')) {
    return {
      segment: x.specialty || 'Estética & Bem-estar',
      theme: 'sand',
      headline: 'Excelência, sofisticação e cuidado personalizado em cada detalhe',
      subheadline: 'Protocolos exclusivos desenvolvidos para realçar sua beleza natural com conforto e segurança.',
      services: 'Protocolos Faciais Personalizados\nTratamentos Corporais Avançados\nAvaliação Estética Individualizada\nAgendamento Flexível'
    };
  }
  return {
    segment: x.specialty || 'Psicologia & Saúde Emocional',
    theme: 'sage',
    headline: 'Acolhimento, escuta qualificada e cuidado com a sua saúde emocional',
    subheadline: 'Atendimento ético e humanizado, presencial ou online, para ajudar você a superar desafios e viver com mais equilíbrio.',
    services: 'Psicoterapia Individual (Adultos e Adolescentes)\nAtendimento Online com Sigilo e Conforto\nAvaliação Neuropsicológica\nAcompanhamento de Ansiedade e Estresse'
  };
}

$('salesButton').onclick = () => {
  const x = formData();
  const old = leads.find(y => y.id === current)?.commercial || {};
  const niche = nicheDefaults(x);
  const defaults = {
    agency: 'YanDev Soluções Digitais',
    base: 1500,
    pages: 5,
    seo: 0,
    booking: 0,
    maintenance: 0,
    deposit: 50,
    deadline: '15 dias úteis',
    scope: 'Website institucional responsivo (desktop e mobile), botão flutuante de WhatsApp, SEO local para aparecer no Google e carregamento ultra-rápido.',
    ...niche
  };
  for (const [k, v] of Object.entries({ ...defaults, ...old })) {
    const el = $('salesForm').elements.namedItem(k);
    if (el) el.value = v;
  }
  $('salesName').textContent = x.name || 'Novo lead';
  calcQuote();
  $('salesDialog').showModal();
};

$('salesClose').onclick = () => $('salesDialog').close();

$('salesForm').onsubmit = async e => {
  e.preventDefault();
  if (!current) {
    toast('Salve o lead antes de vincular a proposta.', 'error');
    return;
  }
  const x = leads.find(y => y.id === current);
  if (!x) return;
  x.commercial = proposalData();
  await saveLead(x);
  toast('Orçamento e protótipo salvos no lead!', 'success');
};

function docHtml(title, body, style = '') {
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.3/font/bootstrap-icons.min.css">
<style>
  * { box-sizing: border-box; }
  body { font: 15px/1.65 'Inter', system-ui, sans-serif; color: #1e293b; margin: 0; background: #f1f5f9; }
  .print-bar { position: fixed; bottom: 20px; right: 20px; background: #0f172a; color: #fff; border: 0; padding: 12px 18px; border-radius: 30px; cursor: pointer; font-weight: 600; box-shadow: 0 10px 25px rgba(0,0,0,0.25); z-index: 99; display: flex; align-items: center; gap: 8px; }
  main { max-width: 860px; margin: 40px auto; background: #fff; padding: 48px; border-radius: 16px; box-shadow: 0 10px 40px rgba(15,23,42,0.06); }
  h1 { font-size: 32px; letter-spacing: -0.02em; margin: 8px 0 12px; color: #0f172a; }
  h2 { font-size: 19px; margin: 32px 0 12px; color: #0f172a; border-bottom: 1px solid #e2e8f0; padding-bottom: 8px; }
  p { white-space: pre-wrap; margin: 0 0 14px; }
  .tag { font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: .1em; color: #2563eb; }
  table { width: 100%; border-collapse: collapse; margin: 16px 0; }
  th, td { padding: 12px; border-bottom: 1px solid #e2e8f0; text-align: left; }
  th { background: #f8fafc; font-size: 12px; text-transform: uppercase; color: #64748b; }
  .total-row td { font-size: 20px; font-weight: 700; color: #0f172a; background: #eff6ff; }
  .timeline { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin: 16px 0; }
  .step { background: #f8fafc; border: 1px solid #e2e8f0; padding: 14px; border-radius: 10px; }
  .step strong { display: block; color: #1e40af; margin-bottom: 4px; }
  footer { margin-top: 40px; padding-top: 18px; border-top: 1px solid #e2e8f0; font-size: 12px; color: #64748b; }
  @media print { .print-bar { display: none; } body { background: #fff; } main { margin: 0; padding: 12px; box-shadow: none; max-width: none; } }
  @media (max-width: 640px) { main { margin: 0; padding: 24px; } .timeline { grid-template-columns: 1fr; } }
  ${style}
</style>
</head>
<body>
  <button class="print-bar" onclick="window.print()"><i class="bi bi-printer"></i> Imprimir / Salvar PDF</button>
  <main>${body}</main>
</body>
</html>`;
}

function openDoc(html) {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  window.open(url, '_blank', 'noopener,noreferrer');
  setTimeout(() => URL.revokeObjectURL(url), 120000);
}

function downloadDoc(html, name) {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function buildProposal() {
  const x = formData();
  const p = proposalData();
  const v = calcProposalTotal(p);
  const extraPages = Math.max(0, p.pages - 5) * 150;

  return docHtml(
    `Proposta Comercial — ${x.name}`,
    `<p class="tag">Proposta Comercial · ${esc(new Date().toLocaleDateString('pt-BR'))}</p>
     <h1>Presença Digital &amp; Website Profissional</h1>
     <p>Preparado exclusivamente para <strong>${esc(x.name)}</strong>${p.agency ? ' por <strong>' + esc(p.agency) + '</strong>' : ''}.</p>
     
     <h2>1. Diagnóstico e Oportunidade</h2>
     <p><strong>Pontos fortes atuais:</strong>\n${esc(x.positive || 'Presença digital identificada.')}</p>
     <p><strong>Oportunidades de evolução:</strong>\n${esc(x.negative || 'Criação de canal próprio para buscas no Google e conversão de clientes.')}</p>
     
     <h2>2. Escopo do Projeto (${p.pages} páginas)</h2>
     <p>${esc(p.scope)}</p>
     
     <h2>3. Etapas de Execução (Prazo: ${esc(p.deadline)})</h2>
     <div class="timeline">
       <div class="step"><strong>Etapa 1 · Estrutura</strong>Briefing, arquitetura de conteúdo e identidade visual.</div>
       <div class="step"><strong>Etapa 2 · Desenvolvimento</strong>Construção responsiva, SEO técnico e botões de conversão.</div>
       <div class="step"><strong>Etapa 3 · Publicação</strong>Revisão final, testes de velocidade e lançamento oficial.</div>
     </div>
     
     <h2>4. Investimento</h2>
     <table>
       <thead><tr><th>Item</th><th>Descrição</th><th>Valor</th></tr></thead>
       <tbody>
         <tr><td>Projeto Base</td><td>Design e desenvolvimento (até 5 páginas)</td><td>${money(p.base)}</td></tr>
         ${extraPages > 0 ? `<tr><td>Páginas Adicionais</td><td>${p.pages - 5} página(s) extra(s)</td><td>${money(extraPages)}</td></tr>` : ''}
         ${p.seo > 0 ? `<tr><td>SEO Avançado</td><td>Otimização on-page e indexação local</td><td>${money(p.seo)}</td></tr>` : ''}
         ${p.booking > 0 ? `<tr><td>Agendamento Online</td><td>Integração de fluxo de agendamento</td><td>${money(p.booking)}</td></tr>` : ''}
         <tr class="total-row"><td colspan="2">Investimento Total</td><td>${money(v)}</td></tr>
       </tbody>
     </table>
     <p><strong>Condições de pagamento:</strong> Entrada de ${p.deposit}% (${money((v * p.deposit) / 100)}) no início e saldo de ${money(v * (1 - p.deposit / 100))} na entrega.${p.maintenance > 0 ? `\n<strong>Manutenção mensal opcional:</strong> ${money(p.maintenance)}/mês (atualizações e suporte técnico).` : ''}</p>
     <footer>Proposta válida por 15 dias. Custos de registro de domínio e hospedagem terceirizada não estão inclusos, salvo acordo expresso.</footer>`
  );
}

$('previewQuote').onclick = () => openDoc(buildProposal());
$('downloadQuote').onclick = () => downloadDoc(buildProposal(), 'proposta-comercial.html');

const themes = {
  sage: { bg: '#f0fdf4', soft: '#dcfce7', primary: '#166534', dark: '#052e16' },
  blue: { bg: '#f0f9ff', soft: '#e0f2fe', primary: '#0369a1', dark: '#0c4a6e' },
  sand: { bg: '#fafaf9', soft: '#f5ebe0', primary: '#78350f', dark: '#451a03' },
  dark: { bg: '#f8fafc', soft: '#e2e8f0', primary: '#1e293b', dark: '#0f172a' }
};

// Protótipo de Website de Alta Conversão (V2)
function buildDemo() {
  const x = formData();
  const p = proposalData();
  const c = themes[p.theme] || themes.sage;
  const phoneClean = String(x.phone || '').replace(/\D/g, '');
  const waHref = phoneClean.length >= 10
    ? `https://wa.me/${phoneClean.startsWith('55') ? phoneClean : '55' + phoneClean}?text=${encodeURIComponent('Olá! Vim pelo site e gostaria de agendar um atendimento.')}`
    : '#contato';

  const serviceCards = p.services
    .split('\n')
    .filter(s => s.trim())
    .map(s => `
      <div class="svc-card">
        <div class="svc-icon"><i class="bi bi-check2-circle"></i></div>
        <h3>${esc(s)}</h3>
        <p>Atendimento individualizado com foco em resultados, acolhimento e transparência em cada etapa.</p>
      </div>
    `)
    .join('');

  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(x.name || 'Website Profissional')} · ${esc(p.segment)}</title>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.3/font/bootstrap-icons.min.css">
<style>
  * { box-sizing: border-box; scroll-behavior: smooth; }
  body { margin: 0; font: 15.5px/1.6 'Inter', system-ui, sans-serif; color: #1e293b; background: #fff; }
  .preview-banner { background: #0f172a; color: #e2e8f0; text-align: center; padding: 8px 16px; font-size: 12.5px; }
  .preview-banner strong { color: #38bdf8; }
  nav { max-width: 1120px; margin: 0 auto; padding: 18px 24px; display: flex; justify-content: space-between; align-items: center; }
  .logo { font-weight: 800; font-size: 19px; color: ${c.dark}; display: flex; align-items: center; gap: 8px; }
  .nav-links { display: flex; gap: 22px; align-items: center; }
  .nav-links a { text-decoration: none; color: #475569; font-weight: 500; font-size: 14px; }
  .btn-primary { background: ${c.primary}; color: #fff !important; padding: 11px 20px; border-radius: 9px; text-decoration: none; font-weight: 600; display: inline-flex; align-items: center; gap: 8px; transition: transform .15s, opacity .15s; }
  .btn-primary:hover { transform: translateY(-2px); opacity: .94; }
  .hero-wrap { background: linear-gradient(180deg, ${c.bg} 0%, #ffffff 100%); padding: 64px 24px 72px; }
  .hero { max-width: 1120px; margin: 0 auto; display: grid; grid-template-columns: 1.3fr 0.9fr; gap: 40px; align-items: center; }
  .badge { display: inline-flex; align-items: center; gap: 6px; background: ${c.soft}; color: ${c.dark}; padding: 6px 14px; border-radius: 30px; font-size: 12.5px; font-weight: 600; margin-bottom: 16px; }
  .hero h1 { font-size: clamp(30px, 4vw, 44px); line-height: 1.15; letter-spacing: -0.03em; color: ${c.dark}; margin: 0 0 16px; }
  .hero p { font-size: 17px; color: #475569; margin: 0 0 26px; max-width: 560px; }
  .hero-card { background: #fff; border: 1px solid #e2e8f0; border-radius: 18px; padding: 28px; box-shadow: 0 20px 45px rgba(15,23,42,0.07); }
  .hero-card h3 { margin: 0 0 14px; color: ${c.dark}; font-size: 17px; }
  .check-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 12px; font-size: 14px; color: #334155; }
  .check-list li { display: flex; align-items: center; gap: 10px; }
  .check-list i { color: ${c.primary}; font-size: 17px; }
  section { max-width: 1120px; margin: 0 auto; padding: 60px 24px; }
  .sec-head { text-align: center; max-width: 620px; margin: 0 auto 40px; }
  .sec-head h2 { font-size: 28px; color: ${c.dark}; margin: 0 0 10px; letter-spacing: -0.02em; }
  .grid-svc { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 20px; }
  .svc-card { border: 1px solid #e2e8f0; border-radius: 14px; padding: 24px; background: #fff; transition: box-shadow .15s; }
  .svc-card:hover { box-shadow: 0 12px 30px rgba(15,23,42,0.06); }
  .svc-icon { width: 42px; height: 42px; border-radius: 10px; background: ${c.soft}; color: ${c.primary}; display: grid; place-items: center; font-size: 20px; margin-bottom: 14px; }
  .svc-card h3 { margin: 0 0 8px; font-size: 17px; color: ${c.dark}; }
  .svc-card p { margin: 0; font-size: 14px; color: #64748b; }
  .faq-grid { display: grid; gap: 12px; max-width: 780px; margin: 0 auto; }
  details { border: 1px solid #e2e8f0; border-radius: 10px; padding: 16px 20px; background: #f8fafc; }
  summary { font-weight: 600; color: ${c.dark}; cursor: pointer; }
  details p { margin: 10px 0 0; font-size: 14px; color: #475569; }
  .cta-box { background: ${c.dark}; color: #fff; border-radius: 20px; padding: 48px 32px; text-align: center; }
  .cta-box h2 { color: #fff; margin: 0 0 12px; font-size: 28px; }
  .cta-box p { color: #cbd5e1; max-width: 560px; margin: 0 auto 24px; }
  .wa-float { position: fixed; bottom: 22px; right: 22px; background: #16a34a; color: #fff; width: 56px; height: 56px; border-radius: 50%; display: grid; place-items: center; font-size: 26px; box-shadow: 0 10px 25px rgba(22,163,74,0.35); text-decoration: none; z-index: 90; }
  footer { background: #f8fafc; border-top: 1px solid #e2e8f0; padding: 32px 24px; text-align: center; font-size: 13px; color: #64748b; }
  @media (max-width: 780px) { .hero { grid-template-columns: 1fr; } .nav-links a:not(.btn-primary) { display: none; } }
</style>
</head>
<body>
  <div class="preview-banner">Protótipo Conceitual exclusivo para <strong>${esc(x.name || 'Cliente')}</strong> · Desenvolvido por ${esc(p.agency || 'YanDev')}</div>
  <nav>
    <div class="logo"><i class="bi bi-award-fill" style="color:${c.primary}"></i> ${esc(x.name || 'Clínica Exemplo')}</div>
    <div class="nav-links">
      <a href="#servicos">Especialidades</a>
      <a href="#duvidas">Dúvidas</a>
      <a href="#contato">Localização</a>
      <a href="${esc(waHref)}" target="_blank" rel="noopener noreferrer" class="btn-primary"><i class="bi bi-whatsapp"></i> Agendar agora</a>
    </div>
  </nav>

  <div class="hero-wrap">
    <div class="hero">
      <div>
        <div class="badge"><i class="bi bi-patch-check-fill"></i> ${esc(p.segment)}</div>
        <h1>${esc(p.headline)}</h1>
        <p>${esc(p.subheadline || 'Atendimento especializado com foco em resultados, ética e acolhimento.')}</p>
        <div style="display:flex;gap:12px;flex-wrap:wrap">
          <a href="${esc(waHref)}" target="_blank" rel="noopener noreferrer" class="btn-primary"><i class="bi bi-whatsapp"></i> Falar pelo WhatsApp</a>
          <a href="#servicos" style="padding:11px 20px;border-radius:9px;border:1px solid #cbd5e1;text-decoration:none;color:#1e293b;font-weight:600">Conhecer serviços</a>
        </div>
      </div>
      <div class="hero-card">
        <h3>Por que agendar conosco?</h3>
        <ul class="check-list">
          <li><i class="bi bi-check-circle-fill"></i> Atendimento humanizado e individualizado</li>
          <li><i class="bi bi-check-circle-fill"></i> Modalidade presencial e online com horário marcado</li>
          <li><i class="bi bi-check-circle-fill"></i> Agendamento rápido e direto sem burocracia</li>
          <li><i class="bi bi-geo-alt-fill"></i> ${esc(x.city || 'Localização de fácil acesso')}</li>
        </ul>
      </div>
    </div>
  </div>

  <section id="servicos">
    <div class="sec-head">
      <h2>Áreas de Atuação e Serviços</h2>
      <p style="color:#64748b">Soluções pensadas para oferecer suporte completo e resultados consistentes.</p>
    </div>
    <div class="grid-svc">${serviceCards}</div>
  </section>

  <section id="duvidas">
    <div class="sec-head">
      <h2>Dúvidas Frequentes</h2>
      <p style="color:#64748b">Informações rápidas para facilitar o seu primeiro contato.</p>
    </div>
    <div class="faq-grid">
      <details open><summary>Como funciona o primeiro atendimento?</summary><p>O primeiro contato serve para compreender suas necessidades, esclarecer dúvidas e definir o melhor plano de acompanhamento.</p></details>
      <details><summary>Vocês realizam atendimento online?</summary><p>Sim, oferecemos atendimento online com total sigilo, praticidade e a mesma qualidade do atendimento presencial.</p></details>
      <details><summary>Como faço para agendar um horário?</summary><p>Basta clicar em qualquer botão de WhatsApp nesta página para falar diretamente com nossa equipe e escolher o melhor horário.</p></details>
    </div>
  </section>

  <section id="contato">
    <div class="cta-box">
      <h2>Pronto para dar o próximo passo?</h2>
      <p>Entre em contato agora mesmo pelo WhatsApp e agende seu horário com praticidade.</p>
      <a href="${esc(waHref)}" target="_blank" rel="noopener noreferrer" class="btn-primary" style="background:#22c55e;color:#052e16 !important"><i class="bi bi-whatsapp"></i> Iniciar conversa no WhatsApp</a>
      <p style="margin-top:20px;font-size:13.5px;color:#94a3b8"><i class="bi bi-geo-alt"></i> ${esc(x.city || 'Endereço a confirmar')} ${x.phone ? ' · <i class="bi bi-telephone"></i> ' + esc(x.phone) : ''}</p>
    </div>
  </section>

  <a class="wa-float" href="${esc(waHref)}" target="_blank" rel="noopener noreferrer" title="Chamar no WhatsApp"><i class="bi bi-whatsapp"></i></a>

  <footer>
    <strong>${esc(x.name || 'Profissional')}</strong> · ${esc(p.segment)}<br>
    Layout demonstrativo exclusivo preparado para apresentação comercial.
  </footer>
</body>
</html>`;
}

$('previewDemo').onclick = () => openDoc(buildDemo());
$('downloadDemo').onclick = () => downloadDoc(buildDemo(), 'prototipo-site.html');

async function loadSettings() {
  try {
    const r = await fetch('/api/settings');
    if (!r.ok) return;
    const d = await r.json();
    $('serpapiStatus').textContent = d.serpapi_masked ? `Ativa: ${d.serpapi_masked}` : 'Não configurada';
    $('serperStatus').textContent = d.serper_masked ? `Ativa: ${d.serper_masked}` : 'Não configurada';
    $('serpapiLimitInput').value = d.search_limit || 250;
    $('serperLimitInput').value = d.serper_limit || 2500;
    $('ollamaModelInput').value = d.ollama_model || 'qwen2.5:3b';
  } catch {}
}

$('settingsForm').onsubmit = async e => {
  e.preventDefault();
  const payload = Object.fromEntries(new FormData($('settingsForm')));
  try {
    const r = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const d = await r.json();
    if (!r.ok) throw Error(d.error);
    $('serpapiInput').value = '';
    $('serperInput').value = '';
    toast('Chaves e limites salvos no .env com sucesso!', 'success');
    loadSettings();
    refreshQuota();
  } catch (err) {
    toast('Erro ao salvar configurações: ' + err.message, 'error');
  }
};

async function refreshQuota() {
  try {
    const r = await fetch('/api/usage');
    if (!r.ok) throw Error();
    const d = await r.json();

    const s1 = d.serpapi || { used: d.used, limit: d.limit, configured: d.search_configured };
    const s2 = d.serper || { used: 0, limit: 2500, configured: false };

    $('quota').textContent = `SerpApi: ${s1.used} de ${s1.limit} pesquisas usadas em ${d.month} (${s1.configured ? 'Ativa' : 'Não configurada'})`;
    $('quotaBar').max = Math.max(1, s1.limit);
    $('quotaBar').value = s1.used;

    $('quotaSerper').textContent = `Serper.dev (Fallback): ${s2.used} de ${s2.limit} pesquisas usadas em ${d.month} (${s2.configured ? 'Ativa' : 'Não configurada'})`;
    $('quotaSerperBar').max = Math.max(1, s2.limit);
    $('quotaSerperBar').value = s2.used;

    const anyConfigured = s1.configured || s2.configured;
    $('quotaBadge').textContent = anyConfigured ? 'Provedor Ativo' : 'Chave Pendente';
    $('quotaBadge').className = `pill ${anyConfigured ? 'high' : 'medium'}`;
  } catch {
    $('quota').textContent = 'Não foi possível consultar o servidor.';
  }
}

fetch('/api/leads')
  .then(r => {
    if (!r.ok) throw Error('Banco indisponível');
    return r.json();
  })
  .then(rows => {
    leads = rows.map(normalize);
    render();
  })
  .catch(e => toast(e.message + ' — execute python server.py', 'error'));

loadSettings();
refreshQuota();
render();
// --- GERADOR DE ID ESTÁVEL PARA TÓPICOS ---
function generateTopicId() {
    return 'tp_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5);
}

// --- CONSTANTES E ÍCONES ---
const SVG_BALANCE = `<svg class="icon-theme" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.21 15.89A10 10 0 1 1 8 2.83"></path><path d="M22 12A10 10 0 0 0 12 2v10z"></path></svg>`;

const SVG_DRAG_HANDLE = `<div class="drag-handle" title="Arraste para reordenar">
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="9" cy="5" r="1"></circle><circle cx="9" cy="12" r="1"></circle><circle cx="9" cy="19" r="1"></circle>
        <circle cx="15" cy="5" r="1"></circle><circle cx="15" cy="12" r="1"></circle><circle cx="15" cy="19" r="1"></circle>
    </svg>
</div>`;

const SVG_EDIT = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>`;

const SVG_DELETE = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>`;

const SVG_INDENT = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>`;

const SVG_OUTDENT = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"></polyline></svg>`;

const SVG_TRI_STATE_BTN = `
    <svg class="icon-state-open" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"></line></svg>
    <svg class="icon-state-done" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>
`;

const DOSSIE_CONFIG = {
    ro: {
        code: 'RO',
        label: 'Recurso Ordinário',
        importerTitle: 'Gerador de Dossiê Recursal',
        filePrefix: 'dossie',
        showSentences: true,
        showPreparo: true,
        tempestividadeBlocks: [
            {
                id: 'ed',
                title: 'Embargos de Declaração',
                prazoLabel: 'Prazo ED',
                prazoPlaceholder: 'Ex: 05 dias úteis',
                autoraLabel: 'Data ED — Parte Autora',
                reLabel: 'Data ED — Parte Ré'
            },
            {
                id: 'ro',
                title: 'Recurso Ordinário',
                prazoLabel: 'Prazo Recursal (Comum)',
                prazoPlaceholder: 'Ex: 08 dias úteis',
                autoraLabel: 'Data Recurso — Parte Autora',
                reLabel: 'Data Recurso — Parte Ré'
            },
            {
                id: 'cr',
                title: 'Contrarrazões',
                prazoLabel: 'Prazo das Contrarrazões',
                prazoPlaceholder: 'Ex: 08 dias úteis',
                autoraLabel: 'Data CR — Parte Autora',
                reLabel: 'Data CR — Parte Ré'
            }
        ]
    },
    ed: {
        code: 'ED',
        label: 'Embargos de Declaração',
        importerTitle: 'Gerador de Dossiê — Embargos de Declaração',
        filePrefix: 'dossie_ed',
        showSentences: false,
        showPreparo: false,
        tempestividadeBlocks: [
            {
                id: 'ed',
                title: 'Embargos de Declaração',
                prazoLabel: 'Prazo ED',
                prazoPlaceholder: 'Ex: 05 dias úteis',
                autoraLabel: 'Data ED — Parte Autora',
                reLabel: 'Data ED — Parte Ré'
            },
            {
                id: 'cr-ed',
                title: 'Contrarrazões aos Embargos de Declaração',
                prazoLabel: 'Prazo das Contrarrazões',
                prazoPlaceholder: 'Ex: 05 dias úteis',
                autoraLabel: 'Data CR — Parte Autora',
                reLabel: 'Data CR — Parte Ré'
            }
        ]
    },
    ai: {
        code: 'AI',
        label: 'Agravo de Instrumento',
        importerTitle: 'Gerador de Dossiê — Agravo de Instrumento',
        filePrefix: 'dossie_ai',
        showSentences: false,
        showPreparo: false,
        tempestividadeBlocks: [
            {
                id: 'ai',
                title: 'Agravo de Instrumento',
                prazoLabel: 'Prazo AI',
                prazoPlaceholder: 'Ex: 08 dias úteis',
                autoraLabel: 'Data AI — Parte Autora',
                reLabel: 'Data AI — Parte Ré'
            },
            {
                id: 'cm-ai',
                title: 'Contraminuta ao Agravo de Instrumento',
                prazoLabel: 'Prazo da Contraminuta',
                prazoPlaceholder: 'Ex: 08 dias úteis',
                autoraLabel: 'Data Contraminuta — Parte Autora',
                reLabel: 'Data Contraminuta — Parte Ré'
            }
        ]
    }
};

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function getActiveModuleKey() {
    const theme = (document.documentElement.getAttribute('data-theme') || 'ro').toLowerCase();
    return DOSSIE_CONFIG[theme] ? theme : 'ro';
}

function getActiveModuleConfig() {
    return DOSSIE_CONFIG[getActiveModuleKey()];
}

// Idempotente: segura para execução no gerador, na reidratação de backups e em SYNC_TOPICS
function applyModuleUI() {
    const cfg = getActiveModuleConfig();

    const importerBadge = document.getElementById('importer-module-badge');
    if (importerBadge) importerBadge.textContent = cfg.label;

    const importerTitle = document.getElementById('importer-title');
    if (importerTitle) importerTitle.textContent = cfg.importerTitle;

    const headerBadge = document.getElementById('header-module-badge');
    if (headerBadge) headerBadge.textContent = cfg.label;

    document.querySelectorAll('[data-module-only="ro"]').forEach(el => {
        el.hidden = !cfg.showSentences;
    });

    // Renumeração sequencial das seções visíveis (1..4 em RO; 1..3 em ED/AI)
    let sectionIndex = 1;
    document.querySelectorAll('.section-title[data-section-key]').forEach(titleEl => {
        const isRoOnly = titleEl.getAttribute('data-module-only') === 'ro';
        if (isRoOnly && !cfg.showSentences) return;

        const numSpan = titleEl.querySelector('.section-num');
        if (numSpan) {
            numSpan.textContent = `${sectionIndex}.`;
        }
        sectionIndex++;
    });

    syncAllFilledIndicators();
}

// --- MOTOR DE CHECKLIST EM 3 ESTADOS (0 = Oculto | 1 = Aberto | 2 = Conferido OK) ---
const TRI_STATE_TOOLTIPS = {
    0: 'Clique para abrir o formulário',
    1: 'Em preenchimento — clique novamente para marcar como conferido (OK)',
    2: 'Conferido (OK) — clique para desmarcar (dados mantidos)'
};

function setTriState(itemEl, nextState, options = {}) {
    if (!itemEl) return;
    const state = [0, 1, 2].includes(nextState) ? nextState : 0;

    itemEl.setAttribute('data-tri-state', String(state));
    itemEl.classList.toggle('completed', state === 2);

    if (options.isAutoOk && state === 2) {
        itemEl.setAttribute('data-auto-ok', 'true');
    } else {
        itemEl.removeAttribute('data-auto-ok');
    }

    const btn = itemEl.querySelector(':scope > .tri-state-header > .tri-state-btn');
    if (btn) {
        const ariaValue = state === 2 ? 'true' : (state === 1 ? 'mixed' : 'false');
        btn.setAttribute('aria-checked', ariaValue);
        btn.setAttribute('title', TRI_STATE_TOOLTIPS[state]);
    }

    updateFilledIndicator(itemEl);

    if (state === 1 && options.focusInput) {
        const firstInput = itemEl.querySelector(':scope > .tri-state-body input[type="text"]:not(:disabled)');
        if (firstInput) firstInput.focus();
    } else if (state === 2 && !itemEl.classList.contains('has-filled-data')) {
        const activeInBody = itemEl.querySelector(':scope > .tri-state-body :focus');
        if (activeInBody && typeof activeInBody.blur === 'function') {
            activeInBody.blur();
        }
    }
}

window.cycleTriState = function(btn) {
    const item = btn?.closest('.tri-state-item');
    if (!item) return;
    const current = parseInt(item.getAttribute('data-tri-state') || '0', 10);
    const next = (current + 1) % 3;
    setTriState(item, next, { focusInput: next === 1, isAutoOk: false });
};

window.openTriStateFromTitle = function(titleEl) {
    const item = titleEl?.closest('.tri-state-item');
    if (!item) return;
    const btn = item.querySelector(':scope > .tri-state-header > .tri-state-btn');
    if (btn) window.cycleTriState(btn);
};

window.updateFilledIndicator = function(itemEl) {
    if (!itemEl) return;
    const body = itemEl.querySelector(':scope > .tri-state-body');
    if (!body) return;

    const hasText = Array.from(body.querySelectorAll('input[type="text"], textarea')).some(el => {
        const val = (el.value || '').trim();
        return val !== '' && val !== 'N/A';
    });
    const hasChecked = Array.from(body.querySelectorAll('input[type="checkbox"]')).some(el => el.checked);

    itemEl.classList.toggle('has-filled-data', hasText || hasChecked);
};

function syncAllFilledIndicators() {
    document.querySelectorAll('.tri-state-item').forEach(item => updateFilledIndicator(item));
}

function renderTempestividadeSubBlock(block) {
    return `
        <div class="temp-sub-item tri-state-item" id="sub-temp-${block.id}" data-tri-state="0">
            <div class="tri-state-header">
                <button type="button" class="tri-state-btn" role="checkbox" aria-checked="false" onclick="cycleTriState(this)" title="${TRI_STATE_TOOLTIPS[0]}">
                    ${SVG_TRI_STATE_BTN}
                </button>
                <span class="item-title tri-state-title" onclick="openTriStateFromTitle(this)">${escapeHtml(block.title)}</span>
                <span class="filled-indicator">Preenchido</span>
            </div>
            <div class="tri-state-body">
                <div class="sub-form-row">
                    <div class="sub-form-col">
                        <label>${escapeHtml(block.prazoLabel)}</label>
                        <input type="text" class="input-details input-full-width" placeholder="${escapeHtml(block.prazoPlaceholder)}" oninput="this.setAttribute('value', this.value); updateFilledIndicator(this.closest('.tri-state-item'));">
                    </div>
                    <div class="sub-form-col">
                        <label>${escapeHtml(block.autoraLabel)}</label>
                        <input type="text" class="input-details input-full-width" placeholder="DD/MM/AAAA" oninput="this.setAttribute('value', this.value); updateFilledIndicator(this.closest('.tri-state-item'));">
                    </div>
                    <div class="sub-form-col">
                        <label>${escapeHtml(block.reLabel)}</label>
                        <input type="text" class="input-details input-full-width" placeholder="DD/MM/AAAA" oninput="this.setAttribute('value', this.value); updateFilledIndicator(this.closest('.tri-state-item'));">
                    </div>
                </div>
            </div>
        </div>
    `;
}

function createTriStateRowHTML(title, value = '') {
    const safeTitle = escapeHtml(title);
    const safeValue = escapeHtml(value);
    const hasDataClass = safeValue.trim() !== '' ? 'has-filled-data' : '';

    return `
        <div class="checklist-item tri-state-item ${hasDataClass}" data-tri-state="0">
            <div class="tri-state-header">
                <button type="button" class="tri-state-btn" role="checkbox" aria-checked="false" onclick="cycleTriState(this)" title="${TRI_STATE_TOOLTIPS[0]}">
                    ${SVG_TRI_STATE_BTN}
                </button>
                <span class="item-title tri-state-title" onclick="openTriStateFromTitle(this)">${safeTitle}</span>
                <span class="filled-indicator">Preenchido</span>
            </div>
            <div class="tri-state-body">
                <div class="input-block-wrapper">
                    <input type="text" class="input-details input-full-width" 
                           value="${safeValue}" 
                           placeholder="Digite observações aqui..."
                           oninput="this.setAttribute('value', this.value); updateFilledIndicator(this.closest('.tri-state-item'));">
                </div>
            </div>
        </div>`;
}

// --- 1. NORMALIZAÇÃO E TRADUTOR FLEXÍVEL ---
function normalizeData(data) {
    const mapping = {
        'temas_vinculantes': ['temas', 'temas_vinculado', 'temas_juridicos', 'vinculantes'],
        'topicos_do_recurso': ['topicos', 'lista_topicos', 'itens_recurso', 'trilha_julgamento'],
        'admissibilidade': ['preliminares', 'admissao', 'dados_processuais']
    };

    const normalized = { ...data };

    for (const [officialKey, aliases] of Object.entries(mapping)) {
        if (!normalized[officialKey]) {
            const foundAlias = aliases.find(alias => data[alias]);
            if (foundAlias) {
                normalized[officialKey] = data[foundAlias];
            }
        }
    }
    return normalized;
}

// --- 2. GERAÇÃO E LIMPEZA ---
async function generatePanel(isInternalGenerator = false) {
    try {
        const btn = document.querySelector('.btn-generate');
        
        // Trava o botão imediatamente para evitar duplos cliques (UX)
        if (btn) {
            if (btn.classList.contains('is-loading')) return; 
            btn.classList.add('is-loading'); 
            const span = btn.querySelector('span');
            if (span) span.innerText = "⏳ Processando...";
        }

        const inputElement = document.getElementById('json-input');
        const input = inputElement.value;
        let data = JSON.parse(input);

        data = normalizeData(data);

        const processInput = document.getElementById('process-id');
        const partiesInput = document.getElementById('parties-display');

        if (data.processo && data.processo.trim() !== "") {
            processInput.value = data.processo;
            processInput.setAttribute('value', data.processo);
        } else {
            processInput.value = "";
            processInput.setAttribute('value', '');
        }

        if (data.recorrente && data.recorrido && data.recorrente.trim() !== "") {
            const partesTexto = `Partes: ${data.recorrente} x ${data.recorrido}`;
            partiesInput.value = partesTexto;
            partiesInput.setAttribute('value', partesTexto);
        } else {
            partiesInput.value = "";
            partiesInput.setAttribute('value', '');
        }

        renderContent(data);
        
        // Empacota e envia a mensagem para o Gatekeeper pai.
        // Se der certo, este documento inteiro será destruído na próxima fração de segundo.
        requestAnimationFrame(() => {
            downloadBundledHTML(isInternalGenerator);
        });

    } catch (e) {
        console.error(e);
        alert("Erro na leitura do JSON: " + e.message);
        
        // Em caso de erro local (JSON.parse), destrava o botão
        const btn = document.querySelector('.btn-generate');
        if (btn) {
            btn.classList.remove('is-loading');
            const span = btn.querySelector('span');
            if (span) span.innerText = "Gerar Dossiê";
        }
    }
}

function limparJSON() {
    const input = document.getElementById('json-input');
    if (input.value.trim() !== "") {
        if (confirm('Deseja realmente limpar todo o texto da caixa de entrada?')) {
            input.value = '';
            input.focus();
        }
    }
}

function renderContent(data) {
    const cfg = getActiveModuleConfig();
    applyModuleUI();

    const themePanel = document.getElementById('theme-panel');
    themePanel.innerHTML = '';
    
    if (data.temas_vinculantes && Array.isArray(data.temas_vinculantes)) {
        data.temas_vinculantes.forEach(tema => {
            themePanel.innerHTML += `
                <div class="theme-card-top">
                    <div class="theme-info"><strong>${SVG_BALANCE} ${escapeHtml(tema.numero || '')}:</strong> ${escapeHtml(tema.descricao || '')}</div>
                    <div style="font-size:0.7rem; background: #fff; padding:2px 6px; border-radius:4px;">${escapeHtml(tema.impacto || '')}</div>
                </div>`;
        });
    }

    const admGenContainer = document.getElementById('adm-general');
    admGenContainer.innerHTML = '';
    
    const admData = data.admissibilidade || {};
    const subBlocksHTML = cfg.tempestividadeBlocks.map(renderTempestividadeSubBlock).join('');

    // Agrupador limpo sem checkbox binário: todos os prazos seguem o padrão uniforme de 3 estados
    let admHTML = `
        <div class="tempestividade-wrapper">
            <div class="temp-header">
                <span class="temp-group-title">Tempestividade e Prazos</span>
            </div>
            <div class="temp-sub-list">
                ${subBlocksHTML}
            </div>
        </div>
    `;

    // Preparo Recursal exibido exclusivamente em RO (excedente do JSON ignorado em ED/AI)
    if (cfg.showPreparo) {
        admHTML += createTriStateRowHTML('Preparo Recursal', admData.preparo || '');
    }

    admGenContainer.innerHTML = admHTML;

    const repData = admData.representacao || {};
    setupRepField('autor', repData.autor_da_acao);
    setupRepField('reu', repData.reu_da_acao);

    const topicContainer = document.getElementById('sortable-list');
    topicContainer.innerHTML = '';
    
    let topicsHTML = '';
    if (data.topicos_do_recurso && Array.isArray(data.topicos_do_recurso)) { 
        data.topicos_do_recurso.forEach(topic => {
            const topicId = generateTopicId();
            let partyClass = 'badge-author'; 
            let partyText = 'AUTOR';
            
            const recorrente = (topic.quem_recorre || '').toUpperCase();
            if (recorrente === 'RÉU DA AÇÃO' || recorrente === 'RÉU') { 
                partyClass = 'badge-defendant'; 
                partyText = 'RÉU'; 
            } else if (recorrente === 'AMBOS') { 
                partyClass = 'badge-joint'; 
                partyText = 'AMBOS'; 
            }

            const themeBadgeHTML = topic.tema_numero
                ? `<span class="badge-theme-tag">${escapeHtml(topic.tema_numero)}</span>`
                : '';

            topicsHTML += `
                <div class="checklist-item" draggable="true" data-topic-id="${topicId}">
                    ${SVG_DRAG_HANDLE}
                    <div class="action-buttons">
                        <button class="btn-icon icon-indent" onclick="toggleSubtopic(this)" title="Transformar em Subtópico">${SVG_INDENT}</button>
                        <button class="btn-icon icon-edit" onclick="editTopicTitle(this)" title="Renomear Tópico">${SVG_EDIT}</button>
                        <button class="btn-icon icon-delete" onclick="if(confirm('Deseja realmente remover este tópico?')) { this.closest('.checklist-item').remove(); updateTreeLines(); }" title="Excluir Tópico">${SVG_DELETE}</button>
                    </div>
                    <input type="checkbox" class="chk-input" onchange="toggleRow(this);">
                    <div class="item-content">
                        <span class="item-title" title="${escapeHtml(topic.resumo || '')}" onclick="copyTopicTitle(this)" style="cursor: pointer;">${escapeHtml(topic.titulo || '')}</span>
                    </div>
                    ${themeBadgeHTML}
                    <span class="badge ${partyClass}" 
                          onclick="rotateBadge(this);" 
                          title="Clique para alternar entre AUTOR, RÉU e AMBOS">${partyText}</span>
                </div>
            `;
        });
    }
    topicContainer.innerHTML = topicsHTML;
    setupDrag();
    updateTreeLines();
    syncAllFilledIndicators();
}

// 0. OUVINTE DE ERROS DO GATEKEEPER (NACK) E SINCRONIZAÇÃO DE TEMA
window.addEventListener('message', function(event) {
    if (!event.data || typeof event.data !== 'object') return;

    if (event.data.type === 'DOSSIE_ERROR') {
        const btn = document.querySelector('.btn-generate');
        if (btn) {
            btn.classList.remove('is-loading');
            const span = btn.querySelector('span');
            if (span) span.innerText = "Gerar Dossiê";
        }
        alert("Falha ao integrar o Dossiê: " + (event.data.message || "Erro desconhecido."));
    }

    if (event.data.type === 'SYNC_TOPICS' && event.data.theme) {
        if (['ro', 'ed', 'ai'].includes(event.data.theme)) {
            document.documentElement.setAttribute('data-theme', event.data.theme);
            applyModuleUI();
        }
    }
});

// --- 3. INICIALIZAÇÃO LIMPA E ATUALIZAÇÃO DE LINHAS ---
document.addEventListener('DOMContentLoaded', () => {
    // Nunca chama renderContent() na reidratação para preservar estado salvo
    applyModuleUI();

    const importer = document.getElementById('json-importer');
    if (!importer || importer.style.display === 'none') {
        setupDrag(); 
        updateTreeLines();
        syncAllFilledIndicators();
    }
    window.addEventListener('resize', updateTreeLines);
});

function updateTreeLines() {
    const list = document.getElementById('sortable-list');
    if (!list) return;
    const items = list.querySelectorAll('.checklist-item');
    
    items.forEach(item => item.classList.remove('has-children'));
    
    items.forEach((item, index) => {
        const oldLine = item.querySelector('.tree-line');
        if (oldLine) oldLine.remove();

        if (item.classList.contains('is-subtopic')) {
            const prev = items[index - 1];
            if (prev) {
                prev.classList.add('has-children');

                const line = document.createElement('div');
                line.className = 'tree-line';
                
                const itemRect = item.getBoundingClientRect();
                const prevRect = prev.getBoundingClientRect();
                
                const topOffset = (prevRect.top + prevRect.height / 2) - itemRect.top;
                
                line.style.top = topOffset + 'px';
                line.style.bottom = '50%'; 
                
                item.appendChild(line);
            }
        }
    });
}

// --- 4. HELPERS DE INTERAÇÃO ---
function setupRepField(type, dataObj) {
    if(!dataObj) return;
    const chk = document.getElementById(`chk-rep-${type}`);
    const input = document.getElementById(`input-rep-${type}`);
    
    // Força o checkbox a nascer sempre desmarcado, ignorando o status da IA
    if(chk) chk.checked = false;
    
    if(input && dataObj.obs) {
        input.value = dataObj.obs;
        input.setAttribute('value', dataObj.obs);
    }
    checkRepStatus(); 
}

function checkRepStatus() {
    const chkAutor = document.getElementById('chk-rep-autor');
    const chkReu = document.getElementById('chk-rep-reu');
    const row = document.getElementById('rep-row-main');

    if (chkAutor && chkReu && row) {
        const currentState = parseInt(row.getAttribute('data-tri-state') || '0', 10);
        const isAutoOk = row.getAttribute('data-auto-ok') === 'true';

        if (chkAutor.checked && chkReu.checked) {
            if (currentState !== 2) {
                setTriState(row, 2, { isAutoOk: true });
            }
        } else if (currentState === 2 && isAutoOk) {
            // Rebaixa apenas se o OK foi automático; respeita integralmente o OK manual
            setTriState(row, 1, { isAutoOk: false });
        } else {
            updateFilledIndicator(row);
        }
    }
}

function rotateBadge(el) {
    const states = ['badge-author', 'badge-defendant', 'badge-joint'];
    const texts = ['AUTOR', 'RÉU', 'AMBOS'];
    let currentIdx = states.indexOf(el.classList.contains('badge-defendant') ? 'badge-defendant' : (el.classList.contains('badge-joint') ? 'badge-joint' : 'badge-author'));
    const nextIdx = (currentIdx + 1) % 3;
    el.classList.remove(...states);
    el.classList.add(states[nextIdx]);
    el.innerText = texts[nextIdx];
}

// Preservado exclusivamente para os checkboxes da Trilha de Julgamento (Seção 4)
function toggleRow(chk) {
    const item = chk.closest('.checklist-item');
    if (item) chk.checked ? item.classList.add('completed') : item.classList.remove('completed');
}

// Construção segura via DOM APIs (imune a aspas e tags HTML; preserva handlers em outerHTML)
function editTopicTitle(btn) {
    const contentDiv = btn.closest('.checklist-item')?.querySelector('.item-content');
    const titleSpan = contentDiv?.querySelector('.item-title');
    if (!titleSpan) return;

    const currentTitle = titleSpan.textContent || '';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'item-title-input';
    input.value = currentTitle;
    input.setAttribute('value', currentTitle);
    input.setAttribute('data-orig-tooltip', titleSpan.getAttribute('title') || '');
    input.setAttribute('oninput', "this.setAttribute('value', this.value);");
    input.setAttribute('onblur', 'saveTopicTitle(this)');
    input.setAttribute('onkeypress', "if(event.key === 'Enter') this.blur();");

    contentDiv.replaceChildren(input);
    input.focus();
}

function saveTopicTitle(input) {
    const newTitle = input.value.trim() || 'Tópico sem nome';
    const originalTooltip = input.getAttribute('data-orig-tooltip') || '';
    const contentDiv = input.closest('.item-content');
    if (!contentDiv) return;

    const span = document.createElement('span');
    span.className = 'item-title';
    span.title = originalTooltip;
    span.style.cursor = 'pointer';
    span.setAttribute('onclick', 'copyTopicTitle(this)');
    span.textContent = newTitle;

    contentDiv.replaceChildren(span);
    updateTreeLines();
}

function toggleSubtopic(btn) {
    const item = btn.closest('.checklist-item');
    const prevItem = item.previousElementSibling;

    if (!item.classList.contains('is-subtopic') && (!prevItem || prevItem.classList.contains('dragging'))) {
        alert("O primeiro item da trilha não pode ser um subtópico.");
        return;
    }

    item.classList.toggle('is-subtopic');

    if(item.classList.contains('is-subtopic')) {
        btn.innerHTML = SVG_OUTDENT;
        btn.title = "Promover a Tópico Principal";
    } else {
        btn.innerHTML = SVG_INDENT;
        btn.title = "Transformar em Subtópico";
    }
    
    updateTreeLines();
}

/* Funções de manipulação de observações removidas */

function addNewTopic() {
    const container = document.getElementById('sortable-list');
    if (!container) return;
    
    const div = document.createElement('div');
    div.className = 'checklist-item';
    div.setAttribute('draggable', 'true');
    div.dataset.topicId = generateTopicId();
    
    div.innerHTML = `
        ${SVG_DRAG_HANDLE}
        <div class="action-buttons">
            <button class="btn-icon icon-indent" onclick="toggleSubtopic(this)" title="Transformar em Subtópico">${SVG_INDENT}</button>
            <button class="btn-icon icon-edit" onclick="editTopicTitle(this)" title="Renomear Tópico">${SVG_EDIT}</button>
            <button class="btn-icon icon-delete" onclick="if(confirm('Deseja realmente remover este tópico?')) { this.closest('.checklist-item').remove(); updateTreeLines(); }" title="Excluir Tópico">${SVG_DELETE}</button>
        </div>
        <input type="checkbox" class="chk-input" onchange="toggleRow(this);">
        <div class="item-content">
            <input type="text" class="item-title-input" placeholder="Digite o nome do tópico..." oninput="this.setAttribute('value', this.value);" onblur="saveTopicTitle(this)" onkeypress="if(event.key === 'Enter') this.blur();">
        </div>
        <span class="badge badge-author" onclick="rotateBadge(this);" title="Clique para alternar entre AUTOR, RÉU e AMBOS">AUTOR</span>
    `;
    
    container.appendChild(div);
    setupDrag(); 
    updateTreeLines();
    
    const novoInput = div.querySelector('.item-title-input');
    if(novoInput) novoInput.focus();
}

// --- 5. EXPORTAÇÃO COMPLETA ---
async function downloadBundledHTML(isInternalGenerator = false) {
    document.querySelectorAll('input[type="checkbox"]').forEach(c => c.checked ? c.setAttribute('checked', 'checked') : c.removeAttribute('checked'));
    document.querySelectorAll('input[type="text"]').forEach(i => {
        i.setAttribute('value', i.value);
        if (i.disabled) i.setAttribute('disabled', 'disabled');
        else i.removeAttribute('disabled');
    });
    
    const cfg = getActiveModuleConfig();
    const activeTheme = getActiveModuleKey();
    const clone = document.documentElement.cloneNode(true);
    
    // Congela o módulo ativo para autonomia do arquivo standalone (no iframe, o hospedeiro reforça via data-theme)
    clone.setAttribute('data-theme', activeTheme);
    
    // Higienização determinística do clone
    clone.querySelector('#theme-detector')?.remove();
    clone.querySelector('#jn-ipc-bridge')?.remove();
    clone.querySelector('#json-importer')?.remove();
    clone.querySelector('#btn-version')?.remove();
    clone.querySelector('#version-modal')?.remove();
    clone.querySelector('script[src*="versions.js"]')?.remove();

    // Remove fisicamente blocos exclusivos de RO ao exportar ED ou AI
    if (!cfg.showSentences) {
        clone.querySelectorAll('[data-module-only="ro"]').forEach(el => el.remove());
    }
    
    const container = clone.querySelector('#panel-container');
    if (container) container.style.display = 'block';

    try {
        // Inline do CSS apenas se ainda houver <link> externo (pula em re-salvamentos no srcdoc/standalone)
        const cloneLink = clone.querySelector('link#main-css, link[href*="style.css"]');
        const liveCssLink = document.getElementById('main-css');
        if (cloneLink && liveCssLink && liveCssLink.href) {
            try {
                const cssResponse = await fetch(liveCssLink.href);
                if (cssResponse.ok) {
                    const styleTag = document.createElement('style');
                    styleTag.id = 'dossie-inline-css';
                    styleTag.textContent = await cssResponse.text();
                    cloneLink.replaceWith(styleTag);
                }
            } catch (err) {
                console.warn("CSS externo inacessível no empacotamento.", err);
            }
        }

        // Inline do JS apenas se o script ainda for externo (evita fetch quebrado em about:srcdoc)
        const cloneExternalScript = clone.querySelector('script#dossie-app-script[src], script[src*="script.js"]');
        if (cloneExternalScript) {
            const liveAppScript = document.getElementById('dossie-app-script') || document.querySelector('script[src*="script.js"]');
            const scriptTag = document.createElement('script');
            scriptTag.id = 'dossie-app-script';

            try {
                const scriptUrl = liveAppScript?.src || 'script.js';
                const jsResponse = await fetch(scriptUrl);
                if (!jsResponse.ok) throw new Error(`HTTP ${jsResponse.status}`);
                scriptTag.textContent = await jsResponse.text();
            } catch (err) {
                console.warn("Falha ao buscar script.js externo. Usando fallback seguro por ID.", err);
                const inlineFallback = document.getElementById('dossie-app-script');
                if (inlineFallback && inlineFallback.textContent.trim()) {
                    scriptTag.textContent = inlineFallback.textContent;
                }
            }

            if (scriptTag.textContent.trim()) {
                cloneExternalScript.replaceWith(scriptTag);
            }
        }

        const finalHTML = '<!DOCTYPE html>\n' + clone.outerHTML;

        if (isInternalGenerator && window.parent && window.parent !== window) {
            window.parent.postMessage({ 
                type: 'DOSSIE_GENERATED', 
                html: finalHTML 
            }, '*');
        }

        const blob = new Blob([finalHTML], { type: 'text/html' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;

        const now = new Date();
        const yyyy = now.getFullYear();
        const mm = String(now.getMonth() + 1).padStart(2, '0');
        const dd = String(now.getDate()).padStart(2, '0');
        const hh = String(now.getHours()).padStart(2, '0');
        const min = String(now.getMinutes()).padStart(2, '0');

        const rawProc = document.getElementById('process-id')?.value || '';
        const procNum = rawProc.replace(/[^0-9]/g, '');
        const processoSeguro = procNum ? procNum : 'sem_processo';

        // Nomeação contextual: _dossie_ (RO), _dossie_ed_ (ED) ou _dossie_ai_ (AI)
        a.download = `${yyyy}${mm}${dd}_${cfg.filePrefix}_${processoSeguro}_${hh}${min}.html`;
        
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);

    } catch (e) {
        console.error(e);
        alert("Erro ao empacotar arquivo: " + e.message);
    }
}

// --- 6. DRAG & DROP ---
function setupDrag() {
    const list = document.getElementById("sortable-list");
    if (!list) return;
    
    let dragged = null;
    let draggedChildren = [];
    
    list.ondragstart = (e) => { 
        const target = e.target.closest('.checklist-item');
        if (target) {
            dragged = target; 
            dragged.classList.add("dragging"); 
            
            list.classList.add('is-dragging');
            
            draggedChildren = [];
            if (!dragged.classList.contains('is-subtopic')) {
                let next = dragged.nextElementSibling;
                while (next && next.classList.contains('is-subtopic')) {
                    draggedChildren.push(next);
                    next.classList.add("dragging-child"); 
                    next = next.nextElementSibling;
                }
            }
        }
    };
    
    list.ondragend = (e) => { 
        if (dragged) {
            dragged.classList.remove("dragging"); 
            dragged = null;
            
            draggedChildren.forEach(child => child.classList.remove("dragging-child"));
            draggedChildren = [];
            
            list.classList.remove('is-dragging');
            updateTreeLines();
        }
    };
    
    list.ondragover = (e) => {
        e.preventDefault();
        const afterElement = [...list.querySelectorAll(".checklist-item:not(.dragging):not(.dragging-child)")].reduce((closest, child) => {
            const box = child.getBoundingClientRect();
            const offset = e.clientY - box.top - box.height / 2;
            if (offset < 0 && offset > closest.offset) {
                return { offset, element: child };
            } else {
                return closest;
            }
        }, { offset: Number.NEGATIVE_INFINITY }).element;
        
        if (dragged) {
            if (afterElement == null) {
                list.appendChild(dragged);
            } else {
                list.insertBefore(dragged, afterElement);
            }
            
            let currentRef = dragged;
            draggedChildren.forEach(child => {
                list.insertBefore(child, currentRef.nextSibling);
                currentRef = child;
            });
        }
    };
}

// --- 7. CONTROLE DE VERSÕES E HISTÓRICO ---
// (Funcionalidades legadas de versão removidas para limpeza de dependências do Dossiê)

/* Função syncSentenceTopics removida */

// --- 8. NOVAS FUNÇÕES DE ROTAÇÃO DE BADGES (SENTENÇA / EMBARGOS) ---
function rotateSentenceBadge(el) {
    const states = ['badge-procedente', 'badge-parcial', 'badge-improcedente', 'badge-outros'];
    const texts = ['PROCEDENTE', 'PARCIALMENTE PROCEDENTE', 'IMPROCEDENTE', 'OUTROS'];
    
    let currentIdx = states.findIndex(cls => el.classList.contains(cls));
    if (currentIdx === -1) currentIdx = 0; 
    
    const nextIdx = (currentIdx + 1) % states.length;
    
    el.classList.remove(...states);
    el.classList.add(states[nextIdx]);
    el.innerText = texts[nextIdx];
}

// --- 9. RECURSOS COMPLEMENTARES E RESILIENTES ---

function copyToClipboardFallback(text) {
    const textArea = document.createElement("textarea");
    textArea.value = text;
    textArea.style.position = "fixed";  // Evita scroll no final da página
    textArea.style.opacity = "0";
    document.body.appendChild(textArea);
    textArea.focus();
    textArea.select();
    try {
        document.execCommand('copy');
    } catch (err) {
        console.error('Falha ao copiar via fallback', err);
    }
    document.body.removeChild(textArea);
}

window.copyTopicTitle = function(el) {
    const text = el.innerText;
    
    // Tratamento para ambiente Seguro (HTTPS) vs Local (file://)
    if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext) {
        navigator.clipboard.writeText(text).catch(() => copyToClipboardFallback(text));
    } else {
        copyToClipboardFallback(text);
    }

    // Feedback visual
    const originalColor = el.style.color;
    el.style.color = '#10b981';
    
    setTimeout(() => {
        el.style.color = originalColor;
    }, 1500);
};

window.triggerSave = async function(btn) {
    if(btn.classList.contains('is-saving')) return;
    btn.classList.add('is-saving');
    
    // UX: Garante que a animação seja percebida antes do thread lock do download
    await new Promise(r => setTimeout(r, 500)); 
    
    await downloadBundledHTML();
    
    btn.classList.remove('is-saving');
    btn.classList.add('save-success');
    
    setTimeout(() => btn.classList.remove('save-success'), 2500);
};

/* Função updateTaskCounters removida */

function rotateSimNaoBadge(el) {
    const states = ['badge-sim', 'badge-nao'];
    const texts = ['SIM', 'NÃO'];
    
    let currentIdx = states.findIndex(cls => el.classList.contains(cls));
    if (currentIdx === -1) currentIdx = 0; 
    
    const nextIdx = (currentIdx + 1) % states.length;
    
    el.classList.remove(...states);
    el.classList.add(states[nextIdx]);
    el.innerText = texts[nextIdx];

    // --- Lógica de Sincronização e Melhoria de UX ---
    const row = el.closest('.checklist-item');
    if (row) {
        const resultBadge = row.querySelector('.badge-resultado-embargo');
        const inputDetails = row.querySelector('.input-details');

        if (states[nextIdx] === 'badge-nao') {
            if (resultBadge) {
                // Guarda o estado atual antes de escurecer
                resultBadge.dataset.prevState = Array.from(resultBadge.classList).find(c => c.startsWith('badge-') && c !== 'badge-resultado-embargo') || 'badge-acolhido';
                resultBadge.dataset.prevText = resultBadge.innerText;
                
                // Aplica o fundo escuro
                resultBadge.className = 'badge badge-resultado-embargo badge-nao-aplica';
                resultBadge.innerText = 'N/A';
            }
            if (inputDetails) {
                // Desabilita o campo de texto
                inputDetails.disabled = true;
                inputDetails.style.opacity = '0.5';
                inputDetails.style.cursor = 'not-allowed';
            }
        } else {
            if (resultBadge) {
                // Restaura o estado salvo ou volta ao padrão
                const prevState = resultBadge.dataset.prevState || 'badge-acolhido';
                const prevText = resultBadge.dataset.prevText || 'ACOLHIDO';
                
                resultBadge.className = `badge badge-resultado-embargo ${prevState}`;
                resultBadge.innerText = prevText;
            }
            if (inputDetails) {
                // Reabilita o campo de texto
                inputDetails.disabled = false;
                inputDetails.style.opacity = '1';
                inputDetails.style.cursor = 'text';
            }
        }
    }
}

function rotateEmbargoBadge(el) {
    // Interrompe a rotação se estiver escurecido/inativo
    if (el.classList.contains('badge-nao-aplica')) return; 

    const states = ['badge-acolhido', 'badge-rejeitado', 'badge-parcial-acolhido'];
    const texts = ['ACOLHIDO', 'REJEITADO', 'PARCIALMENTE ACOLHIDO'];
    
    let currentIdx = states.findIndex(cls => el.classList.contains(cls));
    if (currentIdx === -1) currentIdx = 0; 
    
    const nextIdx = (currentIdx + 1) % states.length;
    
    el.classList.remove(...states);
    el.classList.add(states[nextIdx]);
    el.innerText = texts[nextIdx];
}

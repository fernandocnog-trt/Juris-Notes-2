/* ================================================
   acervo-controller.js
   CONTROLE DE INTERFACE PARA MODELOS E TAGS (ACERVO)
   ================================================ */

// Variáveis de Estado Isolado para o Acervo
let _idsRecomendadosIA = null;
let _noAlvoParaSalvar = null;

window.aplicarFiltroIAAcervo = function(idsArray) {
    _idsRecomendadosIA = idsArray;
    window.abrirModalAcervo();
};

window.limparFiltroIAAcervo = function() {
    _idsRecomendadosIA = null;
    window.abrirModalAcervo(); 
};
// ==========================================
// ESTADO DO ACERVO E MODAL SALVAR
// ==========================================
let _cacheModelosSalvar = [];
let _modeloSelecionadoId = null;
let _modeloSelecionadoNodes = [];
let _tagsGlobais = [];
let _tagsModeloEmEdicao = [];
let _modeloSelecionadoEscopo = 'card';

let _todosModelosEmMemoria = [];
let _modelosFiltrados = [];
let _paginaAtualRenderizacao = 0;
const TAMANHO_LOTE_RENDERIZACAO = 20;
let _observerScrollAcervo = null;
let _eventDelegationAtivo = false;

// ==========================================
// TRAVA DE ESTADO ARQUITETURAL (State Lock)
// ==========================================
let _isViewTransitioning = false;

/**
 * Helper de Sanitização Arquitetural
 * Garante a proteção contra XSS (Cross-Site Scripting).
 * Tenta usar o serviço global, faz fallback seguro para API nativa do DOM em caso de falha.
 */
function _safeEscaparHTML(str) {
    if (!str) return '';
    // Tenta usar a dependência externa primária
    if (typeof TopicsManager !== 'undefined' && typeof TopicsManager.escaparHTML === 'function') {
        return TopicsManager.escaparHTML(str);
    }
    // Fallback Defensivo Inquebrável (Browser DOM API)
    const divFantasma = document.createElement('div');
    divFantasma.textContent = str; // textContent converte tags em texto puro de forma segura
    return divFantasma.innerHTML;
}

// HELPER PRIVADO (Defesa de UI)
function _safeDisplay(id, styleStr) {
    const el = document.getElementById(id);
    if (el) el.style.display = styleStr;
    else console.warn(`[ED Acervo UI] Elemento não encontrado: ${id}`);
}

function _abrirOuTrocarAcervo(fromId, config) {
    if (window.JurisBackdrop) {
        if (fromId) window.JurisBackdrop.replace(fromId, config);
        else window.JurisBackdrop.open(config);
    } else if (config && config.backdropEl) {
        const bk = typeof config.backdropEl === 'string'
            ? document.querySelector(config.backdropEl)
            : config.backdropEl;
        if (bk) bk.style.display = 'block';
    }
}

function _abrirOuTrocarAcervo(fromId, config) {
    if (window.JurisBackdrop) {
        if (fromId) window.JurisBackdrop.replace(fromId, config);
        else window.JurisBackdrop.open(config);
    } else if (config && config.backdropEl) {
        const bk = typeof config.backdropEl === 'string'
            ? document.querySelector(config.backdropEl)
            : config.backdropEl;
        if (bk) bk.style.display = 'block';
    }
}

function _isModeloAuditado(mod) {
    if (window.AcervoManager && typeof AcervoManager.verificarSeModeloAuditado === 'function') {
        return AcervoManager.verificarSeModeloAuditado(mod);
    }
    if (!mod || !mod.auditoriaIA) return false;
    const qtdNos = Array.isArray(mod.nos) ? mod.nos.length : 0;
    return mod.auditoriaIA.nome === mod.nome && mod.auditoriaIA.qtdNos === qtdNos;
}

// --- HELPER VISUAL (Fábrica de SVGs) ---
function getIconeAcervoSVG(intencao) {
    const map = {
        'comando': `<svg viewBox="0 0 24 24" fill="none" stroke="#c62828" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><circle cx="12" cy="12" r="4"></circle></svg>`,
        'texto': `<svg viewBox="0 0 24 24" fill="none" stroke="#1565c0" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line></svg>`,
        'nota': `<svg viewBox="0 0 24 24" fill="none" stroke="#616161" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>`,
        'premissa': `<svg viewBox="0 0 24 24" fill="none" stroke="#7b1fa2" stroke-width="2"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"></path><path d="M3 3v5h5"></path></svg>`,
        'fundamentacao': `<svg viewBox="0 0 24 24" fill="none" stroke="#00695c" stroke-width="2"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"></path><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"></path></svg>`,
        'refutacao': `<svg viewBox="0 0 24 24" fill="none" stroke="#8B4513" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path><line x1="9" y1="9" x2="15" y2="15"></line><line x1="15" y1="9" x2="9" y2="15"></line></svg>`,
        'preliminar': `<svg viewBox="0 0 24 24" fill="none" stroke="#5d4037" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>`,
        'veredito': `<svg viewBox="0 0 24 24" fill="none" stroke="#e65100" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>`,
        'jurisprudencia': `<svg viewBox="0 0 24 24" fill="none" stroke="#00838F" stroke-width="2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path><path d="M12 10l-2-2m0 0l-2 2m2-2v6"></path></svg>`,
        'degravacao': `<svg viewBox="0 0 24 24" fill="none" stroke="#BF360C" stroke-width="2"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><line x1="12" y1="19" x2="12" y2="23"></line></svg>`
    };
    return map[intencao] || map['premissa'];
}

window.atualizarIconeAcervoUI = function(selectElement) {
    const container = selectElement.closest('.acervo-node-edit-box');
    const iconDiv = container.querySelector('.svg-icon-wrapper');
    const intencao = selectElement.value;
    
    if (iconDiv && typeof getIconeAcervoSVG === 'function') {
        iconDiv.innerHTML = getIconeAcervoSVG(intencao);
        iconDiv.className = `svg-icon-wrapper sub-badge has-intent intencao-${intencao} modal-static-badge`;
    }
};

window.debounce = function(func, wait) {
    let timeout;
    const debounced = function(...args) {
        clearTimeout(timeout);
        timeout = setTimeout(() => func.apply(this, args), wait);
    };
    debounced.cancel = () => clearTimeout(timeout);
    return debounced;
};

// Renomeada e refatorada: O parâmetro inútil 'listaId' foi removido.
window.filtrarAcervoPrincipal = function(termo) { 
    // GUARD CLAUSE: Impede mutação do DOM durante transições ou modo foco ativo
    const focusView = document.getElementById('acervo-focus-view');
    const isFocoAtivo = focusView && focusView.classList.contains('is-active');
    
    if (_isViewTransitioning || isFocoAtivo) {
        console.warn("[ED Acervo] Mutação de lista bloqueada: UI travada pelo modo foco.");
        return; 
    }

    const termoMin = termo.toLowerCase().trim();
    
    if (!termoMin) {
        _modelosFiltrados = [..._todosModelosEmMemoria];
    } else {
        _modelosFiltrados = _todosModelosEmMemoria.filter(mod => {
            const titulo = mod.nome.toLowerCase();
            const tagsData = (mod.tags || []).join(' ').toLowerCase();
            return titulo.includes(termoMin) || tagsData.includes(termoMin);
        });
    }

    _paginaAtualRenderizacao = 0;
    
    const wrapper = document.getElementById('acervo-items-wrapper');
    if(wrapper) wrapper.innerHTML = ''; 
    
    if (_modelosFiltrados.length === 0) {
        if(wrapper) wrapper.innerHTML = '<p class="empty-state">Nenhum modelo encontrado para esta pesquisa.</p>';
        const sentinela = document.getElementById('sentinela-scroll-acervo');
        if(sentinela) sentinela.style.display = 'none';
        return;
    }

    renderizarProximoLoteAcervo();
};

window.filtrarAcervoPrincipalDebounced = window.debounce(window.filtrarAcervoPrincipal, 300);

// ==========================================
// MÓDULO 1: SALVAR NO ACERVO
// ==========================================
window.abrirModalSalvarModelo = function() {
    if (!window.AcervoManager) return exibirToast('Conecte-se ao Firebase primeiro.', 'erro');
    if (typeof _menuSubAnotacaoCtx === 'undefined' || !_menuSubAnotacaoCtx) return;
    
    const topico = topicos.find(t => t.id === _menuSubAnotacaoCtx.topicoId);
    const alvo = (typeof _resolverSubAlvo === 'function') 
        ? _resolverSubAlvo(topico, _menuSubAnotacaoCtx.parentIndex, _menuSubAnotacaoCtx.viewSource)
        : topico.anotacoes[_menuSubAnotacaoCtx.parentIndex];
    
    _noAlvoParaSalvar = alvo.subAnotacoes[_menuSubAnotacaoCtx.localIndex];

    // Detecção Segura de Escopo
    let escopoDetectado = 'card';
    if (_menuSubAnotacaoCtx.viewSource === 'global') escopoDetectado = 'global';
    else if (typeof _menuSubAnotacaoCtx.viewSource === 'string' && _menuSubAnotacaoCtx.viewSource.startsWith('tese:')) escopoDetectado = 'tese';
    
    _noAlvoParaSalvar.escopoOriginal = escopoDetectado;

    document.getElementById('sub-annotation-context-menu').style.display = 'none';
        document.querySelector('input[name="modo_salvar_modelo"][value="novo"]').checked = true;
        document.getElementById('input-nome-modelo').value = '';
        
        // Limpeza de segurança na abertura
        const inputBusca = document.getElementById('input-busca-modelo');
        if (inputBusca) inputBusca.value = '';
        
        const modalSalvar = document.getElementById('modal-salvar-modelo');
        if (modalSalvar) modalSalvar.style.display = 'flex';
        _abrirOuTrocarAcervo(null, {
            id: 'acervo-salvar-modelo',
            backdropEl: '#wizard-backdrop',
            modalEl: modalSalvar,
            onClose: () => window.fecharModalSalvarModelo()
        });
        window.toggleModoSalvarModelo();
    };

window.toggleModoSalvarModelo = function() {
    const isNovo = document.querySelector('input[name="modo_salvar_modelo"]:checked').value === 'novo';
    document.getElementById('box-modelo-novo').style.display = isNovo ? 'block' : 'none';
    document.getElementById('box-modelo-existente').style.display = isNovo ? 'none' : 'block';
    
    if (!isNovo) {
        const container = document.getElementById('lista-modelos-salvar');
        const inputBusca = document.getElementById('input-busca-modelo');
        
        // 1. Blindagem de UX (Race Condition Protection)
        container.innerHTML = '<div class="acervo-loader"></div>';
        inputBusca.disabled = true;
        inputBusca.placeholder = '⌛ Carregando modelos...';
        inputBusca.value = ''; // Limpa buscas anteriores
        
        // 2. Fetch com reaproveitamento de Cache global se existir
        const promessaCarregamento = (_todosModelosEmMemoria && _todosModelosEmMemoria.length > 0)
            ? Promise.resolve(_todosModelosEmMemoria)
            : AcervoManager.carregarModelos();

        promessaCarregamento.then(modelos => {
            // 3. Atualiza Estado Local Isolado (Mapeamento Leve)
            _cacheModelosSalvar = modelos.map(mod => ({
                id: mod.id,
                nome: mod.nome,
                qtdNos: mod.nos ? mod.nos.length : 0
            }));

            // 4. Libera UI e aplica Auto-focus
            inputBusca.disabled = false;
            inputBusca.placeholder = 'Digite para buscar...';
            inputBusca.focus();

            // 5. Renderiza Estado Base
            _renderizarListaSalvar(_cacheModelosSalvar);

        }).catch((e) => {
            console.error("[Acervo] Erro ao carregar modelos para salvamento:", e);
            container.innerHTML = '<p style="color:#c62828; font-size:0.8rem; text-align:center;">Erro ao conectar. Tente novamente.</p>';
            inputBusca.placeholder = 'Falha na conexão.';
        });
    }
};

// Nova Função de Filtro Puramente Lógica (Array IN -> Array OUT)
window.filtrarListaSalvar = function(termo) {
    const termoMin = termo.toLowerCase().trim();
    
    if (!termoMin) {
        _renderizarListaSalvar(_cacheModelosSalvar);
        return;
    }

    const modelosFiltrados = _cacheModelosSalvar.filter(mod => 
        mod.nome.toLowerCase().includes(termoMin)
    );

    _renderizarListaSalvar(modelosFiltrados);
};

window.filtrarListaSalvarDebounced = window.debounce(window.filtrarListaSalvar, 300);

// Nova Função de Renderização Pura e Segura
function _renderizarListaSalvar(arrayDados) {
    const container = document.getElementById('lista-modelos-salvar');
    container.innerHTML = ''; // Limpa de forma segura
    
    if (arrayDados.length === 0) {
        container.innerHTML = '<p style="text-align:center; font-size:0.8rem; color:#888; margin-top:10px;">Nenhum modelo compatível encontrado.</p>';
        return;
    }

    // Uso de DocumentFragment para evitar Reflows pesados iterativos
    const fragment = document.createDocumentFragment();

    arrayDados.forEach(mod => {
        const item = document.createElement('div');
        item.className = 'acervo-item';
        // Lógica visual mantida
        if (_modeloSelecionadoId === mod.id) item.classList.add('selected');

        item.innerHTML = `
            <div class="acervo-item-titulo">${typeof TopicsManager !== 'undefined' ? TopicsManager.escaparHTML(mod.nome) : mod.nome}</div>
            <div style="font-size:0.7rem; color:#888;">${mod.qtdNos} nó(s) salvos</div>
        `;
        
        // Event Listener limpo (sem poluição inline no HTML)
        item.addEventListener('click', () => {
            document.querySelectorAll('#lista-modelos-salvar .acervo-item').forEach(el => el.classList.remove('selected'));
            item.classList.add('selected');
            _modeloSelecionadoId = mod.id;
        });

        fragment.appendChild(item);
    });

    container.appendChild(fragment);
}

window.fecharModalSalvarModelo = function() {
    document.getElementById('modal-salvar-modelo').style.display = 'none';
    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('acervo-salvar-modelo');
    } else {
        document.getElementById('wizard-backdrop').style.display = 'none';
    }
    
    // Limpeza de Estado Nativo
    _noAlvoParaSalvar = null;
    
    // NOVA LIMPEZA (Stale State Prevention)
    _cacheModelosSalvar = []; // Esvazia a memória do modal
    const inputBusca = document.getElementById('input-busca-modelo');
    if (inputBusca) inputBusca.value = ''; // Limpa o front-end
};

window.confirmarSalvarModelo = async function() {
    if (!_noAlvoParaSalvar) return;
    
    const isNovo = document.querySelector('input[name="modo_salvar_modelo"]:checked').value === 'novo';
    const btnConfirmar = document.querySelector('#btn-confirmar-salvar-modelo') || document.querySelector('#modal-salvar-modelo button.btn-primario') || document.querySelector('#modal-salvar-modelo .chip-autora');
    
    let textoOriginalBtn = 'Confirmar';
    if (btnConfirmar) {
        textoOriginalBtn = btnConfirmar.innerHTML;
        btnConfirmar.disabled = true;
        btnConfirmar.style.opacity = '0.7';
        btnConfirmar.innerHTML = '⌛ Salvando...';
    }

    try {
        if (isNovo) {
            const nome = document.getElementById('input-nome-modelo').value.trim();
            if (!nome) {
                exibirToast('Defina um nome para o modelo.', 'aviso');
                return;
            }
            await AcervoManager.salvarNovoModelo(nome, _noAlvoParaSalvar);
        } else {
            if (!_modeloSelecionadoId) {
                exibirToast('Selecione um modelo existente.', 'aviso');
                return;
            }
            await AcervoManager.adicionarNoAModelo(_modeloSelecionadoId, _noAlvoParaSalvar);
        }
        
        window.fecharModalSalvarModelo(); 
        exibirToast('Nó salvo no acervo com sucesso!', 'sucesso');

    } catch (e) {
        console.error("[Juris Notes UI] Transação abortada:", e);
        if (e.isCustom) exibirToast(e.message, 'erro');
        else exibirToast(`Falha: ${e.message}`, 'erro');
    } finally {
        if (btnConfirmar) {
            btnConfirmar.disabled = false;
            btnConfirmar.style.opacity = '1';
            btnConfirmar.innerHTML = textoOriginalBtn;
        }
    }
};

// ==========================================
// MÓDULO 2: INSERIR DO ACERVO
// ==========================================
// ==========================================
// CICLO DE VIDA: ABERTURA DO MODAL E INICIALIZAÇÃO
// ==========================================
window.abrirModalAcervo = function(opts = {}) {
    if (!window.AcervoManager) return exibirToast('Conecte-se ao Firebase primeiro.', 'erro');

    if (typeof AcervoManager.carregarConfigTags === 'function') {
        AcervoManager.carregarConfigTags().then(tags => { _tagsGlobais = tags; });
    }

    const modalAcervo = document.getElementById('modal-acervo-inserir');
    if (modalAcervo) modalAcervo.style.display = 'flex';
    _abrirOuTrocarAcervo(opts?.fromId || null, {
        id: 'acervo-inserir',
        backdropEl: '#wizard-backdrop',
        modalEl: modalAcervo,
        onClose: () => window.fecharModalAcervo()
    });
    
    // Reset Arquitetural de View
    document.getElementById('modal-acervo-inserir').classList.remove('is-fullscreen');
    document.getElementById('acervo-focus-view').style.display = 'none';
    document.getElementById('acervo-focus-view').classList.remove('is-active');
    
    const listView = document.getElementById('acervo-list-view');
    if (listView) {
        listView.style.display = 'flex';
        listView.style.opacity = '1';
    }
    
    if (_idsRecomendadosIA) {
        _safeDisplay('banner-filtro-ia', 'flex');
        _safeDisplay('acervo-search-wrapper', 'none'); 
    } else {
        _safeDisplay('banner-filtro-ia', 'none');
        _safeDisplay('acervo-search-wrapper', 'flex');
        document.getElementById('input-pesquisa-acervo').value = '';
    }
    
    _safeDisplay('box-destino-dinamico-acervo', 'none');
    _safeDisplay('box-preview-acervo', 'none');
    _safeDisplay('btn-inserir-acervo', 'none');
    
    // Reset do Estado de Seleção
    _modeloSelecionadoId = null; 
    _modeloSelecionadoNodes = [];
    
    // Inicializar Event Delegation UMA única vez
    configurarEventDelegation();

    // Reset Visual Seguro (Limpando apenas o Wrapper)
    const wrapper = document.getElementById('acervo-items-wrapper');
    wrapper.innerHTML = '<div class="acervo-loader"></div>';
    
    // Carregamento de Dados
    AcervoManager.carregarModelos().then(modelos => {
        _todosModelosEmMemoria = modelos;
        
        // Aplicação de Filtros Base
        if (_idsRecomendadosIA) {
            _modelosFiltrados = _todosModelosEmMemoria.filter(mod => _idsRecomendadosIA.includes(mod.id));
        } else {
            _modelosFiltrados = [..._todosModelosEmMemoria];
        }

        wrapper.innerHTML = ''; // Limpa o loader de forma segura
        
        if (_modelosFiltrados.length === 0) {
            const msg = _idsRecomendadosIA ? 'Nenhum modelo compatível encontrado pela IA.' : 'Acervo vazio.';
            wrapper.innerHTML = `<p class="empty-state">${msg}</p>`;
            document.getElementById('sentinela-scroll-acervo').style.display = 'none';
            return;
        }

        _paginaAtualRenderizacao = 0;
        iniciarObserverDeRolagem(); // Garante o ciclo do observer
        renderizarProximoLoteAcervo();

    }).catch(() => wrapper.innerHTML = '<p style="color:red; text-align:center;">Erro ao conectar.</p>');
};

// ==========================================
// RENDERIZAÇÃO EM LOTES (CHUNKING / VIRTUALIZAÇÃO)
// ==========================================
function renderizarProximoLoteAcervo() {
    const wrapper = document.getElementById('acervo-items-wrapper');
    const sentinela = document.getElementById('sentinela-scroll-acervo');
    if (!wrapper || !sentinela) return;
    
    const inicio = _paginaAtualRenderizacao * TAMANHO_LOTE_RENDERIZACAO;
    const fim = inicio + TAMANHO_LOTE_RENDERIZACAO;
    const lote = _modelosFiltrados.slice(inicio, fim);

    if (lote.length === 0) return; // Failsafe

    // Injeção de alta performance sem tocar no DOM principal iterativamente
    const fragment = document.createDocumentFragment();

    lote.forEach(mod => {
        const item = document.createElement('div');
        item.className = _idsRecomendadosIA ? 'acervo-item ai-recommended' : 'acervo-item';
        item.dataset.id = mod.id;
        
        const htmlTags = (mod.tags && mod.tags.length > 0) 
            ? `<div class="acervo-item-tags-lista">${mod.tags.map(t => `<span class="acervo-tag-chip">${TopicsManager.escaparHTML(t)}</span>`).join('')}</div>`
            : '';

        const escopoAtual = mod.escopo || 'card';
        let escopoSelo = '';
        
        // UX ED: Selos informativos nativos
        if(escopoAtual === 'global') escopoSelo = `<span class="acervo-node-badge" style="background:#e3f2fd; color:#0d47a1; margin-right:6px;">🌐 Global</span>`;
        if(escopoAtual === 'tese') escopoSelo = `<span class="acervo-node-badge" style="background:#f3e5f5; color:#6a1b9a; margin-right:6px;">⚖️ Vício</span>`;

        const pontoPendente = !_isModeloAuditado(mod)
            ? `<span class="acervo-pending-dot" title="Modelo novo ou modificado (pendente de auditoria IA)"></span>`
            : '';

        // Remoção completa de eventos inlines (onclick)
        item.innerHTML = `
            <div class="acervo-item-header">
                <div style="flex: 1; pointer-events: none;"> <!-- pointer-events previne falsos alvos no clique -->
                    <div class="acervo-item-titulo" style="display:flex; align-items:center;">${pontoPendente}<span>${TopicsManager.escaparHTML(mod.nome)}</span></div>
                    <div style="font-size:0.7rem; color:#888; margin-top:2px; display:flex; align-items:center;">${escopoSelo} ${mod.nos.length} nó(s) salvos</div>
                    ${htmlTags}
                </div>
                <button class="acervo-action-btn" data-action="edit" data-id="${mod.id}" title="Editar este modelo">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="pointer-events: none;"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
                </button>
            </div>`;
        
        fragment.appendChild(item);
    });

    wrapper.appendChild(fragment);
    _paginaAtualRenderizacao++;

    // Gerenciamento dinâmico da Sentinela
    if (fim >= _modelosFiltrados.length) {
        sentinela.style.display = 'none';
    } else {
        sentinela.style.display = 'block';
    }
}

// ==========================================
// EVENT DELEGATION (Prevenção de Memory Leaks)
// ==========================================
function configurarEventDelegation() {
    if (_eventDelegationAtivo) return; 
    
    const wrapper = document.getElementById('acervo-items-wrapper');
    if (!wrapper) return;

    wrapper.addEventListener('click', (e) => {
        const btnEdit = e.target.closest('.acervo-action-btn[data-action="edit"]');
        if (btnEdit) {
            e.stopPropagation();
            abrirEdicaoModeloAcervo(e, btnEdit.dataset.id);
            return;
        }

        const card = e.target.closest('.acervo-item');
        if (card) {
            e.preventDefault();
            e.stopPropagation(); // Isola o evento
            selecionarEAtivarModelo(card, card.dataset.id);
        }
    });

    _eventDelegationAtivo = true;
}

/* ================================================
   ROTEAMENTO E SELEÇÃO DE MODELO (Fail-Safe)
   ================================================ */
function selecionarEAtivarModelo(cardElement, modeloId) {
    console.log("[Acervo ED] 1. Card clicado. Solicitando ModeloID:", modeloId);
    
    if (window.filtrarAcervoPrincipalDebounced && window.filtrarAcervoPrincipalDebounced.cancel) {
        window.filtrarAcervoPrincipalDebounced.cancel();
    }
    if (window.filtrarListaUIDebounced && window.filtrarListaUIDebounced.cancel) {
        window.filtrarListaUIDebounced.cancel(); // Fallback para versões mistas
    }
    
    _isViewTransitioning = true; 

    try {
        document.querySelectorAll('#acervo-items-wrapper .acervo-item').forEach(el => el.classList.remove('selected'));
        cardElement.classList.add('selected');
        
        const mod = _todosModelosEmMemoria.find(m => m.id === modeloId);
        if (!mod) throw new Error(`Modelo não encontrado na memória (ID: ${modeloId}).`);

        _modeloSelecionadoId = mod.id;
        // DEFESA DE DADOS: Garante que "nos" seja um array válido para evitar crash no .map
        _modeloSelecionadoNodes = mod.nos || [];
        _modeloSelecionadoEscopo = mod.escopo || 'card';
        
        console.log(`[Acervo ED] 2. Modelo carregado: ${mod.nome}. Qtd Nós: ${_modeloSelecionadoNodes.length}`);
        
        // Renderização com fallback visual e blindagem XSS já implementada
        const previewHtml = _modeloSelecionadoNodes.map(n => {
            const intencao = n.intencao || 'premissa';
            const textoLimpo = (typeof _safeEscaparHTML === 'function') 
                ? _safeEscaparHTML(n.texto || '') 
                : (n.texto || ''); // Prevenção extrema se o helper global falhar

            return `
            <div class="acervo-node-preview">
                ${typeof getIconeAcervoSVG === 'function' ? getIconeAcervoSVG(intencao) : '📄'}
                <span class="acervo-node-text wrap-text">${textoLimpo}</span>
            </div>`;
        }).join('');
        
        const previewBox = document.getElementById('box-preview-acervo');
        if (!previewBox) throw new Error("A div 'box-preview-acervo' não existe no HTML do ED.");
        
        previewBox.innerHTML = previewHtml || '<p style="color:#888; text-align:center; margin-top:20px;">Este modelo não possui conteúdo salvo.</p>';
        previewBox.style.display = 'block';
        
        console.log("[Acervo ED] 3. Preview gerado no DOM. Chamando transição de foco...");
        window.ativarModoFocoAcervo(mod.nome);
        
        // Reset de Destinos (UI Legada)
        _safeDisplay('box-destino-dinamico-acervo', 'block');
        _safeDisplay('destino-acervo-card', 'none');
        _safeDisplay('destino-acervo-tese', 'none');
        _safeDisplay('destino-acervo-global', 'none');
        
        const btnInserir = document.getElementById('btn-inserir-acervo');
        if (btnInserir) btnInserir.disabled = false;

        const topicoId = (typeof TopicsManager !== 'undefined' && typeof TopicsManager.getActiveTabId === 'function') ? TopicsManager.getActiveTabId() : null;
        let topico = null;
        if (topicoId && typeof topicos !== 'undefined' && Array.isArray(topicos)) {
            topico = topicos.find(t => t.id === topicoId);
        }

        if (_modeloSelecionadoEscopo === 'global') {
            _safeDisplay('destino-acervo-global', 'block');
            if(btnInserir) btnInserir.textContent = '✔ Inserir Globalmente';
        } 
        else if (_modeloSelecionadoEscopo === 'tese') {
            _safeDisplay('destino-acervo-tese', 'block');
            if(btnInserir) btnInserir.textContent = '✔ Inserir no Vício'; 
            
            const selectTese = document.getElementById('select-destino-acervo-tese');
            const aviso = document.getElementById('aviso-sem-tese');
            
            if(selectTese && aviso && topico) {
                selectTese.innerHTML = '<option value="">Selecione um Vício...</option>';
                const tesesUnicas = [...new Set((topico.anotacoes || []).filter(a => a && a.tese && a.tese.trim() !== '').map(a => a.tese))];
                
                if (tesesUnicas.length === 0) {
                    selectTese.style.display = 'none';
                    aviso.style.display = 'block';
                    if(btnInserir) btnInserir.disabled = true;
                } else {
                    selectTese.style.display = 'block';
                    aviso.style.display = 'none';
                    tesesUnicas.forEach(t => selectTese.appendChild(new Option(t, t)));
                }
            }
        } else {
            _safeDisplay('destino-acervo-card', 'block');
            if(btnInserir) btnInserir.textContent = '✔ Inserir no Card';
        }

        _safeDisplay('btn-inserir-acervo', 'block');
        console.log("[Acervo ED] 4. Operações Síncronas Concluídas.");
        
    } catch (error) {
        console.error("[Acervo ED] Falha Síncrona (A Tela seria branca aqui):", error);
        
        // ROLLBACK OBRIGATÓRIO DA UI
        const listView = document.getElementById('acervo-list-view');
        const focusView = document.getElementById('acervo-focus-view');
        
        if (focusView) {
            focusView.style.display = 'none';
            focusView.classList.remove('is-active');
        }
        if (listView) {
            listView.style.display = 'flex';
            listView.style.opacity = '1';
        }

        if (typeof exibirToast === 'function') exibirToast('Erro lógico ao abrir o modelo. Tente novamente.', 'erro');
        _isViewTransitioning = false; 
    }
}

// ==========================================
// INTERSECTION OBSERVER
// ==========================================
function iniciarObserverDeRolagem() {
    const sentinela = document.getElementById('sentinela-scroll-acervo');
    const container = document.getElementById('lista-acervo-geral');
    if (!sentinela || !container) return;

    if (_observerScrollAcervo) _observerScrollAcervo.disconnect();

    _observerScrollAcervo = new IntersectionObserver((entries) => {
        if (entries[0].isIntersecting) renderizarProximoLoteAcervo();
    }, { 
        root: container, 
        rootMargin: '100px'
    });

    _observerScrollAcervo.observe(sentinela);
}

// ==========================================
// CICLO DE VIDA: FECHAMENTO DO MODAL
// ==========================================
window.fecharModalAcervo = function() {
    document.getElementById('modal-acervo-inserir').style.display = 'none';

    // Prevenção Rigorosa de Memory Leaks
    if (_observerScrollAcervo) {
        _observerScrollAcervo.disconnect();
        _observerScrollAcervo = null;
    }

    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('acervo-inserir');
    } else {
        document.getElementById('wizard-backdrop').style.display = 'none';
    }
};

window.confirmarInsercaoAcervo = function() {
    if (_modeloSelecionadoNodes.length === 0) return;

    const topicoId = typeof TopicsManager !== 'undefined' ? TopicsManager.getActiveTabId() : null;
    if (!topicoId) return;
    const topico = topicos.find(t => t.id === topicoId);

    // Dados Imutáveis
    const nosParaInjetar = _modeloSelecionadoNodes.map(node => ({
        uuid: 'id-' + crypto.randomUUID(),
        texto: node.texto,
        intencao: node.intencao,
        timestamp: Date.now()
    }));
    
    // Validações e Direcionamento
    let arrayDestino = null;

    if (_modeloSelecionadoEscopo === 'global') {
        if (!topico.diretrizesGlobais) topico.diretrizesGlobais = [];
        arrayDestino = topico.diretrizesGlobais;
    } 
    else if (_modeloSelecionadoEscopo === 'tese') {
        const teseEscolhida = document.getElementById('select-destino-acervo-tese').value;
        if (!teseEscolhida) return exibirToast('Selecione um vício de destino.', 'aviso');
        
        if (!topico.diretrizesPorTese) topico.diretrizesPorTese = {};
        if (!topico.diretrizesPorTese[teseEscolhida]) topico.diretrizesPorTese[teseEscolhida] = [];
        arrayDestino = topico.diretrizesPorTese[teseEscolhida];
    } 
    else {
        const inputVal = document.getElementById('input-destino-acervo-card').value;
        const destinoIdx = parseInt(inputVal, 10) - 1;
        
        if (isNaN(destinoIdx) || destinoIdx < 0 || destinoIdx >= topico.anotacoes.length) {
            return exibirToast('Número de Ideia Principal inválido.', 'erro');
        }
        
        const cardDestino = topico.anotacoes[destinoIdx];
        if (!cardDestino.subAnotacoes) cardDestino.subAnotacoes = [];
        arrayDestino = cardDestino.subAnotacoes;
    }

    // Commit da Transação
    if (arrayDestino) {
        arrayDestino.push(...nosParaInjetar);
        
        if (typeof renderizarTopicos === 'function') renderizarTopicos();
        if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
        
        window.fecharModalAcervo();
        exibirToast('Modelo inserido com sucesso!', 'sucesso');
    }
};

// ==========================================
// EDIÇÃO DE MODELOS DO ACERVO E TAGS
// ==========================================
window.alterarEscopoModeloAtual = async function(novoEscopo) {
    if (!_modeloSelecionadoId) return;
    try {
        await AcervoManager.atualizarEscopoDoModelo(_modeloSelecionadoId, novoEscopo);
        exibirToast('Nível hierárquico atualizado.', 'sucesso');
    } catch(e) {
        exibirToast('Erro ao atualizar nível na nuvem.', 'erro');
    }
};

window.abrirEdicaoModeloAcervo = async function(event, modeloId) {
    if (event) event.stopPropagation();
    _modeloSelecionadoId = modeloId;

    const modelos = await AcervoManager.carregarModelos();
    const modelo = modelos.find(m => m.id === modeloId);
    if (!modelo) {
        exibirToast('Modelo não localizado no acervo.', 'aviso');
        return;
    }

    document.getElementById('edit-modelo-nome').textContent = modelo.nome;
    
    const selectEscopo = document.getElementById('select-edicao-escopo');
    if (selectEscopo) selectEscopo.value = modelo.escopo || 'card';
    
    _tagsModeloEmEdicao = modelo.tags ? [...modelo.tags] : [];
    
    const containerTags = document.getElementById('container-checkboxes-tags');
    containerTags.innerHTML = `
        <div style="position: relative; width: 100%;">
            <input type="text" id="input-busca-tags-modelo" class="topic-select" placeholder="Digite para buscar e vincular uma tag..." 
                oninput="filtrarDropdownTags(this.value)" 
                onfocus="abrirDropdownTags()" 
                onblur="fecharDropdownTags()">
            <div id="dropdown-tags-modelo" class="tags-dropdown-menu" style="display: none;"></div>
        </div>
        <div id="container-tags-selecionadas" style="display: flex; gap: 8px; flex-wrap: wrap; margin-top: 12px; width: 100%;"></div>
    `;

    renderizarTagsSelecionadas(modeloId);

    const container = document.getElementById('lista-edicao-nos-acervo');
    container.innerHTML = '';

    const listaIntencoes = [
        { val: 'premissa', label: 'Premissa Lógica' }, { val: 'comando', label: 'Comando Direto' },
        { val: 'texto', label: 'Texto Fixo' }, { val: 'nota', label: 'Nota Oculta' },
        { val: 'veredito', label: 'Veredito / Conclusão' }, { val: 'fundamentacao', label: 'Lei Seca' },
        { val: 'refutacao', label: 'Refutação (Mérito)' }, { val: 'preliminar', label: 'Filtro / Prejudicial' },
        { val: 'jurisprudencia', label: 'Jurisprudência Exata' }, { val: 'degravacao', label: 'Degravação Curada' }
    ];

    modelo.nos.forEach((no, index) => {
        const box = document.createElement('div');
        box.className = 'acervo-node-edit-box';
        
        const optionsHtml = listaIntencoes.map(i => 
            `<option value="${i.val}" ${no.intencao === i.val ? 'selected' : ''}>${i.label}</option>`
        ).join('');

        const iconClass = `svg-icon-wrapper sub-badge has-intent intencao-${no.intencao} modal-static-badge`;

        box.innerHTML = `
            <div class="${iconClass}">${typeof getIconeAcervoSVG === 'function' ? getIconeAcervoSVG(no.intencao) : '📄'}</div>
            <div style="flex: 1; display: flex; flex-direction: column; gap: 6px;">
                <select id="edit-intencao-${modeloId}-${index}" class="topic-select" style="padding: 4px 8px; font-size: 0.75rem; width: fit-content;" onchange="window.atualizarIconeAcervoUI(this)">
                    ${optionsHtml}
                </select>
                <textarea class="acervo-node-edit-textarea" id="edit-no-${modeloId}-${index}" style="width: 100%;">${TopicsManager.escaparHTML(no.texto)}</textarea>
            </div>
            <div style="display:flex; flex-direction:column; gap:4px;">
                <button class="acervo-action-btn" title="Salvar Alteração" onclick="salvarTextoNoAcervo('${modeloId}', ${index})">
                    <svg viewBox="0 0 24 24" fill="none" stroke="#2e7d32" stroke-width="2"><polyline points="20 6 9 17 4 12"></polyline></svg>
                </button>
                <button class="acervo-action-btn delete-btn" title="Excluir Nó" onclick="excluirNoAcervo('${modeloId}', ${index})">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                </button>
            </div>
        `;
        container.appendChild(box);
    });

    _sincronizarBotaoAuditoriaModalEdicao(_isModeloAuditado(modelo));
    const modalEditar = document.getElementById('modal-editar-modelo-acervo');
    if (modalEditar) modalEditar.style.display = 'flex';

    const fromId = window.JurisBackdrop?.isOpen('acervo-inserir') ? 'acervo-inserir' : null;
    _abrirOuTrocarAcervo(fromId, {
        id: 'acervo-editar-modelo',
        backdropEl: '#wizard-backdrop',
        modalEl: modalEditar,
        onClose: (ctx) => window.fecharModalEdicaoAcervo(ctx)
    });
    document.getElementById('modal-acervo-inserir').style.display = 'none';
};

function _sincronizarBotaoAuditoriaModalEdicao(isAuditado) {
    const btn = document.getElementById('btn-toggle-auditado-modelo');
    if (!btn) return;
    btn.className = `acervo-audit-toggle-btn ${isAuditado ? 'is-audited' : 'is-pending'}`;
    btn.textContent = isAuditado ? '✔ Auditado IA' : '⏳ Pendente IA';
    btn.dataset.auditado = isAuditado ? 'true' : 'false';
}

window.alternarStatusAuditoriaModeloAtual = async function() {
    if (!_modeloSelecionadoId || !window.AcervoManager) return;
    const btn = document.getElementById('btn-toggle-auditado-modelo');
    const estadoAtual = btn && btn.dataset.auditado === 'true';
    const novoEstado = !estadoAtual;

    try {
        await AcervoManager.definirStatusAuditoriaModelo(_modeloSelecionadoId, novoEstado);
        _sincronizarBotaoAuditoriaModalEdicao(novoEstado);
        exibirToast(novoEstado ? 'Modelo marcado como Auditado pela IA.' : 'Modelo marcado como Pendente de auditoria.', 'sucesso');
    } catch (e) {
        exibirToast('Erro ao atualizar status de auditoria.', 'erro');
    }
};

function renderizarTagsSelecionadas(modeloId) {
    const container = document.getElementById('container-tags-selecionadas');
    container.innerHTML = _tagsModeloEmEdicao.map(tag => `
        <div class="acervo-tag-chip">
            ${TopicsManager.escaparHTML(tag)}
            <span class="chip-remover" onclick="removerTagDoModelo('${TopicsManager.escaparHTML(tag)}', '${modeloId}')">×</span>
        </div>
    `).join('') || '<span style="font-size:0.75rem; color:#888;">Nenhuma tag vinculada.</span>';
}

window.adicionarTagAoModelo = async function(tagStr, modeloId) {
    if (_tagsModeloEmEdicao.includes(tagStr)) return;
    _tagsModeloEmEdicao.push(tagStr);
    renderizarTagsSelecionadas(modeloId);
    document.getElementById('input-busca-tags-modelo').value = '';
    window.fecharDropdownTags();

    try { 
        await AcervoManager.atualizarTagsDoModelo(modeloId, _tagsModeloEmEdicao); 
    } catch (e) { 
        _tagsModeloEmEdicao.pop();
        renderizarTagsSelecionadas(modeloId);
        exibirToast('Erro de rede ao salvar tag.', 'erro'); 
    }
};

window.removerTagDoModelo = async function(tagStr, modeloId) {
    const index = _tagsModeloEmEdicao.indexOf(tagStr);
    if (index === -1) return;
    
    _tagsModeloEmEdicao.splice(index, 1);
    renderizarTagsSelecionadas(modeloId);

    try { 
        await AcervoManager.atualizarTagsDoModelo(modeloId, _tagsModeloEmEdicao); 
    } catch (e) { 
        _tagsModeloEmEdicao.splice(index, 0, tagStr);
        renderizarTagsSelecionadas(modeloId);
        exibirToast('Erro ao remover tag.', 'erro'); 
    }
};

window.abrirDropdownTags = function() { window.filtrarDropdownTags(document.getElementById('input-busca-tags-modelo').value); };
window.fecharDropdownTags = function() { document.getElementById('dropdown-tags-modelo').style.display = 'none'; };

window.filtrarDropdownTags = function(termo) {
    const termoMin = termo.toLowerCase().trim();
    const dropdown = document.getElementById('dropdown-tags-modelo');
    
    const tagsDisponiveis = _tagsGlobais.filter(t => t.toLowerCase().includes(termoMin) && !_tagsModeloEmEdicao.includes(t));

    let html = '';
    if (tagsDisponiveis.length === 0 && !termoMin) {
        html = `<div style="padding:10px 12px; font-size:0.8rem; color:#888;">Nenhuma tag disponível.</div>`;
    } else {
        html += tagsDisponiveis.map(tag => `
            <div class="tag-dropdown-item" data-action="vincular" data-tag="${TopicsManager.escaparHTML(tag)}">+ ${TopicsManager.escaparHTML(tag)}</div>
        `).join('');
    }

    const tagExataExiste = _tagsGlobais.some(t => t.toLowerCase() === termoMin);
    
    if (termoMin && !tagExataExiste && !_tagsModeloEmEdicao.includes(termo)) {
        html += `<div class="tag-dropdown-item criar-nova" data-action="criar" data-tag="${TopicsManager.escaparHTML(termo)}">✨ Criar e vincular nova tag: <strong>${TopicsManager.escaparHTML(termo)}</strong></div>`;
    }

    dropdown.innerHTML = html;
    dropdown.style.display = 'block';
};

document.addEventListener('mousedown', function(event) {
    const dropdownItem = event.target.closest('.tag-dropdown-item');
    if (!dropdownItem) return;
    event.preventDefault(); 

    const action = dropdownItem.dataset.action;
    const tag = dropdownItem.dataset.tag;

    if (!tag || !_modeloSelecionadoId) return;

    if (action === 'vincular') window.adicionarTagAoModelo(tag, _modeloSelecionadoId);
    else if (action === 'criar') window.criarEAdicionarTagInline(tag);
});

window.criarEAdicionarTagInline = async function(novaTag) {
    const tag = novaTag.trim();
    if(!tag) return;

    _tagsGlobais.push(tag);
    try {
        if(window.AcervoManager && typeof AcervoManager.salvarConfigTags === 'function') {
            await AcervoManager.salvarConfigTags(_tagsGlobais);
        }
        await window.adicionarTagAoModelo(tag, _modeloSelecionadoId);
        exibirToast(`Tag "${tag}" criada e vinculada com sucesso!`, 'sucesso');
    } catch(e) {
        _tagsGlobais = _tagsGlobais.filter(t => t !== tag);
        exibirToast('Falha de conexão. A tag não pôde ser salva.', 'erro');
    }
};

window.abrirModalGerenciarTags = async function(opts = {}) {
    renderizarListaTagsGlobais();
    const modalTags = document.getElementById('modal-gerenciar-tags');
    if (modalTags) modalTags.style.display = 'flex';

    const fromId = opts?.fromId || (window.JurisBackdrop?.isOpen('acervo-inserir') ? 'acervo-inserir' : null);
    _abrirOuTrocarAcervo(fromId, {
        id: 'acervo-gerenciar-tags',
        backdropEl: '#wizard-backdrop',
        modalEl: modalTags,
        onClose: (ctx) => window.fecharModalGerenciarTags(ctx)
    });
    document.getElementById('modal-acervo-inserir').style.display = 'none';
    await _atualizarPlacarAuditoriaModalTags();
};

async function _atualizarPlacarAuditoriaModalTags() {
    const badgeResumo = document.getElementById('badge-resumo-auditoria-acervo');
    const btnMarcarBase = document.getElementById('btn-marcar-base-atual-auditada');
    if (!badgeResumo || !window.AcervoManager) return;

    try {
        const modelos = await AcervoManager.carregarModelos();
        const total = modelos.length;
        const auditados = modelos.filter(_isModeloAuditado).length;
        const pendentes = total - auditados;
        badgeResumo.textContent = `${pendentes} pendente(s) • ${auditados} auditado(s) (Total: ${total})`;
        if (btnMarcarBase) {
            btnMarcarBase.style.display = pendentes > 0 ? 'inline-block' : 'none';
        }
    } catch (e) {
        badgeResumo.textContent = 'Indisponível';
    }
}

window.marcarBaseAtualComoAuditada = async function() {
    if (!window.AcervoManager) return;
    const modelos = await AcervoManager.carregarModelos(true);
    const pendentes = modelos.filter(m => !_isModeloAuditado(m));
    if (pendentes.length === 0) return exibirToast('Todos os modelos já estão marcados como auditados.', 'aviso');

    if (!confirm(
        `Deseja marcar todos os ${pendentes.length} modelo(s) pendentes atuais como "Auditados pela IA"?\n\n` +
        `Use esta opção se a sua base atual já passou por padronização e você deseja exportar apenas os modelos novos criados a partir de agora.`
    )) return;

    try {
        const operacoes = pendentes.map(mod => ({
            id: mod.id,
            novoNome: null,
            auditoriaIA: AcervoManager.criarAssinaturaAuditoria(
                mod.nome,
                Array.isArray(mod.nos) ? mod.nos.length : 0,
                'bootstrap-manual'
            )
        }));
        const gravados = await AcervoManager.renomearModelosEmLote(operacoes);
        await _atualizarPlacarAuditoriaModalTags();
        exibirToast(`${gravados} modelo(s) marcados como auditados!`, 'sucesso');
    } catch (e) {
        exibirToast(e.message || 'Erro ao marcar base atual.', 'erro');
    }
};

window.fecharModalGerenciarTags = function(ctx = {}) {
    document.getElementById('modal-gerenciar-tags').style.display = 'none';
    if (ctx && ctx.force) {
        if (window.JurisBackdrop) {
            window.JurisBackdrop.close('acervo-gerenciar-tags', { restoreFocus: false });
        } else {
            document.getElementById('wizard-backdrop').style.display = 'none';
        }
        return;
    }
    window.abrirModalAcervo({ fromId: 'acervo-gerenciar-tags' });
};

function renderizarListaTagsGlobais() {
    const container = document.getElementById('lista-tags-globais');
    container.innerHTML = _tagsGlobais.map((tag, idx) => `
        <div style="display:flex; justify-content:space-between; align-items:center; background:#fafafa; padding:6px 10px; border:1px solid #eee; border-radius:4px; margin-bottom:4px;">
            <span class="acervo-tag-chip">${TopicsManager.escaparHTML(tag)}</span>
            <div style="display:flex; gap:4px;">
                <button class="acervo-action-btn" onclick="editarTagGlobal(${idx})" title="Renomear Tag"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 14px; height: 14px;"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg></button>
                <button class="acervo-action-btn delete-btn" onclick="excluirTagGlobal(${idx})" title="Excluir"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 14px; height: 14px;"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg></button>
            </div>
        </div>
    `).join('') || '<p style="font-size:0.8rem; color:#888;">Nenhuma tag criada.</p>';
}

window.adicionarTagGlobal = async function() {
    const input = document.getElementById('input-nova-tag');
    const valor = input.value.trim();
    if(!valor || _tagsGlobais.includes(valor)) return exibirToast('Tag inválida ou já existe.', 'erro');
    
    _tagsGlobais.push(valor);
    try {
        if(window.AcervoManager && typeof AcervoManager.salvarConfigTags === 'function') await AcervoManager.salvarConfigTags(_tagsGlobais);
        input.value = '';
        renderizarListaTagsGlobais();
    } catch(e) { 
        exibirToast('Erro ao salvar tag.', 'erro'); 
        _tagsGlobais.pop(); 
    }
};

window.editarTagGlobal = async function(idx) {
    const tagAntiga = _tagsGlobais[idx];
    const novoNome = await JurisPrompt.ask(
        '️ Renomear Tag', 
        'Renomear tag (Isso atualizará TODOS os modelos que utilizam esta tag):', 
        'Novo nome da tag...', 
        tagAntiga
    );
    
    if (!novoNome || novoNome.trim() === '' || novoNome.trim() === tagAntiga) return;
    
    const nomeLimpo = novoNome.trim();
    if (_tagsGlobais.includes(nomeLimpo)) return exibirToast('Esta tag já existe.', 'erro');

    _tagsGlobais[idx] = nomeLimpo; 
    try {
        await AcervoManager.salvarConfigTags(_tagsGlobais);
        await AcervoManager.atualizarTagEmTodosModelos(tagAntiga, nomeLimpo);
        renderizarListaTagsGlobais();
        exibirToast('Tag renomeada com sucesso!', 'sucesso');
    } catch(e) { 
        _tagsGlobais[idx] = tagAntiga; 
        exibirToast('Erro ao renomear tag.', 'erro'); 
    }
};

window.excluirTagGlobal = async function(idx) {
    const tagAntiga = _tagsGlobais[idx];
    if(!confirm(`Excluir a tag "${tagAntiga}"?\nEla será removida de todos os modelos que a utilizam.`)) return;
    
    const removida = _tagsGlobais.splice(idx, 1)[0];
    try {
        await AcervoManager.salvarConfigTags(_tagsGlobais);
        await AcervoManager.atualizarTagEmTodosModelos(removida, null); 
        renderizarListaTagsGlobais();
        exibirToast('Tag excluída.', 'sucesso');
    } catch(e) { 
        _tagsGlobais.splice(idx, 0, removida);
        exibirToast('Erro ao excluir tag.', 'erro');
    }
};

window.fecharModalEdicaoAcervo = function(ctx = {}) {
    document.getElementById('modal-editar-modelo-acervo').style.display = 'none';
    if (ctx && ctx.force) {
        if (window.JurisBackdrop) {
            window.JurisBackdrop.close('acervo-editar-modelo', { restoreFocus: false });
        } else {
            document.getElementById('wizard-backdrop').style.display = 'none';
        }
        return;
    }
    window.abrirModalAcervo({ fromId: 'acervo-editar-modelo' });
};

window.salvarTextoNoAcervo = async function(modeloId, nodeIndex) {
    const textarea = document.getElementById(`edit-no-${modeloId}-${nodeIndex}`);
    const seletor = document.getElementById(`edit-intencao-${modeloId}-${nodeIndex}`);
    const novoTexto = textarea.value.trim();
    const novaIntencao = seletor ? seletor.value : 'premissa';

    if(!novoTexto) return exibirToast('O texto não pode ser vazio.', 'aviso');

    try {
        await AcervoManager.atualizarNoDoModelo(modeloId, nodeIndex, { texto: novoTexto, intencao: novaIntencao });
        exibirToast('Atualizado com sucesso!', 'sucesso');
    } catch(e) { 
        exibirToast('Erro ao atualizar na nuvem.', 'erro'); 
    }
};

window.excluirNoAcervo = async function(modeloId, nodeIndex) {
    const modelos = await AcervoManager.carregarModelos();
    const modelo = modelos.find(m => m.id === modeloId);
    if (!modelo) return;

    if (modelo.nos.length === 1) {
        if (!confirm(`ATENÇÃO: Este é o último nó do modelo!\n\nAo excluí-lo, o modelo "${modelo.nome}" será inteiramente apagado do acervo.\nDeseja continuar?`)) return;
        try {
            await AcervoManager.excluirModeloCompleto(modeloId);
            exibirToast('Último nó removido e modelo excluído.', 'sucesso');
            window.fecharModalEdicaoAcervo();
        } catch(e) { exibirToast('Erro de permissão ou rede ao excluir o modelo.', 'erro'); }
        return; 
    } 

    if (!confirm('Tem certeza que deseja excluir este nó do modelo?')) return;
    try {
        await AcervoManager.removerNoDoModelo(modeloId, nodeIndex);
        exibirToast('Nó excluído com sucesso.', 'sucesso');
        window.abrirEdicaoModeloAcervo(null, modeloId);
    } catch(e) { exibirToast('Erro ao excluir nó.', 'erro'); }
};

window.acionarRenomearModeloAtual = async function() {
    if (!_modeloSelecionadoId) return exibirToast('Nenhum modelo selecionado.', 'erro');
    const nomeElemento = document.getElementById('edit-modelo-nome');
    const nomeAtual = nomeElemento.textContent;
    
    const novoNome = await JurisPrompt.ask(
        '️ Renomear Modelo', 
        'Digite o novo título para este modelo do acervo:', 
        'Novo título...', 
        nomeAtual
    );
    
    if (novoNome === null || novoNome.trim() === '' || novoNome.trim() === nomeAtual) return;

    try {
        await AcervoManager.renomearModelo(_modeloSelecionadoId, novoNome.trim());
        exibirToast('Modelo renomeado com sucesso!', 'sucesso');
        nomeElemento.textContent = novoNome.trim();
    } catch(e) { 
        exibirToast('Erro ao renomear modelo na nuvem.', 'erro'); 
    }
};

window.acionarExcluirModeloAtual = async function() {
    if (!_modeloSelecionadoId) return;
    const nomeAtual = document.getElementById('edit-modelo-nome').textContent;
    
    if (!confirm(`ATENÇÃO: Você está prestes a excluir definitivamente o modelo "${nomeAtual}" e todos os seus dados.\n\nEsta ação NÃO pode ser desfeita. Confirmar exclusão?`)) return;

    try {
        await AcervoManager.excluirModeloCompleto(_modeloSelecionadoId);
        exibirToast('Modelo excluído permanentemente.', 'sucesso');
        window.fecharModalEdicaoAcervo();
    } catch(e) { exibirToast('Erro de permissão ou rede ao excluir o modelo.', 'erro'); }
};

// ==========================================
// MÓDULO 3: EXPORTAÇÃO PARA IA (GOVERNANÇA)
// ==========================================

/**
 * Função pura e local para geração de download em memória.
 * Mantém o acervo-controller isolado sem quebrar o Revealing Module do ExportManager.
 */
function _downloadTextoComoArquivo(nomeArquivo, conteudoTexto) {
    const blob = new Blob([conteudoTexto], { type: 'text/plain;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    
    link.setAttribute('href', url);
    link.setAttribute('download', nomeArquivo);
    link.style.visibility = 'hidden';
    
    document.body.appendChild(link);
    link.click();
    
    // Limpeza assíncrona segura para evitar memory leaks sem quebrar o download
    setTimeout(() => {
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    }, 150);
}

window.exportarBaseParaNotebookLM = async function(event) {
    if (!window.AcervoManager) return exibirToast('Conecte-se ao Firebase primeiro.', 'erro');
    
    // Captura segura e imutável do alvo
    const btnExport = event ? event.currentTarget : null;
    let textoOriginal = '';
    
    if (btnExport) {
        textoOriginal = btnExport.innerHTML;
        btnExport.innerHTML = '⌛ Compilando...';
        btnExport.disabled = true;
    }

    try {
        const modelos = await AcervoManager.carregarModelos();
        
        if (!modelos || modelos.length === 0) {
            exibirToast('Seu acervo está vazio. Nada para exportar.', 'aviso');
            return;
        }

        // 1. Geração do Payload Markdown
        let txtConteudo = "=================================================\n";
        txtConteudo += "BASE DE CONHECIMENTO JURIS NOTES - AUDITORIA DE IA\n";
        txtConteudo += "Data de Exportação: " + new Date().toLocaleString() + "\n";
        txtConteudo += "=================================================\n\n";

        modelos.forEach(mod => {
            const tags = (mod.tags && mod.tags.length > 0) ? mod.tags.join(', ') : '[SEM TAGS]';
            const escopo = mod.escopo ? mod.escopo.toUpperCase() : 'CARD';
            
            txtConteudo += `### NOME DO MODELO: ${mod.nome}\n`;
            txtConteudo += `ID DO MODELO: ${mod.id}\n`;
            txtConteudo += `TAGS: ${tags}\n`;
            txtConteudo += `ESCOPO: ${escopo}\n`;
            txtConteudo += `CONTEÚDO (Nós de Ideia):\n`;
            
            if (mod.nos && mod.nos.length > 0) {
                mod.nos.forEach(no => {
                    txtConteudo += `- [${(no.intencao || 'PREMISSA').toUpperCase()}]: ${no.texto}\n`;
                });
            } else {
                txtConteudo += `- [VAZIO]\n`;
            }
            txtConteudo += `\n-------------------------------------------------\n\n`;
        });

        // 2. Aciona Download Seguro
        const dataFormatada = new Date().toISOString().slice(0,10);
        _downloadTextoComoArquivo(`JurisNotes_Acervo_Exportacao_${dataFormatada}.txt`, txtConteudo);

        // 3. Destruição visual de Modais (Bypass de Side-effects)
        // Evitamos chamar as funções originais do sistema para não disparar 'reads' desnecessários no Firebase.
        _safeDisplay('modal-gerenciar-tags', 'none');
        _safeDisplay('modal-acervo-inserir', 'none');
        if (!window.JurisBackdrop) {
            _safeDisplay('wizard-backdrop', 'none');
        }

        // 4. Exibição do Prompt (troca atômica preservando returnFocusEl)
        window.abrirModalPromptNotebookLM({ fromId: 'acervo-gerenciar-tags' });

    } catch (error) {
        console.error("[AcervoController] Erro na exportação:", error);
        exibirToast('Erro ao exportar base de dados.', 'erro');
    } finally {
        // Restaura estado original do botão
        if (btnExport) {
            btnExport.innerHTML = textoOriginal;
            btnExport.disabled = false;
        }
    }
};

window.abrirModalPromptNotebookLM = function(opts = {}) {
    const modalNb = document.getElementById('modal-prompt-notebooklm');
    if (modalNb) modalNb.style.display = 'flex';
    _abrirOuTrocarAcervo(opts?.fromId || null, {
        id: 'acervo-notebooklm',
        backdropEl: '#prompt-notebooklm-backdrop',
        modalEl: modalNb,
        onClose: () => window.fecharModalPromptNotebookLM()
    });
};

window.fecharModalPromptNotebookLM = function() {
    document.getElementById('modal-prompt-notebooklm').style.display = 'none';
    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('acervo-notebooklm');
    } else {
        document.getElementById('prompt-notebooklm-backdrop').style.display = 'none';
    }
};

window.copiarPromptNotebookLM = function() {
    const textarea = document.getElementById('textarea-prompt-notebooklm');
    if (!textarea) return;
    
    textarea.select();
    textarea.setSelectionRange(0, 99999);
    
    // Fallback de Clipboard protegido
    if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(textarea.value).then(() => {
            exibirToast('Comando copiado! Cole no NotebookLM.', 'sucesso');
        }).catch(err => {
            exibirToast('Falha ao copiar comando.', 'erro');
        });
    } else {
        document.execCommand('copy');
        exibirToast('Comando copiado.', 'sucesso');
    }
};

// ==========================================
// FUNÇÕES DE CONTROLE DE VIEW SWAP (ACERVO)
// ==========================================

/* ================================================
   ANIMAÇÃO E TRANSIÇÃO DE FOCO (Com Proteção de DOM)
   ================================================ */
window.ativarModoFocoAcervo = function(tituloModelo) {
    try {
        const tituloEl = document.getElementById('focus-modelo-titulo');
        if (tituloEl) {
            tituloEl.textContent = (typeof _safeEscaparHTML === 'function') ? _safeEscaparHTML(tituloModelo) : tituloModelo;
        }
        
        const listView = document.getElementById('acervo-list-view');
        const focusView = document.getElementById('acervo-focus-view');
        
        if (!listView || !focusView) throw new Error("List View ou Focus View não encontrados no HTML.");
        
        console.log("[Acervo ED] 5. Escondendo lista de modelos...");
        listView.style.opacity = '0'; // Dispara a transição CSS
        
        // Bloco Assíncrono - Blindado com Try/Catch Interno
        setTimeout(() => {
            try {
                console.log("[Acervo ED] 6. Timeout concluído. Exibindo foco (Força Bruta)...");
                
                listView.style.display = 'none';
                
                // Renderização de Força Bruta (Sobrepõe qualquer CSS ausente ou conflituoso no ED)
                focusView.style.display = 'flex';
                focusView.style.opacity = '1';
                focusView.style.visibility = 'visible';
                
                // Força o navegador a pintar a tela antes de prosseguir
                void focusView.offsetWidth; 
                
                focusView.classList.add('is-active'); 
                
                setTimeout(() => { _isViewTransitioning = false; }, 50); 
                console.log("[Acervo ED] 7. Transição Visual concluída com sucesso.");
                
            } catch (asyncError) {
                console.error("[Acervo ED] Falha Assíncrona durante a animação:", asyncError);
                
                // Rollback Assíncrono (Impede que a tela fique eternamente branca se a animação falhar)
                if (listView) {
                    listView.style.display = 'flex';
                    listView.style.opacity = '1';
                }
                if (focusView) {
                    focusView.style.display = 'none';
                    focusView.style.opacity = '0';
                    focusView.classList.remove('is-active');
                }
                _isViewTransitioning = false;
                if (typeof exibirToast === 'function') exibirToast('Falha na renderização visual da tela.', 'aviso');
            }
        }, 250); 
        
    } catch (e) {
        console.error("[Acervo ED] Falha crítica inicializando a transição:", e);
        throw e; // Lança o erro para que a função principal faça o rollback da tela
    }
};

window.desativarModoFocoAcervo = function() {
    _isViewTransitioning = true; // Trava a UI durante o retorno
    
    const listView = document.getElementById('acervo-list-view');
    const focusView = document.getElementById('acervo-focus-view');
    
    // Desativa Tela Cheia por segurança ao voltar
    document.getElementById('modal-acervo-inserir').classList.remove('is-fullscreen');
    
    focusView.classList.remove('is-active');
    
    setTimeout(() => {
        focusView.style.display = 'none';
        
        listView.style.display = 'flex';
        void listView.offsetWidth; // Força reflow
        listView.style.opacity = '1';
        
        // Limpa estado selecionado (legado)
        document.querySelectorAll('#lista-acervo-geral .acervo-item').forEach(el => el.classList.remove('selected'));
        _modeloSelecionadoId = null;
        
        // Libera a trava após o painel voltar à tela
        setTimeout(() => { _isViewTransitioning = false; }, 50);
    }, 250);
};

window.toggleFullscreenAcervo = function() {
    const modal = document.getElementById('modal-acervo-inserir');
    if(modal) modal.classList.toggle('is-fullscreen');
};

// ==========================================
// MÓDULO 4: IMPORTAÇÃO EM LOTE DE RENOMEAÇÕES (IA)
// ==========================================
let _modelosBaseImportacao = [];
let _itensRenomeacaoIA = [];
let _edicoesManuaisRenomeacao = new Map(); // chaveEstavel -> { selecionado, novoNome }
let _ultimoLoteReversaoIA = null; // Array<{ id, nomeAnterior, nomeAplicado }>
let _modalOrigemImportacao = 'tags'; // 'tags' | 'notebooklm'
let _delegacaoImportacaoAtiva = false;

/**
 * Normalização conservadora para comparação de títulos:
 * Usa Unicode NFC, colapsa espaços múltiplos e remove apenas aspas/crases/asteriscos externos.
 * NUNCA remove algarismos ou pontuação jurídica (ex: "13º Salário", "40% do FGTS").
 */
function _normalizarTituloComparacao(texto) {
    if (!texto) return '';
    return String(texto)
        .normalize('NFC')
        .trim()
        .replace(/^[\s"'`*]+|[\s"'`*]+$/g, '')
        .replace(/\s+/g, ' ')
        .toLowerCase();
}

function _limparCampoBrutoImportacao(texto) {
    if (!texto) return '';
    return String(texto)
        .normalize('NFC')
        .trim()
        .replace(/^[\s"'`*]+|[\s"'`*]+$/g, '')
        .replace(/\s+/g, ' ');
}

/**
 * Extrai estritamente linhas de renomeação:
 * 1. Se houver sentinelas <<<JURIS_RENOMEAR>>> ... <<<FIM_JURIS_RENOMEAR>>>, lê apenas o interior.
 * 2. Aceita exclusivamente linhas separadas por "|||".
 *    - 3 campos: ID ||| Nome Antigo ||| Novo Nome
 *    - 2 campos: Nome Antigo ||| Novo Nome
 */
function _extrairInstrucoesRenomeacaoEstritas(textoBruto) {
    if (!textoBruto || !textoBruto.trim()) return [];

    let escopoTexto = textoBruto;
    const regexBloco = /<<<JURIS_RENOMEAR>>>([\s\S]*?)(?:<<<FIM_JURIS_RENOMEAR>>>|<<<FIM>>>|$)/i;
    const matchBloco = textoBruto.match(regexBloco);
    if (matchBloco && matchBloco[1]) {
        escopoTexto = matchBloco[1];
    }

    const linhas = escopoTexto.split(/\r?\n/);
    const instrucoes = [];

    for (const rawLine of linhas) {
        const linha = rawLine.trim();
        if (!linha || !linha.includes('|||')) continue;
        if (linha.startsWith('#') || linha.startsWith('```')) continue;

        const partes = linha.split('|||').map(_limparCampoBrutoImportacao);
        if (partes.length >= 3) {
            const idInformado = partes[0];
            const nomeAntigo = partes[1];
            const novoNome = partes.slice(2).join(' - ');

            // Ignora a linha de exemplo literal do prompt
            if (idInformado === 'ID_DO_MODELO' || nomeAntigo === 'Nome Problemático Atual Exato') continue;
            if (!idInformado && !nomeAntigo) continue;

            instrucoes.push({
                formato: '3-campos',
                idInformado,
                nomeAntigoInformado: nomeAntigo,
                novoNomeSugerido: novoNome
            });
        } else if (partes.length === 2) {
            const nomeAntigo = partes[0];
            const novoNome = partes[1];

            if (nomeAntigo === 'Nome Problemático Atual Exato') continue;
            if (!nomeAntigo) continue;

            instrucoes.push({
                formato: '2-campos',
                idInformado: null,
                nomeAntigoInformado: nomeAntigo,
                novoNomeSugerido: novoNome
            });
        }
    }

    return instrucoes;
}

window.abrirModalImportarRenomeacoes = async function(origem = 'tags') {
    if (!window.AcervoManager) return exibirToast('Conecte-se ao Firebase primeiro.', 'erro');

    // Carrega dados ANTES de alterar qualquer visibilidade (evita tela vazia em falha de rede)
    let modelosCarregados;
    try {
        modelosCarregados = await AcervoManager.carregarModelos(true);
    } catch (e) {
        return exibirToast(e.message || 'Erro ao carregar modelos atuais para conferência.', 'erro');
    }

    _modalOrigemImportacao = origem;
    _modelosBaseImportacao = modelosCarregados;
    _itensRenomeacaoIA = [];
    _edicoesManuaisRenomeacao.clear();

    const textarea = document.getElementById('textarea-import-renomeacoes');
    if (textarea) textarea.value = '';
    const fileInput = document.getElementById('input-file-renomeacoes');
    if (fileInput) fileInput.value = '';

    _safeDisplay('box-preview-renomeacoes', 'none');
    _atualizarBarraReversaoUI();
    _configurarEventDelegationImportacao();

    const btnConfirmar = document.getElementById('btn-confirmar-renomeacoes-lote');
    if (btnConfirmar) {
        btnConfirmar.disabled = true;
        btnConfirmar.textContent = '✔ Aplicar Atualizações Selecionadas';
    }

    const fromId = origem === 'notebooklm' ? 'acervo-notebooklm' : 'acervo-gerenciar-tags';
    const modalImport = document.getElementById('modal-importar-renomeacoes');
    if (modalImport) modalImport.style.display = 'flex';
    _abrirOuTrocarAcervo(fromId, {
        id: 'acervo-importar-renomeacoes',
        backdropEl: '#importar-renomeacoes-backdrop',
        modalEl: modalImport,
        onClose: (ctx) => window.fecharModalImportarRenomeacoes(ctx)
    });

    _safeDisplay('modal-gerenciar-tags', 'none');
    _safeDisplay('modal-prompt-notebooklm', 'none');
    _safeDisplay('modal-acervo-inserir', 'none');
    if (!window.JurisBackdrop) {
        _safeDisplay('prompt-notebooklm-backdrop', 'none');
        _safeDisplay('wizard-backdrop', 'none');
    }

    setTimeout(() => { if (textarea) textarea.focus(); }, 50);
};

window.fecharModalImportarRenomeacoes = function(ctx = {}) {
    if (window.analisarTextoRenomeacoesDebounced && window.analisarTextoRenomeacoesDebounced.cancel) {
        window.analisarTextoRenomeacoesDebounced.cancel();
    }

    _safeDisplay('modal-importar-renomeacoes', 'none');
    _itensRenomeacaoIA = [];
    _edicoesManuaisRenomeacao.clear();

    if (ctx && ctx.force) {
        if (window.JurisBackdrop) {
            window.JurisBackdrop.close('acervo-importar-renomeacoes', { restoreFocus: false });
        } else {
            _safeDisplay('importar-renomeacoes-backdrop', 'none');
        }
        return;
    }

    if (!window.JurisBackdrop) {
        _safeDisplay('importar-renomeacoes-backdrop', 'none');
    }

    // Retorna de forma previsível ao modal de origem herdando returnFocusEl
    if (_modalOrigemImportacao === 'notebooklm') {
        window.abrirModalPromptNotebookLM({ fromId: 'acervo-importar-renomeacoes' });
    } else {
        window.abrirModalGerenciarTags({ fromId: 'acervo-importar-renomeacoes' });
    }
};

window.carregarArquivoRenomeacoesIA = function(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = function(e) {
        const conteudo = e.target.result || '';
        const textarea = document.getElementById('textarea-import-renomeacoes');
        if (textarea) {
            textarea.value = conteudo;
            window.analisarTextoRenomeacoesIA();
        }
    };
    reader.onerror = function() {
        exibirToast('Erro ao ler o arquivo selecionado.', 'erro');
    };
    reader.readAsText(file, 'UTF-8');
};

function _resolverModeloPorIdOuPrefixo(idBruto, mapaPorId) {
    if (!idBruto) return { modelo: null, ambiguo: false };
    const idLimpo = idBruto.trim();
    if (mapaPorId.has(idLimpo)) {
        return { modelo: mapaPorId.get(idLimpo), ambiguo: false };
    }

    // Fallback seguro caso a IA tenha enviado apenas o prefixo de 8+ caracteres do ID
    const prefixoAlvo = idLimpo.startsWith('mod-') ? idLimpo : `mod-${idLimpo}`;
    if (prefixoAlvo.length >= 10) {
        const candidatos = _modelosBaseImportacao.filter(m => m.id.startsWith(prefixoAlvo));
        if (candidatos.length === 1) return { modelo: candidatos[0], ambiguo: false };
        if (candidatos.length > 1) return { modelo: null, ambiguo: true };
    }
    return { modelo: null, ambiguo: false };
}

window.analisarTextoRenomeacoesIA = function() {
    const textarea = document.getElementById('textarea-import-renomeacoes');
    const boxPreview = document.getElementById('box-preview-renomeacoes');
    const btnConfirmar = document.getElementById('btn-confirmar-renomeacoes-lote');

    if (!textarea || !boxPreview) return;

    const instrucoes = _extrairInstrucoesRenomeacaoEstritas(textarea.value);
    if (instrucoes.length === 0) {
        boxPreview.style.display = 'none';
        _itensRenomeacaoIA = [];
        if (btnConfirmar) {
            btnConfirmar.disabled = true;
            btnConfirmar.textContent = '✔ Aplicar Atualizações Selecionadas';
        }
        return;
    }

    // Índices locais do acervo atual
    const mapaPorId = new Map();
    const mapaListaPorNome = new Map();

    _modelosBaseImportacao.forEach(mod => {
        mapaPorId.set(mod.id, mod);
        const chaveNome = _normalizarTituloComparacao(mod.nome);
        if (!mapaListaPorNome.has(chaveNome)) {
            mapaListaPorNome.set(chaveNome, []);
        }
        mapaListaPorNome.get(chaveNome).push(mod);
    });

    const idsJaIncluidosNoLote = new Set();
    const novosItens = [];

    instrucoes.forEach((inst, idx) => {
        let modeloAlvo = null;
        let statusBase = 'nao-encontrado';
        let motivoAviso = '';

        if (inst.idInformado) {
            const resId = _resolverModeloPorIdOuPrefixo(inst.idInformado, mapaPorId);
            if (resId.modelo) {
                modeloAlvo = resId.modelo;
                const nomeBancoNorm = _normalizarTituloComparacao(modeloAlvo.nome);
                const nomeInformadoNorm = _normalizarTituloComparacao(inst.nomeAntigoInformado);

                if (inst.nomeAntigoInformado && nomeBancoNorm !== nomeInformadoNorm) {
                    statusBase = 'conferir';
                    motivoAviso = `O ID corresponde a "${modeloAlvo.nome}", que difere do nome antigo informado ("${inst.nomeAntigoInformado}").`;
                } else {
                    statusBase = 'pronto';
                }
            } else if (resId.ambiguo) {
                statusBase = 'nao-encontrado';
                motivoAviso = `Prefixo de ID "${inst.idInformado}" é ambíguo.`;
            } else {
                // Se o ID falhou mas o nome antigo existe univocamente, sinaliza para conferência
                const candidatosNome = mapaListaPorNome.get(_normalizarTituloComparacao(inst.nomeAntigoInformado)) || [];
                if (candidatosNome.length === 1) {
                    modeloAlvo = candidatosNome[0];
                    statusBase = 'conferir';
                    motivoAviso = `ID "${inst.idInformado}" não localizado; encontrado apenas pelo nome antigo. Confira antes de marcar.`;
                } else if (candidatosNome.length > 1) {
                    statusBase = 'nao-encontrado';
                    motivoAviso = `ID inválido e existem ${candidatosNome.length} modelos homônimos com este nome.`;
                } else {
                    statusBase = 'nao-encontrado';
                    motivoAviso = 'ID e nome antigo não localizados no acervo deste módulo.';
                }
            }
        } else {
            // Formato de 2 campos (apenas Nome Antigo ||| Novo Nome)
            const candidatosNome = mapaListaPorNome.get(_normalizarTituloComparacao(inst.nomeAntigoInformado)) || [];
            if (candidatosNome.length === 1) {
                modeloAlvo = candidatosNome[0];
                statusBase = 'pronto';
            } else if (candidatosNome.length > 1) {
                modeloAlvo = candidatosNome[0];
                statusBase = 'conferir';
                motivoAviso = `Atenção: Existem ${candidatosNome.length} modelos com o nome "${inst.nomeAntigoInformado}". Exporte novamente e use o ID para precisão.`;
            } else {
                statusBase = 'nao-encontrado';
                motivoAviso = 'Nome antigo não localizado no acervo deste módulo.';
            }
        }

        // Deduplicação por modeloId dentro do mesmo lote
        if (modeloAlvo) {
            if (idsJaIncluidosNoLote.has(modeloAlvo.id)) return;
            idsJaIncluidosNoLote.add(modeloAlvo.id);

            if (_normalizarTituloComparacao(modeloAlvo.nome) === _normalizarTituloComparacao(inst.novoNomeSugerido)) {
                statusBase = 'sem-alteracao';
                motivoAviso = 'O novo nome sugerido já é igual ao nome atual do modelo.';
            }
        }

        const chaveEstavel = modeloAlvo ? `id:${modeloAlvo.id}` : `raw:${idx}:${inst.nomeAntigoInformado}`;
        const edicaoPrevia = _edicoesManuaisRenomeacao.get(chaveEstavel);

        const novoNomeFinal = edicaoPrevia ? edicaoPrevia.novoNome : inst.novoNomeSugerido;
        const selecionadoDefault = (statusBase === 'pronto');
        const selecionadoFinal = (edicaoPrevia && typeof edicaoPrevia.selecionado === 'boolean' && statusBase !== 'nao-encontrado' && statusBase !== 'sem-alteracao')
            ? edicaoPrevia.selecionado
            : selecionadoDefault;

        novosItens.push({
            chaveEstavel,
            modeloId: modeloAlvo ? modeloAlvo.id : null,
            nomeOriginalBanco: modeloAlvo ? modeloAlvo.nome : (inst.nomeAntigoInformado || '(Sem nome)'),
            novoNome: novoNomeFinal,
            statusBase,
            statusEfetivo: statusBase,
            motivoAvisoBase: motivoAviso,
            motivoConflitoNome: '',
            selecionado: selecionadoFinal
        });
    });

    _itensRenomeacaoIA = novosItens;
    _recalcularConflitosDeNomes();
    _renderizarDOMPreviewRenomeacoes();
};

window.analisarTextoRenomeacoesDebounced = window.debounce(window.analisarTextoRenomeacoesIA, 250);

/**
 * Verifica se algum item selecionado (ou editado) possui:
 * - Novo nome vazio
 * - Novo nome duplicado com outro item do próprio lote
 * - Novo nome idêntico a outro modelo já existente no acervo (que não está sendo renomeado)
 */
function _recalcularConflitosDeNomes() {
    const idsSendoRenomeados = new Set(
        _itensRenomeacaoIA.filter(i => i.modeloId && i.selecionado).map(i => i.modeloId)
    );

    const nomesExistentesNaoRenomeados = new Set();
    _modelosBaseImportacao.forEach(mod => {
        if (!idsSendoRenomeados.has(mod.id)) {
            nomesExistentesNaoRenomeados.add(_normalizarTituloComparacao(mod.nome));
        }
    });

    const contagemNovosNomesNoLote = new Map();
    _itensRenomeacaoIA.forEach(item => {
        if (!item.modeloId || item.statusBase === 'nao-encontrado') return;
        const norm = _normalizarTituloComparacao(item.novoNome);
        if (norm) {
            contagemNovosNomesNoLote.set(norm, (contagemNovosNomesNoLote.get(norm) || 0) + 1);
        }
    });

    _itensRenomeacaoIA.forEach(item => {
        item.motivoConflitoNome = '';
        item.statusEfetivo = item.statusBase;

        if (!item.modeloId || item.statusBase === 'nao-encontrado') return;

        const novoNorm = _normalizarTituloComparacao(item.novoNome);
        const origNorm = _normalizarTituloComparacao(item.nomeOriginalBanco);

        if (!novoNorm) {
            item.statusEfetivo = 'conferir';
            item.motivoConflitoNome = 'O novo nome não pode ficar vazio.';
            return;
        }

        if (novoNorm === origNorm) {
            item.statusEfetivo = 'sem-alteracao';
            item.motivoConflitoNome = 'O nome digitado é igual ao nome atual.';
            item.selecionado = false;
            return;
        } else if (item.statusBase === 'sem-alteracao') {
            // Usuário editou manualmente um item que antes era sem-alteracao
            item.statusEfetivo = 'pronto';
        }

        if ((contagemNovosNomesNoLote.get(novoNorm) || 0) > 1) {
            item.statusEfetivo = 'conferir';
            item.motivoConflitoNome = 'Aviso: Outro item desta lista possui exatamente o mesmo novo nome.';
        } else if (nomesExistentesNaoRenomeados.has(novoNorm)) {
            item.statusEfetivo = 'conferir';
            item.motivoConflitoNome = 'Aviso: Já existe outro modelo no acervo com este exato nome.';
        }
    });
}

/**
 * Constrói a lista de pré-visualização utilizando exclusivamente DOM API segura
 * (createElement, textContent, input.value) sem innerHTML interpolado.
 */
function _renderizarDOMPreviewRenomeacoes() {
    const boxPreview = document.getElementById('box-preview-renomeacoes');
    const listaEl = document.getElementById('lista-preview-renomeacoes');
    if (!boxPreview || !listaEl) return;

    boxPreview.style.display = 'flex';
    listaEl.textContent = '';

    const fragment = document.createDocumentFragment();

    _itensRenomeacaoIA.forEach((item, idx) => {
        const row = document.createElement('div');
        row.className = `acervo-rename-row status-${item.statusEfetivo}`;
        row.dataset.idx = String(idx);

        // Coluna 1: Checkbox
        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.className = 'chk-rename-ia';
        chk.dataset.idx = String(idx);
        const desabilitado = (item.statusEfetivo === 'nao-encontrado' || item.statusEfetivo === 'sem-alteracao');
        chk.disabled = desabilitado;
        chk.checked = !desabilitado && Boolean(item.selecionado);
        chk.style.marginTop = '4px';

        // Coluna 2: Nome Antigo + Chip de ID
        const oldCol = document.createElement('div');
        oldCol.className = 'acervo-rename-old-col';

        const oldSpan = document.createElement('span');
        oldSpan.className = 'acervo-rename-old';
        oldSpan.textContent = item.nomeOriginalBanco;
        oldCol.appendChild(oldSpan);

        if (item.modeloId) {
            const idChip = document.createElement('span');
            idChip.className = 'acervo-rename-id-chip';
            idChip.textContent = item.modeloId;
            oldCol.appendChild(idChip);
        }

        // Coluna 3: Seta
        const arrowSpan = document.createElement('span');
        arrowSpan.className = 'acervo-rename-arrow';
        arrowSpan.setAttribute('aria-hidden', 'true');
        arrowSpan.textContent = '➔';

        // Coluna 4: Input Editável + Badges de Aviso/Erro
        const newCol = document.createElement('div');
        newCol.className = 'acervo-rename-new-col';

        if (item.statusBase !== 'nao-encontrado') {
            const inputNovo = document.createElement('input');
            inputNovo.type = 'text';
            inputNovo.className = 'acervo-rename-new-input';
            if (item.motivoConflitoNome) inputNovo.classList.add('has-conflict');
            inputNovo.dataset.idx = String(idx);
            inputNovo.value = item.novoNome;
            inputNovo.setAttribute('aria-label', `Novo nome para ${item.nomeOriginalBanco}`);
            newCol.appendChild(inputNovo);
        }

        const badgeContainer = document.createElement('div');
        badgeContainer.className = 'acervo-rename-feedback-slot';
        _popularBadgesFeedbackItem(badgeContainer, item);
        newCol.appendChild(badgeContainer);

        row.appendChild(chk);
        row.appendChild(oldCol);
        row.appendChild(arrowSpan);
        row.appendChild(newCol);

        fragment.appendChild(row);
    });

    listaEl.appendChild(fragment);
    _atualizarResumoEBotaoConfirmarUI();
}

function _popularBadgesFeedbackItem(containerEl, item) {
    containerEl.textContent = '';
    const msg = item.motivoConflitoNome || item.motivoAvisoBase;
    if (!msg) return;

    const badge = document.createElement('span');
    let tipoClasse = 'warn';
    if (item.statusEfetivo === 'nao-encontrado') tipoClasse = 'error';
    else if (item.statusEfetivo === 'sem-alteracao') tipoClasse = 'neutral';

    badge.className = `acervo-rename-status-badge ${tipoClasse}`;
    badge.textContent = msg;
    containerEl.appendChild(badge);
}

/**
 * Atualiza classes de conflito, checkboxes e contadores sem destruir os elementos <input>,
 * preservando o foco e a posição do cursor durante a digitação.
 */
function _sincronizarLinhasExistentesSemReflow() {
    const listaEl = document.getElementById('lista-preview-renomeacoes');
    if (!listaEl) return;

    const rows = listaEl.querySelectorAll('.acervo-rename-row');
    rows.forEach(row => {
        const idx = parseInt(row.dataset.idx, 10);
        const item = _itensRenomeacaoIA[idx];
        if (!item) return;

        row.className = `acervo-rename-row status-${item.statusEfetivo}`;

        const chk = row.querySelector('.chk-rename-ia');
        if (chk) {
            const desabilitado = (item.statusEfetivo === 'nao-encontrado' || item.statusEfetivo === 'sem-alteracao');
            chk.disabled = desabilitado;
            chk.checked = !desabilitado && Boolean(item.selecionado);
        }

        const input = row.querySelector('.acervo-rename-new-input');
        if (input) {
            input.classList.toggle('has-conflict', Boolean(item.motivoConflitoNome));
        }

        const slot = row.querySelector('.acervo-rename-feedback-slot');
        if (slot) {
            _popularBadgesFeedbackItem(slot, item);
        }
    });

    _atualizarResumoEBotaoConfirmarUI();
}

function _atualizarResumoEBotaoConfirmarUI() {
    const resumoEl = document.getElementById('resumo-preview-renomeacoes');
    const btnConfirmar = document.getElementById('btn-confirmar-renomeacoes-lote');

    let qtdPronto = 0;
    let qtdConferir = 0;
    let qtdInalterado = 0;
    let qtdNaoEncontrado = 0;
    let qtdSelecionadosValidos = 0;

    _itensRenomeacaoIA.forEach(item => {
        if (item.statusEfetivo === 'pronto') qtdPronto++;
        else if (item.statusEfetivo === 'conferir') qtdConferir++;
        else if (item.statusEfetivo === 'sem-alteracao') qtdInalterado++;
        else if (item.statusEfetivo === 'nao-encontrado') qtdNaoEncontrado++;

        const nomeValido = item.novoNome && item.novoNome.trim() !== '';
        const mudou = _normalizarTituloComparacao(item.novoNome) !== _normalizarTituloComparacao(item.nomeOriginalBanco);
        if (item.modeloId && item.selecionado && nomeValido && mudou) {
            qtdSelecionadosValidos++;
        }
    });

    if (resumoEl) {
        resumoEl.textContent = '';
        const criarPill = (texto, classe) => {
            const pill = document.createElement('span');
            pill.className = `acervo-stat-pill ${classe}`;
            pill.textContent = texto;
            return pill;
        };

        resumoEl.appendChild(criarPill(`✔ ${qtdPronto} pronto(s)`, 'pronto'));
        if (qtdConferir > 0) resumoEl.appendChild(criarPill(`⚠️ ${qtdConferir} p/ conferir`, 'conferir'));
        if (qtdInalterado > 0) resumoEl.appendChild(criarPill(`＝ ${qtdInalterado} sem alteração`, 'inalterado'));
        if (qtdNaoEncontrado > 0) resumoEl.appendChild(criarPill(`✕ ${qtdNaoEncontrado} não encontrado(s)`, 'erro'));
    }

    if (btnConfirmar) {
        btnConfirmar.disabled = (qtdSelecionadosValidos === 0);
        btnConfirmar.textContent = qtdSelecionadosValidos > 0
            ? `✔ Aplicar ${qtdSelecionadosValidos} Atualização(ões)`
            : '✔ Aplicar Atualizações Selecionadas';
    }
}

function _configurarEventDelegationImportacao() {
    if (_delegacaoImportacaoAtiva) return;
    const listaEl = document.getElementById('lista-preview-renomeacoes');
    if (!listaEl) return;

    listaEl.addEventListener('change', (e) => {
        const chk = e.target.closest('.chk-rename-ia');
        if (!chk) return;
        const idx = parseInt(chk.dataset.idx, 10);
        const item = _itensRenomeacaoIA[idx];
        if (!item) return;

        item.selecionado = chk.checked;
        _edicoesManuaisRenomeacao.set(item.chaveEstavel, {
            selecionado: item.selecionado,
            novoNome: item.novoNome
        });

        _recalcularConflitosDeNomes();
        _sincronizarLinhasExistentesSemReflow();
    });

    listaEl.addEventListener('input', (e) => {
        const input = e.target.closest('.acervo-rename-new-input');
        if (!input) return;
        const idx = parseInt(input.dataset.idx, 10);
        const item = _itensRenomeacaoIA[idx];
        if (!item) return;

        item.novoNome = input.value;
        _edicoesManuaisRenomeacao.set(item.chaveEstavel, {
            selecionado: item.selecionado,
            novoNome: item.novoNome
        });

        _recalcularConflitosDeNomes();
        _sincronizarLinhasExistentesSemReflow();
    });

    _delegacaoImportacaoAtiva = true;
}

window.alternarSelecaoTodasRenomeacoes = function(marcarProntos) {
    _itensRenomeacaoIA.forEach(item => {
        if (!item.modeloId || item.statusEfetivo === 'nao-encontrado' || item.statusEfetivo === 'sem-alteracao') {
            item.selecionado = false;
            return;
        }
        // "Marcar prontos" seleciona apenas os itens sem conflito/divergência; o usuário marca manualmente os "conferir" se desejar
        item.selecionado = marcarProntos ? (item.statusEfetivo === 'pronto') : false;
        _edicoesManuaisRenomeacao.set(item.chaveEstavel, {
            selecionado: item.selecionado,
            novoNome: item.novoNome
        });
    });

    _recalcularConflitosDeNomes();
    _sincronizarLinhasExistentesSemReflow();
};

window.executarRenomeacaoEmLoteIA = async function() {
    const selecionados = _itensRenomeacaoIA.filter(item => {
        const nomeValido = item.novoNome && item.novoNome.trim() !== '';
        const mudou = _normalizarTituloComparacao(item.novoNome) !== _normalizarTituloComparacao(item.nomeOriginalBanco);
        return Boolean(item.modeloId && item.selecionado && nomeValido && mudou);
    });

    if (selecionados.length === 0) return;

    const btnConfirmar = document.getElementById('btn-confirmar-renomeacoes-lote');
    const textoOriginalBtn = btnConfirmar ? btnConfirmar.textContent : '';
    if (btnConfirmar) {
        btnConfirmar.disabled = true;
        btnConfirmar.textContent = '⌛ Gravando lote na nuvem...';
    }

    try {
        const payloadFirestore = selecionados.map(item => ({
            id: item.modeloId,
            novoNome: item.novoNome.trim()
        }));

        const totalGravados = await AcervoManager.renomearModelosEmLote(payloadFirestore);

        // Armazena espelho inverso para reversão em 1 clique ou download de segurança
        _ultimoLoteReversaoIA = selecionados.map(item => ({
            id: item.modeloId,
            nomeAnterior: item.nomeOriginalBanco,
            nomeAplicado: item.novoNome.trim()
        }));

        // Atualiza a base local do modal caso o usuário permaneça nele
        _modelosBaseImportacao = await AcervoManager.carregarModelos(true);
        _atualizarBarraReversaoUI();

        exibirToast(`${totalGravados} modelo(s) atualizado(s) com sucesso!`, 'sucesso');

        // Reanalisa o texto atual contra os novos nomes já salvos
        window.analisarTextoRenomeacoesIA();
    } catch (e) {
        console.error('[ED AcervoController] Falha ao aplicar renomeações em lote:', e);
        exibirToast(e.message || 'Erro ao aplicar renomeações na nuvem.', 'erro');
        if (btnConfirmar) {
            btnConfirmar.disabled = false;
            btnConfirmar.textContent = textoOriginalBtn;
        }
    }
};

function _atualizarBarraReversaoUI() {
    const barra = document.getElementById('barra-reversao-renomeacoes');
    const texto = document.getElementById('texto-barra-reversao');
    if (!barra || !texto) return;

    if (_ultimoLoteReversaoIA && _ultimoLoteReversaoIA.length > 0) {
        texto.textContent = `✔ Último lote aplicado (${_ultimoLoteReversaoIA.length} modelo(s)). Deseja baixar backup de reversão ou desfazer?`;
        barra.style.display = 'flex';
    } else {
        barra.style.display = 'none';
    }
}

window.baixarArquivoReversaoUltimoLote = function() {
    if (!_ultimoLoteReversaoIA || _ultimoLoteReversaoIA.length === 0) return;

    let conteudo = '<<<JURIS_RENOMEAR>>>\n';
    _ultimoLoteReversaoIA.forEach(item => {
        conteudo += `${item.id} ||| ${item.nomeAplicado} ||| ${item.nomeAnterior}\n`;
    });
    conteudo += '<<<FIM_JURIS_RENOMEAR>>>\n';

    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    _downloadTextoComoArquivo(`JurisNotes_ED_Reversao_Nomes_${stamp}.txt`, conteudo);
    exibirToast('Arquivo de reversão baixado.', 'sucesso');
};

window.desfazerUltimoLoteRenomeacao = async function() {
    if (!_ultimoLoteReversaoIA || _ultimoLoteReversaoIA.length === 0) return;
    if (!confirm(`Restaurar o nome anterior de ${_ultimoLoteReversaoIA.length} modelo(s) atualizado(s) no último lote?`)) return;

    try {
        const payloadReversao = _ultimoLoteReversaoIA.map(item => ({
            id: item.id,
            novoNome: item.nomeAnterior
        }));

        const restaurados = await AcervoManager.renomearModelosEmLote(payloadReversao);
        _ultimoLoteReversaoIA = null;
        _atualizarBarraReversaoUI();

        _modelosBaseImportacao = await AcervoManager.carregarModelos(true);
        window.analisarTextoRenomeacoesIA();

        exibirToast(`${restaurados} modelo(s) restaurado(s) aos nomes originais!`, 'sucesso');
    } catch (e) {
        exibirToast(e.message || 'Erro ao desfazer alterações.', 'erro');
    }
};
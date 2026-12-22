/* ================================================
   interaction-tools.js  —  v1.13.0
   Ferramentas interativas de captura e classificação.

   Responsabilidades:
   - Wizard de Recorte de Imagem (state-machine de 3 estados)
   - Popup de Classificação de Texto
   - Event Listeners do Overlay de Recorte

   Dependências externas (definidas em app.js, carregado após):
   - topicos[], currentPage           → leitura/escrita de estado global
   - salvarAnotacao(), renderizarTopicos(), exibirToast()  → chamadas de serviço
   ================================================ */

/* ================================================
   REFERÊNCIA AO OVERLAY (DOM já disponível: script no fim do <body>)
   ================================================ */
const overlay = document.getElementById('crop-overlay');

/* ================================================
   ESTADO DO WIZARD DE RECORTE E EXTRATOR
   ================================================ */
let modoRecorteAtivo         = false;
let modoExtratorAtivo        = false;
let extratorTempState        = null;
let _fronteiraEditadaManualmente = false;
let startX, startY;
let cropBox                  = null;
let _wizardTopicoSelecionado = null;  // ID do tópico confirmado no Passo 1
let _wizardImagemCapturada   = null;  // Data URL base64 do recorte confirmado
let _ultimoTopicoUsadoId     = null;  // Memória inteligente: pré-seleciona na próxima abertura

/* ================================================
   ESTADO DO POPUP DE CLASSIFICAÇÃO
   ================================================ */
let pendingTipo     = null;   // Tipo da extração pendente: 'texto' | 'imagem'
let pendingConteudo = null;   // Conteúdo bruto da extração pendente

/* ================================================
   CONTROLADOR SINGLETON DO DROPDOWN (PREVINE MEMORY LEAKS E CLIPPING)
   ================================================ */
const DropdownManager = (function() {
    // Escopo Privado de Estado
    let _activeTrigger = null;
    let _activePortal = null;
    let _eventosGlobaisRegistrados = false;

    // Métodos Privados
    function fecharAtivo() {
        if (_activePortal) {
            _activePortal.remove();
            _activePortal = null;
        }
        if (_activeTrigger) {
            _activeTrigger.setAttribute('aria-expanded', 'false');
            _activeTrigger.focus();
            _activeTrigger = null;
        }
    }

    function registrarEventosGerais() {
        if (_eventosGlobaisRegistrados) return;
        
        // Clica fora fecha o dropdown
        document.addEventListener('click', (e) => {
            if (_activePortal && !_activePortal.contains(e.target) && !_activeTrigger.contains(e.target)) {
                fecharAtivo();
            }
        });

        // CORREÇÃO DO BUG DO SCROLL: Ignora se o scroll vier de dentro do próprio Portal
        window.addEventListener('scroll', (e) => {
            if (_activePortal && (e.target === _activePortal || _activePortal.contains(e.target))) {
                return; // Permite rolar a lista sem fechá-la
            }
            fecharAtivo();
        }, { passive: true, capture: true });
        
        window.addEventListener('resize', fecharAtivo, { passive: true });
        
        _eventosGlobaisRegistrados = true;
    }

    function _renderizarItemHtml(item) {
        const icone = item.iconHtml
            ? item.iconHtml
            : `<div class="jcs-color-dot" style="background-color: ${item.cor};"></div>`;
        const nomeSeguro = (window.TopicsManager && typeof TopicsManager.escaparHTML === 'function')
            ? TopicsManager.escaparHTML(item.nome)
            : item.nome;
        return `${icone} <span>${nomeSeguro}</span>`;
    }

    function abrirPortal(triggerEl, itensLista, selectNativo, onSelectCallback, qtdFixos = 0) {
        fecharAtivo();
        _activeTrigger = triggerEl;
        _activeTrigger.setAttribute('aria-expanded', 'true');

        const rect = triggerEl.getBoundingClientRect();
        _activePortal = document.createElement('div');
        _activePortal.className = 'jcs-options-portal';
        _activePortal.setAttribute('role', 'listbox');
        _activePortal.setAttribute('data-ignore-outside', 'true');

        const desiredWidth = Math.max(rect.width, 380);
        _activePortal.style.width = `${desiredWidth}px`;
        _activePortal.style.left = (rect.left + desiredWidth > window.innerWidth)
            ? `${window.innerWidth - desiredWidth - 16}px`
            : `${rect.left}px`;
        _activePortal.style.top = `${rect.bottom + 4}px`;

        let focusedIndex = -1;
        const optionsNodes = [];

        itensLista.forEach((t, index) => {
            if (qtdFixos > 0 && index === qtdFixos) {
                const sep = document.createElement('div');
                sep.className = 'jcs-separator';
                sep.setAttribute('role', 'separator');
                _activePortal.appendChild(sep);
            }

            const opt = document.createElement('div');
            opt.className = t.optionClass ? `jcs-option ${t.optionClass}` : 'jcs-option';
            opt.setAttribute('role', 'option');
            opt.innerHTML = _renderizarItemHtml(t);

            const selecionarOpcao = () => {
                selectNativo.value = t.id;
                triggerEl.querySelector('.jcs-trigger-content').innerHTML = opt.innerHTML;
                selectNativo.dispatchEvent(new Event('change'));
                if (onSelectCallback) onSelectCallback(t);
                fecharAtivo();
            };

            opt.addEventListener('click', selecionarOpcao);
            opt.addEventListener('mousemove', () => atualizarFoco(index));

            optionsNodes.push({ node: opt, selectFn: selecionarOpcao });
            _activePortal.appendChild(opt);
        });

        function atualizarFoco(newIndex) {
            if (focusedIndex >= 0) optionsNodes[focusedIndex].node.classList.remove('is-focused');
            focusedIndex = newIndex;
            if (focusedIndex >= 0) {
                optionsNodes[focusedIndex].node.classList.add('is-focused');
                optionsNodes[focusedIndex].node.scrollIntoView({ block: 'nearest' });
            }
        }

        _activePortal.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (optionsNodes.length > 0) atualizarFoco((focusedIndex + 1) % optionsNodes.length);
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (optionsNodes.length > 0) atualizarFoco((focusedIndex - 1 + optionsNodes.length) % optionsNodes.length);
            } else if (e.key === 'Enter' && focusedIndex >= 0) {
                e.preventDefault();
                optionsNodes[focusedIndex].selectFn();
            } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                fecharAtivo();
            }
        });

        document.body.appendChild(_activePortal);
        if (window.JurisBackdrop && window.JurisBackdrop.isOpen()) {
            const top = window.JurisBackdrop.getTop();
            if (top && Number.isFinite(top.appliedModalZ)) {
                const portalZ = parseInt(getComputedStyle(_activePortal).zIndex, 10) || 0;
                if (portalZ <= top.appliedModalZ) {
                    _activePortal.style.zIndex = String(top.appliedModalZ + 2);
                }
            }
        }
        _activePortal.setAttribute('tabindex', '-1');
        _activePortal.focus();
    }

    // Método Público a ser revelado
    function renderizar(selectId, topicosArray, preSelecionadoId = null, onSelectCallback = null, opcoes = {}) {
        registrarEventosGerais();

        const selectNativo = document.getElementById(selectId);
        if (!selectNativo) return;

        // Mantém 'Selecione o Tópico...' como padrão para não afetar crop-topic-select e seletor-topico
        const placeholder = opcoes.placeholder || 'Selecione o Tópico...';
        const fixosNoTopo = Array.isArray(opcoes.fixosNoTopo) ? opcoes.fixosNoTopo : [];
        const topicosOrdenados = [...fixosNoTopo, ...[...topicosArray].reverse()];

        selectNativo.innerHTML = '';
        selectNativo.appendChild(new Option(placeholder, ''));
        topicosOrdenados.forEach(t => {
            const opt = new Option(t.nome, t.id);
            if (t.cor) opt.dataset.cor = t.cor;
            selectNativo.appendChild(opt);
        });
        if (preSelecionadoId) selectNativo.value = preSelecionadoId;

        selectNativo.classList.add('sr-only');

        const wrapperAntigo = selectNativo.nextElementSibling;
        if (wrapperAntigo && wrapperAntigo.classList.contains('juris-custom-select')) {
            wrapperAntigo.remove();
        }

        const wrapper = document.createElement('div');
        wrapper.className = 'juris-custom-select';

        const itemInicial = topicosOrdenados.find(t => t.id === preSelecionadoId);
        const placeholderSeguro = (window.TopicsManager && typeof TopicsManager.escaparHTML === 'function')
            ? TopicsManager.escaparHTML(placeholder)
            : placeholder;
        const triggerHtml = itemInicial
            ? _renderizarItemHtml(itemInicial)
            : `<span class="jcs-placeholder-text">${placeholderSeguro}</span>`;

        wrapper.innerHTML = `
            <div class="jcs-trigger" tabindex="0" role="combobox" aria-haspopup="listbox" aria-expanded="false">
                <div style="display:flex; align-items:center; gap:10px;" class="jcs-trigger-content">
                    ${triggerHtml}
                </div>
                <svg viewBox="0 0 24 24" fill="none" stroke="#888" stroke-width="2" style="width:16px; height:16px;"><polyline points="6 9 12 15 18 9"></polyline></svg>
            </div>
        `;

        const triggerBtn = wrapper.querySelector('.jcs-trigger');

        const abrir = (e) => {
            e.preventDefault();
            e.stopPropagation();
            abrirPortal(triggerBtn, topicosOrdenados, selectNativo, onSelectCallback, fixosNoTopo.length);
        };

        triggerBtn.addEventListener('click', abrir);
        triggerBtn.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') abrir(e);
        });

        selectNativo.parentNode.insertBefore(wrapper, selectNativo.nextSibling);
    }

    return { 
        renderizar 
    };
})();

window.DropdownManager = DropdownManager;

window.toggleModoFoco = function(ativar) {
    // Agora capturamos OS DOIS painéis principais da tela
    const pdfContainer = document.getElementById('pdf-container');
    const historyContainer = document.getElementById('history-container'); // Adicionado o painel de Anotações

    if (ativar) {
        // Aplica o efeito de transparência/blur em tudo
        if (pdfContainer) pdfContainer.classList.add('pdf-foco-ativo');
        if (historyContainer) historyContainer.classList.add('pdf-foco-ativo');
    } else {
        // Remove o efeito ao fechar os modais
        if (pdfContainer) pdfContainer.classList.remove('pdf-foco-ativo');
        if (historyContainer) historyContainer.classList.remove('pdf-foco-ativo');
    }
};

// --- CONFIGURAÇÃO CENTRAL DE DOCUMENTOS (SSOT) ---
window.DOC_CONFIG = [
    // --- FASE 1: Postulação e Recursos ---
    { label: 'Recurso Ordinário', polo: 'DUAL', tipo: 'dual', fase: 1, natureza: 'alegacao_recurso' },
    { label: 'Contrarrazões', polo: 'DUAL', tipo: 'dual', fase: 1, natureza: 'alegacao_contrarrazoes' },
    { label: 'Agravo de Petição', polo: 'DUAL', tipo: 'dual', fase: 1, isExecucao: true, grupo: 'Fase de Execução', natureza: 'alegacao_recurso', polosDisponiveis: ['exequente', 'executada'] },
    { label: 'Contraminuta (ao Agravo)', polo: 'DUAL', tipo: 'dual', fase: 1, isExecucao: true, grupo: 'Fase de Execução', natureza: 'alegacao_contrarrazoes', polosDisponiveis: ['exequente', 'executada'] },

    // --- FASE 2: Gênese do Conflito ---
    { label: 'Petição Inicial', polo: 'Parte Autora', tipo: 'auto', fase: 2, natureza: 'alegacao_postulatoria' },
    { label: 'Contestação', polo: 'Parte Ré', tipo: 'auto', fase: 2, natureza: 'alegacao_postulatoria' },
    { label: 'Impugnação à Contestação', polo: 'Parte Autora', tipo: 'auto', fase: 2, natureza: 'alegacao_postulatoria' },
    { label: 'Reconvenção', polo: 'Parte Ré', tipo: 'auto', fase: 2, natureza: 'alegacao_postulatoria' },
    { label: 'Defesa à Reconvenção', polo: 'Parte Autora', tipo: 'auto', fase: 2, natureza: 'alegacao_postulatoria' },
    { label: 'Razões Finais', polo: 'DUAL', tipo: 'dual', fase: 2, natureza: 'alegacao_postulatoria' },
    { label: 'Título Executivo', polo: 'Juízo / Tribunal', tipo: 'auto', fase: 2, isExecucao: true, grupo: 'Fase de Execução', natureza: 'ato_judicial_oficial' },
    { label: 'Cálculos de Liquidação', polo: 'DUAL', tipo: 'dual', fase: 2, isExecucao: true, grupo: 'Fase de Execução', natureza: 'calculo_liquidacao', polosDisponiveis: ['exequente', 'executada', 'juizo', 'auxiliar', 'perito'] },
    { label: 'Embargos à Execução', polo: 'Parte Executada', tipo: 'auto', fase: 2, isExecucao: true, grupo: 'Fase de Execução', natureza: 'alegacao_postulatoria' },
    { label: 'Impugnação aos Cálculos', polo: 'Parte Exequente', tipo: 'auto', fase: 2, isExecucao: true, grupo: 'Fase de Execução', natureza: 'alegacao_postulatoria' },

    // --- FASE 3: Sentenças e Acórdãos ---
    { label: 'Sentença', polo: 'Juízo', tipo: 'auto', fase: 3, natureza: 'decisao_recorrida' },
    { label: 'Acórdão / Decisão TRT', polo: 'Juízo', tipo: 'auto', fase: 3, natureza: 'decisao_recorrida' },
    { label: 'Sentença de Embargos de Declaração', polo: 'Juízo', tipo: 'auto', fase: 3, natureza: 'decisao_recorrida' },
    { label: 'Sentença de Liquidação', polo: 'Juízo', tipo: 'auto', fase: 3, isExecucao: true, grupo: 'Fase de Execução', natureza: 'decisao_recorrida' },
    { label: 'Decisão de Embargos à Execução', polo: 'Juízo', tipo: 'auto', fase: 3, isExecucao: true, grupo: 'Fase de Execução', natureza: 'decisao_recorrida' },

    // --- FASE 4: Provas e Atos Processuais ---
    { label: 'Laudo Pericial', polo: 'Perito', tipo: 'auto', fase: 4, grupo: 'Prova Pericial', natureza: 'prova_autos' },
    { label: 'Laudo Complementar', polo: 'Perito', tipo: 'auto', fase: 4, grupo: 'Prova Pericial', natureza: 'prova_autos' },
    { label: 'Impugnação ao Laudo Pericial', polo: 'DUAL', tipo: 'dual', fase: 4, grupo: 'Prova Pericial', natureza: 'alegacao_postulatoria' },

    { label: 'CCT/ACT', polo: '', tipo: 'neutro', fase: 4, grupo: 'Documentos Frequentes', grupoHint: 'clique direto · Shift+clique: parte', compacto: true, natureza: 'prova_autos', polosDisponiveis: ['autora', 're', 'neutro'] },
    { label: 'TRCT', polo: '', tipo: 'neutro', fase: 4, grupo: 'Documentos Frequentes', grupoHint: 'clique direto · Shift+clique: parte', compacto: true, natureza: 'prova_autos', polosDisponiveis: ['autora', 're', 'neutro'] },
    { label: 'CTPS', polo: '', tipo: 'neutro', fase: 4, grupo: 'Documentos Frequentes', grupoHint: 'clique direto · Shift+clique: parte', compacto: true, natureza: 'prova_autos', polosDisponiveis: ['autora', 're', 'neutro'] },
    { label: 'Holerite', polo: '', tipo: 'neutro', fase: 4, grupo: 'Documentos Frequentes', grupoHint: 'clique direto · Shift+clique: parte', compacto: true, natureza: 'prova_autos', polosDisponiveis: ['autora', 're', 'neutro'] },

    { label: 'Ata de Audiência', polo: 'DUAL', tipo: 'dual', fase: 4, grupo: 'Demais Provas e Atos', natureza: 'ata_audiencia', polosDisponiveis: ['autora', 're', 'juizo', 'neutro'] },
    { label: 'Documento (Prova Pré-constituída)', polo: 'DUAL', tipo: 'dual', fase: 4, grupo: 'Demais Provas e Atos', permiteNomeManual: true, natureza: 'prova_autos', polosDisponiveis: ['autora', 're', 'exequente', 'executada', 'neutro'] },
    { label: 'Documento / Manifestação', polo: 'DUAL', tipo: 'dual', fase: 4, grupo: 'Demais Provas e Atos', isHibrido: true, permiteNomeManual: true, natureza: 'hibrido_polo', polosDisponiveis: ['autora', 're', 'exequente', 'executada', 'juizo', 'auxiliar', 'perito', 'neutro'] },
    { label: 'Despacho / Decisão', polo: 'Juízo', tipo: 'auto', fase: 4, grupo: 'Demais Provas e Atos', natureza: 'ato_judicial_oficial' },

    { label: 'Mandado de Penhora', polo: 'Auxiliar da Justiça', tipo: 'auto', fase: 4, isExecucao: true, grupo: 'Fase de Execução', natureza: 'ato_judicial_oficial' },
    { label: 'Bacenjud / Sisbajud', polo: 'Juízo / Tribunal', tipo: 'auto', fase: 4, isExecucao: true, grupo: 'Fase de Execução', natureza: 'ato_judicial_oficial' },
    { label: 'Decisão / Despacho (Execução)', polo: 'Juízo / Tribunal', tipo: 'auto', fase: 4, isExecucao: true, grupo: 'Fase de Execução', natureza: 'ato_judicial_oficial' }
];

/**
 * Fachada indexada O(1) do catálogo de documentos (case-insensitive).
 * Fonte única consultada por interaction-tools.js, app-core.js, topics-manager.js e export-manager.js.
 */
window.DocCatalog = (function () {
    const FASES_METODOLOGICAS = Object.freeze({
        1: 'Fase 1 — Recurso',
        2: 'Fase 2 — Gênese do Conflito',
        3: 'Fase 3 — Sentença e Acórdãos',
        4: 'Fase 4 — Provas e Atos Processuais'
    });

    const POLO_CONFIG = Object.freeze({
        autora:       Object.freeze({ chave: 'autora',       label: 'Parte Autora',        classeTag: 'tag-parte-autora',        classeChip: 'chip-autora',    icone: '✔',  isParte: true,  isExecucao: false, isOficial: false, bgCardClass: 'polo-autora' }),
        re:           Object.freeze({ chave: 're',           label: 'Parte Ré',            classeTag: 'tag-parte-re',            classeChip: 'chip-re',        icone: '✔',  isParte: true,  isExecucao: false, isOficial: false, bgCardClass: 'polo-re' }),
        exequente:    Object.freeze({ chave: 'exequente',    label: 'Parte Exequente',     classeTag: 'tag-parte-exequente',     classeChip: 'chip-exequente', icone: '✔',  isParte: true,  isExecucao: true,  isOficial: false, bgCardClass: 'polo-autora' }),
        executada:    Object.freeze({ chave: 'executada',    label: 'Parte Executada',     classeTag: 'tag-parte-executada',     classeChip: 'chip-executada', icone: '✔',  isParte: true,  isExecucao: true,  isOficial: false, bgCardClass: 'polo-re' }),
        juizo:        Object.freeze({ chave: 'juizo',        label: 'Juízo / Tribunal',    classeTag: 'tag-juizo-tribunal',      classeChip: 'chip-juizo',     icone: '🏛️', isParte: false, isExecucao: false, isOficial: true,  bgCardClass: '' }),
        juizoSimples: Object.freeze({ chave: 'juizoSimples', label: 'Juízo',               classeTag: 'tag-juizo',               classeChip: 'chip-juizo',     icone: '🏛️', isParte: false, isExecucao: false, isOficial: true,  bgCardClass: '' }),
        auxiliar:     Object.freeze({ chave: 'auxiliar',     label: 'Auxiliar da Justiça', classeTag: 'tag-auxiliar-da-justica', classeChip: 'chip-auxiliar',  icone: '⚖️', isParte: false, isExecucao: false, isOficial: true,  bgCardClass: '' }),
        perito:       Object.freeze({ chave: 'perito',       label: 'Perito',              classeTag: 'tag-perito',              classeChip: 'chip-perito',    icone: '🔍', isParte: false, isExecucao: false, isOficial: false, bgCardClass: '' }),
        neutro:       Object.freeze({ chave: 'neutro',       label: '',                    textoBotao: 'Sem indicar parte',      classeTag: '',               classeChip: 'chip-neutro', icone: '📄', isParte: false, isExecucao: false, isOficial: false, bgCardClass: '' })
    });

    let _indexCache = null;
    let _poloIndexCache = null;

    function _normalizarChave(str) {
        return String(str || '')
            .trim()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toUpperCase();
    }

    function _garantirIndice() {
        if (_indexCache) return _indexCache;
        _indexCache = new Map();
        if (Array.isArray(window.DOC_CONFIG)) {
            window.DOC_CONFIG.forEach(doc => {
                const key = String(doc.label || '').trim().toUpperCase();
                if (key) _indexCache.set(key, doc);
            });
        }
        return _indexCache;
    }

    function _garantirIndicePolos() {
        if (_poloIndexCache) return _poloIndexCache;
        _poloIndexCache = new Map();
        Object.values(POLO_CONFIG).forEach(entry => {
            if (entry.label) _poloIndexCache.set(_normalizarChave(entry.label), entry);
            _poloIndexCache.set(_normalizarChave(entry.chave), entry);
        });
        return _poloIndexCache;
    }

    function resolver(itemOuLabel) {
        const mapa = _garantirIndice();
        if (typeof itemOuLabel === 'string') {
            return mapa.get(itemOuLabel.trim().toUpperCase()) || null;
        }
        if (itemOuLabel && typeof itemOuLabel === 'object') {
            if (itemOuLabel.docBase) {
                const porBase = mapa.get(String(itemOuLabel.docBase).trim().toUpperCase());
                if (porBase) return porBase;
            }
            if (itemOuLabel.documento) {
                return mapa.get(String(itemOuLabel.documento).trim().toUpperCase()) || null;
            }
        }
        return null;
    }

    function resolverPolo(poloOuChave) {
        if (!poloOuChave) return null;
        return _garantirIndicePolos().get(_normalizarChave(poloOuChave)) || null;
    }

    function obterRotuloFase(faseNum) {
        if (Number(faseNum) === 1 && typeof window.isAgravoPeticao === 'function' && window.isAgravoPeticao()) {
            return 'Fase 1 — Agravo de Petição';
        }
        return FASES_METODOLOGICAS[Number(faseNum)] || FASES_METODOLOGICAS[4];
    }

    /**
     * Gera texto curto para o atributo nativo `title` dos botões de qualificação,
     * antecipando como a IA interpretará a combinação Peça × Origem (sem acoplamento ao ExportManager).
     */
    function descreverLeituraIA(conf, chavePolo) {
        const natureza = conf?.natureza || 'alegacao_postulatoria';
        const poloConf = POLO_CONFIG[chavePolo];

        if (natureza === 'alegacao_recurso') return 'Na exportação para IA: Alegação Recursal';
        if (natureza === 'alegacao_contrarrazoes') return 'Na exportação para IA: Contrarrazões / Defesa Recursal';
        if (natureza === 'decisao_recorrida') return 'Na exportação para IA: Decisão Recorrida (Origem)';
        if (natureza === 'ato_judicial_oficial') return 'Na exportação para IA: Ato Judicial Oficial';
        if (natureza === 'prova_autos') {
            return chavePolo === 'neutro'
                ? 'Na exportação para IA: Prova dos Autos (neutra, sem parte vinculada)'
                : 'Na exportação para IA: Elemento Probatório dos Autos';
        }
        if (natureza === 'ata_audiencia') {
            return chavePolo === 'juizo'
                ? 'Na exportação para IA: Ato Judicial Oficial (determinação em ata)'
                : 'Na exportação para IA: Elemento Probatório da Audiência';
        }
        if (natureza === 'calculo_liquidacao') {
            return (chavePolo === 'juizo' || chavePolo === 'auxiliar' || chavePolo === 'perito' || chavePolo === 'neutro')
                ? 'Na exportação para IA: Cálculo Oficial / Elemento Probatório'
                : 'Na exportação para IA: Cálculo Unilateral de Parte';
        }
        if (natureza === 'hibrido_polo') {
            if (poloConf?.isOficial) return 'Na exportação para IA: Ato Judicial Oficial';
            if (chavePolo === 'neutro' || chavePolo === 'perito') {
                return 'Na exportação para IA: Elemento Probatório dos Autos';
            }
            return 'Na exportação para IA: Alegação / Manifestação de Parte';
        }
        return 'Na exportação para IA: Limites da Lide / Alegação';
    }

    /**
     * Coleta apenas nomes genuinamente manuais (cartões com docBase) do processo atual,
     * evitando poluir o <datalist> com rótulos de backups legados.
     */
    function listarNomesManuais(topicosArray) {
        const vistos = new Map(); // lowercase -> grafia original
        const registrar = (an) => {
            if (!an || !an.docBase || !an.documento) return;
            if (typeof an.tipo === 'string' && an.tipo.startsWith('checkpoint')) return;
            const nome = String(an.documento).trim();
            if (!nome) return;
            const chave = nome.toLowerCase();
            if (!vistos.has(chave)) vistos.set(chave, nome);
        };

        (topicosArray || []).forEach(t => {
            (t.anotacoes || []).forEach(an => {
                registrar(an);
                (an.itensCorrelacionados || []).forEach(registrar);
            });
        });

        return Array.from(vistos.values()).sort((a, b) => a.localeCompare(b, 'pt-BR'));
    }

    function invalidarCache() {
        _indexCache = null;
        _poloIndexCache = null;
    }

    return Object.freeze({
        FASES_METODOLOGICAS,
        POLO_CONFIG,
        resolver,
        resolverPolo,
        obterRotuloFase,
        descreverLeituraIA,
        listarNomesManuais,
        invalidarCache
    });
})();

let _docSelecionado = null;
let _isWizardContext = false;
let _wizardRascunhoRefazer = null;     // Preserva comentário, agrupamento e eventual nome manual ao refazer área
let _wizardNomeManualPendente = '';    // Consumido ao reabrir step-polo com permiteNomeManual

function _atualizarDatalistDocsManuais() {
    let datalist = document.getElementById('datalist-docs-manuais');
    if (!datalist) {
        datalist = document.createElement('datalist');
        datalist.id = 'datalist-docs-manuais';
        document.body.appendChild(datalist);
    }

    const nomes = window.DocCatalog.listarNomesManuais(typeof topicos !== 'undefined' ? topicos : []);
    const fragment = document.createDocumentFragment();
    nomes.forEach(nome => {
        const opt = document.createElement('option');
        opt.value = nome;
        fragment.appendChild(opt);
    });
    datalist.replaceChildren(fragment);
}

function renderizarFasesModais(context) {
    const tabsContainer = document.getElementById(`${context}-phase-tabs`);
    const listContainer = document.getElementById(`lista-docs-${context}`);
    if (!tabsContainer || !listContainer) return;

    const isAp = typeof window.isAgravoPeticao === 'function' && window.isAgravoPeticao();
    const fases = [
        { id: 1, nome: isAp ? '1. Agravo' : '1. Recurso' }, { id: 2, nome: '2. Gênese' },
        { id: 3, nome: '3. Sentença' }, { id: 4, nome: '4. Provas' }
    ];

    tabsContainer.innerHTML = '';
    fases.forEach(f => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'phase-tab-btn';
        btn.textContent = f.nome;
        btn.onclick = (e) => {
            e.stopPropagation();
            Array.from(tabsContainer.children).forEach(b => { b.className = 'phase-tab-btn'; });
            btn.classList.add(`active-f${f.id}`);

            const fragment = document.createDocumentFragment();
            let grupoAnterior = null;
            let gridAtual = null;

            const docsBase = window.DOC_CONFIG.filter(doc => doc.fase === f.id);
            const docsExecucao = isAp ? docsBase.filter(doc => doc.isExecucao) : [];
            const docsOrdenados = (isAp && docsExecucao.length > 0)
                ? [
                    ...docsExecucao,
                    ...docsBase
                        .filter(doc => !doc.isExecucao)
                        .map(doc => doc.grupo ? doc : { ...doc, grupo: 'Fase de Conhecimento' })
                ]
                : docsBase;

            docsOrdenados.forEach(doc => {
                const grupoAtual = doc.grupo || null;

                if (grupoAtual !== grupoAnterior) {
                    gridAtual = null;
                    if (grupoAtual) {
                        const sep = document.createElement('div');
                        sep.className = 'doc-group-label';

                        const tituloSpan = document.createElement('span');
                        tituloSpan.textContent = grupoAtual;
                        sep.appendChild(tituloSpan);

                        if (doc.grupoHint) {
                            const hintSpan = document.createElement('span');
                            hintSpan.className = 'doc-group-hint';
                            hintSpan.textContent = doc.grupoHint;
                            sep.appendChild(hintSpan);
                        }

                        fragment.appendChild(sep);
                    }
                    grupoAnterior = grupoAtual;
                }

                const docBtn = document.createElement('button');
                docBtn.type = 'button';
                docBtn.className = `doc-btn ${doc.tipo}`;
                docBtn.textContent = doc.label;

                if (doc.tipo === 'neutro') {
                    docBtn.title = 'Clique: salvar direto | Shift+Clique (ou Shift+Enter): indicar quem juntou';
                    // Suporte completo a teclado para a opção estendida com Shift
                    docBtn.addEventListener('keydown', (evt) => {
                        if (evt.shiftKey && (evt.key === 'Enter' || evt.key === ' ')) {
                            evt.preventDefault();
                            evt.stopPropagation();
                            selecionarDocumento(doc, context, evt);
                        }
                    });
                }

                if (doc.permiteNomeManual) {
                    const hint = document.createElement('span');
                    hint.className = 'doc-btn-hint';
                    hint.textContent = 'nome manual';
                    docBtn.appendChild(hint);
                }

                docBtn.onclick = (evt) => {
                    evt.stopPropagation();
                    selecionarDocumento(doc, context, evt);
                };

                if (doc.compacto) {
                    if (!gridAtual) {
                        gridAtual = document.createElement('div');
                        gridAtual.className = 'doc-grid-compact';
                        fragment.appendChild(gridAtual);
                    }
                    gridAtual.appendChild(docBtn);
                } else {
                    gridAtual = null;
                    fragment.appendChild(docBtn);
                }
            });

            listContainer.replaceChildren(fragment);
            listContainer.scrollTop = 0;
        };
        tabsContainer.appendChild(btn);
    });
}

/* ================================================
   CONTROLADOR: SELETOR VISUAL DE GRUPOS DE IDEIAS (V2 — REVISADO)
   ================================================ */
const IdeaGroupPicker = (function () {
    'use strict';

    const MARGEM_VIEWPORT = 12;
    const GAP_VERTICAL = 10;
    const MARGEM_SETA = 14;
    const TECLAS_BLOQUEADAS_INT = new Set(['.', ',', 'e', 'E', '+', '-']);

    const _contextos = {
        popup: {
            pickerId: 'agrupamento-picker-popup',
            inputId: 'input-ideia-popup',
            listId: 'idea-circles-popup',
            radioName: 'modo_agrupar_popup'
        },
        wizard: {
            pickerId: 'agrupamento-picker-wizard',
            inputId: 'input-ideia-wizard',
            listId: 'idea-circles-wizard',
            radioName: 'modo_agrupar_wizard'
        }
    };

    const _estado = {
        popup:  { topicoId: null, total: 0, indiceBloqueado: null, mensagemBloqueio: '' },
        wizard: { topicoId: null, total: 0, indiceBloqueado: null, mensagemBloqueio: '' }
    };

    // Flag síncrona para evitar dupla execução de sincronizarUI() quando dispatchEvent('change')
    // já invoca sincronizarUI() através do handler onchange do modal consumidor.
    let _sincronizouNoEvento = false;

    const _metaPorBotao = new WeakMap();
    let _tooltipEl = null;
    let _tooltipDotEl = null;
    let _tooltipKickerEl = null;
    let _tooltipThesisEl = null;
    let _tooltipTargetBtn = null;
    let _tooltipRafId = null;
    let _eventosGlobaisBound = false;

    function _obterElementos(context) {
        const cfg = _contextos[context];
        if (!cfg) return null;
        return {
            cfg,
            pickerEl: document.getElementById(cfg.pickerId),
            inputEl: document.getElementById(cfg.inputId),
            listEl: document.getElementById(cfg.listId),
            radioNova: document.querySelector(`input[name="${cfg.radioName}"][value="nova"]`),
            radioAgrupar: document.querySelector(`input[name="${cfg.radioName}"][value="agrupar"]`)
        };
    }

    /**
     * Resolve o índice físico de forma idêntica à persistência (SSOT).
     * Delega para window.JurisIndexUtils.resolverIndiceAgrupamento com fallback idêntico.
     */
    function resolverIndiceParaTopico(topicoId, valorBruto, badInput = false) {
        const listaTopicos = (typeof topicos !== 'undefined' && Array.isArray(topicos)) ? topicos : [];
        const topico = topicoId ? listaTopicos.find(t => t.id === topicoId) : null;
        const anotacoes = (topico && Array.isArray(topico.anotacoes)) ? topico.anotacoes : [];

        if (badInput) {
            const total = window.JurisIndexUtils
                ? window.JurisIndexUtils.obterIndicesReaisValidos(anotacoes).length
                : anotacoes.filter(a => a && !(typeof a.tipo === 'string' && a.tipo.startsWith('checkpoint'))).length;
            return { valido: false, numeroVisual: null, realIndex: -1, total };
        }

        if (window.JurisIndexUtils && typeof window.JurisIndexUtils.resolverIndiceAgrupamento === 'function') {
            return window.JurisIndexUtils.resolverIndiceAgrupamento(anotacoes, valorBruto);
        }

        // Fallback portável (idêntico à regra SSOT, útil para módulos futuros)
        const validos = anotacoes
            .map((an, idx) => (an && !(typeof an.tipo === 'string' && an.tipo.startsWith('checkpoint'))) ? idx : -1)
            .filter(idx => idx !== -1);
        const texto = String(valorBruto ?? '').trim();
        if (!/^[1-9]\d*$/.test(texto)) {
            return { valido: false, numeroVisual: null, realIndex: -1, total: validos.length };
        }
        const num = Number(texto);
        if (!Number.isSafeInteger(num) || num > validos.length) {
            return { valido: false, numeroVisual: num, realIndex: -1, total: validos.length };
        }
        return { valido: true, numeroVisual: num, realIndex: validos[num - 1], total: validos.length };
    }

    function _obterGruposDoTopico(topicoId) {
        const listaTopicos = (typeof topicos !== 'undefined' && Array.isArray(topicos)) ? topicos : [];
        const topico = topicoId ? listaTopicos.find(t => t.id === topicoId) : null;
        if (!topico || !Array.isArray(topico.anotacoes)) {
            return { cor: '#1a3a5c', corTexto: '#ffffff', grupos: [] };
        }

        const cor = topico.cor || '#1a3a5c';
        const corTexto = (window.TopicsManager && typeof TopicsManager.obterCorContraste === 'function')
            ? TopicsManager.obterCorContraste(cor)
            : '#ffffff';

        const indicesValidos = window.JurisIndexUtils
            ? window.JurisIndexUtils.obterIndicesReaisValidos(topico.anotacoes)
            : topico.anotacoes
                .map((an, idx) => (an && !(typeof an.tipo === 'string' && an.tipo.startsWith('checkpoint'))) ? idx : -1)
                .filter(idx => idx !== -1);

        const grupos = indicesValidos.map((realIndex, pos) => {
            const an = topico.anotacoes[realIndex];
            let documento = an.documento || an.polo || 'Elemento Probatório';
            if (an.tipo === 'audio' && window.TopicsManager?.obterDadosAudioSeguros) {
                const dadosAudio = TopicsManager.obterDadosAudioSeguros(an);
                if (dadosAudio && !dadosAudio.isCorrompido) {
                    documento = `Oitiva: ${dadosAudio.orador}`;
                }
            }
            const qtdCorrelacionados = Array.isArray(an.itensCorrelacionados) ? an.itensCorrelacionados.length : 0;

            return {
                numeroVisual: pos + 1,
                realIndex,
                tese: typeof an.tese === 'string' ? an.tese.trim() : '',
                documento,
                pagina: an.pagina ? String(an.pagina).trim() : '',
                qtdPecas: 1 + qtdCorrelacionados,
                cor
            };
        });

        return { cor, corTexto, grupos };
    }

    function _garantirTooltipDOM() {
        if (_tooltipEl && document.body.contains(_tooltipEl)) return _tooltipEl;

        let el = document.getElementById('idea-picker-tooltip');
        if (!el) {
            el = document.createElement('div');
            el.id = 'idea-picker-tooltip';
            el.className = 'idea-picker-tooltip';
            el.setAttribute('role', 'tooltip');
            el.setAttribute('aria-hidden', 'true');

            const dot = document.createElement('span');
            dot.className = 'idea-picker-tooltip__dot';
            dot.setAttribute('aria-hidden', 'true');

            const body = document.createElement('div');
            body.className = 'idea-picker-tooltip__body';

            const kicker = document.createElement('span');
            kicker.className = 'idea-picker-tooltip__kicker';

            const thesis = document.createElement('span');
            thesis.className = 'idea-picker-tooltip__thesis';

            body.appendChild(kicker);
            body.appendChild(thesis);
            el.appendChild(dot);
            el.appendChild(body);
            document.body.appendChild(el);
        }

        _tooltipEl = el;
        _tooltipDotEl = el.querySelector('.idea-picker-tooltip__dot');
        _tooltipKickerEl = el.querySelector('.idea-picker-tooltip__kicker');
        _tooltipThesisEl = el.querySelector('.idea-picker-tooltip__thesis');

        if (!_eventosGlobaisBound) {
            document.addEventListener('scroll', ocultarTooltip, { capture: true, passive: true });
            window.addEventListener('resize', ocultarTooltip, { passive: true });
            window.addEventListener('blur', ocultarTooltip);
            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') ocultarTooltip();
            }, { passive: true });
            document.addEventListener('pointerdown', (e) => {
                if (_tooltipTargetBtn && !(e.target instanceof Element && e.target.closest('.idea-circle-btn'))) {
                    ocultarTooltip();
                }
            }, { capture: true, passive: true });
            _eventosGlobaisBound = true;
        }

        return _tooltipEl;
    }

    function ocultarTooltip() {
        if (_tooltipRafId !== null) {
            cancelAnimationFrame(_tooltipRafId);
            _tooltipRafId = null;
        }
        if (_tooltipTargetBtn) {
            _tooltipTargetBtn.removeAttribute('aria-describedby');
            _tooltipTargetBtn = null;
        }
        if (_tooltipEl) {
            _tooltipEl.classList.remove('is-visible', 'is-flipped');
            _tooltipEl.setAttribute('aria-hidden', 'true');
        }
    }

    function _agendarTooltip(btn) {
        const meta = _metaPorBotao.get(btn);
        if (!meta) return;

        const tooltip = _garantirTooltipDOM();
        if (_tooltipRafId !== null) {
            cancelAnimationFrame(_tooltipRafId);
            _tooltipRafId = null;
        }
        if (_tooltipTargetBtn && _tooltipTargetBtn !== btn) {
            _tooltipTargetBtn.removeAttribute('aria-describedby');
        }
        _tooltipTargetBtn = btn;

        const sufixoRef = meta.qtdPecas > 1
            ? `${meta.qtdPecas} peças`
            : `${meta.documento}${meta.pagina ? ` (fl. ${meta.pagina})` : ''}`;

        const sufixoOrigem = meta.bloqueado ? ' · Grupo atual (bloqueado)' : '';
        _tooltipDotEl.style.backgroundColor = meta.cor;
        _tooltipKickerEl.textContent = `Ideia ${meta.numeroVisual} · ${sufixoRef}${sufixoOrigem}`;

        if (meta.tese) {
            _tooltipThesisEl.textContent = meta.tese;
            _tooltipThesisEl.classList.remove('is-empty');
        } else {
            _tooltipThesisEl.textContent = `Sem tese nomeada (${meta.documento}${meta.pagina ? `, fl. ${meta.pagina}` : ''})`;
            _tooltipThesisEl.classList.add('is-empty');
        }

        _tooltipRafId = requestAnimationFrame(() => {
            _tooltipRafId = null;
            if (!btn.isConnected || _tooltipTargetBtn !== btn) return;

            // Fase 1 — Leituras geométricas em lote (FastDOM)
            const btnRect = btn.getBoundingClientRect();
            const tipW = tooltip.offsetWidth;
            const tipH = tooltip.offsetHeight;
            const vw = window.innerWidth;
            if (btnRect.width === 0 || tipW === 0) return;

            let dynamicZ = null;
            if (window.JurisBackdrop && window.JurisBackdrop.isOpen()) {
                const topModal = window.JurisBackdrop.getTop();
                if (topModal && Number.isFinite(topModal.appliedModalZ)) {
                    const tipZ = parseInt(getComputedStyle(tooltip).zIndex, 10) || 0;
                    if (tipZ <= topModal.appliedModalZ) {
                        dynamicZ = String(topModal.appliedModalZ + 2);
                    }
                }
            }

            const centerX = btnRect.left + (btnRect.width / 2);
            const left = Math.max(
                MARGEM_VIEWPORT,
                Math.min(centerX - (tipW / 2), vw - tipW - MARGEM_VIEWPORT)
            );

            let top = btnRect.top - tipH - GAP_VERTICAL;
            let flipped = false;
            if (top < MARGEM_VIEWPORT) {
                top = btnRect.bottom + GAP_VERTICAL;
                flipped = true;
            }
            const arrowLeft = Math.max(MARGEM_SETA, Math.min(centerX - left, tipW - MARGEM_SETA));

            // Fase 2 — Escritas em lote
            if (dynamicZ !== null) tooltip.style.zIndex = dynamicZ;
            tooltip.style.left = `${Math.round(left)}px`;
            tooltip.style.top = `${Math.round(top)}px`;
            tooltip.style.setProperty('--tooltip-arrow-left', `${Math.round(arrowLeft)}px`);
            tooltip.classList.toggle('is-flipped', flipped);
            tooltip.classList.add('is-visible');
            tooltip.setAttribute('aria-hidden', 'false');
            btn.setAttribute('aria-describedby', 'idea-picker-tooltip');
        });
    }

    function _garantirEventosContexto(context) {
        const els = _obterElementos(context);
        if (!els) return;

        if (els.listEl && els.listEl.dataset.pickerBound !== 'true') {
            els.listEl.dataset.pickerBound = 'true';

            els.listEl.addEventListener('click', (e) => {
                const btn = e.target.closest('.idea-circle-btn');
                if (!btn) return;
                e.stopPropagation();

                if (btn.dataset.disabledOrigin === 'true') {
                    const msg = _estado[context]?.mensagemBloqueio || 'Esta prova já pertence a esta ideia.';
                    if (typeof exibirToast === 'function') exibirToast(msg, 'aviso');
                    return;
                }

                const numero = parseInt(btn.dataset.numeroVisual, 10);
                if (!isNaN(numero)) {
                    selecionarPorCirculo(context, numero);
                    ocultarTooltip();
                }
            });

            els.listEl.addEventListener('pointerover', (e) => {
                if (e.pointerType === 'touch') return;
                const btn = e.target.closest('.idea-circle-btn');
                if (btn) _agendarTooltip(btn);
            });

            els.listEl.addEventListener('pointerout', (e) => {
                const btn = e.target.closest('.idea-circle-btn');
                if (btn && (!e.relatedTarget || !btn.contains(e.relatedTarget))) {
                    ocultarTooltip();
                }
            });

            els.listEl.addEventListener('focusin', (e) => {
                const btn = e.target.closest('.idea-circle-btn');
                if (btn && btn.matches(':focus-visible')) _agendarTooltip(btn);
            });

            els.listEl.addEventListener('focusout', (e) => {
                if (e.target.closest('.idea-circle-btn')) ocultarTooltip();
            });

            els.listEl.addEventListener('scroll', ocultarTooltip, { passive: true });
        }

        if (els.inputEl && els.inputEl.dataset.pickerBound !== 'true') {
            els.inputEl.dataset.pickerBound = 'true';

            els.inputEl.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || TECLAS_BLOQUEADAS_INT.has(e.key)) {
                    e.preventDefault();
                }
            });

            els.inputEl.addEventListener('input', () => {
                const hasBadInput = Boolean(els.inputEl.validity && els.inputEl.validity.badInput);
                if (els.inputEl.value.trim() !== '' || hasBadInput) {
                    _ativarModoAgruparESincronizar(context, els);
                } else {
                    sincronizarUI(context);
                }
            });
        }
    }

    /**
     * Ativa o modo "Agrupar" disparando o evento nativo `change` sem duplicar a passagem de DOM.
     */
    function _ativarModoAgruparESincronizar(context, els) {
        if (!els) return;
        if (els.radioAgrupar && !els.radioAgrupar.checked) {
            if (els.radioAgrupar.disabled) return;
            _sincronizouNoEvento = false;
            els.radioAgrupar.checked = true;
            els.radioAgrupar.dispatchEvent(new Event('change'));
            if (!_sincronizouNoEvento) {
                sincronizarUI(context);
            }
            return;
        }
        sincronizarUI(context);
    }

    /**
     * Seleção estritamente idempotente: atualiza o valor ANTES de disparar `change`,
     * eliminando estado transitório vazio e garantindo 1 única passagem em sincronizarUI().
     */
    function selecionarPorCirculo(context, numeroVisual) {
        const els = _obterElementos(context);
        if (!els || !els.inputEl) return;
        if (els.radioAgrupar && els.radioAgrupar.disabled) return;

        els.inputEl.value = String(numeroVisual);
        _ativarModoAgruparESincronizar(context, els);
    }

    function sincronizarUI(context) {
        _sincronizouNoEvento = true;

        const els = _obterElementos(context);
        if (!els || !els.pickerEl || !els.inputEl || !els.listEl) return;

        const estadoCtx = _estado[context] || { topicoId: null, total: 0, indiceBloqueado: null, mensagemBloqueio: '' };
        const isAgrupar = Boolean(els.radioAgrupar && els.radioAgrupar.checked);
        const total = estadoCtx.total || 0;

        // Já visível na abertura quando há grupos; oculto apenas em tópico vazio no modo "Nova Ideia"
        els.pickerEl.hidden = (total === 0 && !isAgrupar);
        els.pickerEl.classList.toggle('is-agrupar-active', isAgrupar);

        const valorBruto = els.inputEl.value;
        const hasBadInput = Boolean(els.inputEl.validity && els.inputEl.validity.badInput);
        const validacao = resolverIndiceParaTopico(estadoCtx.topicoId, valorBruto, hasBadInput);

        const selecionouBloqueado = Boolean(
            estadoCtx.indiceBloqueado !== null &&
            validacao.valido &&
            validacao.realIndex === estadoCtx.indiceBloqueado
        );

        const temSelecaoValida = isAgrupar && validacao.valido && !selecionouBloqueado;
        const entradaInvalida = isAgrupar && (hasBadInput || valorBruto.trim() !== '') && (!validacao.valido || selecionouBloqueado);

        els.inputEl.classList.toggle('is-invalid', entradaInvalida);
        els.listEl.classList.toggle('has-selection', temSelecaoValida);

        els.listEl.querySelectorAll('.idea-circle-btn').forEach(btn => {
            const ativo = temSelecaoValida && Number(btn.dataset.numeroVisual) === validacao.numeroVisual;
            btn.classList.toggle('is-selected', ativo);
            btn.setAttribute('aria-pressed', String(ativo));
        });
    }

    function renderizar(context, topicoId, opcoes = {}) {
        const els = _obterElementos(context);
        if (!els || !els.listEl || !els.inputEl) return;

        ocultarTooltip();
        _garantirEventosContexto(context);

        const indiceBloqueado = Number.isInteger(opcoes.indiceBloqueado) ? opcoes.indiceBloqueado : null;
        const mensagemBloqueio = typeof opcoes.mensagemBloqueio === 'string' ? opcoes.mensagemBloqueio : '';

        const { cor, corTexto, grupos } = _obterGruposDoTopico(topicoId);
        _estado[context] = {
            topicoId: topicoId || null,
            total: grupos.length,
            indiceBloqueado,
            mensagemBloqueio
        };

        const qtdElegiveis = indiceBloqueado !== null
            ? grupos.filter(g => g.realIndex !== indiceBloqueado).length
            : grupos.length;

        els.inputEl.max = grupos.length > 0 ? String(grupos.length) : '';
        els.inputEl.disabled = (qtdElegiveis === 0);

        const fragment = document.createDocumentFragment();

        if (grupos.length === 0) {
            const emptySpan = document.createElement('span');
            emptySpan.className = 'idea-circles-empty';
            emptySpan.textContent = 'Nenhum grupo criado ainda neste tópico.';
            fragment.appendChild(emptySpan);
        } else {
            grupos.forEach(grupo => {
                const bloqueado = indiceBloqueado !== null && grupo.realIndex === indiceBloqueado;

                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'idea-circle-btn';
                if (bloqueado) {
                    btn.classList.add('is-origin-disabled');
                    btn.dataset.disabledOrigin = 'true';
                    btn.setAttribute('aria-disabled', 'true');
                }

                btn.textContent = String(grupo.numeroVisual);
                btn.dataset.numeroVisual = String(grupo.numeroVisual);
                btn.style.setProperty('--idea-circle-bg', cor);
                btn.style.setProperty('--idea-circle-fg', corTexto);
                btn.setAttribute('aria-pressed', 'false');

                const labelBase = grupo.tese
                    ? `Ideia ${grupo.numeroVisual}: ${grupo.tese}`
                    : `Ideia ${grupo.numeroVisual} (${grupo.documento}${grupo.pagina ? `, fl. ${grupo.pagina}` : ''})`;

                btn.setAttribute(
                    'aria-label',
                    bloqueado
                        ? `${labelBase} — grupo atual, indisponível para agrupamento`
                        : `Agrupar à ${labelBase}`
                );

                _metaPorBotao.set(btn, { ...grupo, bloqueado });
                fragment.appendChild(btn);
            });
        }

        els.listEl.replaceChildren(fragment);
        sincronizarUI(context);
    }

    function limpar(context) {
        ocultarTooltip();
        const els = _obterElementos(context);
        _estado[context] = { topicoId: null, total: 0, indiceBloqueado: null, mensagemBloqueio: '' };
        if (!els) return;

        if (els.listEl) els.listEl.replaceChildren();
        if (els.pickerEl) {
            els.pickerEl.hidden = true;
            els.pickerEl.classList.remove('is-agrupar-active');
        }
        if (els.inputEl) {
            els.inputEl.value = '';
            els.inputEl.disabled = false;
            els.inputEl.classList.remove('is-invalid');
        }
    }

    /** Permite que outros módulos (ex.: annotation-actions.js, AudioManager) reutilizem o mesmo motor sem duplicação. */
    function registrarContexto(context, cfg) {
        if (!context || !cfg) return;
        _contextos[context] = { ...cfg };
        _estado[context] = { topicoId: null, total: 0, indiceBloqueado: null, mensagemBloqueio: '' };
    }

    return {
        renderizar,
        sincronizarUI,
        selecionarPorCirculo,
        resolverIndiceParaTopico,
        registrarContexto,
        limpar,
        ocultarTooltip,
        obterTopicoAtual: (context) => _estado[context]?.topicoId || null
    };
})();
window.IdeaGroupPicker = IdeaGroupPicker;

function toggleAgruparPopup() {
    const radioChecked = document.querySelector('input[name="modo_agrupar_popup"]:checked');
    const agrupar = Boolean(radioChecked && radioChecked.value === 'agrupar');
    const input = document.getElementById('input-ideia-popup');
    if (!agrupar && input) input.value = '';
    // Sem foco automático no input para não abrir teclado virtual e privilegiar o clique nos círculos
    IdeaGroupPicker.sincronizarUI('popup');
}

function toggleAgruparWizard() {
    const radioChecked = document.querySelector('input[name="modo_agrupar_wizard"]:checked');
    const agrupar = Boolean(radioChecked && radioChecked.value === 'agrupar');
    const input = document.getElementById('input-ideia-wizard');
    if (!agrupar && input) input.value = '';
    IdeaGroupPicker.sincronizarUI('wizard');
}

function processarAgrupamento(topicoId, inputId) {
    const isWizard = inputId.includes('wizard');
    const context = isWizard ? 'wizard' : 'popup';
    const radioName = isWizard ? 'modo_agrupar_wizard' : 'modo_agrupar_popup';
    const radioChecked = document.querySelector(`input[name="${radioName}"]:checked`);

    if (radioChecked && radioChecked.value === 'agrupar') {
        const topico = topicos.find(t => t.id === topicoId);
        if (!topico || !Array.isArray(topico.anotacoes)) {
            exibirToast('Tópico de destino não encontrado.', 'erro');
            return false;
        }

        const inputEl = document.getElementById(inputId);
        const badInput = Boolean(inputEl?.validity?.badInput);
        const res = IdeaGroupPicker.resolverIndiceParaTopico(topicoId, inputEl ? inputEl.value : '', badInput);

        if (res.total === 0) {
            exibirToast('Este tópico ainda não possui grupos de ideias. Escolha "Nova Ideia".', 'aviso');
            return false;
        }

        if (!res.valido) {
            exibirToast(`Selecione um círculo numerado ou informe um número inteiro entre 1 e ${res.total}.`, 'erro');
            const primeiroCirculo = document.querySelector(`#idea-circles-${context} .idea-circle-btn`);
            if (primeiroCirculo) primeiroCirculo.focus({ preventScroll: true });
            else if (inputEl) inputEl.focus();
            return false;
        }
        return res.realIndex;
    }
    return null;
}

function _renderizarEtapaPolo(conf, docLabel, context, opts = {}) {
    const { poloSugerido = null, modoAutoDetectado = false, nomeManualSugerido = null } = opts;

    _docSelecionado = docLabel;
    _isWizardContext = (context === 'wizard');

    const targetDocText = context === 'popup' ? 'popup-doc-selecionado' : 'wizard-doc-selecionado';
    const targetContainer = context === 'popup' ? 'popup-polo-buttons-container' : 'wizard-polo-buttons-container';

    document.getElementById(targetDocText).innerText = docLabel;

    const escapar = (s) => (window.TopicsManager?.escaparHTML ? TopicsManager.escaparHTML(s) : String(s || ''));

    const montarBotaoPolo = (chave) => {
        const poloConf = window.DocCatalog.POLO_CONFIG[chave];
        if (!poloConf) return '';
        const rotuloVisivel = poloConf.textoBotao || poloConf.label;
        const valorPolo = poloConf.label.replace(/'/g, "\\'");
        const dicaIA = escapar(window.DocCatalog.descreverLeituraIA(conf, chave));
        const ehSugerido = poloSugerido !== null && poloSugerido !== undefined && poloConf.label === poloSugerido;
        const classeSugerido = ehSugerido ? ' is-polo-sugerido' : '';
        const seloSugerido = ehSugerido ? '<span class="polo-sugerido-pill">Sugerido</span>' : '';

        return `<button type="button" class="chip-btn ${poloConf.classeChip}${classeSugerido}" title="${dicaIA}" onclick="confirmarPolo('${valorPolo}', event)">${poloConf.icone} ${escapar(rotuloVisivel)}${seloSugerido}</button>`;
    };

    let chavesPolo;
    if (Array.isArray(conf?.polosDisponiveis) && conf.polosDisponiveis.length > 0) {
        chavesPolo = conf.polosDisponiveis;
    } else if (conf && conf.tipo === 'auto' && conf.polo) {
        // Suporta abertura assistida para peças de polo único (Contestação, Sentença, Acórdão, ED)
        const poloAuto = window.DocCatalog.resolverPolo(conf.polo);
        chavesPolo = poloAuto ? [poloAuto.chave] : ['autora', 're'];
    } else if (conf && conf.isExecucao && conf.fase === 1) {
        chavesPolo = ['exequente', 'executada'];
    } else if (conf && conf.isHibrido) {
        chavesPolo = ['autora', 're', 'exequente', 'executada', 'juizo', 'auxiliar', 'perito', 'neutro'];
    } else if (conf && conf.isExecucao) {
        chavesPolo = ['exequente', 'executada', 'juizo', 'auxiliar', 'perito'];
    } else {
        chavesPolo = ['autora', 're'];
        if (conf && (conf.permiteNomeManual || conf.tipo === 'neutro')) {
            chavesPolo.push('neutro');
        }
    }

    if (typeof window.isAgravoPeticao === 'function' && window.isAgravoPeticao()) {
        const temPolosExec = chavesPolo.includes('exequente') || chavesPolo.includes('executada');
        if (temPolosExec) {
            const execPrimeiro = chavesPolo.filter(k => k === 'exequente' || k === 'executada');
            const demais = chavesPolo.filter(k => k !== 'exequente' && k !== 'executada');
            chavesPolo = [...execPrimeiro, ...demais];
        }
    }

    let htmlBotoes = '';

    // 1. Campo opcional de nome manual (quando aplicável)
    if (conf && conf.permiteNomeManual) {
        _atualizarDatalistDocsManuais();
        const labelSeguro = escapar(docLabel);
        htmlBotoes += `
            <div class="custom-doc-name-box">
                <label class="popup-label" for="input-doc-manual-${context}">Documento específico (opcional):</label>
                <input type="text"
                       id="input-doc-manual-${context}"
                       class="topic-select"
                       list="datalist-docs-manuais"
                       maxlength="60"
                       placeholder="Ex: Cartão de Ponto, PPP, Atestado Médico...">
                <span class="custom-doc-name-hint">Deixe vazio para manter "${labelSeguro}". Depois, escolha a origem abaixo.</span>
            </div>`;
    }

    // 2. Grade de botões rápidos de origem/parte
    const botoesGridHtml = chavesPolo.map(montarBotaoPolo).filter(Boolean).join('');
    htmlBotoes += `<div class="polo-buttons-grid">${botoesGridHtml}</div>`;

    // 3. Bloco de Atos de Terceiros (omitido em decisões oficiais do Juízo para manter o fluxo limpo)
    const exibirAtosTerceiros = !(modoAutoDetectado && conf?.natureza === 'decisao_recorrida');
    if (exibirAtosTerceiros) {
        htmlBotoes += `
            <div style="display:flex; flex-direction:column; gap:6px; margin-top:4px; padding-top:8px; border-top:1px dashed #cbd5e1;">
                <p class="popup-label" style="margin:0;">Atos de Terceiros (Opcional):</p>
                <div style="display:flex; gap:6px;">
                    <input type="text" id="input-terceiro-desc-${context}" class="topic-select" placeholder="Ex: Leiloeiro, Testemunha, MPT, INSS..." style="flex:1;">
                    <button type="button" class="chip-btn" onclick="confirmarTerceiro('${context}', event)" style="width:auto; padding:0 12px; background:#f1f5f9; color:#475569; border:1px solid #cbd5e1;">✔ Salvar</button>
                </div>
            </div>`;
    }

    // 4. Rodapé de navegação
    if (context === 'popup') {
        const labelVoltar = modoAutoDetectado ? '← Outro documento' : '← Voltar';
        htmlBotoes += `
            <div class="popup-polo-footer-actions">
                <button type="button" class="chip-btn chip-cancelar" onclick="voltarParaDocumentos('popup', event)">${labelVoltar}</button>
                <button type="button" class="chip-btn chip-cancelar" onclick="fecharPopupClassificacao()">✕ Cancelar</button>
            </div>`;
    } else {
        htmlBotoes += `<div class="wizard-actions" style="margin-top: 4px;"><button type="button" class="chip-btn chip-cancelar" onclick="voltarParaDocumentos('wizard', event)">← Voltar</button></div>`;
    }

    const containerEl = document.getElementById(targetContainer);
    containerEl.innerHTML = htmlBotoes;

    const manualInput = document.getElementById(`input-doc-manual-${context}`);
    if (manualInput) {
        if (context === 'wizard' && _wizardNomeManualPendente) {
            manualInput.value = _wizardNomeManualPendente;
            _wizardNomeManualPendente = '';
        } else if (context === 'popup' && nomeManualSugerido) {
            manualInput.value = nomeManualSugerido;
        }
        manualInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                const primeiroBotaoPolo = containerEl.querySelector('.chip-btn:not(.chip-cancelar)');
                if (primeiroBotaoPolo) primeiroBotaoPolo.focus();
            }
        });
        if (!modoAutoDetectado) {
            requestAnimationFrame(() => manualInput.focus());
        }
    }

    const terceiroInput = document.getElementById(`input-terceiro-desc-${context}`);
    if (terceiroInput) {
        terceiroInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                confirmarTerceiro(context, e);
            }
        });
    }

    document.getElementById(`${context}-step-doc`).style.display = 'none';
    document.getElementById(`${context}-step-polo`).style.display = 'block';
}

function selecionarDocumento(docOrLabel, context, event = null) {
    const topicoId = context === 'popup'
        ? document.getElementById('seletor-topico').value
        : _wizardTopicoSelecionado;
    if (!topicoId) {
        exibirToast('Selecione o tópico de destino primeiro.', 'aviso');
        return;
    }

    const inputId = context === 'popup' ? 'input-ideia-popup' : 'input-ideia-wizard';

    // Validação preventiva (fail-fast): bloqueia avanço se "Agrupar" já estiver marcado com valor inválido.
    const validacaoPrevia = processarAgrupamento(topicoId, inputId);
    if (validacaoPrevia === false) return;

    const conf = (typeof docOrLabel === 'object' && docOrLabel !== null)
        ? docOrLabel
        : window.DocCatalog.resolver(docOrLabel);

    const docLabel = conf ? conf.label : String(docOrLabel || '');
    const tipoDoc = conf ? conf.tipo : 'dual';
    const abrirEtapaPolo = (tipoDoc === 'dual') || (tipoDoc === 'neutro' && Boolean(event && event.shiftKey));

    if (abrirEtapaPolo) {
        if (context === 'popup') _limparBannerAutoDeteccaoPopup();
        _renderizarEtapaPolo(conf, docLabel, context, { poloSugerido: null, modoAutoDetectado: false });
    } else {
        const poloDireto = (tipoDoc === 'neutro') ? '' : (conf ? conf.polo : '');
        executarSalvamento(docLabel, poloDireto, topicoId, context);
    }
}

function _limparBannerAutoDeteccaoPopup() {
    const badge = document.getElementById('popup-auto-detect-badge');
    const popup = document.getElementById('classification-popup');

    if (badge) {
        badge.hidden = true;
        badge.textContent = '';
        badge.className = 'extrator-auto-detect-badge';
    }
    if (popup && popup.getAttribute('aria-describedby') === 'popup-auto-detect-badge') {
        popup.removeAttribute('aria-describedby');
    }
}

function _atualizarBannerAutoDeteccaoPopup(sugestaoPeca) {
    _limparBannerAutoDeteccaoPopup();

    const badge = document.getElementById('popup-auto-detect-badge');
    const popup = document.getElementById('classification-popup');
    if (!badge || !sugestaoPeca) return;

    const faixa = _formatarIntervaloSugestaoExtrator(sugestaoPeca);
    const faixaTxt = faixa ? ` (${faixa})` : '';
    const rotuloOrigem = sugestaoPeca.origem === 'geral'
        ? 'Peça Geral ativa'
        : (sugestaoPeca.origem === 'favorito' ? 'Marcador ativo na página' : 'Peça detectada na página atual');

    if (sugestaoPeca.isPoloAmbiguo) {
        const acao = sugestaoPeca.exigirTerceiroHint
            ? 'escolha a parte ou utilize "Atos de Terceiros" abaixo.'
            : 'escolha a parte abaixo.';
        badge.textContent = `📌 ${rotuloOrigem}: ${sugestaoPeca.rotuloPeca}${faixaTxt} — ${acao}`;
        badge.classList.add('extrator-auto-detect-badge--ambiguous');
    } else {
        const icone = sugestaoPeca.origem === 'favorito' ? '⭐' : '✨';
        badge.textContent = `${icone} ${rotuloOrigem}: ${sugestaoPeca.rotuloPeca}${faixaTxt} — confirme abaixo ou escolha outro documento.`;
        badge.classList.add('extrator-auto-detect-badge--match');
    }

    badge.hidden = false;
    if (popup) popup.setAttribute('aria-describedby', 'popup-auto-detect-badge');
}

function confirmarPolo(polo, event) {
    if (event) event.stopPropagation();
    const context = _isWizardContext ? 'wizard' : 'popup';
    const topicoId = context === 'popup'
        ? document.getElementById('seletor-topico').value
        : _wizardTopicoSelecionado;
    executarSalvamento(_docSelecionado, polo, topicoId, context);
}

function voltarParaDocumentos(context, event) {
    if (event) event.stopPropagation();
    const manualInput = document.getElementById(`input-doc-manual-${context}`);
    if (manualInput) manualInput.value = '';
    if (context === 'wizard') _wizardNomeManualPendente = '';
    if (context === 'popup') _limparBannerAutoDeteccaoPopup();
    document.getElementById(`${context}-step-polo`).style.display = 'none';
    document.getElementById(`${context}-step-doc`).style.display = 'block';
    _docSelecionado = null;
}

function executarSalvamento(docLabel, polo, topicoId, context) {
    if (!docLabel) {
        exibirToast('Selecione o documento antes de confirmar.', 'aviso');
        voltarParaDocumentos(context);
        return;
    }

    // Resolução Just-In-Time (JIT) no momento exato do salvamento
    const inputId = context === 'popup' ? 'input-ideia-popup' : 'input-ideia-wizard';
    const targetIndex = processarAgrupamento(topicoId, inputId);
    if (targetIndex === false) return;

    const normalizedTargetIndex = Number.isInteger(targetIndex) ? targetIndex : null;

    const manualInput = document.getElementById(`input-doc-manual-${context}`);
    const nomeManual = manualInput ? manualInput.value.replace(/\s+/g, ' ').trim() : '';
    const documentoFinal = nomeManual || docLabel;
    // Grava docBase apenas quando o nome foi efetivamente personalizado
    const docBase = (nomeManual && nomeManual.toLowerCase() !== docLabel.toLowerCase()) ? docLabel : null;

    const opcoesSalvamento = {
        targetParentIndex: normalizedTargetIndex,
        docBase: docBase
    };

    _ultimoTopicoUsadoId = topicoId;

    if (context === 'popup') {
        let conteudoParaSalvar = pendingConteudo;
        if (pendingTipo === 'texto') {
            const previewEditor = document.getElementById('popup-texto-capturado-input');
            const textoRevisado = previewEditor ? previewEditor.value.trim() : (pendingConteudo || '').trim();
            if (!textoRevisado) {
                exibirToast('O texto capturado não pode ficar vazio.', 'aviso');
                const previewBox = document.getElementById('popup-text-preview-box');
                if (previewBox) previewBox.open = true;
                if (previewEditor) previewEditor.focus();
                return;
            }
            conteudoParaSalvar = textoRevisado;
        }
        const comentario = document.getElementById('comentario-input').value.trim();
        salvarAnotacao(pendingTipo, conteudoParaSalvar, documentoFinal, polo, topicoId, comentario, opcoesSalvamento);
        fecharPopupClassificacao();
    } else {
        const comentario = document.getElementById('crop-comment-input').value.trim();
        salvarAnotacao('imagem', _wizardImagemCapturada, documentoFinal, polo, topicoId, comentario, opcoesSalvamento);
        fecharTudoWizard();
    }
}

/* ================================================
   WIZARD DE RECORTE DE IMAGEM
   State-machine de 3 estados:
   IDLE → PASSO_1 (seleção de tópico) →
   RECORTANDO (overlay ativo) → PASSO_2 (confirmação)
   ================================================ */

/**
 * Restaura as sub-etapas internas do Passo 2 do Wizard (Documento vs. Polo)
 * para garantir que um novo recorte nunca abra preso na tela de polo do recorte anterior.
 */
function resetarSubEtapasWizardPasso2() {
    const stepPolo = document.getElementById('wizard-step-polo');
    const stepDoc  = document.getElementById('wizard-step-doc');
    const poloBox  = document.getElementById('wizard-polo-buttons-container');
    const docText  = document.getElementById('wizard-doc-selecionado');

    if (stepPolo) stepPolo.style.display = 'none';
    if (stepDoc)  stepDoc.style.display  = 'block';
    if (poloBox)  poloBox.innerHTML      = '';
    if (docText)  docText.innerText      = '';

    _docSelecionado  = null;
    _isWizardContext = false;
}

/**
 * PASSO 0 — Ponto de entrada.
 * Abre o Passo 1 do wizard (seleção de tópico).
 * Bloqueia a interface com o backdrop.
 */
function iniciarRecorteWizard() {
    if (window.PdfDrawingManager && PdfDrawingManager.isAtivo()) {
        PdfDrawingManager.desativar();
    }

    // Defesa contra colisão de modais: fecha o popup de classificação de texto se estiver aberto
    if (typeof fecharPopupClassificacao === 'function') {
        fecharPopupClassificacao();
    }

    if (topicos.length === 0) {
        exibirToast('Crie pelo menos um Tópico Recursal antes de realizar recortes.', 'aviso');
        return;
    }

    const ultimoTopicoValido = topicos.some(t => t.id === _ultimoTopicoUsadoId) ? _ultimoTopicoUsadoId : null;
    DropdownManager.renderizar('crop-topic-select', topicos, ultimoTopicoValido);

    const step1 = document.getElementById('crop-wizard-step1');
    if (step1) step1.style.display = 'flex';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.open({
            id: 'crop-wizard-step1',
            backdropEl: '#wizard-backdrop',
            modalEl: step1,
            onClose: () => cancelarRecorteWizard()
        });
    } else {
        const bk = document.getElementById('wizard-backdrop');
        if (bk) bk.style.display = 'block';
    }
}

/**
 * PASSO 1 → RECORTANDO.
 * Valida o tópico selecionado, fecha o Passo 1 e ativa o overlay de recorte.
 */
function avancarParaRecorte() {
    const topicoId = document.getElementById('crop-topic-select').value;
    if (!topicoId) {
        exibirToast('Selecione um tópico para continuar.', 'aviso');
        return;
    }

    _wizardTopicoSelecionado = topicoId;
    const step1 = document.getElementById('crop-wizard-step1');
    if (step1) step1.style.display = 'none';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('crop-wizard-step1', { restoreFocus: false });
    } else {
        const bk = document.getElementById('wizard-backdrop');
        if (bk) bk.style.display = 'none';
    }

    modoRecorteAtivo = true;
    const r = document.getElementById('pdf-container').getBoundingClientRect();
    overlay.style.position = 'fixed';
    overlay.style.left     = r.left   + 'px';
    overlay.style.top      = r.top    + 'px';
    overlay.style.width    = r.width  + 'px';
    overlay.style.height   = r.height + 'px';
    overlay.style.display  = 'block';

    document.querySelectorAll('.textLayer, .annotationLayer').forEach(l => l.style.pointerEvents = 'none');
    
    document.getElementById('btn-ferramenta-recorte').classList.add('ativo');
    exibirToast('Tópico confirmado. Arraste o mouse sobre o documento para recortar.', 'sucesso');
}

/**
 * RECORTANDO → IDLE.
 * Esconde o overlay e restaura os event listeners do texto e dos links.
 */
function desativarOverlayRecorte() {
    modoRecorteAtivo = false;
    overlay.style.display = 'none';
    document.getElementById('btn-ferramenta-recorte').classList.remove('ativo');
    
    document.querySelectorAll('.textLayer, .annotationLayer').forEach(l => l.style.pointerEvents = 'auto');
}

/**
 * RECORTANDO → PASSO_2.
 * Desativa o overlay e exibe o Passo 2 com a pré-visualização da imagem.
 */
function abrirConfirmacaoRecorteWizard() {
    desativarOverlayRecorte();

    // Garante que a sub-etapa inicial seja sempre a de escolha de Fase/Documento
    resetarSubEtapasWizardPasso2();

    document.getElementById('crop-preview-img').src = _wizardImagemCapturada;

    const commentInput = document.getElementById('crop-comment-input');
    const ideiaInput   = document.getElementById('input-ideia-wizard');

    // Se o usuário veio de "Refazer Área", restaura os campos que ele já havia preenchido
    if (_wizardRascunhoRefazer) {
        if (commentInput) commentInput.value = _wizardRascunhoRefazer.comentario || '';

        // Preserva fielmente a intenção do usuário ('agrupar' nunca vira 'nova' sozinho)
        const modoOriginal = _wizardRascunhoRefazer.modo === 'agrupar' ? 'agrupar' : 'nova';
        const radioAlvo = document.querySelector(`input[name="modo_agrupar_wizard"][value="${modoOriginal}"]`);
        if (radioAlvo) radioAlvo.checked = true;

        if (ideiaInput) {
            if (modoOriginal === 'agrupar') {
                const check = IdeaGroupPicker.resolverIndiceParaTopico(
                    _wizardTopicoSelecionado,
                    _wizardRascunhoRefazer.numeroIdeia
                );
                // Se o número anterior deixou de ser válido, limpa sem mudar o modo (fail-closed)
                ideiaInput.value = check.valido ? String(check.numeroVisual) : '';
            } else {
                ideiaInput.value = '';
            }
        }

        _wizardNomeManualPendente = _wizardRascunhoRefazer.nomeManual || '';
        _wizardRascunhoRefazer = null;
    } else {
        if (commentInput) commentInput.value = '';
        if (ideiaInput) ideiaInput.value = '';
        const radioNova = document.querySelector('input[name="modo_agrupar_wizard"][value="nova"]');
        if (radioNova) radioNova.checked = true;
        _wizardNomeManualPendente = '';
    }

    IdeaGroupPicker.renderizar('wizard', _wizardTopicoSelecionado);
    
    renderizarFasesModais('wizard');
    const tabsWizard = document.getElementById('wizard-phase-tabs');
    if (tabsWizard && tabsWizard.firstElementChild) tabsWizard.firstElementChild.click();

    const topicoObj = topicos.find(t => t.id === _wizardTopicoSelecionado);
    const wizardHeader = document.getElementById('wizard-topic-color-feedback');
    if (topicoObj && wizardHeader) {
        wizardHeader.style.backgroundColor = topicoObj.cor;
        wizardHeader.style.height = '6px';
    }

    const step2 = document.getElementById('crop-wizard-step2');
    if (step2) step2.style.display = 'flex';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.open({
            id: 'crop-wizard-step2',
            backdropEl: '#wizard-backdrop',
            modalEl: step2,
            onClose: () => cancelarRecorteWizard()
        });
    } else {
        const bk = document.getElementById('wizard-backdrop');
        if (bk) bk.style.display = 'block';
    }
}

// REMOVIDO: function finalizarRecorteWizard(polo) (Código morto que referenciava #seletor-ideia-wizard inexistente)

/**
 * PASSO_2 → RECORTANDO.
 * Preserva o que já foi digitado no Passo 2 e volta ao overlay sem retornar ao Passo 1.
 */
function refazerRecorteArea() {
    const commentInput = document.getElementById('crop-comment-input');
    const radioChecked = document.querySelector('input[name="modo_agrupar_wizard"]:checked');
    const ideiaInput   = document.getElementById('input-ideia-wizard');
    const manualInput  = document.getElementById('input-doc-manual-wizard');

    _wizardRascunhoRefazer = {
        comentario:  commentInput ? commentInput.value : '',
        modo:        radioChecked ? radioChecked.value : 'nova',
        numeroIdeia: ideiaInput   ? ideiaInput.value   : '',
        nomeManual:  manualInput  ? manualInput.value.trim() : ''
    };

    IdeaGroupPicker.ocultarTooltip();
    resetarSubEtapasWizardPasso2();
    const step2 = document.getElementById('crop-wizard-step2');
    if (step2) step2.style.display = 'none';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('crop-wizard-step2', { restoreFocus: false });
    } else {
        const bk = document.getElementById('wizard-backdrop');
        if (bk) bk.style.display = 'none';
    }
    avancarParaRecorte();
}

/**
 * QUALQUER ESTADO → IDLE.
 * Cancela o wizard por completo, fechando todos os painéis e limpando o estado.
 */
function cancelarRecorteWizard() {
    fecharTudoWizard();
    desativarOverlayRecorte();
}

/** Utilitário interno: fecha os painéis visuais e zera todas as variáveis de estado do Wizard. */
function fecharTudoWizard() {
    resetarSubEtapasWizardPasso2();

    const step1 = document.getElementById('crop-wizard-step1');
    const step2 = document.getElementById('crop-wizard-step2');
    if (step1) step1.style.display = 'none';
    if (step2) step2.style.display = 'none';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('crop-wizard-step2');
        window.JurisBackdrop.close('crop-wizard-step1');
    } else {
        const bk = document.getElementById('wizard-backdrop');
        if (bk) bk.style.display = 'none';
    }

    const commentInput = document.getElementById('crop-comment-input');
    if (commentInput) commentInput.value = '';

    IdeaGroupPicker.limpar('wizard');

    const radioNova = document.querySelector('input[name="modo_agrupar_wizard"][value="nova"]');
    if (radioNova) radioNova.checked = true;

    _wizardTopicoSelecionado  = null;
    _wizardImagemCapturada    = null;
    _wizardRascunhoRefazer    = null;
    _wizardNomeManualPendente = '';
    
    if (typeof _tempHighlightState !== 'undefined') {
        _tempHighlightState.rects = null;
        _tempHighlightState.paginaFisica = null;
    }
}

/* ================================================
   POPUP DE CLASSIFICAÇÃO DE TEXTO
   ================================================ */

window.reaplicarLimpezaTextoCapturado = function(event) {
    if (event) event.stopPropagation();
    const editor = document.getElementById('popup-texto-capturado-input');
    const snippet = document.getElementById('popup-text-preview-snippet');
    if (!editor) return;

    const limpo = window.JurisUtils?.limparFormatacaoSelecaoPDF
        ? window.JurisUtils.limparFormatacaoSelecaoPDF(editor.value)
        : editor.value.trim();

    editor.value = limpo;
    pendingConteudo = limpo;
    if (snippet) snippet.textContent = limpo ? `"${limpo}"` : '(Texto vazio)';
    exibirToast('Texto renormalizado sem formatação.', 'info');
};

function fecharPopupClassificacao() {
    const popup = document.getElementById('classification-popup');
    if (popup) popup.style.display = 'none';

    const stepPolo = document.getElementById('popup-step-polo');
    const stepDoc = document.getElementById('popup-step-doc');
    if (stepPolo) stepPolo.style.display = 'none';
    if (stepDoc) stepDoc.style.display = 'block';

    IdeaGroupPicker.limpar('popup');

    const poloBoxPopup = document.getElementById('popup-polo-buttons-container');
    if (poloBoxPopup) poloBoxPopup.innerHTML = '';
    _docSelecionado = null;

    _limparBannerAutoDeteccaoPopup();
    const destinoHint = document.getElementById('popup-destino-hint');
    if (destinoHint) {
        destinoHint.textContent = '';
        destinoHint.hidden = true;
    }

    const previewBox = document.getElementById('popup-text-preview-box');
    const previewEditor = document.getElementById('popup-texto-capturado-input');
    const previewSnippet = document.getElementById('popup-text-preview-snippet');
    if (previewEditor) previewEditor.value = '';
    if (previewSnippet) previewSnippet.textContent = '';
    if (previewBox) {
        previewBox.open = false;
        previewBox.style.display = 'none';
    }

    const txtArea = document.getElementById('comentario-input');
    if (txtArea) {
        txtArea.style.display = 'none';
        txtArea.value = '';
    }
    pendingTipo = null;
    pendingConteudo = null;

    if (typeof _tempHighlightState !== 'undefined') {
        _tempHighlightState.rects = null;
        _tempHighlightState.paginaFisica = null;
    }

    if (window.getSelection) window.getSelection().removeAllRanges();

    const header = document.getElementById('popup-topic-color-feedback');
    if (header) header.style.height = '0';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('classification-popup');
    }
}

function exibirPopupClassificacao(tipo, conteudo) {
    if (topicos.length === 0) {
        exibirToast('Crie pelo menos um Tópico Recursal.', 'aviso');
        return;
    }
    pendingTipo = tipo;
    pendingConteudo = conteudo;

    const previewBox = document.getElementById('popup-text-preview-box');
    const previewSnippet = document.getElementById('popup-text-preview-snippet');
    const previewEditor = document.getElementById('popup-texto-capturado-input');

    if (previewBox && previewEditor) {
        if (previewEditor.dataset.syncBound !== 'true') {
            previewEditor.dataset.syncBound = 'true';
            previewEditor.addEventListener('input', () => {
                pendingConteudo = previewEditor.value;
                const sn = document.getElementById('popup-text-preview-snippet');
                if (sn) {
                    const v = previewEditor.value.trim();
                    sn.textContent = v ? `"${v}"` : '(Texto vazio)';
                }
            });
        }

        if (tipo === 'texto') {
            const textoInicial = window.JurisUtils?.limparFormatacaoSelecaoPDF
                ? window.JurisUtils.limparFormatacaoSelecaoPDF(conteudo)
                : (conteudo || '');
            pendingConteudo = textoInicial;
            previewEditor.value = textoInicial;
            if (previewSnippet) previewSnippet.textContent = textoInicial ? `"${textoInicial}"` : '(Texto vazio)';
            previewBox.open = false;
            previewBox.style.display = 'block';
        } else {
            previewEditor.value = '';
            if (previewSnippet) previewSnippet.textContent = '';
            previewBox.open = false;
            previewBox.style.display = 'none';
        }
    }

    // Contrato alinhado ao Alfinete: sugere sempre a aba mais à esquerda (topicos[length - 1]).
    // Nota: _ultimoTopicoUsadoId segue preservado para o Wizard de Recorte de Imagem.
    const topicoMaisAEsquerdaId = topicos[topicos.length - 1]?.id || null;
    const destinoHint = document.getElementById('popup-destino-hint');
    if (destinoHint) {
        if (topicoMaisAEsquerdaId) {
            destinoHint.textContent = '(aba mais à esquerda)';
            destinoHint.hidden = false;
        } else {
            destinoHint.textContent = '';
            destinoHint.hidden = true;
        }
    }

    document.getElementById('agrupamento-popup-box').style.display = 'none';
    const radioNovaInit = document.querySelector('input[name="modo_agrupar_popup"][value="nova"]');
    if (radioNovaInit) radioNovaInit.checked = true;
    const inputIdeiaInit = document.getElementById('input-ideia-popup');
    if (inputIdeiaInit) inputIdeiaInit.value = '';

    DropdownManager.renderizar('seletor-topico', topicos, topicoMaisAEsquerdaId, () => {
        if (destinoHint) {
            destinoHint.textContent = '';
            destinoHint.hidden = true;
        }
    });

    // Sincroniza #agrupamento-popup-box e #popup-topic-color-feedback imediatamente
    const selectTopico = document.getElementById('seletor-topico');
    if (selectTopico) {
        selectTopico.dispatchEvent(new Event('change'));
    }

    // Usa a página real da seleção (inclusive Captura Composta), com fallback para página visível
    const paginaAlvo = (typeof _tempHighlightState !== 'undefined' && Number.isInteger(_tempHighlightState.paginaFisica))
        ? _tempHighlightState.paginaFisica
        : (window.PdfEngine ? PdfEngine.getCurrentPage() : null);

    const sugestaoPeca = (tipo === 'texto' && window.PecaContextManager && typeof PecaContextManager.obterSugestaoClassificacaoParaPagina === 'function')
        ? PecaContextManager.obterSugestaoClassificacaoParaPagina(paginaAlvo)
        : null;

    // Renderiza as fases deixando pré-ativada a fase correspondente (facilita o "← Outro documento")
    renderizarFasesModais('popup');
    const tabsPopup = document.getElementById('popup-phase-tabs');
    const faseInicial = sugestaoPeca ? sugestaoPeca.fase : 1;
    const tabAlvo = tabsPopup?.children?.[faseInicial - 1] || tabsPopup?.firstElementChild;
    if (tabAlvo) tabAlvo.click();

    if (sugestaoPeca) {
        const confPeca = window.DocCatalog.resolver(sugestaoPeca.docLabel);
        _renderizarEtapaPolo(confPeca, sugestaoPeca.docLabel, 'popup', {
            poloSugerido: sugestaoPeca.poloSugerido,
            modoAutoDetectado: true,
            nomeManualSugerido: sugestaoPeca.nomeManualSugerido || null
        });
        _atualizarBannerAutoDeteccaoPopup(sugestaoPeca);
    } else {
        _limparBannerAutoDeteccaoPopup();
        document.getElementById('popup-step-polo').style.display = 'none';
        document.getElementById('popup-step-doc').style.display = 'block';
    }

    const popup = document.getElementById('classification-popup');
    popup.style.display = 'flex';
    popup.style.left = '50%';
    popup.style.top = '50%';
    popup.style.transform = 'translate(-50%, -50%)';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.open({
            id: 'classification-popup',
            backdropEl: '#classification-backdrop',
            modalEl: popup,
            displayMode: 'class',
            // Foco no contêiner do diálogo evita salvamento acidental por Enter involuntário
            initialFocus: 'modal',
            onClose: () => fecharPopupClassificacao()
        });
    }

    const txtArea = document.getElementById('comentario-input');
    txtArea.value = '';
    if (tipo === 'imagem') {
        txtArea.style.display = 'block';
        requestAnimationFrame(() => requestAnimationFrame(() => txtArea.focus()));
    } else {
        txtArea.style.display = 'none';
    }
}

document.getElementById('seletor-topico').addEventListener('change', (e) => {
    if (e.isTrusted) {
        const destinoHint = document.getElementById('popup-destino-hint');
        if (destinoHint) {
            destinoHint.textContent = '';
            destinoHint.hidden = true;
        }
    }

    const box = document.getElementById('agrupamento-popup-box');
    const topicoId = e.target.value;
    const mudouTopico = topicoId !== IdeaGroupPicker.obterTopicoAtual('popup');
    box.style.display = topicoId ? 'flex' : 'none';

    if (mudouTopico) {
        const radioNovaPopup = document.querySelector('input[name="modo_agrupar_popup"][value="nova"]');
        if (radioNovaPopup) radioNovaPopup.checked = true;
        const inputIdeiaPopup = document.getElementById('input-ideia-popup');
        if (inputIdeiaPopup) inputIdeiaPopup.value = '';
    }

    if (topicoId) {
        IdeaGroupPicker.renderizar('popup', topicoId);
    } else {
        IdeaGroupPicker.limpar('popup');
    }

    const header = document.getElementById('popup-topic-color-feedback');
    const selectedOpt = e.target.options[e.target.selectedIndex];

    if (topicoId && selectedOpt && selectedOpt.dataset.cor) {
        header.style.backgroundColor = selectedOpt.dataset.cor;
        header.style.height = '6px';
    } else {
        header.style.height = '0';
        header.style.backgroundColor = 'transparent';
    }
});

/* ================================================
   MÓDULO: EXTRATOR INTELIGENTE DE TEXTO (ALFINETE)
   ================================================ */

// 1. HELPERS PUROS DE NORMALIZAÇÃO
const _normalizarChaveComparacao = (texto) => {
    if (window.JurisPecas && typeof JurisPecas.normalizarChaveSlug === 'function') {
        return JurisPecas.normalizarChaveSlug(texto);
    }
    return String(texto || '')
        .trim().toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
};

// 2. CONTROLE DE EVENTOS E ESTADO DA UI DO EXTRATOR
function _obterDocTipoSelecionadoExtrator() {
    const selectDoc = document.getElementById('extrator-doc-select');
    if (!selectDoc) return null;
    if (selectDoc.value === 'custom') {
        const raw = document.getElementById('extrator-doc-custom')?.value.replace(/\s+/g, ' ').trim() || '';
        if (raw.length < 3) return null;
        return window.JurisPecas?.gerarDocTipoCustom
            ? JurisPecas.gerarDocTipoCustom(raw)
            : ((slug => slug.length >= 2 ? `custom_${slug}` : null)(_normalizarChaveComparacao(raw)));
    }
    return selectDoc.value;
}

function _atualizarFeedbackTrechoExtrator() {
    const box = document.getElementById('extrator-trecho-status');
    const destinoId = document.getElementById('extrator-topic-select')?.value;
    const fronteiraVal = document.getElementById('extrator-fronteira-select')?.value || 'inicio';
    const docTipo = _obterDocTipoSelecionadoExtrator();
    if (!box) return;

    box.classList.remove('extrator-trecho-status--danger');

    if (!destinoId || !docTipo || !window.JurisPecas) {
        box.hidden = true;
        box.textContent = '';
        return;
    }

    const marcosDestino = (window.GeneralPinsManager && destinoId === GeneralPinsManager.GENERAL_ID)
        ? GeneralPinsManager.getMarcos()
        : (topicos.find(t => t.id === destinoId)?.marcosExtracao || []);

    const isFimParcial = fronteiraVal === 'fim_parcial';
    const fronteiraReal = isFimParcial ? 'fim' : fronteiraVal;
    const res = JurisPecas.resolverProximoSegmento(marcosDestino, docTipo, fronteiraReal);

    // Fix A1 (Prioridade máxima): alerta explícito se Fim definitivo for esmagar uma pausa aberta
    if (fronteiraReal === 'fim' && !isFimParcial && res.acao === 'substituir_fim' && res.aguardandoContinuacao) {
        box.textContent = '⚠️ Esta peça está em pausa. Um Fim definitivo agora SUBSTITUIRÁ o fim parcial e tornará o trecho contínuo — o conteúdo intermediário voltará a ser exportado. Para pular o miolo, escolha "Marco de Início".';
        box.classList.add('extrator-trecho-status--danger');
        box.hidden = false;
        return;
    }

    let msg = '';
    if (isFimParcial) {
        if (res.temSegmentoPosteriorFechado) {
            msg = `ℹ️ Reparando o Fim do Trecho ${res.ordemVisual}: como já existe um trecho posterior fechado, este marco apenas fecha o Trecho ${res.ordemVisual} (sem criar nova pausa).`;
        } else {
            msg = `🟡 Pausa intermediária no Trecho ${res.ordemVisual}: o próximo clique no Alfinete abrirá pronto para iniciar o Trecho ${res.ordemVisual + 1}.`;
        }
    } else if (res.acao === 'retomada') {
        const pagAtual = extratorTempState?.pagina || null;
        if (pagAtual && res.paginaFimAnterior && pagAtual < res.paginaFimAnterior) {
            const flAtual = window.PdfEngine?.getDisplayLabel?.(pagAtual) ?? pagAtual;
            const flAnt = window.PdfEngine?.getDisplayLabel?.(res.paginaFimAnterior) ?? res.paginaFimAnterior;
            msg = `🟡 Retomada no Trecho ${res.ordemVisual} — atenção: a fl. ${flAtual} é anterior ao fim do Trecho ${res.ordemVisual - 1} (fl. ${flAnt}). Os trechos serão exportados na ordem marcada.`;
        } else {
            msg = `🟡 Retomada ativa: este marco iniciará o Trecho ${res.ordemVisual} (mantendo os trechos anteriores).`;
        }
    } else if (res.acao === 'completar_inicio') {
        msg = `ℹ️ Reparando lacuna: este marco preencherá o Início faltante do Trecho ${res.ordemVisual}.`;
    } else if (res.totalAtual > 1 || res.ordemVisual > 1) {
        msg = fronteiraReal === 'fim'
            ? `🔴 Este marco encerrará definitivamente o Trecho ${res.ordemVisual} (fechamento completo da peça).`
            : `ℹ️ Peça com ${res.totalAtual} trecho(s): este marco atualizará o Início do Trecho ${res.ordemVisual}.`;
    }

    if (msg) {
        box.textContent = msg;
        box.hidden = false;
    } else {
        box.textContent = '';
        box.hidden = true;
    }
}

function _resolverNomePecaSeguro(docTipo, docLabel = null) {
    if (window.JurisPecas && typeof JurisPecas.resolverNome === 'function') {
        return JurisPecas.resolverNome(docTipo, docLabel);
    }
    if (docLabel && String(docLabel).trim()) return String(docLabel).trim();
    return window.JurisPecas?.DOC_NOMES?.[docTipo] || docTipo || 'Peça Processual';
}

function _formatarIntervaloSugestaoExtrator(contextoPagina) {
    if (!contextoPagina || !contextoPagina.inicio || !contextoPagina.fim) return '';
    const fmt = (p) => (window.PdfEngine && typeof PdfEngine.getDisplayLabel === 'function')
        ? PdfEngine.getDisplayLabel(p)
        : p;
    const ini = fmt(contextoPagina.inicio);
    const fim = fmt(contextoPagina.fim);
    const faixa = ini === fim ? `fl. ${ini}` : `fls. ${ini}–${fim}`;
    return contextoPagina.fimEstimado ? `${faixa}, fim estimado` : faixa;
}

/**
 * Avalia se a página clicada conflita com a peça de uma pendência aberta,
 * respeitando famílias documentais para não gerar falso alerta ao fechar
 * um Recurso Ordinário ainda não reconciliado.
 */
function _ehConflitoComPendencia(docTipoPendente, contextoPagina) {
    if (!docTipoPendente || !contextoPagina) return false;
    if (contextoPagina.docTipo) return contextoPagina.docTipo !== docTipoPendente;
    const familias = {
        recurso_ordinario: ['recurso_autora', 'recurso_re', 'recurso_re2'],
        contestacao_extra: ['contestacao', 'contestacao_re2'],
        contrarrazoes:     ['contrarrazões_autora', 'contrarrazões_re', 'contrarrazões_re2', 'contrarrazoes_autora', 'contrarrazoes_re', 'contrarrazoes_re2'],
        impugnacao_laudo:  ['impugnacao_laudo_autora', 'impugnacao_laudo_re', 'impugnacao_laudo_re2'],
        agravo_peticao:    ['agravo_peticao_exequente', 'agravo_peticao_executada', 'agravo_peticao_executada2', 'agravo_peticao_terceiro']
    };
    const grupo = familias[contextoPagina.ambiguidade];
    return grupo ? !grupo.includes(docTipoPendente) : false;
}

function _limparBannerAutoDeteccaoExtrator() {
    const badge = document.getElementById('extrator-auto-detect-badge');
    const selectDoc = document.getElementById('extrator-doc-select');
    const inputCustom = document.getElementById('extrator-doc-custom');
    const popup = document.getElementById('extrator-wizard-popup');

    if (badge) {
        badge.hidden = true;
        badge.textContent = '';
        badge.className = 'extrator-auto-detect-badge';
    }
    if (selectDoc) selectDoc.classList.remove('is-auto-suggested', 'is-needs-selection');
    if (inputCustom) inputCustom.classList.remove('is-auto-suggested');
    if (popup && popup.getAttribute('aria-describedby') === 'extrator-auto-detect-badge') {
        popup.removeAttribute('aria-describedby');
    }
}

function _recalcularFronteiraAutomaticaExtrator() {
    if (_fronteiraEditadaManualmente) return;
    const destinoId = document.getElementById('extrator-topic-select')?.value;
    const selectFronteira = document.getElementById('extrator-fronteira-select');
    if (!selectFronteira) return;

    const docTipo = _obterDocTipoSelecionadoExtrator();
    if (!destinoId || !docTipo) {
        selectFronteira.value = 'inicio';
        return;
    }

    if (window.GeneralPinsManager && typeof GeneralPinsManager.sugerirFronteira === 'function') {
        selectFronteira.value = GeneralPinsManager.sugerirFronteira(destinoId, docTipo, topicos);
    }
}

function _atualizarBannerAutoDeteccaoExtrator(sugestao, contextoPagina) {
    _limparBannerAutoDeteccaoExtrator();

    const badge = document.getElementById('extrator-auto-detect-badge');
    const selectDoc = document.getElementById('extrator-doc-select');
    const inputCustom = document.getElementById('extrator-doc-custom');
    const popup = document.getElementById('extrator-wizard-popup');
    if (!badge || !sugestao || !contextoPagina) return;

    const faixa = _formatarIntervaloSugestaoExtrator(contextoPagina);
    const faixaTxt = faixa ? ` (${faixa})` : '';
    let mensagem = '';

    const msgsAmbiguidade = {
        recurso_ordinario: `📌 Recurso Ordinário nesta página${faixaTxt} — selecione a parte (Autora, Ré 1 ou Ré 2).`,
        contestacao_extra: `📌 Contestação nesta página${faixaTxt} — selecione a peça correspondente.`,
        contrarrazoes:     `📌 Contrarrazões nesta página${faixaTxt} — selecione a parte (Autora, Ré 1 ou Ré 2).`,
        impugnacao_laudo:  `📌 Impugnação ao Laudo nesta página${faixaTxt} — selecione a parte (Autora, Ré 1 ou Ré 2).`,
        agravo_peticao:    `📌 Agravo de Petição nesta página${faixaTxt} — selecione a parte (Exequente, Executada, Executada 2 ou Terceiro).`
    };

    if (sugestao.origemSugestao === 'pagina' && contextoPagina.docTipo) {
        const prefixo = contextoPagina.origem === 'favorito'
            ? '⭐ Peça sugerida pelo marcador da página'
            : (contextoPagina.origem === 'geral' ? '✨ Peça sugerida por Peças Gerais' : '✨ Peça sugerida pela página atual');
        mensagem = `${prefixo}: ${contextoPagina.rotulo}${faixaTxt}.`;
        badge.classList.add('extrator-auto-detect-badge--match');
        if (selectDoc) selectDoc.classList.add('is-auto-suggested');
        if (selectDoc?.value === 'custom' && inputCustom) inputCustom.classList.add('is-auto-suggested');
    } else if (sugestao.origemSugestao !== 'pendencia' && msgsAmbiguidade[contextoPagina.ambiguidade]) {
        mensagem = msgsAmbiguidade[contextoPagina.ambiguidade];
        badge.classList.add('extrator-auto-detect-badge--ambiguous');
        if (selectDoc) selectDoc.classList.add('is-needs-selection');
    } else if (sugestao.origemSugestao === 'pendencia' && _ehConflitoComPendencia(sugestao.docTipo, contextoPagina)) {
        const nomePendente = _resolverNomePecaSeguro(sugestao.docTipo, sugestao.docLabel);
        mensagem = `ℹ️ Fechando marcação pendente de ${nomePendente}. Esta página pertence a ${contextoPagina.rotulo}${faixaTxt} — altere a peça caso deseje iniciar outra.`;
        badge.classList.add('extrator-auto-detect-badge--conflict');
    }

    if (!mensagem) return;
    badge.textContent = mensagem;
    badge.hidden = false;
    if (popup) popup.setAttribute('aria-describedby', 'extrator-auto-detect-badge');
}

function _aplicarSugestaoNoModalExtrator(paginaAlvo) {
    _fronteiraEditadaManualmente = false;

    const contextoPagina = (window.PecaContextManager && typeof PecaContextManager.obterSugestaoExtratorParaPagina === 'function')
        ? PecaContextManager.obterSugestaoExtratorParaPagina(paginaAlvo)
        : null;

    const ultimoTopicoFallback = (Array.isArray(topicos) && topicos.length > 0)
        ? topicos[topicos.length - 1].id
        : null;

    const sugestao = window.GeneralPinsManager
        ? GeneralPinsManager.consumirSugestaoProximaMarcacao(topicos, contextoPagina?.docTipo || null, contextoPagina?.docLabel || null)
        : {
            destinoId: ultimoTopicoFallback,
            docTipo: contextoPagina?.docTipo || null,
            docLabel: contextoPagina?.docLabel || null,
            fronteira: 'inicio',
            origemSugestao: contextoPagina?.docTipo ? 'pagina' : 'padrao',
            origemDestino: ultimoTopicoFallback ? 'ultimo_topico' : 'geral_fallback'
        };

    DropdownManager.renderizar(
        'extrator-topic-select',
        topicos,
        sugestao.destinoId,
        null,
        {
            placeholder: 'Selecione o Destino...',
            fixosNoTopo: window.GeneralPinsManager ? [GeneralPinsManager.VIRTUAL_TOPIC] : []
        }
    );

    const destinoHint = document.getElementById('extrator-destino-hint');
    if (destinoHint) {
        if (sugestao.origemDestino === 'ultimo_topico') {
            destinoHint.textContent = '(aba mais à esquerda)';
            destinoHint.hidden = false;
        } else {
            destinoHint.textContent = '';
            destinoHint.hidden = true;
        }
    }

    const selectDoc = document.getElementById('extrator-doc-select');
    const inputCustom = document.getElementById('extrator-doc-custom');
    const selectFronteira = document.getElementById('extrator-fronteira-select');
    const exigeEscolhaManual = sugestao.origemSugestao !== 'pendencia' && Boolean(contextoPagina?.ambiguidade);

    if (selectDoc) {
        if (sugestao.docTipo) {
            const existeOpcaoPadrao = sugestao.docTipo !== 'custom' &&
                Array.from(selectDoc.options).some(opt => opt.value === sugestao.docTipo);
            if (existeOpcaoPadrao) {
                selectDoc.value = sugestao.docTipo;
                if (inputCustom) {
                    inputCustom.setAttribute('hidden', '');
                    inputCustom.value = '';
                }
            } else if (sugestao.docLabel && inputCustom) {
                selectDoc.value = 'custom';
                inputCustom.removeAttribute('hidden');
                inputCustom.value = sugestao.docLabel;
            }
        } else if (exigeEscolhaManual) {
            // Ambiguidade detectada: placeholder neutro bloqueia gravação acidental como Sentença
            selectDoc.value = '';
            if (inputCustom) {
                inputCustom.setAttribute('hidden', '');
                inputCustom.value = '';
            }
        } else {
            // Fora de peças conhecidas: preserva padrão histórico ('sentenca')
            const possuiSentenca = Array.from(selectDoc.options).some(opt => opt.value === 'sentenca');
            const primeiraValida = Array.from(selectDoc.options).find(opt => opt.value !== '')?.value || '';
            selectDoc.value = possuiSentenca ? 'sentenca' : primeiraValida;
            if (inputCustom) {
                inputCustom.setAttribute('hidden', '');
                inputCustom.value = '';
            }
        }
    }

    if (selectFronteira) {
        selectFronteira.value = sugestao.fronteira || 'inicio';
    }

    _atualizarBannerAutoDeteccaoExtrator(sugestao, contextoPagina);
    _atualizarFeedbackTrechoExtrator();

    // Direciona initialFocus apenas em ambiguidade ou detecção/pendência; preserva padrão do JurisBackdrop no caso neutro
    const initialFocus = exigeEscolhaManual
        ? '#extrator-doc-select'
        : ((sugestao.origemSugestao === 'pagina' || sugestao.origemSugestao === 'pendencia')
            ? '#btn-extrator-confirmar'
            : undefined);

    const extratorPopup = document.getElementById('extrator-wizard-popup');
    if (extratorPopup) extratorPopup.style.display = 'flex';
    if (window.JurisBackdrop) {
        window.JurisBackdrop.open({
            id: 'extrator-wizard',
            backdropEl: '#extrator-modal-backdrop',
            modalEl: extratorPopup,
            ...(initialFocus ? { initialFocus } : {}),
            onClose: () => cancelarMarcadorExtracao()
        });
    } else {
        const bk = document.getElementById('extrator-modal-backdrop');
        if (bk) bk.style.display = 'block';
        if (initialFocus) {
            const alvoFoco = document.querySelector(initialFocus);
            if (alvoFoco) requestAnimationFrame(() => alvoFoco.focus({ preventScroll: true }));
        }
    }
}

document.addEventListener('DOMContentLoaded', () => {
    const selectDoc = document.getElementById('extrator-doc-select');
    const inputCustom = document.getElementById('extrator-doc-custom');
    const selectFronteira = document.getElementById('extrator-fronteira-select');
    const selectTopico = document.getElementById('extrator-topic-select');

    if (selectDoc) {
        selectDoc.addEventListener('change', (e) => {
            _limparBannerAutoDeteccaoExtrator();
            if (inputCustom) {
                if (e.target.value === 'custom') {
                    inputCustom.removeAttribute('hidden');
                    requestAnimationFrame(() => inputCustom.focus());
                } else {
                    inputCustom.setAttribute('hidden', '');
                    inputCustom.value = '';
                }
            }
            _recalcularFronteiraAutomaticaExtrator();
            _atualizarFeedbackTrechoExtrator();
        });
    }
    if (inputCustom) {
        inputCustom.addEventListener('input', () => {
            inputCustom.classList.remove('is-auto-suggested');
            _recalcularFronteiraAutomaticaExtrator();
            _atualizarFeedbackTrechoExtrator();
        });
    }
    if (selectFronteira) {
        selectFronteira.addEventListener('change', () => {
            _fronteiraEditadaManualmente = true;
            _atualizarFeedbackTrechoExtrator();
        });
    }
    if (selectTopico) {
        selectTopico.addEventListener('change', () => {
            const destinoHint = document.getElementById('extrator-destino-hint');
            if (destinoHint) {
                destinoHint.textContent = '';
                destinoHint.hidden = true;
            }
            _recalcularFronteiraAutomaticaExtrator();
            _atualizarFeedbackTrechoExtrator();
        });
    }
});

window.iniciarMarcadorExtracao = function() {
    if (window.PdfDrawingManager && PdfDrawingManager.isAtivo()) {
        PdfDrawingManager.desativar();
    }
    if (!window.PdfEngine || !PdfEngine.getPdfDoc()) {
        exibirToast('Carregue um PDF primeiro.', 'aviso'); return;
    }
    if (modoRecorteAtivo) desativarOverlayRecorte();

    modoExtratorAtivo = true;
    document.body.classList.add('modo-extrator-ativo');

    const r = document.getElementById('pdf-container').getBoundingClientRect();
    overlay.style.cssText = `position:fixed; left:${r.left}px; top:${r.top}px; width:${r.width}px; height:${r.height}px; display:block;`;

    exibirToast('Clique na linha do PDF onde o texto começa ou termina.', 'info');
};

window.salvarMarcadorExtracao = function() {
    const destinoId = document.getElementById('extrator-topic-select').value;
    if (!destinoId) {
        exibirToast('Selecione "Peças Gerais" ou um Tópico Recursal.', 'aviso');
        return;
    }

    const selectDocEl = document.getElementById('extrator-doc-select');
    const selectValue = selectDocEl.value;
    if (!selectValue) {
        exibirToast('Selecione a peça processual antes de fixar o alfinete.', 'aviso');
        selectDocEl.focus();
        return;
    }
    const fronteiraSelectVal = document.getElementById('extrator-fronteira-select').value;
    const isFimParcial = fronteiraSelectVal === 'fim_parcial';
    const fronteira = isFimParcial ? 'fim' : fronteiraSelectVal;

    let docTipo = selectValue;
    let docLabel = null;
    let slugBaseCustom = '';

    if (selectValue === 'custom') {
        const rawInput = document.getElementById('extrator-doc-custom')?.value.replace(/\s+/g, ' ').trim() || '';
        slugBaseCustom = _normalizarChaveComparacao(rawInput);
        const gerado = window.JurisPecas?.gerarDocTipoCustom
            ? JurisPecas.gerarDocTipoCustom(rawInput)
            : (slugBaseCustom.length >= 2 ? `custom_${slugBaseCustom}` : null);
        if (rawInput.length < 3 || !gerado) {
            exibirToast('Digite um nome válido (mínimo 3 caracteres com letras ou números).', 'aviso');
            return;
        }
        docTipo = gerado;
        docLabel = rawInput;
    }

    const isGeral = Boolean(window.GeneralPinsManager && destinoId === GeneralPinsManager.GENERAL_ID);
    const topicoDestino = isGeral ? null : topicos.find(t => t.id === destinoId);
    if (!isGeral && !topicoDestino) {
        exibirToast('Tópico de destino não encontrado.', 'erro');
        return;
    }

    const marcosAtuais = isGeral
        ? GeneralPinsManager.getMarcos()
        : (topicoDestino.marcosExtracao || []);

    // Guarda real de colisão contra peças padrão (evita fragmentação entre custom_* e chaves canônicas).
    // Preserva retrocompatibilidade: se já existir marcação legada com o mesmo docTipo custom_* no destino,
    // permite salvar normalmente para não bloquear fechamento de trechos abertos em backups antigos.
    if (selectValue === 'custom') {
        const jaExisteLegado = marcosAtuais.some(m => m.docTipo === docTipo);
        if (!jaExisteLegado) {
            const opcaoPadrao = Array.from(selectDocEl.options).find(opt => {
                if (!opt.value || opt.value === 'custom') return false;
                const valNorm = _normalizarChaveComparacao(opt.value);
                const labelNorm = _normalizarChaveComparacao(opt.textContent);
                const nomeSSOT = window.JurisPecas?.DOC_NOMES?.[opt.value]
                    ? _normalizarChaveComparacao(window.JurisPecas.DOC_NOMES[opt.value])
                    : '';
                return valNorm === slugBaseCustom || labelNorm === slugBaseCustom || nomeSSOT === slugBaseCustom;
            });

            if (opcaoPadrao) {
                selectDocEl.value = opcaoPadrao.value;
                const inputCustom = document.getElementById('extrator-doc-custom');
                if (inputCustom) {
                    inputCustom.setAttribute('hidden', '');
                    inputCustom.value = '';
                }
                _atualizarFeedbackTrechoExtrator();
                exibirToast(
                    `Peça já disponível na lista padrão ("${opcaoPadrao.textContent.trim()}"). Selecionada automaticamente — clique em Fixar Alfinete para confirmar.`,
                    'aviso'
                );
                return;
            }
        }
    }

    const resolucao = window.JurisPecas
        ? JurisPecas.resolverProximoSegmento(marcosAtuais, docTipo, fronteira)
        : { segmento: 1, ordemVisual: 1, acao: 'novo_trecho', aguardandoContinuacao: false, temSegmentoPosteriorFechado: false };

    // Fix A1: trava de confirmação contra reincorporação acidental de miolo omitido
    if (fronteira === 'fim' && !isFimParcial && resolucao.acao === 'substituir_fim' && resolucao.aguardandoContinuacao) {
        const confirmarUnificacao = confirm(
            'Esta peça está em pausa aguardando um novo trecho.\n\n' +
            'Salvar um "Marco de Fim (Encerrar)" agora substituirá o Fim Parcial e tornará a extração contínua, incluindo todo o conteúdo intermediário.\n\n' +
            'Deseja substituir o Fim Parcial mesmo assim?\n(Para pular o miolo, clique em Cancelar e selecione "Marco de Início".)'
        );
        if (!confirmarUnificacao) return;
    }

    const payload = { ...extratorTempState, docTipo, fronteira, segmento: resolucao.segmento };
    if (isFimParcial && !resolucao.temSegmentoPosteriorFechado) {
        payload.continua = true;
    }
    if (docLabel) payload.docLabel = docLabel;

    let continuaEfetiva = false;

    if (isGeral) {
        continuaEfetiva = Boolean(GeneralPinsManager.salvarMarco(payload));
        GeneralPinsManager.registrarUltimoMarcoSalvo(destinoId, docTipo, docLabel, fronteira, continuaEfetiva);

        // 1. Sincroniza Favoritos ANTES da reconciliação (evita acoplamento circular e duplo paint)
        const favAuto = window.FavoritosPanelManager?.sincronizarComAlfinete
            ? window.FavoritosPanelManager.sincronizarComAlfinete(docTipo, {
                forcarReativacao: true,
                atualizarUI: false
            })
            : null;

        // 2. Reconcilia intervalos e realiza 1 única atualização visual dos FABs + Estrela
        const resultadoCruzamento = window.PecaContextManager
            ? window.PecaContextManager.reconciliarRecursosComAlfinete({ docTipoFoco: docTipo })
            : null;

        // Garante pintura do badge da estrela mesmo se _intervalos não tiver mudado
        if (favAuto && (favAuto.acao === 'criado' || favAuto.acao === 'atualizado') && !resultadoCruzamento?.atualizouIntervalo) {
            window.FavoritosPanelManager?.atualizarBotaoEstrela?.();
        }

        cancelarMarcadorExtracao();

        if (continuaEfetiva) {
            exibirToast(`Fim parcial do Trecho ${resolucao.ordemVisual} salvo! Clique no Alfinete onde inicia o Trecho ${resolucao.ordemVisual + 1}.`, 'info');
        } else if (resultadoCruzamento && Array.isArray(resultadoCruzamento.preenchidos) && resultadoCruzamento.preenchidos.length > 0) {
            const resumo = resultadoCruzamento.preenchidos
                .map(info => `${info.rotulo} (fl. ${info.page})`)
                .join(', ');
            exibirToast(`Marco de ${fronteira} salvo! Atalho(s) definido(s): ${resumo}.`, 'sucesso');
        } else if (favAuto && favAuto.acao === 'criado' && favAuto.item) {
            const avisoOutro = favAuto.alertaManualOutraPagina
                ? ` (mantido marcador manual "${favAuto.alertaManualOutraPagina.nome}" na fl. ${favAuto.alertaManualOutraPagina.rotulo})`
                : '';
            exibirToast(`Marco de ${fronteira} salvo! "${favAuto.item.nome}" (fl. ${favAuto.item.rotulo}) incluído nos Favoritos ⭐${avisoOutro}.`, 'sucesso');
        } else if (favAuto && favAuto.acao === 'atualizado' && favAuto.item) {
            exibirToast(`Marco de ${fronteira} salvo! Favorito "${favAuto.item.nome}" atualizado para fl. ${favAuto.item.rotulo} ⭐.`, 'sucesso');
        } else {
            exibirToast(`Marco de ${fronteira}${resolucao.ordemVisual > 1 ? ` (Trecho ${resolucao.ordemVisual})` : ''} salvo em "Peças Gerais"!`, 'sucesso');
        }
    } else {
        if (!topicoDestino.marcosExtracao) topicoDestino.marcosExtracao = [];
        topicoDestino.marcosExtracao = topicoDestino.marcosExtracao.filter(
            m => !(m.docTipo === docTipo && (m.segmento || 1) === resolucao.segmento && m.fronteira === fronteira)
        );
        topicoDestino.marcosExtracao.push(payload);

        // Fix A2: normaliza a invariante continua nos marcos do tópico
        if (window.JurisPecas && typeof JurisPecas.normalizarContinua === 'function') {
            JurisPecas.normalizarContinua(topicoDestino.marcosExtracao, docTipo);
        }
        continuaEfetiva = Boolean(payload.continua);

        if (window.GeneralPinsManager) {
            GeneralPinsManager.registrarUltimoMarcoSalvo(destinoId, docTipo, docLabel, fronteira, continuaEfetiva);
        }
        cancelarMarcadorExtracao();

        const msg = continuaEfetiva
            ? `Fim parcial do Trecho ${resolucao.ordemVisual} salvo! Marque o início do Trecho ${resolucao.ordemVisual + 1} quando pronto.`
            : `Marco de ${fronteira}${resolucao.ordemVisual > 1 ? ` (Trecho ${resolucao.ordemVisual})` : ''} definido com sucesso!`;
        exibirToast(msg, continuaEfetiva ? 'info' : 'sucesso');
    }

    if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
    if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();

    // Valida o botão imediatamente após salvar um novo marco
    if (window.atualizarStatusBotaoExtrator) window.atualizarStatusBotaoExtrator();
};

window.cancelarMarcadorExtracao = function() {
    const popup = document.getElementById('extrator-wizard-popup');
    if (popup) popup.style.display = 'none';
    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('extrator-wizard');
    } else {
        const bk = document.getElementById('extrator-modal-backdrop');
        if (bk) bk.style.display = 'none';
    }

    const inputCustom = document.getElementById('extrator-doc-custom');
    if (inputCustom) {
        inputCustom.setAttribute('hidden', '');
        inputCustom.value = '';
    }
    _fronteiraEditadaManualmente = false;
    _limparBannerAutoDeteccaoExtrator();

    const destinoHint = document.getElementById('extrator-destino-hint');
    if (destinoHint) {
        destinoHint.textContent = '';
        destinoHint.hidden = true;
    }

    const selectFronteira = document.getElementById('extrator-fronteira-select');
    if (selectFronteira) selectFronteira.value = 'inicio';

    const selectDoc = document.getElementById('extrator-doc-select');
    if (selectDoc) {
        const possuiSentenca = Array.from(selectDoc.options).some(opt => opt.value === 'sentenca');
        const primeiraValida = Array.from(selectDoc.options).find(opt => opt.value !== '')?.value || '';
        selectDoc.value = possuiSentenca ? 'sentenca' : primeiraValida;
    }

    const statusBox = document.getElementById('extrator-trecho-status');
    if (statusBox) {
        statusBox.hidden = true;
        statusBox.textContent = '';
        statusBox.classList.remove('extrator-trecho-status--danger');
    }

    extratorTempState = null;
    modoExtratorAtivo = false;
    document.body.classList.remove('modo-extrator-ativo');
    if (!modoRecorteAtivo) overlay.style.display = 'none';
};

/* ================================================
   DISPATCHER DE EVENTOS DO OVERLAY (RECORTE E EXTRATOR)
   ================================================ */

overlay.addEventListener('mousedown', function (e) {
    if (modoExtratorAtivo) {
        const rect = overlay.getBoundingClientRect();
        let targetContainer = null, localY = 0;
        
        document.querySelectorAll('.pdf-page-container').forEach(container => {
            const r = container.getBoundingClientRect();
            if (e.clientY >= r.top && e.clientY <= r.bottom) {
                targetContainer = container;
                localY = e.clientY - r.top; 
            }
        });

        if (!targetContainer) return;

        const paginaAlvo = parseInt(targetContainer.dataset.pageNumber, 10);
        const viewState = (window.PdfEngine && typeof PdfEngine.getPageViewState === 'function')
            ? PdfEngine.getPageViewState(paginaAlvo)
            : { zoom: 1.0, rotation: 0 };

        if (viewState.rotation !== 0) {
            exibirToast('Restaure a rotação desta página para 0° antes de marcar o alfinete de extração.', 'aviso');
            return;
        }

        extratorTempState = {
            pagina: paginaAlvo,
            offsetY: localY / viewState.zoom
        };

        modoExtratorAtivo = false;
        document.body.classList.remove('modo-extrator-ativo');
        overlay.style.display = 'none';

        _aplicarSugestaoNoModalExtrator(paginaAlvo);
        return; // Early return bloqueia a execução do Recorte
    }

    const rect = overlay.getBoundingClientRect();
    startX = e.clientX - rect.left;
    startY = e.clientY - rect.top;

    if (cropBox) cropBox.remove();
    cropBox = document.createElement('div');
    cropBox.id = 'crop-box';
    cropBox.style.cssText = `left:${startX}px; top:${startY}px; width:0; height:0;`;
    overlay.appendChild(cropBox);
});

overlay.addEventListener('mousemove', function (e) {
    if (!cropBox) return;
    const rect = overlay.getBoundingClientRect();
    const curX = e.clientX - rect.left;
    const curY = e.clientY - rect.top;
    cropBox.style.width  = Math.abs(curX - startX) + 'px';
    cropBox.style.height = Math.abs(curY - startY) + 'px';
    cropBox.style.left   = Math.min(startX, curX)  + 'px';
    cropBox.style.top    = Math.min(startY, curY)  + 'px';
});

overlay.addEventListener('mouseup', function (e) {
    if (!cropBox) return;

    const cropW = parseFloat(cropBox.style.width);
    const cropH = parseFloat(cropBox.style.height);

    if (cropW < 5 || cropH < 5) {
        cropBox.remove();
        cropBox = null;
        return;
    }

    const overlayRect = overlay.getBoundingClientRect();
    const cropLeft = parseFloat(cropBox.style.left) + overlayRect.left;
    const cropTop  = parseFloat(cropBox.style.top)  + overlayRect.top;

    const cropCenterX = cropLeft + cropW / 2;
    const cropCenterY = cropTop  + cropH / 2;

    let targetContainer = null;
    document.querySelectorAll('.pdf-page-container').forEach(container => {
        const r = container.getBoundingClientRect();
        if (cropCenterX >= r.left && cropCenterX <= r.right &&
            cropCenterY >= r.top  && cropCenterY <= r.bottom) {
            targetContainer = container;
        }
    });

    if (!targetContainer) {
        cropBox.remove();
        cropBox = null;
        exibirToast('Selecione uma área dentro de uma página do documento.', 'aviso');
        // CORREÇÃO: Removido desativarOverlayRecorte() para não quebrar o fluxo.
        return;
    }

    const canvas = targetContainer.querySelector('canvas');
    if (!canvas) {
        cropBox.remove();
        cropBox = null;
        exibirToast('Página ainda sendo renderizada. Aguarde um instante e tente novamente.', 'aviso');
        return;
    }

    const canvasRect = canvas.getBoundingClientRect();
    const relX = cropLeft - canvasRect.left;
    const relY = cropTop  - canvasRect.top;

    const srcX = Math.max(0, relX);
    const srcY = Math.max(0, relY);
    const srcW = Math.min(cropW - Math.max(0, -relX), canvasRect.width  - srcX);
    const srcH = Math.min(cropH - Math.max(0, -relY), canvasRect.height - srcY);

    if (srcW <= 0 || srcH <= 0) {
        cropBox.remove();
        cropBox = null;
        exibirToast('Selecione uma área dentro da página do documento.', 'aviso');
        // CORREÇÃO: Removido desativarOverlayRecorte() para não quebrar o fluxo.
        return;
    }

    // --- CAPTURA DE COORDENADAS PARA O CRACHÁ (ESPAÇO CANÔNICO) ---
    const containerRect = targetContainer.getBoundingClientRect();
    const paginaRecorte = parseInt(targetContainer.dataset.pageNumber, 10);
    const rawCropRect = {
        top: cropTop - containerRect.top,
        left: cropLeft - containerRect.left,
        width: cropW,
        height: cropH
    };
    const normalizedCropRect = (window.PdfEngine && typeof PdfEngine.normalizarRectParaBase === 'function')
        ? PdfEngine.normalizarRectParaBase(paginaRecorte, rawCropRect)
        : rawCropRect;

    _tempHighlightState.rects = [normalizedCropRect];
    _tempHighlightState.paginaFisica = paginaRecorte;
    // --------------------------------------------------------------

    // Normaliza a resolução de saída do recorte para impedir inflação do JSON em zoom alto
    const MAX_CROP_SIDE = 1600;
    const scaleX = canvas.width  / canvasRect.width;
    const scaleY = canvas.height / canvasRect.height;

    const srcPxX = Math.round(srcX * scaleX);
    const srcPxY = Math.round(srcY * scaleY);
    const srcPxW = Math.max(1, Math.round(srcW * scaleX));
    const srcPxH = Math.max(1, Math.round(srcH * scaleY));

    const maxSide = Math.max(srcPxW, srcPxH);
    const downscale = maxSide > MAX_CROP_SIDE ? (MAX_CROP_SIDE / maxSide) : 1;

    const recorteCanvas = document.createElement('canvas');
    recorteCanvas.width  = Math.max(1, Math.round(srcPxW * downscale));
    recorteCanvas.height = Math.max(1, Math.round(srcPxH * downscale));

    try {
        const recorteCtx = recorteCanvas.getContext('2d');
        recorteCtx.imageSmoothingEnabled = true;
        recorteCtx.imageSmoothingQuality = 'high';
        recorteCtx.drawImage(
            canvas,
            srcPxX, srcPxY, srcPxW, srcPxH,
            0, 0, recorteCanvas.width, recorteCanvas.height
        );
        const blocosCensurados = window.RedactionManager
            ? window.RedactionManager.aplicarCensuraEmRecorteCanvas(recorteCtx, paginaRecorte, {
                srcX, srcY, srcW, srcH,
                outW: recorteCanvas.width,
                outH: recorteCanvas.height
            })
            : 0;
        const imageDataUrl = recorteCanvas.toDataURL('image/png');
        if (blocosCensurados > 0) {
            exibirToast('Tarja de censura aplicada permanentemente sobre a área recortada.', 'info');
        }

        currentPage = parseInt(targetContainer.dataset.pageNumber);

        _wizardImagemCapturada = imageDataUrl;
        abrirConfirmacaoRecorteWizard();
    } catch (err) {
        console.error('Erro ao processar recorte:', err);
        exibirToast('Erro ao processar o recorte. Tente novamente.', 'erro');
    }

    cropBox.remove();
    cropBox = null;
    desativarOverlayRecorte();
});

/* ================================================
   ATALHOS DE TECLADO E ACESSIBILIDADE
   ================================================ */
document.addEventListener('keydown', function(e) {
    if (e.key !== 'Escape' || e.defaultPrevented || e.repeat || e.isComposing) return;
    if (modoRecorteAtivo) {
        e.preventDefault();
        e.stopPropagation();
        if (cropBox) {
            cropBox.remove();
            cropBox = null;
        }
        cancelarRecorteWizard();
        exibirToast('Recorte cancelado.', 'info');
    } else if (modoExtratorAtivo) {
        e.preventDefault();
        e.stopPropagation();
        cancelarMarcadorExtracao();
        exibirToast('Marcação de extração cancelada.', 'info');
    }
});

/* ================================================
   MÓDULO: GERADOR DE CONTEXTO ESTRUTURADO (IA)
   ================================================ */

// Função utilitária de Debounce para proteger o Main Thread
function _debounce(func, wait) {
    let timeout;
    return function(...args) {
        clearTimeout(timeout);
        timeout = setTimeout(() => func.apply(this, args), wait);
    };
}

/* ========================================================
   SUBMÓDULO: OCULTADOR RÁPIDO + RADAR DE FREQUÊNCIA (LGPD)
   Arquitetura em 2 camadas: Engine Pura + UI Controller
   ======================================================== */
window.QuickRedactManager = (function() {
    // Marcador inline semântico (sem quebras de linha para não corromper listas Markdown/XML)
    const MARCADOR_INLINE_LGPD = '[DADO PESSOAL OCULTADO - LGPD]';
    
    const CAMPOS_ALVO = [
        'ctx-diretrizes',
        'ctx-minuta-anterior',
        'ctx-rascunho-ia',
        'ctx-teor-sentenca',
        'ctx-teor-recurso',
        'ctx-teor-outras'
    ];

    const CAMPOS_EDITAVEIS = [
        'ctx-minuta-anterior',
        'ctx-rascunho-ia',
        'ctx-teor-sentenca',
        'ctx-teor-recurso',
        'ctx-teor-outras'
    ];

    // Estado interno de sessão da UI
    let _sugestoesAtuais = [];
    let _snapshotsOriginais = new Map(); // Permite reverter (Undo) caso o usuário remova um chip
    let _eventosBlurRegistrados = false;
    let _radarTimer = null;

    // ─── CAMADA 1: ENGINE PURA E PERSISTÊNCIA (SAFE FOR BACKGROUND EXPORT) ───

    function _obterChaveStorage() {
        const tagDom = document.getElementById('tag-numero-processo');
        const numProc = tagDom && tagDom.textContent.trim() ? tagDom.textContent.trim() : 'padrao';
        return `juris_quick_redact_${numProc}`;
    }

    function obterTermos() {
        try {
            const raw = sessionStorage.getItem(_obterChaveStorage());
            const parsed = raw ? JSON.parse(raw) : [];
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    }

    function _salvarTermos(lista) {
        try {
            sessionStorage.setItem(_obterChaveStorage(), JSON.stringify(lista));
        } catch (e) {
            console.warn('[QuickRedactManager] Falha ao salvar no sessionStorage:', e);
        }
    }

    function _escapeRegExp(str) {
        return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    /**
     * Compila todos os termos ativos em uma ÚNICA Expressão Regular de alternância (termo1|termo2).
     * Ordena do mais longo para o mais curto para garantir que termos compostos tenham precedência.
     * Complexidade de execução: 1 única passagem O(N) sobre o texto!
     */
    function _compilarRegexUnificada(listaTermos) {
        const validos = (listaTermos || [])
            .map(t => String(t).trim())
            .filter(t => t.length >= 2);
            
        if (validos.length === 0) return null;

        const ordenados = [...validos].sort((a, b) => b.length - a.length);
        const padraoAlternancia = ordenados.map(_escapeRegExp).join('|');
        return new RegExp(`(${padraoAlternancia})`, 'gi');
    }

    /**
     * Função pura de sanitização de texto.
     * Pode ser invocada tanto pelo modal quanto pelo ExportManager em background.
     */
    function sanitizarString(texto) {
        if (!texto || typeof texto !== 'string') return '';
        let resultado = texto;
        const regexUnificada = _compilarRegexUnificada(obterTermos());
        if (regexUnificada) {
            resultado = resultado.replace(regexUnificada, MARCADOR_INLINE_LGPD);
        }
        if (window.RedactionManager && typeof window.RedactionManager.sanitizarTextoGlobal === 'function') {
            resultado = window.RedactionManager.sanitizarTextoGlobal(resultado);
        }
        return resultado;
    }

    // ─── CAMADA 2: SINCRONIZAÇÃO DE DOM E SNAPSHOTS (REVERSIBILIDADE) ───

    function _atualizarSnapshotBaseSeNecessario(idCampo, valorAtual) {
        if (!_snapshotsOriginais.has(idCampo)) {
            _snapshotsOriginais.set(idCampo, valorAtual);
        }
    }

    function aplicarNosCamposDoModal(restaurarSnapshots = false) {
        const regexUnificada = _compilarRegexUnificada(obterTermos());
        let totalOcorrencias = 0;
        let houveMutacao = false;

        CAMPOS_ALVO.forEach(id => {
            const el = document.getElementById(id);
            if (!el) return;

            let textoBase = el.value || '';
            if (restaurarSnapshots && _snapshotsOriginais.has(id)) {
                textoBase = _snapshotsOriginais.get(id);
            }

            if (!textoBase) return;

            let novoTexto = textoBase;
            if (regexUnificada) {
                const matches = textoBase.match(regexUnificada);
                if (matches) {
                    totalOcorrencias += matches.length;
                    novoTexto = textoBase.replace(regexUnificada, MARCADOR_INLINE_LGPD);
                }
            }

            if (el.value !== novoTexto) {
                el.value = novoTexto;
                houveMutacao = true;
            }
        });

        if (houveMutacao) {
            window.salvarRascunhoContextoDebounced?.();
        }
        return totalOcorrencias;
    }

    // ─── CAMADA 3: RADAR DE SUGESTÕES ASSÍNCRONO (MAIN THREAD SAFE) ───

    function agendarRadarAssincrono() {
        if (_radarTimer) clearTimeout(_radarTimer);
        const runner = () => analisarESugerir();
        if (typeof window.requestIdleCallback === 'function') {
            _radarTimer = setTimeout(() => window.requestIdleCallback(runner, { timeout: 300 }), 30);
        } else {
            _radarTimer = setTimeout(runner, 50);
        }
    }

    function analisarESugerir() {
        const textoConsolidado = CAMPOS_ALVO.map(id => {
            const el = document.getElementById(id);
            return el && el.value ? el.value : '';
        }).join('\n');

        if (!textoConsolidado.trim()) {
            _sugestoesAtuais = [];
            _renderizarSugestoesDOM();
            return;
        }

        const termosJaSalvos = new Set(obterTermos().map(t => t.toLowerCase()));
        const mapaCandidatos = new Map();

        const registrarCandidato = (valorBruto, isCritico = false) => {
            const limpo = valorBruto.trim().replace(/^[.,;:-]+|[.,;:-]+$/g, '');
            if (limpo.length < 4) return;
            const chave = limpo.toLowerCase();
            if (termosJaSalvos.has(chave)) return;

            if (!mapaCandidatos.has(chave)) {
                mapaCandidatos.set(chave, { termo: limpo, count: 1, critico: isCritico });
            } else {
                const item = mapaCandidatos.get(chave);
                item.count += 1;
                if (isCritico) item.critico = true;
            }
        };

        const regexCPF = /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g;
        const regexCNPJ = /\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g;
        const regexTel = /(?:\(\d{2}\)\s*|\b\d{2}\s+)9?\d{4}[-.\s]?\d{4}\b|\b9\d{4}-\d{4}\b/g;
        const regexEmail = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

        (textoConsolidado.match(regexCPF) || []).forEach(m => registrarCandidato(m, true));
        (textoConsolidado.match(regexCNPJ) || []).forEach(m => registrarCandidato(m, true));
        (textoConsolidado.match(regexTel) || []).forEach(m => registrarCandidato(m, true));
        (textoConsolidado.match(regexEmail) || []).forEach(m => registrarCandidato(m, true));

        const textoSemRuidoProcessual = textoConsolidado
            .replace(/\[(?:DADO PESSOAL OCULTADO|TRECHO ANONIMIZADO) - LGPD\]/g, ' ')
            .replace(/\b(?:id|fl|fls|pág|pag|chk|art|inc|lei|proc|processo)[.\s:-]*[a-z0-9_.-]+/gi, ' ')
            .replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, ' ')
            .replace(/R\$\s*[\d.,]+/gi, ' ');

        const regexAlfanumerico = /\b(?=[A-Za-z0-9.-]*\d)[A-Za-z0-9][A-Za-z0-9.-]{4,17}\b/g;
        const tokens = textoSemRuidoProcessual.match(regexAlfanumerico) || [];

        tokens.forEach(token => {
            if (/^(19|20)\d{2}$/.test(token)) return; 
            if (/^\d{1,3}(\.\d{3})*,\d{2}$/.test(token)) return;
            registrarCandidato(token, false);
        });

        _sugestoesAtuais = Array.from(mapaCandidatos.values())
            .filter(item => item.critico || item.count >= 2)
            .sort((a, b) => (b.critico - a.critico) || (b.count - a.count))
            .slice(0, 10);

        _renderizarSugestoesDOM();
    }

    // ─── CAMADA 4: RENDERIZAÇÃO SEGURA DE DOM (ZERO INNERHTML / ANTI-XSS) ───

    function _renderizarSugestoesDOM() {
        const box = document.getElementById('box-sugestoes-lgpd');
        const container = document.getElementById('lista-sugestoes-lgpd');
        if (!box || !container) return;

        container.replaceChildren(); 

        if (!_sugestoesAtuais || _sugestoesAtuais.length === 0) {
            box.classList.remove('has-suggestions');
            return;
        }

        box.classList.add('has-suggestions');
        const fragment = document.createDocumentFragment();

        _sugestoesAtuais.forEach((item, idx) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'suggestion-chip';
            btn.title = 'Clique para ocultar todas as ocorrências deste termo';

            const spanTexto = document.createElement('span');
            spanTexto.textContent = `+ ${item.termo}`;

            const spanCount = document.createElement('span');
            spanCount.className = 'sug-count';
            spanCount.textContent = `${item.count}x`;

            btn.appendChild(spanTexto);
            btn.appendChild(spanCount);
            btn.addEventListener('click', () => aprovarSugestao(idx));

            fragment.appendChild(btn);
        });

        container.appendChild(fragment);
    }

    function renderizarChipsDOM() {
        const container = document.getElementById('lista-chips-lgpd');
        if (!container) return;

        container.replaceChildren();
        const termos = obterTermos();
        if (termos.length === 0) return;

        const fragment = document.createDocumentFragment();

        termos.forEach((termo, idx) => {
            const chip = document.createElement('span');
            chip.className = 'redact-chip';

            const label = document.createElement('span');
            label.textContent = termo;

            const btnRemove = document.createElement('button');
            btnRemove.type = 'button';
            btnRemove.title = 'Remover termo e restaurar no texto';
            btnRemove.setAttribute('aria-label', `Remover filtro ${termo}`);
            btnRemove.textContent = '×';
            btnRemove.addEventListener('click', () => removerTermo(idx));

            chip.appendChild(label);
            chip.appendChild(btnRemove);
            fragment.appendChild(chip);
        });

        container.appendChild(fragment);
    }

    // ─── CAMADA 5: AÇÕES DO USUÁRIO E CICLO DE VIDA DO MODAL ───

    function _efetivarTermo(valor) {
        const termos = obterTermos();
        if (!termos.some(t => t.toLowerCase() === valor.toLowerCase())) {
            termos.push(valor);
            _salvarTermos(termos);
        }

        renderizarChipsDOM();
        const qtd = aplicarNosCamposDoModal(false);

        if (typeof exibirToast === 'function') {
            exibirToast(qtd > 0 
                ? `"${valor}" ocultado (${qtd} ocorrência(s))!` 
                : `"${valor}" adicionado à blindagem ativa deste processo.`, 'sucesso');
        }
    }

    function aprovarSugestao(idx) {
        const item = _sugestoesAtuais[idx];
        if (!item) return;

        _sugestoesAtuais.splice(idx, 1);
        _renderizarSugestoesDOM();

        _efetivarTermo(item.termo);
    }

    function adicionarTermoInput() {
        const input = document.getElementById('input-termo-curto-lgpd');
        if (!input) return;

        const valor = input.value.trim();
        if (valor.length < 2) {
            if (typeof exibirToast === 'function') exibirToast('Digite pelo menos 2 caracteres para ocultar.', 'aviso');
            return;
        }

        input.value = '';
        _sugestoesAtuais = _sugestoesAtuais.filter(s => s.termo.toLowerCase() !== valor.toLowerCase());
        _renderizarSugestoesDOM();

        _efetivarTermo(valor);
    }

    function removerTermo(index) {
        const termos = obterTermos();
        const removido = termos.splice(index, 1)[0];
        _salvarTermos(termos);

        renderizarChipsDOM();
        aplicarNosCamposDoModal(true);
        agendarRadarAssincrono();

        if (typeof exibirToast === 'function') {
            exibirToast(`Filtro "${removido}" removido e texto restaurado.`, 'info');
        }
    }

    function _registrarListenersDeBlurUmaVez() {
        if (_eventosBlurRegistrados) return;
        CAMPOS_EDITAVEIS.forEach(id => {
            const el = document.getElementById(id);
            if (!el) return;
            el.addEventListener('blur', () => {
                _snapshotsOriginais.set(id, el.value);
                aplicarNosCamposDoModal(false);
                agendarRadarAssincrono();
            });
        });
        _eventosBlurRegistrados = true;
    }

    function inicializarSessaoModal() {
        _snapshotsOriginais.clear();
        CAMPOS_ALVO.forEach(id => {
            const el = document.getElementById(id);
            if (el) _snapshotsOriginais.set(id, el.value || '');
        });

        _registrarListenersDeBlurUmaVez();
        renderizarChipsDOM();
        aplicarNosCamposDoModal(false);
        agendarRadarAssincrono();
    }

    /**
     * Atualiza isoladamente o snapshot bruto de um único campo (ex: 'ctx-diretrizes')
     * e reaplica os filtros LGPD ativos sem corromper os snapshots dos outros 4 campos.
     */
    function ressincronizarCampo(idCampo, valorBrutoOriginal) {
        const el = document.getElementById(idCampo);
        const textoBase = String(valorBrutoOriginal || '');
        _snapshotsOriginais.set(idCampo, textoBase);
        if (!el) return;

        const regexUnificada = _compilarRegexUnificada(obterTermos());
        el.value = regexUnificada ? textoBase.replace(regexUnificada, MARCADOR_INLINE_LGPD) : textoBase;
        agendarRadarAssincrono();
    }

    return {
        inicializarSessaoModal,
        ressincronizarCampo,
        adicionarTermoInput,
        aprovarSugestao,
        removerTermo,
        sanitizarString,
        agendarRadarAssincrono
    };
})();

/* --- NOVA FUNÇÃO DE LIMPEZA MANUAL --- */
window.limparAreaInternaLGPD = function() {
    const elSent = document.getElementById('ctx-teor-sentenca');
    const elRec = document.getElementById('ctx-teor-recurso');
    const elOutras = document.getElementById('ctx-teor-outras');
    const boxOutras = document.getElementById('box-ctx-outras-pecas');

    if (elSent) elSent.value = '';
    if (elRec) elRec.value = '';
    if (elOutras) elOutras.value = '';
    if (boxOutras) boxOutras.style.display = 'none';

    sessionStorage.removeItem('juris_ctx_sentenca');
    sessionStorage.removeItem('juris_ctx_recurso');
    sessionStorage.removeItem('juris_ctx_outras');
    sessionStorage.removeItem('juris_ctx_topico_ref');
    exibirToast('Área restrita limpa.', 'info');
};

/* ========================================================
   MÓDULO: AÇÕES DO HISTÓRICO DA MINUTA (COLAR / LIMPAR SEGURO)
   ======================================================== */

(function initMinutaActions() {
    // 1. CONTRATO DE ACOPLAMENTO DOM (Mapeado via Acessibilidade do index.html)
    const CONFIG = {
        idTextarea: 'ctx-minuta-anterior',
        seletorBtnColar: 'button[aria-label="Colar da área de transferência"]',
        seletorBtnLimpar: 'button[aria-label="Limpar texto atual"]'
    };

    // 2. ESTADO INTERNO
    let _snapshotMinutaAnterior = "";

    // 3. CONTROLADORES (SERVICES)
    window.desfazerLimpezaMinuta = function() {
        const textarea = document.getElementById(CONFIG.idTextarea);
        if (!textarea || !_snapshotMinutaAnterior) {
            console.warn('[Juris Notes] Nada a desfazer ou caixa não encontrada.');
            return;
        }

        // Guarda de segurança contra sobrescrita de novos dados
        if (textarea.value.trim() !== '') {
            const prosseguir = confirm("A caixa já contém texto. Deseja sobrescrevê-lo com o histórico restaurado?");
            if (!prosseguir) return;
        }

        textarea.value = _snapshotMinutaAnterior;
        _snapshotMinutaAnterior = ""; // Invalida snapshot após consumo
        
        window.salvarRascunhoContextoDebounced?.();
        
        if (typeof exibirToast === 'function') exibirToast('Texto restaurado com sucesso.', 'sucesso');
        textarea.focus();
    };

    window.limparMinutaAnterior = function() {
        const textarea = document.getElementById(CONFIG.idTextarea);
        if (!textarea) return;
        
        if (!textarea.value) {
            if (typeof exibirToast === 'function') exibirToast('A caixa já está vazia.', 'info');
            return;
        }

        _snapshotMinutaAnterior = textarea.value;
        textarea.value = '';
        
        window.salvarRascunhoContextoDebounced?.();
        
        // Feedback neutro, sem falsas promessas de atalhos
        if (typeof exibirToast === 'function') exibirToast('Histórico da minuta limpo.', 'aviso');
        textarea.focus();
    };

    window.colarNaMinuta = async function() {
        const textarea = document.getElementById(CONFIG.idTextarea);
        if (!textarea) return;

        try {
            if (!window.isSecureContext || !navigator.clipboard || !navigator.clipboard.readText) {
                throw new Error('Ambiente não seguro ou Clipboard API bloqueada.');
            }

            const textoColado = await navigator.clipboard.readText();
            if (!textoColado) {
                if (typeof exibirToast === 'function') exibirToast('Sua área de transferência está vazia.', 'aviso');
                textarea.focus();
                return;
            }

            textarea.focus();

            const inseriuNativo = document.execCommand('insertText', false, textoColado);

            if (!inseriuNativo) {
                // Trade-off documentado: Em navegadores que bloqueiam execCommand, 
                // o texto será inserido no caret, mas a tela NÃO rolará automaticamente 
                // para acompanhar o fim da colagem. Adoção aceita por limitação de custo arquitetural.
                const start = textarea.selectionStart;
                const end = textarea.selectionEnd;
                textarea.setRangeText(textoColado, start, end, 'end');
            }

            window.salvarRascunhoContextoDebounced?.();
            
            if (window.QuickRedactManager) {
                window.QuickRedactManager.inicializarSessaoModal();
            }
            
            if (typeof exibirToast === 'function') exibirToast('Texto inserido com sucesso.', 'sucesso');

        } catch (err) {
            console.warn('[Juris Notes] Falha controlada no Clipboard:', err);
            textarea.focus();
            if (typeof exibirToast === 'function') exibirToast('Permissão bloqueada. Pressione Ctrl+V para colar.', 'erro');
        }
    };

    // 4. BINDING DETERMINÍSTICO DE EVENTOS (Invocação Imediata)
    const textarea = document.getElementById(CONFIG.idTextarea);
    if (!textarea) return;

    // Busca contextualizada a partir do pai para evitar vazamento de escopo
    const container = textarea.parentElement;
    if (!container) return;

    const btnColar = container.querySelector(CONFIG.seletorBtnColar);
    const btnLimpar = container.querySelector(CONFIG.seletorBtnLimpar);

    if (btnColar) {
        btnColar.removeAttribute('onclick'); // Previne double-fire de marcação suja
        btnColar.addEventListener('click', (e) => { e.preventDefault(); window.colarNaMinuta(); });
    } else {
        console.warn(`[Juris Notes] Setup Falhou: Botão "Colar" não encontrado (${CONFIG.seletorBtnColar}).`);
    }

    if (btnLimpar) {
        btnLimpar.removeAttribute('onclick');
        btnLimpar.addEventListener('click', (e) => { e.preventDefault(); window.limparMinutaAnterior(); });
    } else {
        console.warn(`[Juris Notes] Setup Falhou: Botão "Limpar" não encontrado (${CONFIG.seletorBtnLimpar}).`);
    }
})();

/* --- ATUALIZAÇÃO DO AUTO-SAVE COM INJEÇÃO DE HASH DO PROCESSO E TÓPICO --- */
window.salvarRascunhoContextoDebounced = _debounce(function() {
    try {
        const minuta = document.getElementById('ctx-minuta-anterior')?.value || '';
        const rascunho = document.getElementById('ctx-rascunho-ia')?.value || '';
        const sentenca = document.getElementById('ctx-teor-sentenca')?.value || '';
        const recurso = document.getElementById('ctx-teor-recurso')?.value || '';
        const outras = document.getElementById('ctx-teor-outras')?.value || '';

        const tagProcesso = document.getElementById('tag-numero-processo');
        const numProcesso = tagProcesso ? tagProcesso.textContent.trim() : 'sem-processo';
        const activeTabId = typeof TopicsManager !== 'undefined' ? (TopicsManager.getActiveTabId() || '') : '';

        sessionStorage.setItem('juris_ctx_minuta', minuta);
        sessionStorage.setItem('juris_ctx_rascunho', rascunho);
        sessionStorage.setItem('juris_ctx_sentenca', sentenca);
        sessionStorage.setItem('juris_ctx_recurso', recurso);
        if (outras.trim()) sessionStorage.setItem('juris_ctx_outras', outras);
        else sessionStorage.removeItem('juris_ctx_outras');
        sessionStorage.setItem('juris_ctx_processo_ref', numProcesso);
        sessionStorage.setItem('juris_ctx_topico_ref', activeTabId);
    } catch (e) {
        console.warn('Falha ao acessar sessionStorage:', e);
    }
}, 800);

/* --- CONTROLES DE HIERARQUIA EPISTEMOLÓGICA E AUDITORIA CRÍTICA IA (JN-5.0) --- */
const _FALLBACK_CATEGORIA_INTENCAO = Object.freeze({
    texto: 'literal',
    jurisprudencia: 'literal',
    degravacao: 'literal',
    comando: 'ordem',
    veredito: 'ordem',
    premissa: 'livre',
    refutacao: 'livre',
    preliminar: 'livre',
    fundamentacao: 'livre',
    fallback: 'livre',
    nota: 'excluido'
});

function _resolverCategoriaEditorial(intencao) {
    const chave = intencao || 'premissa';
    const tabelaSSOT = window.ExportManager?.REGIME_INTENCOES;
    if (tabelaSSOT && tabelaSSOT[chave]) return tabelaSSOT[chave].categoriaUI;
    return _FALLBACK_CATEGORIA_INTENCAO[chave] || 'livre';
}

function _atualizarBadgeDiagnosticoEpistemologico(topico) {
    const badge = document.getElementById('epistemic-stats-badge');
    if (!badge || !topico) return;

    const anotacoesReais = (topico.anotacoes || []).filter(a => a && !(a.tipo && a.tipo.startsWith('checkpoint')));

    let totalCartoesContexto = 0;
    let totalLiterais = 0;
    let totalOrdens = 0;
    let totalLivres = 0;

    const contabilizarNo = (no) => {
        if (!no || no.intencao === 'nota') return;
        const categoria = _resolverCategoriaEditorial(no.intencao);
        if (categoria === 'literal') totalLiterais++;
        else if (categoria === 'ordem') totalOrdens++;
        else if (categoria === 'livre') totalLivres++;
    };

    (topico.diretrizesGlobais || []).forEach(contabilizarNo);
    if (topico.diretrizesPorTese) {
        Object.values(topico.diretrizesPorTese).forEach(lista => {
            if (Array.isArray(lista)) lista.forEach(contabilizarNo);
        });
    }

    anotacoesReais.forEach(an => {
        totalCartoesContexto += 1;
        (an.subAnotacoes || []).forEach(contabilizarNo);
        const corrList = Array.isArray(an.itensCorrelacionados) ? an.itensCorrelacionados : [];
        totalCartoesContexto += corrList.length;
        corrList.forEach(c => (c.subAnotacoes || []).forEach(contabilizarNo));
    });

    const preambuloPreenchido = ['alegacoes', 'fundamentos', 'veredito']
        .filter(k => (topico[k] || '').trim() !== '').length;
    const preambuloEmAberto = 3 - preambuloPreenchido;
    const vereditoAberto = !(topico.veredito && topico.veredito.trim() !== '');

    const fragment = document.createDocumentFragment();
    const grid = document.createElement('div');
    grid.className = 'epistemic-tiers-grid';

    const criarPill = (classe, texto, tooltip) => {
        const span = document.createElement('span');
        span.className = `epistemic-tier-pill ${classe}`;
        span.textContent = texto;
        span.title = tooltip;
        return span;
    };

    grid.appendChild(criarPill(
        'epistemic-tier-pill--literal',
        `🔒 Literais: ${totalLiterais + preambuloPreenchido}`,
        `Preâmbulo preenchido (${preambuloPreenchido}) + Texto Fixo, Jurisprudência e Degravação (${totalLiterais})`
    ));

    if (totalOrdens > 0) {
        grid.appendChild(criarPill(
            'epistemic-tier-pill--order',
            `🎯 Ordens: ${totalOrdens}`,
            'Comandos Diretos e Vereditos Parciais (executados sem transcrição do comando)'
        ));
    }

    grid.appendChild(criarPill(
        'epistemic-tier-pill--flexible',
        `✍️ Livres: ${totalLivres}`,
        'Premissas, Refutações, Filtros e Lei Seca (IA desenvolve com fluidez e coesão)'
    ));

    if (preambuloEmAberto > 0) {
        grid.appendChild(criarPill(
            'epistemic-tier-pill--open',
            `✨ Delegados: ${preambuloEmAberto}${vereditoAberto ? ' (Veredito)' : ''}`,
            'Campos vazios do preâmbulo serão elaborados pela IA com justificativa na auditoria'
        ));
    }

    grid.appendChild(criarPill(
        'epistemic-tier-pill--context',
        `📂 Contexto: ${totalCartoesContexto}`,
        'Cartões de peças e provas dos autos (referência não-vinculante)'
    ));

    fragment.appendChild(grid);

    const semDiretrizes = (totalLiterais + totalOrdens + totalLivres) === 0 && vereditoAberto;
    badge.classList.toggle('has-warning', semDiretrizes);

    if (semDiretrizes) {
        const alerta = document.createElement('div');
        alerta.className = 'epistemic-warning-note';
        alerta.textContent = '⚠️ Nenhum Nó de Ideia ou Veredito definido: a IA receberá apenas os cartões de contexto.';
        fragment.appendChild(alerta);
    }

    badge.replaceChildren(fragment);
}

window.sincronizarCheckboxesAuditoria = function(estado) {
    const valor = Boolean(estado);
    const chkContexto = document.getElementById('chk-auditoria-critica-ia');
    const chkExport = document.getElementById('chk-export-auditoria-critica');
    if (chkContexto && chkContexto.checked !== valor) chkContexto.checked = valor;
    if (chkExport && chkExport.checked !== valor) chkExport.checked = valor;
};

window.alternarAuditoriaCriticaIA = function(ativo) {
    const estado = Boolean(ativo);
    window.sincronizarCheckboxesAuditoria(estado);

    if (!window.ExportManager) return;
    if (typeof window.ExportManager.setAuditoriaCriticaAtiva === 'function') {
        window.ExportManager.setAuditoriaCriticaAtiva(estado);
    }

    // Early exit: não recompila #ctx-diretrizes nem dispara radar LGPD com o modal oculto
    const modalContexto = document.getElementById('modal-gerador-contexto');
    if (!modalContexto || modalContexto.style.display !== 'flex') return;

    const dadosTopico = window.ExportManager.obterDadosDoTopicoAtivo({
        modo: 'minuta',
        auditoria: estado
    });

    if (dadosTopico && typeof dadosTopico.markdown === 'string') {
        if (window.QuickRedactManager && typeof window.QuickRedactManager.ressincronizarCampo === 'function') {
            window.QuickRedactManager.ressincronizarCampo('ctx-diretrizes', dadosTopico.markdown);
        } else {
            const elDir = document.getElementById('ctx-diretrizes');
            if (elDir) elDir.value = dadosTopico.markdown;
        }
    }

    const activeId = typeof TopicsManager !== 'undefined' ? TopicsManager.getActiveTabId() : null;
    const topicoAtivo = activeId ? topicos.find(t => t.id === activeId) : null;
    if (topicoAtivo) _atualizarBadgeDiagnosticoEpistemologico(topicoAtivo);
};

window.verificarFidelidadeRascunhoIA = function() {
    const rascunho = document.getElementById('ctx-rascunho-ia')?.value || '';
    const boxResultado = document.getElementById('ctx-resultado-verificacao-literal');
    if (!rascunho.trim()) {
        exibirToast('Cole o rascunho gerado pela IA no campo 4 antes de conferir.', 'aviso');
        return;
    }
    if (!window.ExportManager?.verificarAncorasLiteraisNoRascunho) return;

    const activeId = typeof TopicsManager !== 'undefined' ? TopicsManager.getActiveTabId() : null;
    const topicoAtivo = activeId ? topicos.find(t => t.id === activeId) : null;
    const res = window.ExportManager.verificarAncorasLiteraisNoRascunho(topicoAtivo, rascunho);

    if (!boxResultado) return;
    boxResultado.replaceChildren();
    boxResultado.style.display = 'block';

    if (res.total === 0) {
        boxResultado.className = 'literal-check-result is-neutral';
        boxResultado.textContent = 'Este tópico não possui trechos literais obrigatórios cadastrados.';
        return;
    }

    if (res.ausentes.length === 0) {
        boxResultado.className = 'literal-check-result is-ok';
        boxResultado.textContent = `✔ Todos os ${res.total} trecho(s) literal(is) foram preservados integralmente no rascunho.`;
        return;
    }

    boxResultado.className = 'literal-check-result is-alert';
    const titulo = document.createElement('strong');
    titulo.textContent = `⚠️ ${res.ausentes.length} de ${res.total} trecho(s) literal(is) não localizado(s) exatamente (revisar possível paráfrase):`;
    boxResultado.appendChild(titulo);

    const ul = document.createElement('ul');
    res.ausentes.forEach(item => {
        const li = document.createElement('li');
        li.textContent = `${item.origem}: "${item.preview}${item.preview.length >= 90 ? '…' : ''}"`;
        ul.appendChild(li);
    });
    boxResultado.appendChild(ul);
};

/* --- ABERTURA ASSÍNCRONA DO MODAL DE CONTEXTO (COM EXTRAÇÃO JIT) --- */
let _geradorContextoEmAbertura = null;

window.abrirModalGeradorContexto = function() {
    if (_geradorContextoEmAbertura) return _geradorContextoEmAbertura;

    _geradorContextoEmAbertura = _abrirModalGeradorContextoImpl()
        .catch((err) => {
            console.error('Erro inesperado na abertura do Gerador de Contexto:', err);
            return false;
        })
        .finally(() => {
            _geradorContextoEmAbertura = null;
        });

    return _geradorContextoEmAbertura;
};

async function _abrirModalGeradorContextoImpl() {
    if (typeof window.verificarSegurancaLGPDExportacao === 'function' && !window.verificarSegurancaLGPDExportacao()) {
        return false;
    }
    if (!window.ExportManager) return false;

    const auditoriaAtiva = typeof ExportManager.isAuditoriaCriticaAtiva === 'function'
        ? ExportManager.isAuditoriaCriticaAtiva()
        : true;
    window.sincronizarCheckboxesAuditoria(auditoriaAtiva);

    const boxVerifLiteral = document.getElementById('ctx-resultado-verificacao-literal');
    if (boxVerifLiteral) {
        boxVerifLiteral.style.display = 'none';
        boxVerifLiteral.replaceChildren();
    }

    // Escopo congelado: captura activeTabId junto com dadosTopico antes de qualquer await
    const activeTabId = typeof TopicsManager !== 'undefined' ? TopicsManager.getActiveTabId() : null;
    const dadosTopico = ExportManager.obterDadosDoTopicoAtivo({
        modo: 'minuta',
        auditoria: auditoriaAtiva
    });
    if (!dadosTopico) {
        exibirToast('Selecione um tópico com provas estruturadas antes de gerar o contexto.', 'aviso');
        return false;
    }

    if (typeof window.ExportManager?.isExporting === 'function' && ExportManager.isExporting()) {
        exibirToast('Aguarde a exportação de PDF em andamento terminar.', 'aviso');
        return false;
    }

    const contextoAindaValido = () =>
        document.body.dataset.activeTab === 'historico' &&
        (!activeTabId || topicos.some(t => t.id === activeTabId)) &&
        (typeof TopicsManager === 'undefined' || TopicsManager.getActiveTabId() === activeTabId);

    // 1. UI UNBLOCKING: Feedback visual imediato e bloqueio de acessibilidade/teclado
    const btnGerador = document.getElementById('btn-gerador-contexto');
    const originalHTML = btnGerador ? btnGerador.innerHTML : null;
    if (btnGerador) {
        btnGerador.innerHTML = '⏳';
        btnGerador.style.pointerEvents = 'none';
        btnGerador.disabled = true;
        btnGerador.setAttribute('aria-busy', 'true');
    }

    try {
        // Cede controle para o navegador renderizar o loading (micro-delay)
        await new Promise(resolve => setTimeout(resolve, 50));

        if (!contextoAindaValido()) {
            exibirToast('Abertura do Gerador de Contexto cancelada porque a aba ou o tópico mudou.', 'info');
            return false;
        }

        // 2. ESCOPO DE SESSÃO (PROCESSO + TÓPICO) E EXTRAÇÃO ASSÍNCRONA UNIFICADA
        const topicoBruto = activeTabId ? topicos.find(t => t.id === activeTabId) : null;
        const totalPaginasPdf = window.PdfEngine?.getPdfDoc?.()?.numPages || null;
        const marcosGerais = window.GeneralPinsManager ? GeneralPinsManager.getMarcos() : [];
        const pecasEfetivas = (topicoBruto && window.JurisPecas)
            ? JurisPecas.obterMarcosEfetivos(topicoBruto, marcosGerais, totalPaginasPdf).filter(p => p.completa && !p.invalida)
            : [];

        let extraidos = null;
        if (pecasEfetivas.length > 0 && window.ExportManager?.extrairTeoresIntegrais) {
            extraidos = await ExportManager.extrairTeoresIntegrais(pecasEfetivas);

            // Revalida após extração e ANTES de qualquer escrita em sessionStorage
            if (!contextoAindaValido()) {
                exibirToast('Abertura do Gerador de Contexto cancelada porque a aba ou o tópico mudou.', 'info');
                return false;
            }
        }

        // 3. GRAVAÇÃO DO CACHE, HIDRATAÇÃO E ABERTURA NO MESMO TICK SÍNCRONO
        const tagProcesso = document.getElementById('tag-numero-processo');
        const numProcessoAtual = tagProcesso ? (tagProcesso.textContent.trim() || 'Não informado') : 'Não informado';
        const processoSalvoRef = sessionStorage.getItem('juris_ctx_processo_ref');
        const topicoSalvoRef = sessionStorage.getItem('juris_ctx_topico_ref');
        const mudouProcesso = Boolean(processoSalvoRef && processoSalvoRef !== numProcessoAtual);
        const mudouTopico = Boolean(topicoSalvoRef && activeTabId && topicoSalvoRef !== activeTabId);

        if (mudouProcesso || mudouTopico) {
            sessionStorage.removeItem('juris_ctx_sentenca');
            sessionStorage.removeItem('juris_ctx_recurso');
            sessionStorage.removeItem('juris_ctx_outras');
        }

        if (Array.isArray(extraidos)) {
            let sentencaXML = '';
            let recursoXML = '';
            let outrasXML = '';

            extraidos.forEach(item => {
                const bloco = `\n${item.envelopado}\n`;
                if (item.categoria === 'decisao' || item.categoria === 'decisao_embargos') sentencaXML += bloco;
                else if (item.categoria === 'recurso') recursoXML += bloco;
                else outrasXML += bloco; // 'resposta' (contrarrazões/contraminuta) e 'outra' (inicial/contestação/custom_*)
            });

            if (sentencaXML) sessionStorage.setItem('juris_ctx_sentenca', sentencaXML.trim());
            else if (mudouTopico) sessionStorage.removeItem('juris_ctx_sentenca');

            if (recursoXML) sessionStorage.setItem('juris_ctx_recurso', recursoXML.trim());
            else if (mudouTopico) sessionStorage.removeItem('juris_ctx_recurso');

            // Sempre remove juris_ctx_outras se a extração atual não produziu peças complementares
            if (outrasXML) sessionStorage.setItem('juris_ctx_outras', outrasXML.trim());
            else sessionStorage.removeItem('juris_ctx_outras');
        }

        sessionStorage.setItem('juris_ctx_processo_ref', numProcessoAtual);
        sessionStorage.setItem('juris_ctx_topico_ref', activeTabId || '');

        _atualizarBadgeDiagnosticoEpistemologico(topicoBruto);

        document.getElementById('ctx-metadados').value = `Processo: ${numProcessoAtual}\nTópico: ${dadosTopico.nome}`;
        document.getElementById('ctx-diretrizes').value = dadosTopico.markdown;
        document.getElementById('ctx-minuta-anterior').value = sessionStorage.getItem('juris_ctx_minuta') || '';
        document.getElementById('ctx-rascunho-ia').value = sessionStorage.getItem('juris_ctx_rascunho') || '';
        document.getElementById('ctx-teor-sentenca').value = sessionStorage.getItem('juris_ctx_sentenca') || '';
        document.getElementById('ctx-teor-recurso').value = sessionStorage.getItem('juris_ctx_recurso') || '';

        const elOutras = document.getElementById('ctx-teor-outras');
        const boxOutras = document.getElementById('box-ctx-outras-pecas');
        const valorOutras = sessionStorage.getItem('juris_ctx_outras') || '';
        if (elOutras) elOutras.value = valorOutras;
        if (boxOutras) boxOutras.style.display = valorOutras.trim() ? 'block' : 'none';

        // Inicializa snapshots de reversão, aplica chips salvos e agenda o Radar em idle time
        if (window.QuickRedactManager) {
            window.QuickRedactManager.inicializarSessaoModal();
        }

        const modalContexto = document.getElementById('modal-gerador-contexto');
        if (!modalContexto) return false;
        modalContexto.style.display = 'flex';

        if (window.JurisBackdrop) {
            window.JurisBackdrop.open({
                id: 'gerador-contexto',
                backdropEl: '#gerador-contexto-backdrop',
                modalEl: modalContexto,
                initialFocus: 'modal',
                returnFocusEl: btnGerador || undefined,
                onClose: ({ force }) => window.fecharModalGeradorContexto({ restoreFocus: !force })
            });
        } else {
            const bk = document.getElementById('gerador-contexto-backdrop');
            if (bk) bk.style.display = 'block';
        }

        return true;
    } catch (error) {
        if (error && error.message === 'EXPORT_BUSY') {
            exibirToast('Aguarde a exportação em andamento terminar antes de abrir o Gerador.', 'aviso');
        } else if (error && error.message === 'REDACTION_ENGINE_UNAVAILABLE') {
            return false;
        } else {
            console.error('Erro na compilação do contexto:', error);
            exibirToast('Erro ao processar os trechos. Tente marcar novamente.', 'erro');
        }
        return false;
    } finally {
        // Restaura botão original
        if (btnGerador) {
            btnGerador.innerHTML = originalHTML;
            btnGerador.style.pointerEvents = 'auto';
            btnGerador.disabled = false;
            btnGerador.removeAttribute('aria-busy');
        }
    }
}

window.fecharModalGeradorContexto = function(options = {}) {
    const restoreFocus = (options && !(options instanceof Event) && options.restoreFocus !== undefined)
        ? options.restoreFocus
        : true;
    const modalContexto = document.getElementById('modal-gerador-contexto');
    if (modalContexto) modalContexto.style.display = 'none';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('gerador-contexto', { restoreFocus });
    } else {
        const bk = document.getElementById('gerador-contexto-backdrop');
        if (bk) bk.style.display = 'none';
    }

    // Limpeza defensiva idempotente durante a transição (M6)
    document.getElementById('pdf-container')?.classList.remove('pdf-foco-ativo');
    document.getElementById('history-container')?.classList.remove('pdf-foco-ativo');
};

/* --- ATUALIZAÇÃO DA EXPORTAÇÃO COM TRAVA LGPD E TAGS XML --- */
window.gerarECopiarContexto = function(modo = 'pro') {
    if (typeof window.verificarSegurancaLGPDExportacao === 'function' && !window.verificarSegurancaLGPDExportacao()) {
        return;
    }
    // ========================================================
    // MOTOR DE AUTOMAÇÃO DE CONTINUIDADE (SMART HANDOFF)
    // ========================================================
    let prefixoContinuidadeIA = "";
    
    // Identifica se o tópico atual é um Volume 2+ (criado pela Tesoura)
    const activeId = typeof TopicsManager !== 'undefined' ? TopicsManager.getActiveTabId() : null;
    const topicoAtual = (typeof topicos !== 'undefined' && activeId) ? topicos.find(t => t.id === activeId) : null;
    
    if (topicoAtual && topicoAtual.volumeData && topicoAtual.volumeData.chkId) {
        prefixoContinuidadeIA = `🔗 ORDEM DE CONTINUIDADE (CHAVE: ${topicoAtual.volumeData.chkId})

IA, preste atenção: Você já elaborou a primeira parte desta minuta. 
Agora, vou fornecer a continuação da análise (Volume ${topicoAtual.volumeData.sequencia}).

SUA TAREFA:
1. Retome o contexto exato de onde paramos na chave acima.
2. Continue a redação incorporando estas novas provas de forma coesa.
3. NÃO repita a introdução, relatório ou itens já decididos na parte anterior.
4. Mantenha o mesmo tom jurídico e formatação.

Abaixo, envio os dados deste novo volume:
======================================================

`;
    }

    const nomeAcao = modo === 'interno' ? 'copiar DADOS COMPLETOS para ChatJT' : 'copiar DADOS SEGUROS para Gemini PRO';
    
    // Notificação Assíncrona de Tarefas
    if (window.TaskManager && typeof window.TaskManager.sinalizarTarefasPendentes === 'function') {
        window.TaskManager.sinalizarTarefasPendentes();
    }

    const btnId = modo === 'interno' ? 'btn-copiar-contexto-interno' : 'btn-copiar-contexto-pro';
    const btn = document.getElementById(btnId);
    
    // CORREÇÃO: Mutação Atômica - Apenas UMA declaração de originalText
    const targetTextNode = btn.querySelector('.btn-main-text');
    const originalText = targetTextNode.innerText;
    
    // Concatenação Inteligente (Inicia automaticamente com o prefixo se existir)
    let outputFinal = prefixoContinuidadeIA;
    
    const minuta = document.getElementById('ctx-minuta-anterior').value.trim();
    if (minuta) outputFinal += "== MINUTA_ATUAL ==\n" + minuta + "\n\n";
    
    outputFinal += "== METADADOS E TÓPICO ==\n" + document.getElementById('ctx-metadados').value.trim() + "\n\n";
    outputFinal += "== DIRETRIZES ==\n" + document.getElementById('ctx-diretrizes').value.trim() + "\n\n";
    
    const rascunho = document.getElementById('ctx-rascunho-ia').value.trim();
    if (rascunho) outputFinal += "== RASCUNHO BASE ==\n" + rascunho + "\n\n";

    // INJEÇÃO XML SIGILOSA: Só ocorre se o modo for interno (desambiguado de <relatorio_do_conflito>)
    if (modo === 'interno') {
        const sentenca = document.getElementById('ctx-teor-sentenca').value.trim();
        const recurso = document.getElementById('ctx-teor-recurso').value.trim();
        const outrasPecas = document.getElementById('ctx-teor-outras')?.value.trim() || '';

        if (sentenca || recurso || outrasPecas) {
            const envelopar = (tipo, txt) => (window.ExportManager && typeof window.ExportManager.enveloparTeorIntegral === 'function')
                ? window.ExportManager.enveloparTeorIntegral(tipo, txt)
                : `<${tipo.toUpperCase()}>\n${txt}\n</${tipo.toUpperCase()}>`;

            outputFinal += "<pecas_integrais_de_referencia_nao_vinculantes>\n";
            outputFinal += "[ATENÇÃO IA]: Os inteiros teores abaixo servem apenas de consulta suplementar de contexto e dialeticidade. Nenhuma alegação unilateral de parte ou fundamento superado da origem pode prevalecer sobre os Nós de Ideia.\n\n";
            if (sentenca) {
                const sentencaEnvelopada = envelopar('sentenca', sentenca);
                outputFinal += "  <inteiro_teor_sentenca>\n";
                outputFinal += `    ${sentencaEnvelopada.replace(/\n/g, '\n    ')}\n`;
                outputFinal += "  </inteiro_teor_sentenca>\n\n";
            }
            if (recurso) {
                const recursoEnvelopado = envelopar('recurso', recurso);
                outputFinal += "  <inteiro_teor_recurso>\n";
                outputFinal += `    ${recursoEnvelopado.replace(/\n/g, '\n    ')}\n`;
                outputFinal += "  </inteiro_teor_recurso>\n";
                if (outrasPecas) outputFinal += "\n";
            }
            if (outrasPecas) {
                const outrasEnvelopadas = envelopar('outras_pecas', outrasPecas);
                outputFinal += "  <outras_pecas_autos>\n";
                outputFinal += `    ${outrasEnvelopadas.replace(/\n/g, '\n    ')}\n`;
                outputFinal += "  </outras_pecas_autos>\n";
            }
            outputFinal += "</pecas_integrais_de_referencia_nao_vinculantes>\n\n";
        }
    }

    // ÂNCORA COGNITIVA FINAL: garante que o fechamento soberano dos Nós de Ideia seja o último bloco lido pela IA
    if (window.ExportManager && typeof window.ExportManager.gerarLembreteFinalHierarquia === 'function') {
        const chkAuditoria = document.getElementById('chk-auditoria-critica-ia');
        const auditoriaAtiva = chkAuditoria ? chkAuditoria.checked : undefined;
        outputFinal += window.ExportManager.gerarLembreteFinalHierarquia(topicoAtual, { auditoria: auditoriaAtiva });
    }

    // Feedback Visual Progressivo (Atualizado sem quebrar o layout)
    targetTextNode.innerText = '⏳ Copiando...';
    btn.style.opacity = "0.8";

    // Garantia final: aplica a Regex compilada e tarjas globais sobre o pacote consolidado antes do Clipboard
    if (window.QuickRedactManager) {
        outputFinal = window.QuickRedactManager.sanitizarString(outputFinal);
    } else if (window.RedactionManager && typeof window.RedactionManager.sanitizarTextoGlobal === 'function') {
        outputFinal = window.RedactionManager.sanitizarTextoGlobal(outputFinal);
    }

    if (!navigator.clipboard) {
        executarCopiaFallback(outputFinal, btn, targetTextNode, originalText, modo);
        return;
    }

    navigator.clipboard.writeText(outputFinal).then(() => {
        targetTextNode.innerText = '✅ Sucesso!';
        btn.style.backgroundColor = "#2e7d32"; 
        btn.style.opacity = "1";
        
        const msgToast = modo === 'interno' ? 'Pacote Interno copiado (com XML).' : 'Pacote PRO seguro copiado.';
        exibirToast(msgToast, 'sucesso');
        
        setTimeout(() => {
            targetTextNode.innerText = originalText;
            btn.style.backgroundColor = modo === 'interno' ? '#f57c00' : 'var(--trt-blue)';
            // Usando window para garantir escopo global caso tenha sido perdido
            if(typeof window.fecharModalGeradorContexto === 'function') window.fecharModalGeradorContexto();
        }, 1500); 
        
    }).catch(err => {
        console.error('Falha na Clipboard API:', err);
        executarCopiaFallback(outputFinal, btn, targetTextNode, originalText, modo);
    });
};

function executarCopiaFallback(texto, btn, targetTextNode, originalText, modo) {
    targetTextNode.innerText = '⚠️ Falhou';
    btn.style.backgroundColor = "#d32f2f";
    btn.style.opacity = "1";
    exibirToast('Permissão negada. Copie manualmente (Ctrl+A, Ctrl+C).', 'erro');
    
    // Retorna visual do botão após 3s, mas NÃO fecha o modal
    setTimeout(() => {
        targetTextNode.innerText = originalText;
        btn.style.backgroundColor = modo === 'interno' ? '#f57c00' : 'var(--trt-blue)';
    }, 3000);
}

/* ================================================
   DELEGAÇÃO DE EVENTOS (EVENT DELEGATION) - TOOLTIPS DOS ALFINETES
   ================================================ */
// Singleton para Cache do elemento Tooltip
let _cachedTooltip = null;

document.addEventListener('mouseover', (e) => {
    const pin = e.target.closest('.pdf-extrator-pin');
    if (!pin) return;

    if (!_cachedTooltip) _cachedTooltip = document.getElementById('quick-intent-tooltip');
    if (!_cachedTooltip) return;

    // 1. STATE SYNC: Cancela temporizadores pendentes no elemento global (previne concorrência de timers)
    if (_cachedTooltip._timer) clearTimeout(_cachedTooltip._timer);

    const docTipo = pin.dataset.tooltipDoc;
    const topicoNome = pin.dataset.tooltipTopico;

    // Resolução segura de exibição via SSOT (JurisPecas) com fallback defensivo
    const rawName = window.JurisPecas
        ? JurisPecas.resolverNome(docTipo, pin.dataset.tooltipDocLabel)
        : (pin.dataset.tooltipDocLabel || docTipo || 'DESCONHECIDO');
    const nomeBonito = window.TopicsManager ? TopicsManager.escaparHTML(rawName) : rawName;

    const safeTopicoNome = window.TopicsManager ? TopicsManager.escaparHTML(topicoNome) : topicoNome;
    const qtdVinculos = parseInt(pin.dataset.tooltipVinculos || '0', 10);
    const linhaVinculos = pin.classList.contains('pdf-extrator-pin--geral')
        ? `<br><b>Vínculos:</b> ${qtdVinculos > 0 ? `Vinculada a ${qtdVinculos} tópico(s)` : 'Sem tópicos vinculados ainda'}`
        : '';

    const papel = pin.dataset.tooltipPapel || (pin.dataset.tooltipFronteira === 'inicio' ? 'inicio_simples' : 'fim_simples');
    const numTrecho = parseInt(pin.dataset.tooltipTrecho || '1', 10) || 1;

    let tituloMarco = '📍 MARCO DE INÍCIO';
    let corFronteira = '#34db98';

    if (papel === 'fim_simples') {
        tituloMarco = '📍 MARCO DE FIM';
        corFronteira = '#e74c3c';
    } else if (papel === 'inicio_definitivo') {
        tituloMarco = `📍 INÍCIO DEFINITIVO (TRECHO ${numTrecho})`;
        corFronteira = '#34db98';
    } else if (papel === 'fim_intermediario') {
        tituloMarco = `🟡 PAUSA — FIM DO TRECHO ${numTrecho} (CONTINUA)`;
        corFronteira = '#fbbf24';
    } else if (papel === 'inicio_intermediario') {
        tituloMarco = `🟡 RETOMADA — INÍCIO DO TRECHO ${numTrecho}`;
        corFronteira = '#fbbf24';
    } else if (papel === 'fim_definitivo') {
        tituloMarco = `📍 FIM DEFINITIVO (TRECHO ${numTrecho})`;
        corFronteira = '#e74c3c';
    }

    // 2. DOM MUTATION: Injeta o novo conteúdo e semântica de cores (com escape anti-XSS)
    _cachedTooltip.innerHTML = `
        <strong style="color: ${corFronteira};">${tituloMarco}</strong>
        <span style="display:block; margin-top:4px; font-size: 0.8rem; color:#ecf0f1;">
            <b>Doc:</b> ${nomeBonito}<br>
            <b>Tópico:</b> ${safeTopicoNome}${linhaVinculos}
        </span>
    `;

    // Garante que o elemento seja posicionado em display block mas permaneça temporariamente invisível
    _cachedTooltip.classList.remove('visible');
    _cachedTooltip.style.display = 'block';

    // 3. ANCORAGEM GEOMÉTRICA FIXA: Cálculo estático com base na posição física do pino
    const pinRect = pin.getBoundingClientRect();
    const tooltipRect = _cachedTooltip.getBoundingClientRect();
    
    let x = pinRect.left + (pinRect.width / 2) - (tooltipRect.width / 2);
    let y = pinRect.bottom + 10;

    // Proteção de limites da Viewport (Viewport Collision Prevention)
    if (x + tooltipRect.width > window.innerWidth) x = window.innerWidth - tooltipRect.width - 15;
    if (x < 0) x = 15;
    if (y + tooltipRect.height > window.innerHeight) y = pinRect.top - tooltipRect.height - 10;

    _cachedTooltip.style.left = `${x}px`;
    _cachedTooltip.style.top = `${y}px`;

    // 4. PAINT/ANIMATION TIER: Exibição gradual sob agendamento
    _cachedTooltip._timer = setTimeout(() => {
        requestAnimationFrame(() => _cachedTooltip.classList.add('visible'));
    }, 150);
});

document.addEventListener('mouseout', (e) => {
    const pin = e.target.closest('.pdf-extrator-pin');
    if (!pin || !_cachedTooltip) return;

    // BOUNDARY CHECK: Se o movimento ocorreu dentro dos limites internos do próprio pino, ignora o fechamento
    if (pin.contains(e.relatedTarget)) return;

    // Cancela o ciclo de exibição caso o mouse saia antes de expirar o timeout de ativação
    if (_cachedTooltip._timer) clearTimeout(_cachedTooltip._timer);

    _cachedTooltip.classList.remove('visible');
    
    // Libera o espaço de exibição no DOM após o encerramento da transição de opacidade (200ms)
    _cachedTooltip._timer = setTimeout(() => { 
        _cachedTooltip.style.display = 'none'; 
    }, 200);
});

/* ================================================
   FUNÇÃO DE APOIO: POLO DE TERCEIROS
   ================================================ */
window.confirmarTerceiro = function(context, event) {
    if(event) event.stopPropagation();
    
    const inputEl = document.getElementById(`input-terceiro-desc-${context}`);
    let desc = inputEl ? inputEl.value.trim() : '';
    
    const poloFinal = desc ? `Terceiro (${desc})` : 'Terceiro';
    
    // Chama a sua função original de salvar
    confirmarPolo(poloFinal, event);
};

// =========================================================
// MÓDULO DE GERENCIAMENTO DO MODAL DE TEMAS
// =========================================================

window.abrirModalTemas = function() {
    // 1. Oculta o menu suspenso de origem, se aberto
    const jurisMenu = document.getElementById('juris-menu');
    if (jurisMenu) jurisMenu.style.display = 'none';

    // 2. State Sync: Lê a Fonte da Verdade Renderizada (DOM)
    const bodyClasses = Array.from(document.body.classList);
    
    // Define fallbacks seguros caso a inicialização ainda não tenha ocorrido
    let temaProcessoRenderizado = 'jasmine'; 
    let temaAnotacoesRenderizado = 'white'; 

    // Varre o body em busca das classes de contrato do tema
    bodyClasses.forEach(cls => {
        if (cls.startsWith('theme-processo-')) temaProcessoRenderizado = cls.replace('theme-processo-', '');
        if (cls.startsWith('theme-anotacoes-')) temaAnotacoesRenderizado = cls.replace('theme-anotacoes-', '');
    });

    // 3. Pinta a UI de acordo com a realidade antes de exibir o modal
    atualizarFeedbackVisualTemas('processo', temaProcessoRenderizado);
    atualizarFeedbackVisualTemas('anotacoes', temaAnotacoesRenderizado);

    // 4. Exibe o modal
    const modalTemas = document.getElementById('modal-temas');
    if (modalTemas) modalTemas.style.display = 'flex';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.open({
            id: 'temas',
            backdropEl: '#temas-modal-backdrop',
            modalEl: modalTemas,
            initialFocus: 'modal',
            returnFocusEl: document.querySelector('.sidebar-logo-container') || undefined,
            onClose: ({ force }) => window.fecharModalTemas({ restoreFocus: !force })
        });
    } else {
        const bk = document.getElementById('temas-modal-backdrop');
        if (bk) bk.style.display = 'block';
    }
};

window.fecharModalTemas = function(options = {}) {
    const restoreFocus = (options && !(options instanceof Event) && options.restoreFocus !== undefined)
        ? options.restoreFocus
        : true;
    const modalTemas = document.getElementById('modal-temas');
    if (modalTemas) modalTemas.style.display = 'none';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('temas', { restoreFocus });
    } else {
        const bk = document.getElementById('temas-modal-backdrop');
        if (bk) bk.style.display = 'none';
    }
};

window.selecionarTemaComFeedback = function(categoria, tema) {
    // 1. Invoca a lógica principal de negócio (já existente na sua aplicação)
    // que manipula o body.classList e faz o setItem no localStorage.
    if (typeof aplicarTema === 'function') {
        aplicarTema(categoria, tema); 
    }
    
    // 2. Atualiza os componentes visuais do modal de forma atômica
    atualizarFeedbackVisualTemas(categoria, tema);
};

// Utilitário de pintura e Acessibilidade (a11y)
function atualizarFeedbackVisualTemas(categoria, temaAtivo) {
    const botoes = document.querySelectorAll(`.btn-tema-opcao[data-categoria="${categoria}"]`);
    
    botoes.forEach(btn => {
        const spanCheck = btn.querySelector('.tema-check');
        
        if (btn.dataset.tema === temaAtivo) {
            btn.classList.add('is-active-theme');
            btn.setAttribute('aria-pressed', 'true');
            if (spanCheck) spanCheck.style.display = 'block';
        } else {
            btn.classList.remove('is-active-theme');
            btn.setAttribute('aria-pressed', 'false');
            if (spanCheck) spanCheck.style.display = 'none';
        }
    });
}

// =========================================================
// MÓDULO DE GESTÃO DA INTERFACE DE IA (AIManager)
// =========================================================
window.AIManager = (function() {
    const STORAGE_CONFIG = 'juris_ia_config';
    
    let config = {
        provedor: 'gemini',
        groqKey: '',
        geminiKey: ''
    };

    function carregarConfig() {
        const salva = localStorage.getItem(STORAGE_CONFIG);
        if (salva) config = { ...config, ...JSON.parse(salva) };
        return config;
    }

    function salvarConfig() {
        localStorage.setItem(STORAGE_CONFIG, JSON.stringify(config));
    }

    function syncUI() {
        document.getElementById('input-api-groq').value = config.groqKey || '';
        document.getElementById('input-api-gemini').value = config.geminiKey || '';
        
        document.querySelectorAll('.btn-ia-opcao').forEach(btn => {
            const check = btn.querySelector('.ia-check');
            if (btn.dataset.provedor === config.provedor) {
                btn.classList.add('is-active-provider');
                if (check) check.style.display = 'block';
            } else {
                btn.classList.remove('is-active-provider');
                if (check) check.style.display = 'none';
            }
        });
    }

    function abrirModal() {
        carregarConfig();
        syncUI();

        const jurisMenu = document.getElementById('juris-menu');
        if (jurisMenu) jurisMenu.style.display = 'none';

        const modalIa = document.getElementById('modal-ia-config');
        if (modalIa) modalIa.style.display = 'flex';

        if (window.JurisBackdrop) {
            window.JurisBackdrop.open({
                id: 'ia-config',
                backdropEl: '#ia-modal-backdrop',
                modalEl: modalIa,
                initialFocus: 'modal',
                returnFocusEl: document.querySelector('.sidebar-logo-container') || undefined,
                onClose: ({ force }) => fecharModal({ restoreFocus: !force })
            });
        } else {
            const bk = document.getElementById('ia-modal-backdrop');
            if (bk) bk.style.display = 'block';
        }
    }

    function fecharModal(options = {}) {
        const restoreFocus = (options && !(options instanceof Event) && options.restoreFocus !== undefined)
            ? options.restoreFocus
            : true;
        // Apenas sincroniza a UI para remover digitações não salvas (sem testar) e fecha
        syncUI();
        const modalIa = document.getElementById('modal-ia-config');
        if (modalIa) modalIa.style.display = 'none';

        if (window.JurisBackdrop) {
            window.JurisBackdrop.close('ia-config', { restoreFocus });
        } else {
            const bk = document.getElementById('ia-modal-backdrop');
            if (bk) bk.style.display = 'none';
        }
    }

    function selecionarProvedor(prov) {
        config.provedor = prov;
        salvarConfig(); // Salva a preferência de provedor
        syncUI();
    }

    async function testarChave(prov) {
        const inputId = prov === 'groq' ? 'input-api-groq' : 'input-api-gemini';
        const statusId = prov === 'groq' ? 'status-groq' : 'status-gemini';
        
        const key = document.getElementById(inputId).value.trim();
        const statusEl = document.getElementById(statusId);
        
        if (!key) {
            statusEl.textContent = 'Insira uma chave antes de testar.';
            statusEl.className = 'api-status-error';
            statusEl.style.display = 'block';
            return;
        }

        statusEl.textContent = 'A testar conexão...';
        statusEl.className = 'api-status-loading';
        statusEl.style.display = 'block';

        try {
            let url, options;
            if (prov === 'groq') {
                url = 'https://api.groq.com/openai/v1/models';
                options = { headers: { 'Authorization': `Bearer ${key}` } };
            } else {
                url = `https://generativelanguage.googleapis.com/v1beta/models?key=${key}`;
                options = {};
            }

            const response = await fetch(url, options);
            
            if (response.ok) {
                statusEl.textContent = 'Conexão estabelecida! Chave guardada.';
                statusEl.className = 'api-status-success';
                
                // Salva a chave apenas se a API a validar
                if (prov === 'groq') config.groqKey = key;
                if (prov === 'gemini') config.geminiKey = key;
                salvarConfig();
            } else {
                throw new Error();
            }
        } catch (e) {
            statusEl.textContent = 'Falha na conexão. Verifique a chave.';
            statusEl.className = 'api-status-error';
        }
    }

    // Escuta eventos de erro do serviço de IA para purgar chaves invalidadas na cloud
    window.addEventListener('aiAuthError', (e) => {
        const p = e.detail?.provider;
        if (p === 'groq') config.groqKey = '';
        if (p === 'gemini') config.geminiKey = '';
        salvarConfig();
    });

    carregarConfig();

    return { abrirModal, fecharModal, selecionarProvedor, testarChave, getConfig: () => config };
})();
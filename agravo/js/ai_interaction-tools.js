/* ================================================
   ai_interaction-tools.js  —  v1.14.0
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
    let _activeTrigger = null;
    let _activePortal = null;
    let _eventosGlobaisRegistrados = false;

    function fecharAtivo(opts) {
        if (_activePortal) {
            _activePortal.remove();
            _activePortal = null;
        }
        if (_activeTrigger) {
            _activeTrigger.setAttribute('aria-expanded', 'false');
            const shouldFocus = !(opts && opts.restoreFocus === false);
            if (shouldFocus && document.contains(_activeTrigger)) {
                _activeTrigger.focus();
            }
            _activeTrigger = null;
        }
    }

    function registrarEventosGerais() {
        if (_eventosGlobaisRegistrados) return;
        
        document.addEventListener('click', (e) => {
            if (_activePortal && !_activePortal.contains(e.target) && !_activeTrigger.contains(e.target)) {
                fecharAtivo();
            }
        });

        window.addEventListener('scroll', (e) => {
            if (_activePortal && (e.target === _activePortal || _activePortal.contains(e.target))) {
                return;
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

        if (rect.left + desiredWidth > window.innerWidth) {
            _activePortal.style.left = `${window.innerWidth - desiredWidth - 16}px`;
        } else {
            _activePortal.style.left = `${rect.left}px`;
        }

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
            if (e.key === 'ArrowDown' && optionsNodes.length > 0) {
                e.preventDefault();
                atualizarFoco((focusedIndex + 1) % optionsNodes.length);
            } else if (e.key === 'ArrowUp' && optionsNodes.length > 0) {
                e.preventDefault();
                atualizarFoco((focusedIndex - 1 + optionsNodes.length) % optionsNodes.length);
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
                const portalZ = parseInt(window.getComputedStyle(_activePortal).zIndex, 10) || 0;
                if (portalZ <= top.appliedModalZ) {
                    _activePortal.style.zIndex = String(top.appliedModalZ + 2);
                }
            }
        }
        _activePortal.setAttribute('tabindex', '-1');
        _activePortal.focus();
    }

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
            const optionEl = new Option(t.nome, t.id);
            if (t.cor) optionEl.dataset.cor = t.cor;
            selectNativo.appendChild(optionEl);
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

    return { renderizar, fecharAtivo };
})();

window.DropdownManager = DropdownManager;

// --- CONFIGURAÇÃO CENTRAL DE DOCUMENTOS (Exposta globalmente para o ExportManager) ---
const DOC_CONFIG = window.DOC_CONFIG = [
    // FASE 1 — ESCOPO
    { label: 'Agravo de Instrumento',                polo: 'Agravante',   tipo: 'auto', fase: 1, natureza: 'alegacao_recurso' },
    { label: 'Contraminuta ao Agravo',               polo: 'Agravado',    tipo: 'auto', fase: 1, natureza: 'alegacao_contrarrazoes' },
    
    // FASE 2 — PROVOCAÇÃO (Recurso Originário Trancado)
    { label: 'Recurso Ordinário (Trancado)',         polo: 'Agravante',   tipo: 'auto', fase: 2, natureza: 'alegacao_recurso' },
    { label: 'Agravo de Petição (Trancado)',         polo: 'Agravante',   tipo: 'auto', fase: 2, isExecucao: true, natureza: 'alegacao_recurso' },
    
    // FASE 3 — DECISÃO
    { label: 'Despacho Denegatório (1ª Instância)',  polo: 'Juízo',       tipo: 'auto', fase: 3, natureza: 'decisao_recorrida' },
    { label: 'Despacho de Admissibilidade',          polo: 'Juízo',       tipo: 'auto', fase: 3, natureza: 'decisao_recorrida' },
    { label: 'Decisão Monocrática do Relator',       polo: 'Tribunal',    tipo: 'auto', fase: 3, natureza: 'decisao_recorrida' },
    { label: 'Acórdão do Colegiado (TRT)',           polo: 'Tribunal',    tipo: 'auto', fase: 3, natureza: 'decisao_recorrida' },
    { label: 'Outras Decisões Interlocutórias',      polo: 'Tribunal',    tipo: 'auto', fase: 3, natureza: 'decisao_recorrida' },
    
    // FASE 4 — VALIDAÇÃO (Provas de Pressupostos)
    { label: 'Guia de Recolhimento (Custas/GFIP)',   polo: 'Agravante',   tipo: 'auto', fase: 4, natureza: 'prova_autos' },
    { label: 'Comprovante Bancário',                 polo: 'Agravante',   tipo: 'auto', fase: 4, natureza: 'prova_autos' },
    { label: 'Certidão de Intimação/Prazo',          polo: 'Secretaria',  tipo: 'auto', fase: 4, natureza: 'ato_judicial_oficial' },
    { label: 'Certidão de Publicação',               polo: 'Secretaria',  tipo: 'auto', fase: 4, natureza: 'ato_judicial_oficial' },
    { label: 'Documentos do Juízo',                  polo: 'Juízo',       tipo: 'auto', fase: 4, natureza: 'ato_judicial_oficial' },
    { label: 'Atos da Secretaria / Termos',          polo: 'FLEX',        tipo: 'dual', fase: 4, natureza: 'ato_judicial_oficial', polosDisponiveis: ['secretaria', 'juizoTribunal', 'auxiliar', 'neutro'] },
    { label: 'Procuração / Substabelecimento',       polo: 'FLEX',        tipo: 'dual', fase: 4, natureza: 'prova_autos', polosDisponiveis: ['autoraAgravante', 'reAgravada', 'exequente', 'executada', 'neutro'] },
    { label: 'Manifestações das Partes',             polo: 'FLEX',        tipo: 'dual', fase: 4, isHibrido: true, natureza: 'hibrido_polo', polosDisponiveis: ['autoraAgravante', 'reAgravada', 'exequente', 'executada', 'juizoTribunal', 'secretaria'] },
    { label: 'Prova Documental Genérica',            polo: 'FLEX',        tipo: 'dual', fase: 4, isGenerico: true, permiteNomeManual: true, natureza: 'prova_autos', polosDisponiveis: ['autoraAgravante', 'reAgravada', 'exequente', 'executada', 'juizoTribunal', 'secretaria', 'perito', 'neutro'] }
];

window.DocCatalog = (function () {
    const FASES_METODOLOGICAS = Object.freeze({
        1: 'Fase 1 — Escopo (Agravo e Contraminuta)',
        2: 'Fase 2 — Provocação (Recurso Originário Trancado)',
        3: 'Fase 3 — Decisão (Denegatória / Admissibilidade)',
        4: 'Fase 4 — Validação (Provas de Pressupostos)'
    });

    const POLO_CONFIG = Object.freeze({
        agravante:          Object.freeze({ chave: 'agravante',          label: 'Agravante',                classeTag: 'tag-agravante',             classeChip: 'chip-autora',    icone: '✔',  isParte: true,  isExecucao: false, isOficial: false, bgCardClass: '' }),
        agravado:           Object.freeze({ chave: 'agravado',           label: 'Agravado',                 classeTag: 'tag-agravado',              classeChip: 'chip-re',        icone: '✔',  isParte: true,  isExecucao: false, isOficial: false, bgCardClass: '' }),
        autoraAgravante:    Object.freeze({ chave: 'autoraAgravante',    label: 'Parte Autora / Agravante', textoBotao: 'P. Autora / Agravante',    classeTag: 'tag-parte-autora-agravante', classeChip: 'chip-autora', icone: '✔', isParte: true, isExecucao: false, isOficial: false, bgCardClass: 'polo-autora' }),
        reAgravada:         Object.freeze({ chave: 'reAgravada',         label: 'Parte Ré / Agravada',      textoBotao: 'P. Ré / Agravada',         classeTag: 'tag-parte-re-agravada',      classeChip: 'chip-re',     icone: '✔', isParte: true, isExecucao: false, isOficial: false, bgCardClass: 'polo-re' }),
        autora:             Object.freeze({ chave: 'autora',             label: 'Parte Autora',             classeTag: 'tag-parte-autora',          classeChip: 'chip-autora',    icone: '✔',  isParte: true,  isExecucao: false, isOficial: false, bgCardClass: 'polo-autora' }),
        re:                 Object.freeze({ chave: 're',                 label: 'Parte Ré',                 classeTag: 'tag-parte-re',              classeChip: 'chip-re',        icone: '✔',  isParte: true,  isExecucao: false, isOficial: false, bgCardClass: 'polo-re' }),
        exequente:          Object.freeze({ chave: 'exequente',          label: 'Parte Exequente',          classeTag: 'tag-parte-exequente',       classeChip: 'chip-exequente', icone: '✔',  isParte: true,  isExecucao: true,  isOficial: false, bgCardClass: 'polo-autora' }),
        executada:          Object.freeze({ chave: 'executada',          label: 'Parte Executada',          classeTag: 'tag-parte-executada',       classeChip: 'chip-executada', icone: '✔',  isParte: true,  isExecucao: true,  isOficial: false, bgCardClass: 'polo-re' }),
        juizoTribunal:      Object.freeze({ chave: 'juizoTribunal',      label: 'Juízo / Tribunal',         classeTag: 'tag-juizo-tribunal',        classeChip: 'chip-juizo',     icone: '🏛️', isParte: false, isExecucao: false, isOficial: true,  bgCardClass: '' }),
        juizo:              Object.freeze({ chave: 'juizo',              label: 'Juízo',                    classeTag: 'tag-juizo',                 classeChip: 'chip-juizo',     icone: '🏛️', isParte: false, isExecucao: false, isOficial: true,  bgCardClass: '' }),
        tribunal:           Object.freeze({ chave: 'tribunal',           label: 'Tribunal',                 classeTag: 'tag-tribunal',              classeChip: 'chip-juizo',     icone: '🏛️', isParte: false, isExecucao: false, isOficial: true,  bgCardClass: '' }),
        secretaria:         Object.freeze({ chave: 'secretaria',         label: 'Secretaria',               classeTag: 'tag-secretaria',            classeChip: 'chip-auxiliar',  icone: '📋', isParte: false, isExecucao: false, isOficial: true,  bgCardClass: '' }),
        terceiroSecretaria: Object.freeze({ chave: 'terceiroSecretaria', label: 'Terceiro / Secretaria',    classeTag: 'tag-terceiro-secretaria',   classeChip: 'chip-auxiliar',  icone: '🏛️', isParte: false, isExecucao: false, isOficial: true,  bgCardClass: '' }),
        auxiliar:           Object.freeze({ chave: 'auxiliar',           label: 'Auxiliar da Justiça',      classeTag: 'tag-auxiliar-da-justica',   classeChip: 'chip-auxiliar',  icone: '⚖️', isParte: false, isExecucao: false, isOficial: true,  bgCardClass: '' }),
        perito:             Object.freeze({ chave: 'perito',             label: 'Perito',                   classeTag: 'tag-perito',                classeChip: 'chip-perito',    icone: '🔍', isParte: false, isExecucao: false, isOficial: false, bgCardClass: '' }),
        neutro:             Object.freeze({ chave: 'neutro',             label: '',                         textoBotao: 'Sem indicar parte',        classeTag: '',               classeChip: 'chip-neutro', icone: '📄', isParte: false, isExecucao: false, isOficial: false, bgCardClass: '' })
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
        return FASES_METODOLOGICAS[Number(faseNum)] || FASES_METODOLOGICAS[4];
    }

    /**
     * Gera texto curto para o atributo nativo `title` dos botões de qualificação,
     * antecipando como a IA interpretará a combinação Peça × Origem (sem acoplamento ao ExportManager).
     */
    function descreverLeituraIA(conf, chavePolo) {
        const natureza = conf?.natureza || 'prova_autos';
        const poloConf = POLO_CONFIG[chavePolo];

        if (natureza === 'alegacao_recurso') return 'Na exportação para IA: Alegação Recursal';
        if (natureza === 'alegacao_contrarrazoes') return 'Na exportação para IA: Contraminuta / Defesa Recursal';
        if (natureza === 'decisao_recorrida') return 'Na exportação para IA: Decisão Denegatória / Origem';
        if (natureza === 'ato_judicial_oficial') return 'Na exportação para IA: Ato Judicial / Certidão Oficial';
        if (natureza === 'prova_autos') {
            return chavePolo === 'neutro'
                ? 'Na exportação para IA: Prova de Pressuposto (neutra, sem parte vinculada)'
                : 'Na exportação para IA: Elemento Probatório de Pressuposto';
        }
        if (natureza === 'hibrido_polo') {
            if (poloConf?.isOficial) return 'Na exportação para IA: Ato Judicial / Certidão Oficial';
            if (chavePolo === 'neutro' || chavePolo === 'perito') {
                return 'Na exportação para IA: Elemento Probatório dos Autos';
            }
            return 'Na exportação para IA: Alegação / Manifestação de Parte';
        }
        return 'Na exportação para IA: Limites da Lide / Alegação';
    }

    /**
     * Coleta apenas nomes genuinamente manuais (cartões com docBase) do processo atual,
     * alimentando o <datalist> de sugestões de Prova Documental Genérica.
     */
    function listarNomesManuais(topicosArray) {
        const vistos = new Map();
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
let _wizardVicioSelecionado = null; // Variável global de transporte para o vício
let _wizardRascunhoRefazer = null;  // Preserva comentário, agrupamento e vício ao clicar em "Refazer Área"
let _wizardNomeManualPendente = '';

function _atualizarDatalistDocsManuais() {
    let datalist = document.getElementById('datalist-docs-manuais');
    if (!datalist) {
        datalist = document.createElement('datalist');
        datalist.id = 'datalist-docs-manuais';
        document.body.appendChild(datalist);
    }
    datalist.innerHTML = '';
    const nomes = window.DocCatalog ? window.DocCatalog.listarNomesManuais(typeof topicos !== 'undefined' ? topicos : []) : [];
    nomes.forEach(nome => {
        const opt = document.createElement('option');
        opt.value = nome;
        datalist.appendChild(opt);
    });
}

function renderizarFasesModais(context) {
    const tabsContainer = document.getElementById(`${context}-phase-tabs`);
    const listContainer = document.getElementById(`lista-docs-${context}`);
    if (!tabsContainer || !listContainer) return;
    
    const fases = [
        { id: 1, nome: '1. Escopo' },
        { id: 2, nome: '2. Provocação' },
        { id: 3, nome: '3. Decisão' },
        { id: 4, nome: '4. Validação' }
    ];

    tabsContainer.innerHTML = '';
    fases.forEach(f => {
        const btn = document.createElement('button');
        btn.className = `phase-tab-btn`;
        btn.textContent = f.nome;
        btn.onclick = (e) => {
            e.stopPropagation();
            Array.from(tabsContainer.children).forEach(b => b.className = 'phase-tab-btn');
            btn.classList.add(`active-f${f.id}`);
            
            listContainer.innerHTML = '';
            DOC_CONFIG.filter(doc => doc.fase === f.id).forEach(doc => {
                const docBtn = document.createElement('button');
                docBtn.className = `doc-btn ${doc.tipo}`;
                docBtn.textContent = doc.label;
                docBtn.onclick = (e) => { e.stopPropagation(); selecionarDocumento(doc.label, doc.polo || 'DUAL', context); };
                listContainer.appendChild(docBtn);
            });
        };
        tabsContainer.appendChild(btn);
    });
}

function toggleAgruparPopup() {
    const radioChecked = document.querySelector('input[name="modo_agrupar_popup"]:checked');
    const isAgrupar = Boolean(radioChecked && radioChecked.value === 'agrupar');
    const input = document.getElementById('input-ideia-popup');
    const vicioSelect = document.getElementById('vicio-popup-select');
    const vicioBox = document.getElementById('vicio-popup-box');

    if (input && !isAgrupar) {
        input.value = '';
    }
    // Mantém o seletor de óbice no fluxo (zero layout shift), alternando apenas estado ativo/inativo
    if (vicioBox) vicioBox.classList.toggle('is-inactive', isAgrupar);
    if (vicioSelect) vicioSelect.disabled = isAgrupar;

    if (window.IdeaGroupPicker) {
        window.IdeaGroupPicker.sincronizarUI('popup');
    }
}

function toggleAgruparWizard() {
    const radioChecked = document.querySelector('input[name="modo_agrupar_wizard"]:checked');
    const isAgrupar = Boolean(radioChecked && radioChecked.value === 'agrupar');
    const input = document.getElementById('input-ideia-wizard');
    const vicioSelect = document.getElementById('vicio-wizard-select');
    const vicioBox = document.getElementById('vicio-wizard-box');

    if (input && !isAgrupar) {
        input.value = '';
    }
    // Mantém o seletor de óbice no fluxo (zero layout shift), alternando apenas estado ativo/inativo
    if (vicioBox) vicioBox.classList.toggle('is-inactive', isAgrupar);
    if (vicioSelect) vicioSelect.disabled = isAgrupar;

    if (window.IdeaGroupPicker) {
        window.IdeaGroupPicker.sincronizarUI('wizard');
    }
}

function processarAgrupamento(topicoId, inputId) {
    const isWizard = inputId.includes('wizard');
    const radioName = isWizard ? 'modo_agrupar_wizard' : 'modo_agrupar_popup';
    const radioChecked = document.querySelector(`input[name="${radioName}"]:checked`);

    if (radioChecked && radioChecked.value === 'agrupar') {
        const inputEl = document.getElementById(inputId);
        const rawVal = inputEl ? inputEl.value : '';
        const hasBadInput = Boolean(inputEl && inputEl.validity && inputEl.validity.badInput);

        if (window.IdeaGroupPicker && typeof window.IdeaGroupPicker.resolverIndiceParaTopico === 'function') {
            const res = window.IdeaGroupPicker.resolverIndiceParaTopico(topicoId, rawVal, hasBadInput);
            if (!res.valido) {
                if (res.total === 0) {
                    exibirToast('Este tópico ainda não possui ideias para agrupar. Selecione "Nova Ideia".', 'aviso');
                } else {
                    exibirToast(`Selecione um círculo numerado ou informe um número inteiro entre 1 e ${res.total}.`, 'erro');
                    const listId = isWizard ? 'idea-circles-wizard' : 'idea-circles-popup';
                    const primeiroCirculo = document.querySelector(`#${listId} .idea-circle-btn`);
                    if (primeiroCirculo) primeiroCirculo.focus({ preventScroll: true });
                    else if (inputEl) inputEl.focus();
                }
                return false;
            }
            return res.realIndex;
        }

        const topico = topicos.find(t => t.id === topicoId);
        if (!topico || !Array.isArray(topico.anotacoes)) {
            exibirToast('Tópico de destino não encontrado.', 'erro');
            return false;
        }
        const indicesValidos = window.JurisIndexUtils
            ? window.JurisIndexUtils.obterIndicesReaisValidos(topico.anotacoes)
            : topico.anotacoes.map((_, i) => i);
        const limpo = rawVal.trim();
        if (hasBadInput || !/^[1-9]\d*$/.test(limpo)) {
            exibirToast(`Número inválido. O tópico tem ${indicesValidos.length} ideia(s).`, 'erro');
            if (inputEl) inputEl.focus();
            return false;
        }
        const numeroVisual = Number(limpo);
        if (!Number.isSafeInteger(numeroVisual) || numeroVisual < 1 || numeroVisual > indicesValidos.length) {
            exibirToast(`Número inválido. O tópico tem ${indicesValidos.length} ideia(s).`, 'erro');
            if (inputEl) inputEl.focus();
            return false;
        }
        return indicesValidos[numeroVisual - 1];
    }
    return null;
}

function _renderizarEtapaPolo(conf, docLabel, context, opts = {}) {
    const { polo = null, poloSugerido = null, modoAutoDetectado = false, nomeManualSugerido = null } = opts;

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
        // Suporta abertura assistida para peças de polo único no AI (Agravo, Trancado, Denegatória, Acórdão)
        const poloAuto = window.DocCatalog.resolverPolo(conf.polo);
        chavesPolo = poloAuto ? [poloAuto.chave] : ['autoraAgravante', 'reAgravada'];
    } else if (polo === 'FLEX') {
        chavesPolo = ['autoraAgravante', 'reAgravada', 'exequente', 'executada', 'secretaria', 'neutro'];
    } else if (conf && conf.isExecucao) {
        chavesPolo = ['exequente', 'executada', 'juizoTribunal', 'auxiliar'];
    } else {
        chavesPolo = ['autoraAgravante', 'reAgravada'];
    }

    let htmlBotoes = '';

    // 1. Campo opcional de nome manual inline (substitui window.prompt bloqueante)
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
                       placeholder="Ex: Apólice de Seguro Garantia, Certidão de Indisponibilidade, Comprovante PIX...">
                <span class="custom-doc-name-hint">Deixe vazio para manter "${labelSeguro}". Depois, escolha a origem abaixo.</span>
            </div>`;
    }

    // 2. Grade responsiva de botões rápidos de origem/parte
    const botoesGridHtml = chavesPolo.map(montarBotaoPolo).filter(Boolean).join('');
    htmlBotoes += `<div class="polo-buttons-grid">${botoesGridHtml}</div>`;

    // 3. Bloco de Atos de Terceiros (omitido em decisões oficiais para manter o fluxo limpo)
    const exibirAtosTerceiros = !(modoAutoDetectado && conf?.natureza === 'decisao_recorrida');
    if (exibirAtosTerceiros) {
        htmlBotoes += `
            <div style="display:flex; flex-direction:column; gap:6px; margin-top:4px; padding-top:8px; border-top:1px dashed #cbd5e1;">
                <p class="popup-label" style="margin:0;">Atos de Terceiros (Opcional):</p>
                <div style="display:flex; gap:6px;">
                    <input type="text" id="input-terceiro-desc-${context}" class="topic-select" placeholder="Ex: Cartório, Banco, Seguradora, Leiloeiro..." style="flex:1;">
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

function selecionarDocumento(docLabel, polo, context) {
    const topicoId = context === 'popup' ? document.getElementById('seletor-topico').value : _wizardTopicoSelecionado;
    if (!topicoId) { exibirToast('Selecione o tópico de destino primeiro.', 'aviso'); return; }

    const inputId = context === 'popup' ? 'input-ideia-popup' : 'input-ideia-wizard';

    // Validação preventiva (fail-fast): bloqueia avanço se "Agrupar" já estiver marcado com valor inválido.
    // O valor NÃO é salvo em cache para permitir alterações de modo na etapa seguinte (polo).
    const validacaoPrevia = processarAgrupamento(topicoId, inputId);
    if (validacaoPrevia === false) return;

    _wizardVicioSelecionado = null;

    // Validação Antecipada do Vício Alegado (quando no modo "Nova Ideia")
    if (validacaoPrevia === null) {
        const vicioSelectId = context === 'popup' ? 'vicio-popup-select' : 'vicio-wizard-select';
        const vicioEl = document.getElementById(vicioSelectId);
        const vicio = vicioEl ? vicioEl.value : '';
        if (!vicio) {
            exibirToast('Por favor, classifique o Vício Alegado antes de prosseguir.', 'erro');
            if (vicioEl) vicioEl.focus();
            return; // Bloqueia fluxo
        }
        _wizardVicioSelecionado = vicio;
    }

    const conf = window.DocCatalog ? window.DocCatalog.resolver(docLabel) : DOC_CONFIG.find(d => d.label === docLabel);
    const abrirEtapaPolo = (polo === 'DUAL' || polo === 'FLEX' || (conf && conf.tipo === 'dual'));

    if (abrirEtapaPolo) {
        if (context === 'popup') _limparBannerAutoDeteccaoPopup();
        _renderizarEtapaPolo(conf, docLabel, context, { polo, poloSugerido: null, modoAutoDetectado: false });
    } else {
        executarSalvamento(docLabel, polo, topicoId, context);
    }
}

function _sincronizarVicioPopupPorTopico(topicoId) {
    const vicioSelect = document.getElementById('vicio-popup-select');
    if (!vicioSelect) return;
    const topico = topicos.find(t => t.id === topicoId);
    const obicePadrao = topico ? (topico.tipoObice || topico.vicio || '') : '';
    const existeOpcao = Boolean(obicePadrao) && Array.from(vicioSelect.options).some(opt => opt.value === obicePadrao);
    vicioSelect.value = existeOpcao ? obicePadrao : '';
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

    if (sugestaoPeca.abrirEtapaPolo === false) {
        badge.textContent = `📌 ${rotuloOrigem}: ${sugestaoPeca.rotuloPeca}${faixaTxt} — selecione o tipo de decisão abaixo.`;
        badge.classList.add('extrator-auto-detect-badge--ambiguous');
    } else if (sugestaoPeca.isPoloAmbiguo) {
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
    const topicoId = context === 'popup' ? document.getElementById('seletor-topico').value : _wizardTopicoSelecionado;
    executarSalvamento(_docSelecionado, polo, topicoId, context);
}

function confirmarTerceiro(context, event) {
    if (event) event.stopPropagation();
    const input = document.getElementById(`input-terceiro-desc-${context}`);
    const desc = input ? input.value.replace(/\s+/g, ' ').trim() : '';
    if (!desc) {
        exibirToast('Descreva o terceiro (ex.: Banco, Seguradora, Cartório) antes de salvar.', 'aviso');
        if (input) input.focus();
        return;
    }
    const topicoId = context === 'popup' ? document.getElementById('seletor-topico').value : _wizardTopicoSelecionado;
    executarSalvamento(_docSelecionado, `Terceiro (${desc})`, topicoId, context);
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

    // 1. Resolução Just-In-Time (JIT) do agrupamento no momento exato do salvamento
    const inputId = context === 'popup' ? 'input-ideia-popup' : 'input-ideia-wizard';
    const targetIndex = processarAgrupamento(topicoId, inputId);
    if (targetIndex === false) return;

    const normalizedTargetIndex = Number.isInteger(targetIndex) ? targetIndex : null;

    // 2. Resolução Just-In-Time (JIT) do Vício Alegado (caso o usuário alterne para "Nova Ideia" na tela de polo)
    if (normalizedTargetIndex === null) {
        const vicioSelectId = context === 'popup' ? 'vicio-popup-select' : 'vicio-wizard-select';
        const vicioEl = document.getElementById(vicioSelectId);
        const vicio = vicioEl ? vicioEl.value : '';
        if (!vicio) {
            exibirToast('Por favor, classifique o Vício Alegado antes de prosseguir.', 'erro');
            if (vicioEl) vicioEl.focus();
            return;
        }
        _wizardVicioSelecionado = vicio;
    } else {
        _wizardVicioSelecionado = null;
    }

    // 3. Resolução de nome manual inline (preservando docBase canônico)
    const manualInput = document.getElementById(`input-doc-manual-${context}`);
    const nomeManual = manualInput ? manualInput.value.replace(/\s+/g, ' ').trim() : '';
    const documentoFinal = nomeManual || docLabel;
    const docBase = (nomeManual && nomeManual !== docLabel) ? docLabel : null;

    // 4. Identificar a fase via DocCatalog / DOC_CONFIG centralizado
    const conf = window.DocCatalog
        ? window.DocCatalog.resolver({ documento: documentoFinal, docBase })
        : DOC_CONFIG.find(d => d.label === docLabel);
    const faseNova = conf ? conf.fase : 4;

    // 5. Resolução e validação do texto revisado na prévia (antes do Guardrail e da memorização de tópico)
    let conteudoParaSalvar = pendingConteudo;
    if (context === 'popup' && pendingTipo === 'texto') {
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

    // 6. Middleware (Guardrail Client-Side para AI — avalia o texto já revisado)
    if (faseNova === 4 && normalizedTargetIndex === null) {
        // Isenta documentos classificados como 'dual' (Manifestações etc.)
        const isExtensoPermitido = conf && conf.tipo === 'dual';

        if (!isExtensoPermitido && pendingTipo === 'texto' && conteudoParaSalvar && conteudoParaSalvar.length > 500) {
            exibirToast("⚠️ AI Guardrail: Cuidado. Certifique-se de extrair dados objetivos. Evite extrair mérito de peças nesta fase.", "aviso");
        }
    }

    // 7. Memoriza último tópico usado tanto no fluxo de texto quanto no de recorte
    _ultimoTopicoUsadoId = topicoId;

    // 8. Execução normal e delegação ao core (mantendo assinatura posicional compatível com AudioManager)
    if (context === 'popup') {
        const comentario = document.getElementById('comentario-input').value.trim();
        salvarAnotacao(pendingTipo, conteudoParaSalvar, documentoFinal, polo, topicoId, comentario, normalizedTargetIndex, null, _wizardVicioSelecionado, docBase);
        fecharPopupClassificacao();
    } else {
        const comentario = document.getElementById('crop-comment-input').value.trim();
        salvarAnotacao('imagem', _wizardImagemCapturada, documentoFinal, polo, topicoId, comentario, normalizedTargetIndex, null, _wizardVicioSelecionado, docBase);
        fecharTudoWizard();
    }
    _wizardVicioSelecionado = null; // Libera memória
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
    // Defesa contra colisão de modais: fecha o popup de classificação de texto se estiver aberto
    if (typeof fecharPopupClassificacao === 'function') {
        fecharPopupClassificacao({ restoreFocus: false });
    }

    if (topicos.length === 0) {
        exibirToast('Crie pelo menos um Tópico Recursal antes de realizar recortes.', 'aviso');
        return;
    }

    if (window.PdfDrawingManager && PdfDrawingManager.isAtivo()) {
        PdfDrawingManager.desativar();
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
            initialFocus: () => step1?.querySelector('.jcs-trigger') || step1?.querySelector('button'),
            onClose: (ctx) => cancelarRecorteWizard(ctx)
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

    // Desativa a camada de texto E a camada de links (annotationLayer).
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
    
    // RESTAURAÇÃO: Remove o override inline para devolver o controle à cascata CSS
    // (preserva a pausa declarativa de pointer-events quando body.modo-desenho-ativo estiver ativo).
    document.querySelectorAll('.textLayer, .annotationLayer').forEach(l => l.style.pointerEvents = '');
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
    const vicioSelect  = document.getElementById('vicio-wizard-select');

    const topicoObjWizard = topicos.find(t => t.id === _wizardTopicoSelecionado);

    // Se o usuário veio de "Refazer Área", restaura os campos que ele já havia preenchido
    if (_wizardRascunhoRefazer) {
        if (commentInput) commentInput.value = _wizardRascunhoRefazer.comentario || '';
        if (vicioSelect)  vicioSelect.value  = _wizardRascunhoRefazer.vicio || '';
        const radioAlvo = document.querySelector(`input[name="modo_agrupar_wizard"][value="${_wizardRascunhoRefazer.modo}"]`);
        if (radioAlvo) radioAlvo.checked = true;
        if (ideiaInput) {
            ideiaInput.value = _wizardRascunhoRefazer.modo === 'agrupar' ? (_wizardRascunhoRefazer.numeroIdeia || '') : '';
        }
        _wizardRascunhoRefazer = null;
    } else {
        if (commentInput) commentInput.value = '';
        if (ideiaInput)   ideiaInput.value   = '';
        if (vicioSelect) {
            const obicePadrao = topicoObjWizard ? (topicoObjWizard.tipoObice || topicoObjWizard.vicio || '') : '';
            const existeOpcao = Boolean(obicePadrao) && Array.from(vicioSelect.options).some(opt => opt.value === obicePadrao);
            vicioSelect.value = existeOpcao ? obicePadrao : '';
        }
        const radioNova = document.querySelector('input[name="modo_agrupar_wizard"][value="nova"]');
        if (radioNova) radioNova.checked = true;
    }

    if (window.IdeaGroupPicker) {
        window.IdeaGroupPicker.renderizar('wizard', _wizardTopicoSelecionado);
    }
    toggleAgruparWizard();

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
            initialFocus: '#crop-comment-input',
            onClose: (ctx) => cancelarRecorteWizard(ctx)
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
    const vicioSelect  = document.getElementById('vicio-wizard-select');

    _wizardRascunhoRefazer = {
        comentario:  commentInput ? commentInput.value : '',
        modo:        radioChecked ? radioChecked.value : 'nova',
        numeroIdeia: ideiaInput   ? ideiaInput.value   : '',
        vicio:       vicioSelect  ? vicioSelect.value  : ''
    };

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
function cancelarRecorteWizard(ctx = {}) {
    fecharTudoWizard(ctx);
    desativarOverlayRecorte();
}

/** Utilitário interno: fecha os painéis visuais e zera todas as variáveis de estado do Wizard. */
function fecharTudoWizard(ctx = {}) {
    DropdownManager.fecharAtivo({ restoreFocus: false });
    resetarSubEtapasWizardPasso2();

    const step1 = document.getElementById('crop-wizard-step1');
    const step2 = document.getElementById('crop-wizard-step2');
    if (step1) step1.style.display = 'none';
    if (step2) step2.style.display = 'none';

    const optsClose = { restoreFocus: !ctx?.force && ctx?.restoreFocus !== false };
    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('crop-wizard-step2', optsClose);
        window.JurisBackdrop.close('crop-wizard-step1', optsClose);
    } else {
        const bk = document.getElementById('wizard-backdrop');
        if (bk) bk.style.display = 'none';
    }
    
    // LIMPEZA DE ESTADO DE COMPONENTES
    const commentInput = document.getElementById('crop-comment-input');
    if (commentInput) commentInput.value = '';

    if (window.IdeaGroupPicker) {
        window.IdeaGroupPicker.limpar('wizard');
    }

    const vicioWizard = document.getElementById('vicio-wizard-select');
    if (vicioWizard) {
        vicioWizard.value = '';
        vicioWizard.disabled = false;
    }
    const vicioWizardBox = document.getElementById('vicio-wizard-box');
    if (vicioWizardBox) vicioWizardBox.classList.remove('is-inactive');

    const radioNova = document.querySelector('input[name="modo_agrupar_wizard"][value="nova"]');
    if (radioNova) radioNova.checked = true;

    _wizardTopicoSelecionado = null;
    _wizardImagemCapturada   = null;
    _wizardRascunhoRefazer   = null;
    _wizardVicioSelecionado  = null;
    _wizardNomeManualPendente = '';
    
    // Prevenção de State Leakage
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

function fecharPopupClassificacao(ctx = {}) {
    DropdownManager.fecharAtivo({ restoreFocus: false });
    const popup = document.getElementById('classification-popup');
    if (popup) popup.style.display = 'none';

    const stepPolo = document.getElementById('popup-step-polo');
    const stepDoc = document.getElementById('popup-step-doc');
    if (stepPolo) stepPolo.style.display = 'none';
    if (stepDoc) stepDoc.style.display = 'block';

    // LIMPEZA DE ESTADO DE COMPONENTES (incondicional, incluindo campo de Óbice exclusivo do AI)
    if (window.IdeaGroupPicker) {
        window.IdeaGroupPicker.limpar('popup');
    }
    const vicioSelect = document.getElementById('vicio-popup-select');
    if (vicioSelect) {
        vicioSelect.value = '';
        vicioSelect.disabled = false;
    }
    const vicioPopupBox = document.getElementById('vicio-popup-box');
    if (vicioPopupBox) vicioPopupBox.classList.remove('is-inactive');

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

    // Limpa o estado global geométrico com segurança
    if (typeof _tempHighlightState !== 'undefined') {
        _tempHighlightState.rects = null;
        _tempHighlightState.paginaFisica = null;
    }

    if (window.getSelection) window.getSelection().removeAllRanges();

    const header = document.getElementById('popup-topic-color-feedback');
    if (header) header.style.height = '0';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('classification-popup', {
            restoreFocus: !ctx?.force && ctx?.restoreFocus !== false
        });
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
    document.querySelector('input[name="modo_agrupar_popup"][value="nova"]').checked = true;
    toggleAgruparPopup();

    DropdownManager.renderizar('seletor-topico', topicos, topicoMaisAEsquerdaId, () => {
        if (destinoHint) {
            destinoHint.textContent = '';
            destinoHint.hidden = true;
        }
    });

    // Dispara 'change' explicitamente para sincronizar agrupamento, cor e #vicio-popup-select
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

    if (sugestaoPeca && sugestaoPeca.abrirEtapaPolo !== false && sugestaoPeca.docLabel) {
        const confPeca = window.DocCatalog.resolver(sugestaoPeca.docLabel);
        _renderizarEtapaPolo(confPeca, sugestaoPeca.docLabel, 'popup', {
            polo: sugestaoPeca.poloSugerido,
            poloSugerido: sugestaoPeca.poloSugerido,
            modoAutoDetectado: true,
            nomeManualSugerido: sugestaoPeca.nomeManualSugerido || null
        });
        _atualizarBannerAutoDeteccaoPopup(sugestaoPeca);
    } else if (sugestaoPeca) {
        document.getElementById('popup-step-polo').style.display = 'none';
        document.getElementById('popup-step-doc').style.display = 'block';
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

    const txtArea = document.getElementById('comentario-input');
    txtArea.value = '';
    txtArea.style.display = (tipo === 'imagem') ? 'block' : 'none';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.open({
            id: 'classification-popup',
            backdropEl: '#classification-backdrop',
            modalEl: popup,
            displayMode: 'class',
            // Foco no contêiner do diálogo (compatível com ai_juris-backdrop.js) evita salvamento acidental por Enter
            initialFocus: () => (tipo === 'imagem' ? txtArea : popup),
            onClose: (ctx) => fecharPopupClassificacao(ctx)
        });
    } else if (tipo === 'imagem') {
        requestAnimationFrame(() => requestAnimationFrame(() => txtArea.focus()));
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

    // 1. Controla exibição do agrupamento e sincroniza o Óbice/Pressuposto padrão do tópico AI
    const box = document.getElementById('agrupamento-popup-box');
    box.style.display = e.target.value ? 'flex' : 'none';
    _sincronizarVicioPopupPorTopico(e.target.value);

    const inputIdeia = document.getElementById('input-ideia-popup');
    if (inputIdeia) inputIdeia.value = '';

    // 2. Renderiza os círculos de ideias existentes para o tópico selecionado
    if (window.IdeaGroupPicker) {
        if (e.target.value) {
            window.IdeaGroupPicker.renderizar('popup', e.target.value);
        } else {
            window.IdeaGroupPicker.limpar('popup');
        }
    }

    // 3. Controla o feedback visual de cor desacoplado (lê data-cor injetado na option)
    const header = document.getElementById('popup-topic-color-feedback');
    const selectedOpt = e.target.options[e.target.selectedIndex];

    if (e.target.value && selectedOpt.dataset.cor) {
        header.style.backgroundColor = selectedOpt.dataset.cor;
        header.style.height = '6px';
    } else {
        header.style.height = '0';
        header.style.backgroundColor = 'transparent';
    }
});

/* ================================================
   SELETOR VISUAL DE GRUPOS DE IDEIAS (IdeaGroupPicker — AI)
   Compartilhado entre Popup de Texto, Wizard de Recorte e Smart Move
   ================================================ */
window.IdeaGroupPicker = (function () {
    'use strict';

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

    const TECLAS_BLOQUEADAS_INT = new Set(['e', 'E', '+', '-', '.', ',']);

    const _metaPorBotao = new WeakMap();
    let _tooltipEl = null;
    let _tooltipDotEl = null;
    let _tooltipKickerEl = null;
    let _tooltipThesisEl = null;
    let _tooltipRaf = null;
    let _tooltipBtnAtivo = null;
    let _eventosGlobaisBound = false;

    function _obterElementos(context) {
        const cfg = _contextos[context];
        if (!cfg) return null;
        return {
            pickerEl: document.getElementById(cfg.pickerId),
            inputEl: document.getElementById(cfg.inputId),
            listEl: document.getElementById(cfg.listId),
            radioAgrupar: document.querySelector(`input[name="${cfg.radioName}"][value="agrupar"]`),
            radioNova: document.querySelector(`input[name="${cfg.radioName}"][value="nova"]`)
        };
    }

    function resolverIndiceParaTopico(topicoId, valorBruto, hasBadInput = false) {
        const listaTopicos = (typeof topicos !== 'undefined' && Array.isArray(topicos)) ? topicos : [];
        const topico = listaTopicos.find(t => t && t.id === topicoId);
        if (!topico || !Array.isArray(topico.anotacoes)) {
            return { valido: false, numeroVisual: null, realIndex: null, total: 0 };
        }
        if (window.JurisIndexUtils && typeof window.JurisIndexUtils.resolverIndiceAgrupamento === 'function') {
            return window.JurisIndexUtils.resolverIndiceAgrupamento(topico.anotacoes, valorBruto, hasBadInput);
        }

        const validos = [];
        topico.anotacoes.forEach((an, idx) => {
            if (an && !(typeof an.tipo === 'string' && an.tipo.startsWith('checkpoint'))) {
                validos.push(idx);
            }
        });
        const total = validos.length;
        if (hasBadInput) return { valido: false, numeroVisual: null, realIndex: null, total };
        const limpo = String(valorBruto ?? '').trim();
        if (!/^[1-9]\d*$/.test(limpo)) return { valido: false, numeroVisual: null, realIndex: null, total };
        const numeroVisual = Number(limpo);
        if (!Number.isSafeInteger(numeroVisual) || numeroVisual < 1 || numeroVisual > total) {
            return { valido: false, numeroVisual: null, realIndex: null, total };
        }
        return { valido: true, numeroVisual, realIndex: validos[numeroVisual - 1], total };
    }

    function _obterGruposDoTopico(topicoId) {
        const listaTopicos = (typeof topicos !== 'undefined' && Array.isArray(topicos)) ? topicos : [];
        const topico = listaTopicos.find(t => t && t.id === topicoId);
        if (!topico || !Array.isArray(topico.anotacoes)) {
            return { cor: '#1a3a5c', corTexto: '#ffffff', grupos: [] };
        }

        const cor = topico.cor || '#1a3a5c';
        const corTexto = (window.TopicsManager && typeof TopicsManager.obterCorContraste === 'function')
            ? TopicsManager.obterCorContraste(cor)
            : '#ffffff';

        const indicesValidos = (window.JurisIndexUtils && typeof window.JurisIndexUtils.obterIndicesReaisValidos === 'function')
            ? window.JurisIndexUtils.obterIndicesReaisValidos(topico.anotacoes)
            : topico.anotacoes
                .map((an, idx) => (an && !(typeof an.tipo === 'string' && an.tipo.startsWith('checkpoint')) ? idx : -1))
                .filter(idx => idx !== -1);

        const grupos = indicesValidos.map((realIndex, pos) => {
            const an = topico.anotacoes[realIndex] || {};
            const qtdCorrelacionados = Array.isArray(an.itensCorrelacionados) ? an.itensCorrelacionados.length : 0;
            const documento = String(an.documento || an.polo || 'Documento').trim();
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
        if (_tooltipEl && _tooltipEl.isConnected) return _tooltipEl;

        _tooltipEl = document.getElementById('idea-picker-tooltip');
        if (!_tooltipEl) {
            _tooltipEl = document.createElement('div');
            _tooltipEl.id = 'idea-picker-tooltip';
            _tooltipEl.className = 'idea-picker-tooltip';
            _tooltipEl.setAttribute('role', 'tooltip');
            _tooltipEl.setAttribute('aria-hidden', 'true');

            _tooltipDotEl = document.createElement('span');
            _tooltipDotEl.className = 'idea-picker-tooltip__dot';
            _tooltipDotEl.setAttribute('aria-hidden', 'true');

            const body = document.createElement('span');
            body.className = 'idea-picker-tooltip__body';

            _tooltipKickerEl = document.createElement('span');
            _tooltipKickerEl.className = 'idea-picker-tooltip__kicker';

            _tooltipThesisEl = document.createElement('span');
            _tooltipThesisEl.className = 'idea-picker-tooltip__thesis';

            body.appendChild(_tooltipKickerEl);
            body.appendChild(_tooltipThesisEl);
            _tooltipEl.appendChild(_tooltipDotEl);
            _tooltipEl.appendChild(body);
            document.body.appendChild(_tooltipEl);
        } else {
            _tooltipDotEl = _tooltipEl.querySelector('.idea-picker-tooltip__dot');
            _tooltipKickerEl = _tooltipEl.querySelector('.idea-picker-tooltip__kicker');
            _tooltipThesisEl = _tooltipEl.querySelector('.idea-picker-tooltip__thesis');
        }

        _vincularEventosGlobaisTooltip();
        return _tooltipEl;
    }

    function ocultarTooltip() {
        if (_tooltipRaf !== null) {
            cancelAnimationFrame(_tooltipRaf);
            _tooltipRaf = null;
        }
        if (_tooltipBtnAtivo) {
            _tooltipBtnAtivo.removeAttribute('aria-describedby');
            _tooltipBtnAtivo = null;
        }
        if (_tooltipEl) {
            _tooltipEl.classList.remove('is-visible', 'is-flipped');
            _tooltipEl.setAttribute('aria-hidden', 'true');
        }
    }

    function _vincularEventosGlobaisTooltip() {
        if (_eventosGlobaisBound) return;
        _eventosGlobaisBound = true;

        document.addEventListener('pointerdown', ocultarTooltip, { capture: true, passive: true });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') ocultarTooltip();
        }, { passive: true });
        document.addEventListener('scroll', ocultarTooltip, { capture: true, passive: true });
        window.addEventListener('resize', ocultarTooltip, { passive: true });
    }

    function _agendarTooltip(btn) {
        const meta = _metaPorBotao.get(btn);
        if (!meta) return;

        const tooltip = _garantirTooltipDOM();
        if (_tooltipRaf !== null) cancelAnimationFrame(_tooltipRaf);

        const sufixoRef = meta.qtdPecas > 1
            ? `${meta.qtdPecas} peças`
            : `${meta.documento}${meta.pagina ? ` · fl. ${meta.pagina}` : ''}`;

        const sufixoOrigem = meta.bloqueado ? ' · Grupo atual (bloqueado)' : '';
        _tooltipDotEl.style.backgroundColor = meta.cor;
        _tooltipKickerEl.textContent = `Ideia ${meta.numeroVisual} · ${sufixoRef}${sufixoOrigem}`;

        if (meta.tese) {
            _tooltipThesisEl.textContent = meta.tese;
            _tooltipThesisEl.classList.remove('is-empty');
        } else {
            _tooltipThesisEl.textContent = 'Sem óbice/tese nomeado';
            _tooltipThesisEl.classList.add('is-empty');
        }

        // Posicionamento em 1 único rAF (padrão FastDOM: leituras em lote -> escritas em lote)
        _tooltipRaf = requestAnimationFrame(() => {
            _tooltipRaf = null;
            if (!btn.isConnected) return;

            const btnRect = btn.getBoundingClientRect();
            const tipW = tooltip.offsetWidth;
            const tipH = tooltip.offsetHeight;
            const vw = window.innerWidth;
            const MARGEM = 12;
            const GAP = 9;

            if (btnRect.width === 0 || tipW === 0) return;

            const btnCenterX = btnRect.left + (btnRect.width / 2);
            const left = Math.max(MARGEM, Math.min(btnCenterX - (tipW / 2), vw - tipW - MARGEM));

            let top = btnRect.top - tipH - GAP;
            let flipped = false;
            if (top < MARGEM) {
                top = btnRect.bottom + GAP;
                flipped = true;
            }

            const arrowLeft = Math.max(14, Math.min(btnCenterX - left, tipW - 14));

            if (_tooltipBtnAtivo && _tooltipBtnAtivo !== btn) {
                _tooltipBtnAtivo.removeAttribute('aria-describedby');
            }
            _tooltipBtnAtivo = btn;
            btn.setAttribute('aria-describedby', 'idea-picker-tooltip');

            tooltip.style.left = `${Math.round(left)}px`;
            tooltip.style.top = `${Math.round(top)}px`;
            tooltip.style.setProperty('--idea-tip-arrow-left', `${Math.round(arrowLeft)}px`);
            tooltip.classList.toggle('is-flipped', flipped);
            tooltip.classList.add('is-visible');
            tooltip.setAttribute('aria-hidden', 'false');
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
                if (e.pointerType !== 'mouse') return;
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
                if (btn && btn.matches(':focus-visible')) {
                    _agendarTooltip(btn);
                }
            });

            els.listEl.addEventListener('focusout', (e) => {
                const btn = e.target.closest('.idea-circle-btn');
                if (btn) ocultarTooltip();
            });

            els.listEl.addEventListener('scroll', ocultarTooltip, { passive: true });
        }

        if (els.inputEl && els.inputEl.dataset.pickerBound !== 'true') {
            els.inputEl.dataset.pickerBound = 'true';

            els.inputEl.addEventListener('keydown', (e) => {
                if (TECLAS_BLOQUEADAS_INT.has(e.key)) {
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

    /** Permite que outros módulos (ex.: ai_annotation-actions.js, AudioManager) reutilizem o mesmo motor sem duplicação. */
    function registrarContexto(context, cfg) {
        if (!context || !cfg) return;
        _contextos[context] = { ...cfg };
        _estado[context] = { topicoId: null, total: 0, indiceBloqueado: null, mensagemBloqueio: '' };
    }

    return {
        renderizar,
        sincronizarUI,
        selecionarPorCirculo,
        limpar,
        ocultarTooltip,
        resolverIndiceParaTopico,
        registrarContexto
    };
})();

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

// Chaves herdadas do módulo RO cujo value literal diverge do significado jurídico no AI
// (ex.: 'inicial' representa 'Recurso Ordinário Trancado', não 'Petição Inicial').
// O guarda de colisão compara essas chaves apenas pelo rótulo exibido e pelo DOC_NOMES.
const _CHAVES_ALIAS_HERDADAS_RO = new Set([
    'sentenca',
    'recurso_autora',
    'recurso_re',
    'recurso_re2',
    'contrarrazões_autora',
    'contrarrazões_re',
    'contrarrazões_re2',
    'inicial'
]);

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

    if (!destinoId || !docTipo || !window.JurisPecas || typeof JurisPecas.resolverProximoSegmento !== 'function') {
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
 * um Agravo de Instrumento ainda não reconciliado.
 */
function _ehConflitoComPendencia(docTipoPendente, contextoPagina) {
    if (!docTipoPendente || !contextoPagina) return false;
    if (contextoPagina.docTipo) return contextoPagina.docTipo !== docTipoPendente;
    const familias = {
        agravo_instrumento: ['recurso_autora', 'recurso_re', 'recurso_re2'],
        contraminuta:          ['contrarrazões_autora', 'contrarrazões_re', 'contrarrazões_re2', 'contrarrazoes_autora', 'contrarrazoes_re', 'contrarrazoes_re2'],
        contrarrazoes_recurso: ['contrarrazoes_recurso_autora', 'contrarrazoes_recurso_re', 'contrarrazoes_recurso_re2']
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
        agravo_instrumento: `📌 Agravo de Instrumento nesta página${faixaTxt} — selecione a parte (Autora, Ré 1 ou Ré 2).`,
        contraminuta:          `📌 Contraminuta nesta página${faixaTxt} — selecione a parte (Autora, Ré 1 ou Ré 2).`,
        contrarrazoes_recurso: `📌 Contrarrazões ao Recurso Principal nesta página${faixaTxt} — selecione a parte (Autora, Ré 1 ou Ré 2).`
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
            onClose: (ctx) => cancelarMarcadorExtracao(ctx)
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
    if (!window.PdfEngine || !PdfEngine.getPdfDoc()) {
        exibirToast('Carregue um PDF primeiro.', 'aviso'); return;
    }
    if (window.PdfDrawingManager && PdfDrawingManager.isAtivo()) {
        PdfDrawingManager.desativar();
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
    // Para chaves aliased herdadas do RO (ex.: 'inicial' = Recurso Ordinário Trancado), compara apenas
    // contra rótulo exibido e DOC_NOMES, evitando redirecionar indevidamente termos como "Inicial".
    if (selectValue === 'custom') {
        const jaExisteLegado = marcosAtuais.some(m => m.docTipo === docTipo);
        if (!jaExisteLegado) {
            const opcaoPadrao = Array.from(selectDocEl.options).find(opt => {
                if (!opt.value || opt.value === 'custom') return false;
                const valNorm = _CHAVES_ALIAS_HERDADAS_RO.has(opt.value)
                    ? ''
                    : _normalizarChaveComparacao(opt.value);
                const labelNorm = _normalizarChaveComparacao(opt.textContent);
                const nomeSSOT = window.JurisPecas?.DOC_NOMES?.[opt.value]
                    ? _normalizarChaveComparacao(window.JurisPecas.DOC_NOMES[opt.value])
                    : '';
                return (valNorm && valNorm === slugBaseCustom) || labelNorm === slugBaseCustom || nomeSSOT === slugBaseCustom;
            });

            if (opcaoPadrao) {
                selectDocEl.value = opcaoPadrao.value;
                _limparBannerAutoDeteccaoExtrator();
                const inputCustom = document.getElementById('extrator-doc-custom');
                if (inputCustom) {
                    inputCustom.setAttribute('hidden', '');
                    inputCustom.value = '';
                }
                _recalcularFronteiraAutomaticaExtrator();
                _atualizarFeedbackTrechoExtrator();
                exibirToast(
                    `Peça já disponível na lista padrão ("${opcaoPadrao.textContent.trim()}"). Selecionada automaticamente — clique em Fixar Alfinete para confirmar.`,
                    'aviso'
                );
                return;
            }
        }
    }

    const resolucao = (window.JurisPecas && typeof JurisPecas.resolverProximoSegmento === 'function')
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

    // Persistência Híbrida: injeta segmento, continua (se pausa válida) e docLabel apenas se existir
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
            if (resultadoCruzamento.preenchidos.length === 1) {
                const info = resultadoCruzamento.preenchidos[0];
                exibirToast(`Marco de ${fronteira} salvo! Atalho ${info.rotulo} definido na fl. ${info.page}.`, 'sucesso');
            } else {
                const resumo = resultadoCruzamento.preenchidos
                    .map(info => `${info.rotulo} (fl. ${info.page})`)
                    .join(', ');
                exibirToast(`Marco de ${fronteira} salvo! Atalhos definidos: ${resumo}.`, 'sucesso');
            }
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

        // Fix A2: normaliza a invariante `continua` nos marcos do tópico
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
    if (window.atualizarStatusBotaoExtrator) window.atualizarStatusBotaoExtrator();
};

window.cancelarMarcadorExtracao = function(ctx = {}) {
    DropdownManager.fecharAtivo({ restoreFocus: false });
    const popup = document.getElementById('extrator-wizard-popup');
    if (popup) popup.style.display = 'none';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('extrator-wizard', {
            restoreFocus: !ctx?.force && ctx?.restoreFocus !== false
        });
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
    if (window.isOverlayModalAtivo && window.isOverlayModalAtivo()) return;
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
    const debounced = function(...args) {
        clearTimeout(timeout);
        timeout = setTimeout(() => func.apply(this, args), wait);
    };
    debounced.cancel = () => clearTimeout(timeout);
    return debounced;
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
    let _radarIdleId = null;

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

    function cancelarRadar() {
        if (_radarTimer) {
            clearTimeout(_radarTimer);
            _radarTimer = null;
        }
        if (_radarIdleId && typeof window.cancelIdleCallback === 'function') {
            window.cancelIdleCallback(_radarIdleId);
            _radarIdleId = null;
        }
    }

    function agendarRadarAssincrono() {
        cancelarRadar();
        const runner = () => {
            _radarIdleId = null;
            analisarESugerir();
        };
        if (typeof window.requestIdleCallback === 'function') {
            _radarTimer = setTimeout(() => {
                _radarTimer = null;
                _radarIdleId = window.requestIdleCallback(runner, { timeout: 300 });
            }, 30);
        } else {
            _radarTimer = setTimeout(() => {
                _radarTimer = null;
                runner();
            }, 50);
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
     * Atualiza apenas o snapshot de um único campo (ex: ctx-diretrizes ao alternar
     * o checkbox de auditoria) e reaplica os termos LGPD ativos nele, preservando
     * intactos os snapshots originais dos demais campos do modal.
     */
    function ressincronizarCampo(idCampo, valorBrutoOriginal) {
        const el = document.getElementById(idCampo);
        if (!el) return;
        const base = typeof valorBrutoOriginal === 'string' ? valorBrutoOriginal : (el.value || '');
        _snapshotsOriginais.set(idCampo, base);
        el.value = sanitizarString(base);
    }

    return {
        inicializarSessaoModal,
        ressincronizarCampo,
        adicionarTermoInput,
        aprovarSugestao,
        removerTermo,
        sanitizarString,
        agendarRadarAssincrono,
        cancelarRadar
    };
})();

/* --- FUNÇÃO DE LIMPEZA MANUAL --- */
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
    // 1. CONTRATO DE ACOPLAMENTO DOM (Mapeado via Acessibilidade do ai_index.html)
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
            const prosseguir = confirm("A caixa já contém texto novo. Deseja sobrescrevê-lo com o histórico restaurado?");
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
                // Trade-off documentado: Em navegadores que bloqueiam execCommand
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
        btnColar.removeAttribute('onclick'); // Previne double-fire de marcação suja legada
        btnColar.addEventListener('click', (e) => { e.preventDefault(); window.colarNaMinuta(); });
    } else {
        console.warn(`[Juris Notes] Setup Falhou: Botão "Colar" não encontrado (${CONFIG.seletorBtnColar}).`);
    }

    if (btnLimpar) {
        btnLimpar.removeAttribute('onclick'); // Previne double-fire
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

/**
 * Calcula e exibe no modal o diagnóstico de blindagem epistemológica do tópico ativo (AI).
 */
function _atualizarBadgeDiagnosticoEpistemologico(topico) {
    const badge = document.getElementById('epistemic-stats-badge');
    if (!badge || !topico || !Array.isArray(topico.anotacoes)) return;

    const chaveSemNome = (window.ExportManager && window.ExportManager.CHAVE_OBICE_SEM_NOME) || 'Óbice Não Nomeado';
    const anotacoesReais = topico.anotacoes.filter(a => a && (!a.tipo || !a.tipo.startsWith('checkpoint')));
    const totalIdeias = anotacoesReais.length;
    const qtdGlobais = (topico.diretrizesGlobais || []).filter(d => d.intencao !== 'nota').length;
    const mapaObices = topico.diretrizesPorObice || topico.diretrizesPorTese || {};

    let totalNosVinculantes = qtdGlobais;
    let ideiasSemDiretriz = 0;

    Object.values(mapaObices).forEach(arr => {
        if (Array.isArray(arr)) {
            totalNosVinculantes += arr.filter(d => d.intencao !== 'nota').length;
        }
    });

    anotacoesReais.forEach(an => {
        let nosCard = (an.subAnotacoes || []).filter(s => s.intencao !== 'nota').length;
        if (Array.isArray(an.itensCorrelacionados)) {
            an.itensCorrelacionados.forEach(ic => {
                nosCard += (ic.subAnotacoes || []).filter(s => s.intencao !== 'nota').length;
            });
        }
        totalNosVinculantes += nosCard;

        const chaveObice = (an.tese && an.tese.trim() !== '') ? an.tese : chaveSemNome;
        const temDirObice = Array.isArray(mapaObices[chaveObice]) &&
            mapaObices[chaveObice].some(d => d.intencao !== 'nota');

        if (nosCard === 0 && !temDirObice && qtdGlobais === 0 && !topico.veredito) {
            ideiasSemDiretriz++;
        }
    });

    if (ideiasSemDiretriz > 0) {
        badge.classList.add('has-warning');
        badge.textContent = `⚠️ ${totalIdeias} evidência(s) | ${totalNosVinculantes} Nó(s) Vinculante(s) | ${ideiasSemDiretriz} sem Nó (apenas contexto)`;
    } else {
        badge.classList.remove('has-warning');
        badge.textContent = `🛡️ ${totalIdeias} evidência(s) contextualizada(s) | ${totalNosVinculantes} Nó(s) de Ideia soberano(s)`;
    }
}

window.alternarAuditoriaCriticaIA = function(ativo) {
    if (!window.ExportManager) return;
    if (typeof ExportManager.setAuditoriaCriticaAtiva === 'function') {
        ExportManager.setAuditoriaCriticaAtiva(ativo);
    }
    const dadosTopico = ExportManager.obterDadosDoTopicoAtivo({ modo: 'minuta', auditoria: ativo });
    if (dadosTopico) {
        if (window.QuickRedactManager && typeof window.QuickRedactManager.ressincronizarCampo === 'function') {
            window.QuickRedactManager.ressincronizarCampo('ctx-diretrizes', dadosTopico.markdown);
        } else {
            const el = document.getElementById('ctx-diretrizes');
            if (el) el.value = dadosTopico.markdown;
        }
    }
};

let _copiaContextoTimer = null;
let _resetBotaoCopiaContexto = null;

/* --- ABERTURA ASSÍNCRONA DO MODAL DE CONTEXTO (COM EXTRAÇÃO JIT, TRAVA DE CONCORRÊNCIA E ISOLAMENTO POR TÓPICO) --- */
window.abrirModalGeradorContexto = async function() {
    if (typeof window.verificarSegurancaLGPDExportacao === 'function' && !window.verificarSegurancaLGPDExportacao()) {
        return;
    }
    if (!window.ExportManager) return;

    const chkAuditoria = document.getElementById('chk-auditoria-critica-ia');
    const auditoriaPreferida = typeof ExportManager.isAuditoriaCriticaAtiva === 'function'
        ? ExportManager.isAuditoriaCriticaAtiva()
        : true;
    if (chkAuditoria) chkAuditoria.checked = auditoriaPreferida;

    const dadosTopico = ExportManager.obterDadosDoTopicoAtivo({ modo: 'minuta', auditoria: auditoriaPreferida });
    if (!dadosTopico) {
        exibirToast('Selecione um tópico com provas estruturadas antes de gerar o contexto.', 'aviso');
        return;
    }

    if (typeof window.ExportManager?.isExporting === 'function' && ExportManager.isExporting()) {
        exibirToast('Aguarde a exportação de PDF em andamento terminar.', 'aviso');
        return;
    }

    // 1. UI UNBLOCKING: Feedback visual imediato antes da operação pesada na Main Thread
    const btnGerador = document.getElementById('btn-gerador-contexto');
    const originalHTML = btnGerador.innerHTML;
    btnGerador.innerHTML = "⏳";
    btnGerador.style.pointerEvents = "none";

    // Cede controle para o navegador renderizar o loading (micro-delay)
    await new Promise(resolve => setTimeout(resolve, 50));

    try {
        // 2. ESCOPO DE SESSÃO (PROCESSO + TÓPICO) E EXTRAÇÃO ASSÍNCRONA DINÂMICA
        const activeTabId = typeof TopicsManager !== 'undefined' ? TopicsManager.getActiveTabId() : null;
        const topicoBruto = topicos.find(t => t.id === activeTabId);
        _atualizarBadgeDiagnosticoEpistemologico(topicoBruto);

        const tagProcesso = document.getElementById('tag-numero-processo');
        const numProcessoAtual = tagProcesso ? (tagProcesso.textContent.trim() || 'Não informado') : 'Não informado';

        let mudouProcesso = false;
        let mudouTopico = false;
        try {
            const processoSalvoRef = sessionStorage.getItem('juris_ctx_processo_ref');
            const topicoSalvoRef = sessionStorage.getItem('juris_ctx_topico_ref');
            mudouProcesso = Boolean(processoSalvoRef && processoSalvoRef !== numProcessoAtual);
            mudouTopico = Boolean(topicoSalvoRef && activeTabId && topicoSalvoRef !== activeTabId);

            if (mudouProcesso || mudouTopico) {
                sessionStorage.removeItem('juris_ctx_sentenca');
                sessionStorage.removeItem('juris_ctx_recurso');
                sessionStorage.removeItem('juris_ctx_outras');
            }
        } catch (e) { /* Ignora se sessionStorage estiver bloqueado */ }

        const totalPaginasPdf = window.PdfEngine?.getPdfDoc?.()?.numPages || null;
        const marcosGerais = window.GeneralPinsManager ? GeneralPinsManager.getMarcos() : [];
        const pecasEfetivas = (topicoBruto && window.JurisPecas)
            ? JurisPecas.obterMarcosEfetivos(topicoBruto, marcosGerais, totalPaginasPdf).filter(p => p.completa && !p.invalida)
            : [];

        if (pecasEfetivas.length > 0 && window.ExportManager?.extrairTeoresIntegrais) {
            const extraidos = await ExportManager.extrairTeoresIntegrais(pecasEfetivas);

            let sentencaXML = '';
            let recursoXML = '';
            let outrasXML = '';

            extraidos.forEach(item => {
                const bloco = `\n${item.envelopado}\n`;
                if (item.categoria === 'decisao') sentencaXML += bloco;
                else if (item.categoria === 'recurso') recursoXML += bloco;
                else outrasXML += bloco; // 'resposta' (contraminuta/contrarrazões) e 'outra' (recurso trancado/custom_*)
            });

            try {
                if (sentencaXML) sessionStorage.setItem('juris_ctx_sentenca', sentencaXML.trim());
                else if (mudouTopico) sessionStorage.removeItem('juris_ctx_sentenca');

                if (recursoXML) sessionStorage.setItem('juris_ctx_recurso', recursoXML.trim());
                else if (mudouTopico) sessionStorage.removeItem('juris_ctx_recurso');

                // Sempre remove juris_ctx_outras se a extração atual não produziu peças complementares
                if (outrasXML) sessionStorage.setItem('juris_ctx_outras', outrasXML.trim());
                else sessionStorage.removeItem('juris_ctx_outras');
            } catch (e) { /* Ignora se sessionStorage estiver bloqueado */ }
        }

        // 3. ABERTURA E HIDRATAÇÃO DO MODAL
        document.getElementById('ctx-metadados').value = `Processo: ${numProcessoAtual}\nTópico: ${dadosTopico.nome}`;
        document.getElementById('ctx-diretrizes').value = dadosTopico.markdown;

        try {
            sessionStorage.setItem('juris_ctx_processo_ref', numProcessoAtual);
            sessionStorage.setItem('juris_ctx_topico_ref', activeTabId || '');

            document.getElementById('ctx-minuta-anterior').value = sessionStorage.getItem('juris_ctx_minuta') || '';
            document.getElementById('ctx-rascunho-ia').value = sessionStorage.getItem('juris_ctx_rascunho') || '';
            document.getElementById('ctx-teor-sentenca').value = sessionStorage.getItem('juris_ctx_sentenca') || '';
            document.getElementById('ctx-teor-recurso').value = sessionStorage.getItem('juris_ctx_recurso') || '';

            const elOutras = document.getElementById('ctx-teor-outras');
            const boxOutras = document.getElementById('box-ctx-outras-pecas');
            const valorOutras = sessionStorage.getItem('juris_ctx_outras') || '';
            if (elOutras) elOutras.value = valorOutras;
            if (boxOutras) boxOutras.style.display = valorOutras.trim() ? 'block' : 'none';
        } catch (e) { /* Ignora se bloqueado por restrições do navegador */ }

        // Inicializa snapshots de reversão, aplica chips salvos e agenda o Radar em idle time
        if (window.QuickRedactManager) {
            window.QuickRedactManager.inicializarSessaoModal();
        }

        const modalContexto = document.getElementById('modal-gerador-contexto');
        if (modalContexto) modalContexto.style.display = 'flex';

        if (window.JurisBackdrop) {
            window.JurisBackdrop.open({
                id: 'gerador-contexto',
                backdropEl: '#gerador-contexto-backdrop',
                modalEl: modalContexto,
                initialFocus: '#input-termo-curto-lgpd',
                onClose: (ctx) => window.fecharModalGeradorContexto(ctx)
            });
        } else {
            const bk = document.getElementById('gerador-contexto-backdrop');
            if (bk) bk.style.display = 'block';
        }

    } catch (error) {
        if (error && error.message === 'EXPORT_BUSY') {
            exibirToast('Aguarde a exportação em andamento terminar antes de abrir o Gerador.', 'aviso');
        } else if (error && error.message === 'REDACTION_ENGINE_UNAVAILABLE') {
            return;
        } else {
            console.error("Erro na compilação do contexto:", error);
            exibirToast("Erro ao processar os trechos. Tente marcar novamente.", "erro");
        }
    } finally {
        // Restaura botão original
        btnGerador.innerHTML = originalHTML;
        btnGerador.style.pointerEvents = "auto";
    }
};

window.fecharModalGeradorContexto = function(ctx = {}) {
    if (_copiaContextoTimer) {
        clearTimeout(_copiaContextoTimer);
        _copiaContextoTimer = null;
    }
    if (typeof _resetBotaoCopiaContexto === 'function') {
        _resetBotaoCopiaContexto();
    }
    if (ctx?.force && window.salvarRascunhoContextoDebounced?.cancel) {
        window.salvarRascunhoContextoDebounced.cancel();
    }
    if (window.QuickRedactManager?.cancelarRadar) {
        window.QuickRedactManager.cancelarRadar();
    }

    const modalContexto = document.getElementById('modal-gerador-contexto');
    if (modalContexto) modalContexto.style.display = 'none';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('gerador-contexto', {
            restoreFocus: !ctx?.force && ctx?.restoreFocus !== false
        });
    } else {
        const bk = document.getElementById('gerador-contexto-backdrop');
        if (bk) bk.style.display = 'none';
    }
};

/* --- ATUALIZAÇÃO DA EXPORTAÇÃO COM TRAVA LGPD, ENVELOPES EPISTEMOLÓGICOS E ÂNCORA FINAL --- */
window.gerarECopiarContexto = function(modo = 'pro') {
    if (typeof window.verificarSegurancaLGPDExportacao === 'function' && !window.verificarSegurancaLGPDExportacao()) {
        return;
    }
    const nomeAcao = modo === 'interno' ? 'copiar DADOS COMPLETOS para ChatJT' : 'copiar DADOS SEGUROS para Gemini PRO';
    
    // Guardrail context-aware
    if (window.BalancaManager && !window.BalancaManager.executarGuardrailDeTarefas(nomeAcao)) {
        exibirToast('Cópia interrompida pelo usuário.', 'aviso');
        return; 
    }

    if (_copiaContextoTimer) {
        clearTimeout(_copiaContextoTimer);
        _copiaContextoTimer = null;
    }
    if (typeof _resetBotaoCopiaContexto === 'function') {
        _resetBotaoCopiaContexto();
    }

    const btnId = modo === 'interno' ? 'btn-copiar-contexto-interno' : 'btn-copiar-contexto-pro';
    const btn = document.getElementById(btnId);
    
    const targetTextNode = btn.querySelector('.btn-main-text');
    const originalText = targetTextNode.innerText;
    const topicoAtivo = topicos.find(t => t.id === TopicsManager.getActiveTabId());
    const lembreteFinal = (window.ExportManager && typeof window.ExportManager.gerarLembreteFinalHierarquia === 'function')
        ? window.ExportManager.gerarLembreteFinalHierarquia(topicoAtivo)
        : '';
    
    let outputFinal = "";
    
    const minuta = document.getElementById('ctx-minuta-anterior').value.trim();
    if (minuta) outputFinal += "== MINUTA_ATUAL ==\n" + minuta + "\n\n";
    
    outputFinal += "== METADADOS E TÓPICO ==\n" + document.getElementById('ctx-metadados').value.trim() + "\n\n";
    outputFinal += "== DIRETRIZES E MATRIZ EPISTEMOLÓGICA ==\n" + document.getElementById('ctx-diretrizes').value.trim() + "\n" + lembreteFinal + "\n";
    
    const rascunho = document.getElementById('ctx-rascunho-ia').value.trim();
    if (rascunho) outputFinal += "== RASCUNHO BASE ==\n" + rascunho + "\n\n";

    // INJEÇÃO XML SIGILOSA: Só ocorre se o modo for interno
    if (modo === 'interno') {
        const sentenca = document.getElementById('ctx-teor-sentenca').value.trim();
        const recurso = document.getElementById('ctx-teor-recurso').value.trim();
        const outrasPecas = document.getElementById('ctx-teor-outras')?.value.trim() || '';
        const envelopar = window.ExportManager?.enveloparTeorIntegral;

        if (sentenca || recurso || outrasPecas) {
            outputFinal += "<acervo_de_inteiros_teores_nao_vinculantes>\n";
            outputFinal += "[REGRA DE HIERARQUIA]: Os inteiros teores abaixo servem apenas de consulta processual e aferição de dialeticidade/limites do agravo. Jamais sobreponha alegações das partes ou fundamentos superados da origem aos Nós de Ideia.\n\n";
            if (sentenca) {
                const blocoSentenca = typeof envelopar === 'function' ? envelopar('sentenca', sentenca) : sentenca;
                outputFinal += "  <inteiro_teor_sentenca>\n";
                outputFinal += `    ${blocoSentenca.replace(/\n/g, '\n    ')}\n`;
                outputFinal += "  </inteiro_teor_sentenca>\n\n";
            }
            if (recurso) {
                const blocoRecurso = typeof envelopar === 'function' ? envelopar('recurso', recurso) : recurso;
                outputFinal += "  <inteiro_teor_recurso>\n";
                outputFinal += `    ${blocoRecurso.replace(/\n/g, '\n    ')}\n`;
                outputFinal += "  </inteiro_teor_recurso>\n";
            }
            if (outrasPecas) {
                const blocoOutras = typeof envelopar === 'function' ? envelopar('outras_pecas', outrasPecas) : outrasPecas;
                outputFinal += "\n  <outras_pecas_autos>\n";
                outputFinal += `    ${blocoOutras.replace(/\n/g, '\n    ')}\n`;
                outputFinal += "  </outras_pecas_autos>\n";
            }
            outputFinal += "</acervo_de_inteiros_teores_nao_vinculantes>\n";
            outputFinal += lembreteFinal;
        }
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
        
        const restaurarBotao = () => {
            targetTextNode.innerText = originalText;
            btn.style.backgroundColor = modo === 'interno' ? '#f57c00' : 'var(--trt-blue)';
            _resetBotaoCopiaContexto = null;
        };
        if (_copiaContextoTimer) clearTimeout(_copiaContextoTimer);
        _resetBotaoCopiaContexto = restaurarBotao;
        _copiaContextoTimer = setTimeout(() => {
            _copiaContextoTimer = null;
            restaurarBotao();
            if (typeof window.fecharModalGeradorContexto === 'function') window.fecharModalGeradorContexto();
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
    
    const restaurarBotao = () => {
        targetTextNode.innerText = originalText;
        btn.style.backgroundColor = modo === 'interno' ? '#f57c00' : 'var(--trt-blue)';
        _resetBotaoCopiaContexto = null;
    };
    if (_copiaContextoTimer) clearTimeout(_copiaContextoTimer);
    _resetBotaoCopiaContexto = restaurarBotao;
    // Retorna visual do botão após 3s, mas NÃO fecha o modal
    _copiaContextoTimer = setTimeout(() => {
        _copiaContextoTimer = null;
        restaurarBotao();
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

    const fronteira = pin.dataset.tooltipFronteira === 'inicio' ? 'INÍCIO' : 'FIM';
    const docTipo = pin.dataset.tooltipDoc;
    const topicoNome = pin.dataset.tooltipTopico;

    // Dicionário fallback adaptado ao Módulo AI (usado apenas se JurisPecas ainda não estiver carregado)
    const docNomesFallback = {
        sentenca: "Decisão Agravada / Sentença",
        decisao_originaria: "Sentença / Decisão Originária",
        recurso_autora: "Agravo de Instrumento (Autora)",
        recurso_re: "Agravo de Instrumento (Ré 1)",
        recurso_re2: "Agravo de Instrumento (Ré 2)",
        contrarrazões_autora: "Contraminuta (Autora)",
        contrarrazões_re: "Contraminuta (Ré 1)",
        contrarrazões_re2: "Contraminuta (Ré 2)",
        inicial: "Recurso Ordinário Trancado",
        agravo_peticao_trancado: "Agravo de Petição Trancado",
        contrarrazoes_recurso_autora: "Contrarrazões ao Recurso Principal (Autora)",
        contrarrazoes_recurso_re: "Contrarrazões ao Recurso Principal (Ré 1)",
        contrarrazoes_recurso_re2: "Contrarrazões ao Recurso Principal (Ré 2)",
        embargos_declaracao: "Embargos de Declaração",
        certidao_intimacao: "Certidão de Intimação / Publicação",
        guia_preparo: "Guia de Preparo (Custas / Depósito / GFIP)",
        comprovante_bancario: "Comprovante Bancário / Seguro Garantia",
        procuracao_mandato: "Procuração / Substabelecimento",
        manifestacao_parte: "Manifestação de Parte"
    };

    const rawName = window.JurisPecas
        ? JurisPecas.resolverNome(docTipo, pin.dataset.tooltipDocLabel)
        : (pin.dataset.tooltipDocLabel || docNomesFallback[docTipo] || (docTipo ? docTipo.replace(/^custom_/, '').toUpperCase() : 'DESCONHECIDO'));
    const nomeBonito = window.TopicsManager ? TopicsManager.escaparHTML(rawName) : rawName;
    const safeTopicoNome = window.TopicsManager ? TopicsManager.escaparHTML(topicoNome) : topicoNome;

    const qtdVinculos = parseInt(pin.dataset.tooltipVinculos || '0', 10);
    const linhaVinculos = pin.classList.contains('pdf-extrator-pin--geral')
        ? `<br><b>Vínculos:</b> ${qtdVinculos > 0 ? `Vinculada a ${qtdVinculos} tópico(s)` : 'Sem tópicos vinculados ainda'}`
        : '';

    const papel = pin.dataset.tooltipPapel || (pin.dataset.tooltipFronteira === 'inicio' ? 'inicio_simples' : 'fim_simples');
    const numTrecho = pin.dataset.tooltipTrecho || '1';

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

    // 2. DOM MUTATION: Injeta o novo conteúdo com formatação consistente (com escape anti-XSS)
    _cachedTooltip.innerHTML = `
        <strong style="color: ${corFronteira};">${tituloMarco}</strong>
        <span style="display:block; margin-top:4px; font-size: 0.8rem; color:#ecf0f1;">
            <b>Doc:</b> ${nomeBonito}<br>
            <b>Tópico:</b> ${safeTopicoNome}${linhaVinculos}
        </span>
    `;

    // Renderiza em modo oculto primeiro para calcular as dimensões reais do elemento no DOM
    _cachedTooltip.classList.remove('visible');
    _cachedTooltip.style.display = 'block';

    // 3. ANCORAGEM GEOMÉTRICA FIXA: Cálculo estático com base na posição do pino (Evita Stale State do cursor)
    const pinRect = pin.getBoundingClientRect();
    const tooltipRect = _cachedTooltip.getBoundingClientRect();
    
    let x = pinRect.left + (pinRect.width / 2) - (tooltipRect.width / 2);
    let y = pinRect.bottom + 10;

    // Boundary checks para proteção do viewport (Viewport Collision Prevention)
    if (x + tooltipRect.width > window.innerWidth) x = window.innerWidth - tooltipRect.width - 15;
    if (x < 0) x = 15;
    if (y + tooltipRect.height > window.innerHeight) y = pinRect.top - tooltipRect.height - 10;

    _cachedTooltip.style.left = `${x}px`;
    _cachedTooltip.style.top = `${y}px`;

    // 4. PAINT/ANIMATION TIER: Exibição gradual pós-delay
    _cachedTooltip._timer = setTimeout(() => {
        requestAnimationFrame(() => _cachedTooltip.classList.add('visible'));
    }, 150);
});

document.addEventListener('mouseout', (e) => {
    const pin = e.target.closest('.pdf-extrator-pin');
    if (!pin || !_cachedTooltip) return;

    // BOUNDARY CHECK: Se o movimento do mouse ocorreu internamente ao pino, ignora o fechamento
    if (pin.contains(e.relatedTarget)) return;

    // Cancela o ciclo de abertura caso o mouse saia antes de expirar o timeout de ativação
    if (_cachedTooltip._timer) clearTimeout(_cachedTooltip._timer);

    _cachedTooltip.classList.remove('visible');
    
    // Libera o espaço de exibição no DOM após o encerramento da transição CSS (200ms)
    _cachedTooltip._timer = setTimeout(() => { 
        _cachedTooltip.style.display = 'none'; 
    }, 200);
});

/* =========================================================
   MÓDULO DE GERENCIAMENTO DO MODAL DE TEMAS
   ========================================================= */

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
    const modal = document.getElementById('modal-temas');
    if (modal) modal.style.display = 'flex';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.open({
            id: 'modal-temas',
            backdropEl: '#temas-modal-backdrop',
            modalEl: modal,
            returnFocusEl: document.querySelector('.sidebar-logo-container'),
            initialFocus: () => modal?.querySelector('.btn-tema-opcao.is-active-theme') || modal?.querySelector('.btn-tema-opcao'),
            onClose: (ctx) => window.fecharModalTemas(ctx)
        });
    } else {
        const bk = document.getElementById('temas-modal-backdrop');
        if (bk) bk.style.display = 'block';
    }
};

window.fecharModalTemas = function(ctx = {}) {
    const modal = document.getElementById('modal-temas');
    if (modal) modal.style.display = 'none';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('modal-temas', {
            restoreFocus: !ctx?.force && ctx?.restoreFocus !== false
        });
    } else {
        const bk = document.getElementById('temas-modal-backdrop');
        if (bk) bk.style.display = 'none';
    }
};

window.selecionarTemaComFeedback = function(categoria, tema) {
    // 1. Invoca a lógica principal de negócio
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
        const groqInput = document.getElementById('input-api-groq');
        const geminiInput = document.getElementById('input-api-gemini');
        
        if (groqInput) groqInput.value = config.groqKey || '';
        if (geminiInput) geminiInput.value = config.geminiKey || '';
        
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
        const veioDoMenuJuris = Boolean(jurisMenu && window.getComputedStyle(jurisMenu).display !== 'none');
        if (jurisMenu) jurisMenu.style.display = 'none';

        const ativoAtual = document.activeElement;
        const returnFocusEl = veioDoMenuJuris
            ? document.querySelector('.sidebar-logo-container')
            : (ativoAtual && ativoAtual !== document.body
                ? ativoAtual
                : document.querySelector('.sidebar-logo-container'));

        const modal = document.getElementById('modal-ia-config');
        if (modal) modal.style.display = 'flex';

        if (window.JurisBackdrop) {
            window.JurisBackdrop.open({
                id: 'ia-config',
                backdropEl: '#ia-modal-backdrop',
                modalEl: modal,
                returnFocusEl,
                initialFocus: () => document.getElementById(config.provedor === 'groq' ? 'input-api-groq' : 'input-api-gemini'),
                onClose: (ctx) => fecharModal(ctx)
            });
        } else {
            const bk = document.getElementById('ia-modal-backdrop');
            if (bk) bk.style.display = 'block';
        }
    }

    function fecharModal(ctx = {}) {
        // Apenas sincroniza a UI para remover digitações não salvas (sem testar) e fecha
        syncUI();
        const modal = document.getElementById('modal-ia-config');
        if (modal) modal.style.display = 'none';

        if (window.JurisBackdrop) {
            window.JurisBackdrop.close('ia-config', {
                restoreFocus: !ctx?.force && ctx?.restoreFocus !== false
            });
        } else {
            const bk = document.getElementById('ia-modal-backdrop');
            if (bk) bk.style.display = 'none';
        }
    }

    function selecionarProvedor(prov) {
        config.provedor = prov;
        salvarConfig(); 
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

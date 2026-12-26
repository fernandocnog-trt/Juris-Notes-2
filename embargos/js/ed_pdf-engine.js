/* ================================================
   MOTOR DE RENDERIZAÇÃO DE PDF E METADADOS (ED)
   Módulo isolado para gestão do PDF.js, Canvas e DOM do Inteiro Teor
   ================================================ */
window.PdfEngine = (function () {
    'use strict';

    // Constantes do Motor de Visualização por Página
    const BASE_SCALE = 1.5;
    const ZOOM_STEPS = [0.6, 0.75, 0.9, 1.0, 1.25, 1.5, 1.75, 2.0, 2.5];
    const MAX_CANVAS_PIXELS = 16777216;          // Teto 4096x4096 preservado (nitidez total em 200% e zoom 2.5x)
    const MAX_CONCURRENT_RENDERS = 2;            // Limite de concorrência para o único Web Worker do PDF.js
    const FAST_SCROLL_VELOCITY_PX_MS = 2.5;      // Limiar de arraste rápido para ativar velocity gating
    const FAST_SCROLL_DEBOUNCE_MS = 85;          // Retenção aplicada APENAS em rolagem rápida
    const MAX_PERF_SAMPLES = 50;
    const EXTERNAL_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

    // Estado Privado do Motor
    let _loadingTask = null;
    let _pdfDoc = null;
    let _docEpoch = 0;                           // Contador monotônico de geração para invalidar Promises órfãs
    let _loadSeq = 0;                            // Guarda transacional para cargas/modais de divergência concorrentes
    let _currentPage = 1;
    let _pageLabelsGlobais = null;
    const _pageMetadataCache = new Map();
    const _footerBoundaryCache = new Map();

    let _pdfRenderObserver = null;
    let _pdfInteractiveObserver = null;
    let _pdfReadTracker = null;
    let _pdfDestroyObserver = null;
    const _activePages = new Set();

    const _pageViewOverrides = new Map();        // Map<pageNum, { zoom: number, rotation: number }>
    const _pageBaseDimensions = new Map();       // Map<pageNum, { width: number, height: number }>
    const _pendingTransforms = new Map();        // Fila coalescida por página
    const _scrollAnchors = new Map();            // Map<pageNum, { ratioY, ratioX, baseRotation }>

    // Estado do Agendador Único (porta exclusiva de renderização)
    const _renderZonePages = new Set();          // Faixa 1200px
    const _interactiveZonePages = new Set();     // Faixa 250px (viewport + vizinha cross-page)
    const _renderQueue = new Map();              // Map<pageNum, { container, isTransformUpdate, urgente }>
    const _inFlightRenders = new Map();          // Map<pageNum, { jobId, container, isTransformUpdate }>
    const _textLayerPending = new Map();         // Map<pageNum, { num, container, viewport, renderSeq, textLayer, docRef, epoch }>
    const _textLayerInFlight = new Map();        // Map<pageNum, renderSeq> (evita corrida entre renderSeq antigo e novo)
    let _renderJobSeq = 0;

    // Velocity Gating e Direção de Leitura
    let _scrollDirection = 1;                    // 1 = descendo, -1 = subindo
    let _lastScrollTop = 0;
    let _lastScrollTime = 0;
    let _isFastScrolling = false;
    let _fastScrollResetTimer = null;
    let _fastScrollFlushTimer = null;
    let _idleTextHandle = null;
    let _idleTextUsesRic = false;

    // Telemetria leve (ativável via ?debugPdfPerf=1 ou PdfEngine.setTelemetryEnabled(true))
    let _telemetryMarksEnabled = /[?&]debugPdfPerf=1\b/.test(window.location.search);
    const _perfSamples = [];

    let _transformRafId = null;
    let _paginaAlvoTravada = null;
    let _sincronizarPaginaNoScroll = false;
    let _scrollSyncRafId = null;
    let _navListenersBound = false;
    let _pendingBottomAlign = null;              // { pageNum: number, seq: number } | null
    let _bottomAlignSeq = 0;

    function _cancelarAlinhamentoPendente() {
        _pendingBottomAlign = null;
    }

    function _calcularScrollTopPagina(scrollContainer, pageContainer, align) {
        const containerRect = scrollContainer.getBoundingClientRect();
        const pageRect = pageContainer.getBoundingClientRect();
        const pageTopInScroll = scrollContainer.scrollTop + (pageRect.top - containerRect.top);

        if (align === 'bottom') {
            // Alinha a base da página ao fundo da viewport (margem 16px) sem subir além do topo da própria folha
            const pageBottomTarget = pageTopInScroll + pageRect.height - scrollContainer.clientHeight + 16;
            return Math.max(0, Math.max(pageTopInScroll - 16, pageBottomTarget));
        }
        return Math.max(0, pageTopInScroll - 16);
    }

    // Dependências Injetadas pelo ed_app-core.js
    let _deps = {
        getTopicos: () => [],
        getMarcosGerais: () => [],
        contarVinculosGeral: () => 0,
        exibirToast: () => {},
        atualizarDisplayPaginador: () => {},
        onPageViewStateChange: () => {},
        validarPdf: async () => true,
        compararPdf: null,
        resolverDivergenciaPdf: null,
        iniciarSessaoBackup: async () => {},
        habilitarFerramentas: () => {},
        onProcessoIdentificado: null,
        onPdfCarregado: async () => {}
    };

    function init(dependencies) {
        _deps = { ..._deps, ...dependencies };
    }

    /* ================================================
       MOCK COMPLETO DO LINKSERVICE (Compatível PDF.js V4)
       ================================================ */
    const jurisLinkService = {
        externalLinkEnabled: true,
        externalLinkRel: 'noopener noreferrer nofollow',
        externalLinkTarget: 2,
        
        goToDestination: async function(dest) {
            if (!_pdfDoc) return;
            const epoch = _docEpoch;
            try {
                let explicitDest = dest;
                if (typeof dest === 'string') {
                    explicitDest = await _pdfDoc.getDestination(dest);
                }
                if (epoch !== _docEpoch || !_pdfDoc) return;
                if (Array.isArray(explicitDest)) {
                    const pageRef = explicitDest[0];
                    let pageNum;
                    if (typeof pageRef === 'object' && pageRef !== null) {
                        const pageIndex = await _pdfDoc.getPageIndex(pageRef);
                        if (epoch !== _docEpoch) return;
                        pageNum = pageIndex + 1; 
                    } else if (Number.isInteger(pageRef)) {
                        pageNum = pageRef + 1;
                    }
                    if (pageNum) this.goTo(pageNum);
                }
            } catch (e) {
                console.error('Exceção crítica na resolução do link:', e);
            }
        },
        
        goTo: function(pageNum, opcoes = {}) {
            const pageContainer = document.querySelector(`.pdf-page-container[data-page-number="${pageNum}"]`);
            const scrollContainer = document.getElementById('pdf-container');

            if (pageContainer && scrollContainer) {
                _liberarTravaPaginaAlvo(false);
                _cancelarAlinhamentoPendente();
                _currentPage = pageNum;

                const align = opcoes?.align === 'bottom' ? 'bottom' : 'top';
                const targetScrollTop = _calcularScrollTopPagina(scrollContainer, pageContainer, align);

                // Se alinhou pela base de uma página ainda não renderizada (altura placeholder),
                // agenda reconciliação pós-commit caso a página real tenha dimensões diferentes (ex.: paisagem)
                if (align === 'bottom' && pageContainer.dataset.loaded !== 'true') {
                    _bottomAlignSeq += 1;
                    _pendingBottomAlign = { pageNum, seq: _bottomAlignSeq };
                }

                // Zera left explicitamente para eliminar scrollLeft residual herdado de páginas ampliadas
                scrollContainer.scrollTo({ top: targetScrollTop, left: 0, behavior: 'auto' });

                // Evita que o salto programático dispare falso velocity gating nas páginas vizinhas
                _lastScrollTop = scrollContainer.scrollTop;
                _lastScrollTime = performance.now();
                _isFastScrolling = false;
                clearTimeout(_fastScrollResetTimer);
                _fastScrollResetTimer = null;

                // Sequência atômica de prioridade: purga fila -> enfileira destino -> cancela distantes -> dispara fila 1x
                for (const [pQueued, item] of Array.from(_renderQueue.entries())) {
                    if (!item.isTransformUpdate && Math.abs(pQueued - pageNum) > 3) {
                        _renderQueue.delete(pQueued);
                        if (item.container.dataset.loaded === 'queued' || item.container.dataset.loaded === 'loading') {
                            item.container.dataset.loaded = 'false';
                        }
                    }
                }

                _renderZonePages.add(pageNum);
                _interactiveZonePages.add(pageNum);

                if (pageContainer.dataset.loaded !== 'true') {
                    _enfileirarRenderizacao(pageNum, pageContainer, { urgente: true, processarFila: false });
                } else if (_textLayerPending.has(pageNum)) {
                    const jobTexto = _textLayerPending.get(pageNum);
                    _textLayerPending.delete(pageNum);
                    _montarCamadasInterativas(jobTexto);
                }

                for (const [pEmVoo, info] of Array.from(_inFlightRenders.entries())) {
                    if (!info.isTransformUpdate && Math.abs(pEmVoo - pageNum) > 2) {
                        _cancelarRenderJob(pEmVoo, info.container, { processarFila: false });
                    }
                }

                _processarFilaRender();

                _deps.atualizarDisplayPaginador(pageNum);
                _notificarEstadoVisualizacao(pageNum);

                if (!opcoes?.silencioso) {
                    const mensagem = (typeof opcoes?.toastTexto === 'string' && opcoes.toastTexto.trim())
                        ? opcoes.toastTexto.trim()
                        : `Acessando fl. ${getDisplayLabel(pageNum)}.`;
                    _deps.exibirToast(mensagem, 'sucesso');
                }
                return true;
            } else {
                if (!opcoes?.silencioso) {
                    _deps.exibirToast('Página alvo não encontrada no DOM.', 'erro');
                }
                return false;
            }
        },
        
        // _newWindow é intencionalmente ignorado: toda URL externa/mailto abre em nova aba
        // para preservar a SPA e a sessão em memória (inclusive com webmails via registerProtocolHandler)
        addLinkAttributes: function(link, url, _newWindow = false) {
            if (!link) return;
            if (!this.externalLinkEnabled || !url) {
                link.removeAttribute('href');
                return;
            }

            try {
                const parsed = new URL(url);
                const protocolo = parsed.protocol.toLowerCase();

                if (!EXTERNAL_LINK_PROTOCOLS.has(protocolo)) {
                    link.removeAttribute('href');
                    return;
                }

                link.href = parsed.href;
                link.title = parsed.href;
                link.target = '_blank';
                link.rel = this.externalLinkRel || 'noopener noreferrer nofollow';
            } catch {
                link.removeAttribute('href');
            }
        },

        getDestinationHash: function(dest) { return '#'; },
        getAnchorUrl: function(hash) { return hash || '#'; },
        setDocument: function(doc) {},
        executeNamedAction: function(action) {},
        executeSetOCGState: async function(action) {}
    };

    /* ================================================
       METADADOS E BUSCA DE PÁGINAS (BLINDADOS POR _docEpoch)
       ================================================ */
    function getDisplayLabel(pageNum) {
        const meta = _pageMetadataCache.get(pageNum);
        if (meta && meta.flsNum) return meta.flsNum;
        if (_pageLabelsGlobais && _pageLabelsGlobais[pageNum - 1]) return _pageLabelsGlobais[pageNum - 1];
        return pageNum;
    }

    function obterRotuloPagina(paginaFisica) {
        return getDisplayLabel(paginaFisica);
    }

    function resolverPagina(termoBusca) {
        if (!_pdfDoc) return null;
        let pageNum = parseInt(termoBusca, 10);
        let encontradoNoCache = false;
        
        for (const [key, value] of _pageMetadataCache.entries()) {
            if (value.flsNum === termoBusca) {
                pageNum = key;
                encontradoNoCache = true;
                break;
            }
        }

        if (!encontradoNoCache && _pageLabelsGlobais) {
            const indexEncontrado = _pageLabelsGlobais.findIndex(label => 
                label && label.toString().trim().toLowerCase() === termoBusca
            );
            if (indexEncontrado !== -1) {
                pageNum = indexEncontrado + 1;
            }
        }

        if (isNaN(pageNum) || pageNum < 1 || pageNum > _pdfDoc.numPages) {
            return null;
        }
        return pageNum;
    }

    async function extrairMetadadosDaPagina(pageNum, textContentPreCarregado = null) {
        if (_pageMetadataCache.has(pageNum)) return _pageMetadataCache.get(pageNum);
        if (!_pdfDoc) return { pjeId: null, flsNum: null };

        const epoch = _docEpoch;
        try {
            const page = await _pdfDoc.getPage(pageNum);
            if (epoch !== _docEpoch || !_pdfDoc) return { pjeId: null, flsNum: null };

            const textContent = textContentPreCarregado || await page.getTextContent();
            if (epoch !== _docEpoch || !_pdfDoc) return { pjeId: null, flsNum: null };

            const viewport = page.getViewport({ scale: 1.0 });
            const items = textContent.items;

            const fullTextNormal = items.map(item => item.str).join(' ');
            const regexPje = /\d{2}:\d{2}:\d{2}\s*-\s*([a-f0-9]{7,})\b/i;
            const matchPje = fullTextNormal.match(regexPje);
            const pjeId = matchPje ? matchPje[1].toLowerCase() : null;
            
            const topRightItems = items.filter(item => {
                const x = item.transform[4]; 
                const y = item.transform[5]; 
                return x > (viewport.width * 0.4) && y > (viewport.height * 0.6);
            });

            const topRightText = topRightItems.map(item => item.str).join(' ');
            const regexFlsRigida = /\bfls\.?\s*:\s*(\d+)\b/i;
            const matchFls = topRightText.match(regexFlsRigida);
            const flsNum = matchFls ? matchFls[1] : null;

            const resultado = { pjeId, flsNum };
            if (epoch === _docEpoch) {
                _pageMetadataCache.set(pageNum, resultado);
            }
            return resultado;
        } catch (err) {
            if (epoch === _docEpoch) {
                console.error('Falha ao extrair metadados físicos da página:', err);
            }
            return { pjeId: null, flsNum: null };
        }
    }

    function _extrairLinhasHorizontaisNormalizadas(textContent, viewport) {
        const normalizado = _normalizarTextContentParaLeitura(textContent, viewport);
        if (!normalizado || !Array.isArray(normalizado.items)) return [];

        const linhas = [];
        let buffer = '';
        for (const item of normalizado.items) {
            if (!item || typeof item.str !== 'string' || !Array.isArray(item.transform)) continue;
            const m = _multiplicarMatriz2D(viewport.transform, item.transform);
            const isHorizontal = Math.abs(m[0]) >= Math.abs(m[1]) && m[0] >= 0;
            if (!isHorizontal) continue;

            buffer += item.str;
            if (item.hasEOL) {
                const limpa = buffer.replace(/\s+/g, ' ').trim();
                if (limpa) linhas.push(limpa);
                buffer = '';
            }
        }
        const resto = buffer.replace(/\s+/g, ' ').trim();
        if (resto) linhas.push(resto);
        return linhas;
    }

    function _validarEConverterDataBR(diaStr, mesStr, anoStr) {
        const d = parseInt(diaStr, 10);
        const m = parseInt(mesStr, 10);
        const a = parseInt(anoStr, 10);
        const anoMax = new Date().getFullYear() + 1;
        if (!Number.isInteger(d) || !Number.isInteger(m) || !Number.isInteger(a)) return null;
        if (a < 1980 || a > anoMax || m < 1 || m > 12 || d < 1 || d > 31) return null;

        const dt = new Date(Date.UTC(a, m - 1, d));
        if (dt.getUTCFullYear() !== a || dt.getUTCMonth() !== (m - 1) || dt.getUTCDate() !== d) return null;

        const dd = String(d).padStart(2, '0');
        const mm = String(m).padStart(2, '0');
        return { dataISO: `${a}-${mm}-${dd}`, dataBR: `${dd}/${mm}/${a}` };
    }

    /**
     * Extrai a data de assinatura eletrônica de uma página específica (1ª página da Petição Inicial).
     * Suporta nomes hifenizados ("Ana Souza-Lima"), OAB entre vírgulas e valida _docEpoch.
     */
    async function extrairDataAssinaturaPagina(pageNum) {
        if (!_pdfDoc || !Number.isInteger(pageNum) || pageNum < 1 || pageNum > _pdfDoc.numPages) {
            return null;
        }

        const epoch = _docEpoch;

        // Padrão 1 (Prioridade máxima): rodapé horizontal com vírgula ou "em" (permite hífen e OAB)
        const REGEX_ASSINATURA_VIRGULA_EM =
            /(?:Documento\s+assinado\s+eletronicamente\s+por|Assinado\s+(?:digitalmente|eletronicamente)\s+por)\s*:?\s*[^\n]{2,140}?(?:,\s*(?:em\s+)?|\s+em\s+)(\d{1,2})\/(\d{2})\/(\d{4})/i;

        // Padrão 2: assinatura seguida de traço separador cercado por espaços ("Nome - 14/08/2024" ou "- Juntado em:")
        const REGEX_ASSINATURA_TRACO =
            /(?:Documento\s+assinado\s+eletronicamente\s+por|Assinado\s+(?:digitalmente|eletronicamente)\s+por)\s*:?\s*[^\n]{2,140}?\s+[–-]\s+(?:Juntado\s+em\s*:\s*)?(\d{1,2})\/(\d{2})\/(\d{4})/i;

        // Padrão 3 (Fallback de menor confiança): carimbo PJe "DD/MM/AAAA HH:MM:SS - idPje"
        const REGEX_CARIMBO_PJE_DATA_ID =
            /\b(\d{1,2})\/(\d{2})\/(\d{4})\s+\d{2}:\d{2}:\d{2}\s*-\s*[a-f0-9]{7,}\b/gi;

        let page = null;
        try {
            page = await _pdfDoc.getPage(pageNum);
            if (epoch !== _docEpoch || !_pdfDoc) return null;

            const viewport = page.getViewport({ scale: 1.0 });
            const textContent = await page.getTextContent();
            if (epoch !== _docEpoch || !_pdfDoc) return null;

            const meta = await extrairMetadadosDaPagina(pageNum, textContent);
            if (epoch !== _docEpoch || !_pdfDoc) return null;

            const textoHorizontal = _extrairLinhasHorizontaisNormalizadas(textContent, viewport).join('\n');
            const textoCompleto = (textContent.items || []).map(i => i?.str || '').join(' ');

            let match = textoHorizontal.match(REGEX_ASSINATURA_VIRGULA_EM)
                || textoHorizontal.match(REGEX_ASSINATURA_TRACO)
                || textoCompleto.match(REGEX_ASSINATURA_VIRGULA_EM)
                || textoCompleto.match(REGEX_ASSINATURA_TRACO);
            let fonte = 'assinatura_inicial';

            if (!match) {
                const todosCarimbos = [...textoCompleto.matchAll(REGEX_CARIMBO_PJE_DATA_ID)];
                if (todosCarimbos.length > 0) {
                    match = todosCarimbos[todosCarimbos.length - 1];
                    fonte = 'carimbo_pje';
                }
            }
            if (!match) return null;

            const dataValidada = _validarEConverterDataBR(match[1], match[2], match[3]);
            if (!dataValidada) return null;

            return {
                ...dataValidada,
                paginaFisica: pageNum,
                flsLabel: String(meta?.flsNum || getDisplayLabel(pageNum)),
                fonte
            };
        } catch (err) {
            if (epoch === _docEpoch) {
                console.warn(`[PdfEngine ED] Falha ao extrair data de assinatura da página ${pageNum}:`, err);
            }
            return null;
        } finally {
            if (page && typeof page.cleanup === 'function') {
                try { page.cleanup(); } catch (_) {}
            }
        }
    }

    async function obterLimiteRodape(pageNum) {
        if (_footerBoundaryCache.has(pageNum)) return _footerBoundaryCache.get(pageNum);
        if (!_pdfDoc) return null;

        const epoch = _docEpoch;
        const REGEX_RODAPE_ASSINATURA = /(Documento\s+assinado\s+eletronicamente\s+por|Assinado\s+(?:digitalmente|eletronicamente)\s+por|Signatário(?:\(a\))?\s*:)/i;

        try {
            const page = await _pdfDoc.getPage(pageNum);
            if (epoch !== _docEpoch || !_pdfDoc) return null;

            const viewport = page.getViewport({ scale: BASE_SCALE });
            const textContent = await page.getTextContent();
            if (epoch !== _docEpoch || !_pdfDoc) return null;

            let limiteY = null;
            for (const item of textContent.items) {
                if (REGEX_RODAPE_ASSINATURA.test(item.str)) {
                    const [, vy] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
                    // Converte a altura real do glifo (pts PDF) para a escala base do viewport para obter o topo da linha
                    const alturaPts = Math.abs(item.height || item.transform[3] || 10);
                    const topoDoItem = vy - (alturaPts * BASE_SCALE) - 2;
                    if (limiteY === null || topoDoItem < limiteY) limiteY = topoDoItem;
                }
            }

            if (epoch === _docEpoch) {
                _footerBoundaryCache.set(pageNum, limiteY);
            }
            return limiteY;
        } catch (err) {
            if (epoch === _docEpoch) {
                console.warn('Falha ao calcular limite de rodapé da página', pageNum, err);
            }
            return null;
        }
    }

    const _yieldToMain = () => new Promise(resolve => setTimeout(resolve, 0));

    async function extrairTextoPorRegiao(marcoInicio, marcoFim, onProgress = null, onPageRawText = null) {
        if (!_pdfDoc) return "";
        const targetPdfInstance = _pdfDoc;
        const epoch = _docEpoch;
        let textoExtraido = "";
        
        const ESCALA_RENDERIZACAO_UI = BASE_SCALE;
        const PADDING_SEGURANCA_PTS = 4;
        const TIME_BUDGET_MS = 40; 
        
        const pInicio = Math.min(marcoInicio.pagina, marcoFim.pagina);
        const pFim = Math.max(marcoInicio.pagina, marcoFim.pagina);
        const yInicioDOM = (pInicio === marcoInicio.pagina) ? marcoInicio.offsetY : marcoFim.offsetY;
        const yFimDOM = (pFim === marcoFim.pagina) ? marcoFim.offsetY : marcoInicio.offsetY;
        const totalPaginas = (pFim - pInicio) + 1;
        let lastYieldTime = performance.now();

        for (let i = pInicio; i <= pFim; i++) {
            if (_pdfDoc !== targetPdfInstance || epoch !== _docEpoch) {
                throw new Error("CONCURRENCY_VIOLATION: O documento original foi alterado durante a extração.");
            }
            
            let page = null;
            try {
                page = await _pdfDoc.getPage(i);
                const viewportNative = page.getViewport({ scale: 1.0 });
                const textContent = await page.getTextContent();
                const textContentNormalizado = _normalizarTextContentParaLeitura(textContent, viewportNative);

                if (onPageRawText) {
                    onPageRawText(i, textContentNormalizado.items.map(item => item.str || '').join(' '));
                }

                const yInicioNativo = yInicioDOM / ESCALA_RENDERIZACAO_UI;
                const yFimNativo = yFimDOM / ESCALA_RENDERIZACAO_UI;
                let limiteYSuperiorPDF = (i === pInicio) ? (viewportNative.height - yInicioNativo) : viewportNative.height;
                let limiteYInferiorPDF = (i === pFim) ? (viewportNative.height - yFimNativo) : 0;

                if (i === pInicio) limiteYSuperiorPDF = Math.min(viewportNative.height, limiteYSuperiorPDF - PADDING_SEGURANCA_PTS);
                if (i === pFim) limiteYInferiorPDF = Math.max(0, limiteYInferiorPDF + PADDING_SEGURANCA_PTS);
                if (pInicio === pFim && limiteYInferiorPDF > limiteYSuperiorPDF) {
                    const temp = limiteYSuperiorPDF;
                    limiteYSuperiorPDF = limiteYInferiorPDF;
                    limiteYInferiorPDF = temp;
                }

                const itensNaFaixa = textContentNormalizado.items.filter(item =>
                    item &&
                    Array.isArray(item.transform) &&
                    item.transform[5] <= limiteYSuperiorPDF &&
                    item.transform[5] >= limiteYInferiorPDF
                );

                let textoPagina;
                if (window.RedactionManager?.temAnonimizacoes?.()) {
                    const viewportBase = page.getViewport({ scale: BASE_SCALE, rotation: page.rotate || 0 });
                    textoPagina = window.RedactionManager.aplicarTarjasNaPaginaExtraida(i, itensNaFaixa, viewportBase);
                } else {
                    textoPagina = itensNaFaixa
                        .map(item => (item.str || '') + (item.hasEOL ? '\n' : ''))
                        .join('');
                }

                textoExtraido += textoPagina + " \n\n ";

                if (onProgress) {
                    try { onProgress((i - pInicio) + 1, totalPaginas); } catch (e) {}
                }
            } finally {
                if (page && typeof page.cleanup === 'function') {
                    try { page.cleanup(); } catch (e) {}
                }
            }

            if (performance.now() - lastYieldTime > TIME_BUDGET_MS) {
                await _yieldToMain();
                lastYieldTime = performance.now(); 
            }
        }
        
        if (textoExtraido.trim().length === 0) _deps.exibirToast("Não foi possível extrair texto.", "aviso");
        return textoExtraido;
    }

    /* ================================================
       INSPEÇÃO DE IDENTIDADE (CNJ + HASH DE PÁGINA) E DESMONTAGEM
       ================================================ */
    async function _extrairNumeroCnjCapa(firstPage) {
        try {
            const textContentFirstPage = await firstPage.getTextContent();
            const rawString = textContentFirstPage.items.map(item => item.str).join('');
            const sanitizedString = rawString.replace(/\s+/g, '');
            const cnjRegex = /(\d{7})[-]?(\d{2})\.?(\d{4})\.?\d\.?\d{2}\.?\d{4}/;
            const match = sanitizedString.match(cnjRegex);
            if (match) {
                const sequencialLimpo = match[1].slice(-4);
                const digito = match[2];
                const ano = match[3];
                return `${sequencialLimpo}-${digito}.${ano}`;
            }
        } catch (err) {
            console.warn("[Juris Notes ED] Falha ao tentar capturar o número do processo na capa.", err);
        }
        return null;
    }

    /**
     * Gera um hash SHA-256 do conteúdo textual normalizado de uma página específica
     * para detectar deslocamento de páginas (Page Shift) no meio do processo.
     * Retorna null se a página for puramente imagem (< 20 caracteres alfanuméricos).
     */
    async function _calcularHashTextoPagina(pdfDocInstance, pageNum) {
        if (!pdfDocInstance || !Number.isInteger(pageNum) || pageNum < 1 || pageNum > pdfDocInstance.numPages) {
            return null;
        }
        let page = null;
        try {
            page = await pdfDocInstance.getPage(pageNum);
            const textContent = await page.getTextContent();
            const textoNormalizado = textContent.items
                .map(item => item.str)
                .join('')
                .replace(/\s+/g, '')
                .toLowerCase();

            if (textoNormalizado.length < 20) return null;

            const encoder = new TextEncoder();
            const data = encoder.encode(textoNormalizado);
            const hashBuffer = await crypto.subtle.digest('SHA-256', data);
            return Array.from(new Uint8Array(hashBuffer))
                .map(b => b.toString(16).padStart(2, '0'))
                .join('');
        } catch (e) {
            return null;
        } finally {
            if (page && typeof page.cleanup === 'function') {
                try { page.cleanup(); } catch (e) {}
            }
        }
    }

    /* ================================================
       ESTADO POR PÁGINA, TRAVA DE FOCO E CONVERSÃO CANÔNICA
       ================================================ */
    function getPageViewState(pageNum = _currentPage) {
        const override = _pageViewOverrides.get(pageNum);
        return {
            pageNum,
            zoom: override ? override.zoom : 1.0,
            rotation: override ? override.rotation : 0
        };
    }

    function getOverridesCount() {
        return _pageViewOverrides.size;
    }

    function _notificarEstadoVisualizacao(pageNum = _currentPage) {
        if (typeof _deps.onPageViewStateChange === 'function') {
            _deps.onPageViewStateChange(getPageViewState(pageNum));
        }
    }

    function _liberarTravaPaginaAlvo(ressincronizarAposScroll = true) {
        if (_paginaAlvoTravada === null) return;
        _paginaAlvoTravada = null;
        if (ressincronizarAposScroll) {
            _sincronizarPaginaNoScroll = true;
        }
    }

    function _sincronizarPaginaAtivaPelaViewport() {
        const scrollContainer = document.getElementById('pdf-container');
        if (!scrollContainer || _activePages.size === 0) return;

        const scRect = scrollContainer.getBoundingClientRect();
        const linhaLeituraY = scRect.top + (scRect.height * 0.18);

        let candidata = null;
        let menorDistancia = Infinity;

        _activePages.forEach(container => {
            const r = container.getBoundingClientRect();
            if (r.top <= linhaLeituraY && r.bottom >= linhaLeituraY) {
                candidata = container;
                menorDistancia = 0;
            } else if (menorDistancia > 0) {
                const dist = Math.min(Math.abs(r.top - linhaLeituraY), Math.abs(r.bottom - linhaLeituraY));
                if (dist < menorDistancia) {
                    menorDistancia = dist;
                    candidata = container;
                }
            }
        });

        if (candidata) {
            const num = parseInt(candidata.dataset.pageNumber, 10);
            if (!isNaN(num) && num !== _currentPage) {
                _currentPage = num;
                _deps.atualizarDisplayPaginador(num);
                _notificarEstadoVisualizacao(num);
            }
        }
    }

    function _vincularListenersLiberacaoTrava() {
        if (_navListenersBound) return;
        const scrollContainer = document.getElementById('pdf-container');
        if (!scrollContainer) return;

        const NAV_KEYS = new Set(['PageDown', 'PageUp', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'Space']);

        const cancelarInteracaoManual = () => {
            _cancelarAlinhamentoPendente();
            _liberarTravaPaginaAlvo(true);
        };

        scrollContainer.addEventListener('wheel', cancelarInteracaoManual, { passive: true });
        scrollContainer.addEventListener('touchstart', cancelarInteracaoManual, { passive: true });
        scrollContainer.addEventListener('pointerdown', (e) => {
            if (e.target === scrollContainer) cancelarInteracaoManual();
        }, { passive: true });

        scrollContainer.addEventListener('scroll', () => {
            const agora = performance.now();
            const topAtual = scrollContainer.scrollTop;
            const deltaY = topAtual - _lastScrollTop;
            const deltaT = Math.max(1, agora - _lastScrollTime);

            if (deltaY !== 0) _scrollDirection = deltaY > 0 ? 1 : -1;
            const vel = Math.abs(deltaY) / deltaT;
            _lastScrollTop = topAtual;
            _lastScrollTime = agora;

            if (vel >= FAST_SCROLL_VELOCITY_PX_MS) {
                _isFastScrolling = true;
                clearTimeout(_fastScrollResetTimer);
                _fastScrollResetTimer = setTimeout(() => {
                    _isFastScrolling = false;
                    _processarFilaRender();
                }, 110);
            }

            if (!_sincronizarPaginaNoScroll || _paginaAlvoTravada !== null) return;
            if (_scrollSyncRafId) return;
            _scrollSyncRafId = requestAnimationFrame(() => {
                _scrollSyncRafId = null;
                _sincronizarPaginaNoScroll = false;
                _sincronizarPaginaAtivaPelaViewport();
            });
        }, { passive: true });

        document.addEventListener('keydown', (e) => {
            if (_paginaAlvoTravada === null && _pendingBottomAlign === null) return;
            if (e.defaultPrevented || e.altKey) return;
            if (document.body.dataset.activeTab !== 'leitura') return;
            const active = document.activeElement;
            if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return;
            if (NAV_KEYS.has(e.code)) cancelarInteracaoManual();
        }, { passive: true });

        _navListenersBound = true;
    }

    /**
     * Converte retângulo do espaço canônico (BASE_SCALE, rotação extra 0°)
     * para a geometria atual (zoom, rotação) da página renderizada.
     */
    function _transformarRectParaViewportAtual(pageNum, rect) {
        const { zoom, rotation } = getPageViewState(pageNum);
        if (zoom === 1.0 && rotation === 0) return rect;

        let x = rect.left;
        let y = rect.top;
        let w = rect.width;
        let h = rect.height;

        if (rotation !== 0) {
            const baseDim = _pageBaseDimensions.get(pageNum);
            if (baseDim) {
                const W = baseDim.width;
                const H = baseDim.height;
                if (rotation === 90)       [x, y, w, h] = [H - (y + h), x, h, w];
                else if (rotation === 180) [x, y, w, h] = [W - (x + w), H - (y + h), w, h];
                else if (rotation === 270) [x, y, w, h] = [y, W - (x + w), h, w];
            }
        }

        return {
            ...rect,
            left: x * zoom,
            top: y * zoom,
            width: w * zoom,
            height: h * zoom
        };
    }

    /**
     * Inversa exata: converte retângulo do DOM atual para o espaço canônico
     * antes de validar limiteRodape ou persistir no backup.
     */
    function normalizarRectParaBase(pageNum, rect) {
        const { zoom, rotation } = getPageViewState(pageNum);
        if (zoom === 1.0 && rotation === 0) return rect;

        let rx = rect.left / zoom;
        let ry = rect.top / zoom;
        let rw = rect.width / zoom;
        let rh = rect.height / zoom;

        if (rotation !== 0) {
            const baseDim = _pageBaseDimensions.get(pageNum);
            if (baseDim) {
                const W = baseDim.width;
                const H = baseDim.height;
                if (rotation === 90)       [rx, ry, rw, rh] = [ry, H - rx - rw, rh, rw];
                else if (rotation === 180) [rx, ry, rw, rh] = [W - rx - rw, H - ry - rh, rw, rh];
                else if (rotation === 270) [rx, ry, rw, rh] = [W - ry - rh, rx, rh, rw];
            }
        }

        return {
            ...rect,
            left: rx,
            top: ry,
            width: rw,
            height: rh
        };
    }

    function normalizarPontoParaBase(pageNum, x, y) {
        const { zoom, rotation } = getPageViewState(pageNum);
        if (zoom === 1.0 && rotation === 0) return { x, y };

        const rx = x / zoom;
        const ry = y / zoom;
        if (rotation === 0) return { x: rx, y: ry };

        const baseDim = _pageBaseDimensions.get(pageNum);
        if (!baseDim) return { x: rx, y: ry };

        const W = baseDim.width;
        const H = baseDim.height;
        if (rotation === 90)  return { x: ry, y: H - rx };
        if (rotation === 180) return { x: W - rx, y: H - ry };
        if (rotation === 270) return { x: W - ry, y: rx };
        return { x: rx, y: ry };
    }

    function projetarPontoParaViewport(pageNum, bx, by) {
        const { zoom, rotation } = getPageViewState(pageNum);
        if (zoom === 1.0 && rotation === 0) return { x: bx, y: by };

        let x = bx;
        let y = by;
        if (rotation !== 0) {
            const baseDim = _pageBaseDimensions.get(pageNum);
            if (baseDim) {
                const W = baseDim.width;
                const H = baseDim.height;
                if (rotation === 90)       { x = H - by; y = bx; }
                else if (rotation === 180) { x = W - bx; y = H - by; }
                else if (rotation === 270) { x = by; y = W - bx; }
            }
        }
        return { x: x * zoom, y: y * zoom };
    }

    function _agendarTransformacaoPagina(pageNum, novoZoom, novaRotacao) {
        if (!_pdfDoc) return;
        const container = document.querySelector(`.pdf-page-container[data-page-number="${pageNum}"]`);
        if (!container) return;

        const estadoAnterior = getPageViewState(pageNum);
        const rotNormalizada = ((novaRotacao % 360) + 360) % 360;
        const zoomNormalizado = Number(novoZoom.toFixed(2));

        if (zoomNormalizado === 1.0 && rotNormalizada === 0) {
            _pageViewOverrides.delete(pageNum);
        } else {
            _pageViewOverrides.set(pageNum, { zoom: zoomNormalizado, rotation: rotNormalizada });
        }

        // Trava a página-alvo para impedir que o observer troque _currentPage durante ajustes
        _cancelarAlinhamentoPendente();
        _paginaAlvoTravada = pageNum;
        _currentPage = pageNum;
        _deps.atualizarDisplayPaginador(pageNum);
        _notificarEstadoVisualizacao(pageNum);

        // Captura âncora 2D (ratioY e ratioX) apenas uma vez no início da rajada
        if (!_scrollAnchors.has(pageNum)) {
            const scrollContainer = document.getElementById('pdf-container');
            if (scrollContainer) {
                const scRect = scrollContainer.getBoundingClientRect();
                const pgRect = container.getBoundingClientRect();
                const centerYInPage = (scRect.height / 2) - (pgRect.top - scRect.top);
                const centerXInPage = (scRect.width / 2) - (pgRect.left - scRect.left);
                const ratioY = Math.max(0, Math.min(1, centerYInPage / (pgRect.height || 1)));
                const ratioX = Math.max(0, Math.min(1, centerXInPage / (pgRect.width || 1)));
                _scrollAnchors.set(pageNum, { ratioY, ratioX, baseRotation: estadoAnterior.rotation });
            }
        }

        _pendingTransforms.set(pageNum, { zoom: zoomNormalizado, rotation: rotNormalizada });

        if (_transformRafId === null) {
            _transformRafId = requestAnimationFrame(() => {
                _transformRafId = null;
                const fila = Array.from(_pendingTransforms.keys());
                _pendingTransforms.clear();

                fila.forEach(pNum => {
                    const targetEl = document.querySelector(`.pdf-page-container[data-page-number="${pNum}"]`);
                    if (targetEl) {
                        _renderZonePages.add(pNum);
                        _enfileirarRenderizacao(pNum, targetEl, { isTransformUpdate: true, urgente: true });
                    }
                });
            });
        }
    }

    function _paginaPossuiAlfinetes(pageNum) {
        const listaTopicos = _deps.getTopicos() || [];
        const temEmTopicos = listaTopicos.some(t =>
            Array.isArray(t.marcosExtracao) && t.marcosExtracao.some(m => m.pagina === pageNum)
        );
        const temNoGeral = (_deps.getMarcosGerais() || []).some(m => m.pagina === pageNum);
        return temEmTopicos || temNoGeral;
    }

    function alterarZoomPaginaAtual(direcao) {
        if (!_pdfDoc) return;
        const pageAlvo = _paginaAlvoTravada ?? _currentPage;
        const { zoom, rotation } = getPageViewState(pageAlvo);
        let idx = ZOOM_STEPS.findIndex(s => Math.abs(s - zoom) < 0.01);
        if (idx === -1) idx = ZOOM_STEPS.indexOf(1.0);

        const novoIdx = Math.max(0, Math.min(ZOOM_STEPS.length - 1, idx + direcao));
        if (novoIdx === idx) return;

        _agendarTransformacaoPagina(pageAlvo, ZOOM_STEPS[novoIdx], rotation);
    }

    function resetarZoomPaginaAtual() {
        if (!_pdfDoc) return;
        const pageAlvo = _paginaAlvoTravada ?? _currentPage;
        const { zoom, rotation } = getPageViewState(pageAlvo);
        if (zoom === 1.0) return;
        _agendarTransformacaoPagina(pageAlvo, 1.0, rotation);
    }

    function girarPaginaAtual(deltaGraus = 90) {
        if (!_pdfDoc) return;
        const pageAlvo = _paginaAlvoTravada ?? _currentPage;
        const { zoom, rotation } = getPageViewState(pageAlvo);
        const novaRot = ((rotation + deltaGraus) % 360 + 360) % 360;

        if (rotation === 0 && novaRot !== 0 && _paginaPossuiAlfinetes(pageAlvo)) {
            _deps.exibirToast('Alfinetes do extrator ficam ocultos enquanto esta página estiver girada.', 'info');
        }

        _agendarTransformacaoPagina(pageAlvo, zoom, novaRot);
    }

    function resetarVisualizacaoPaginaAtual() {
        if (!_pdfDoc) return;
        const pageAlvo = _paginaAlvoTravada ?? _currentPage;
        const { zoom, rotation } = getPageViewState(pageAlvo);
        if (zoom === 1.0 && rotation === 0) return;
        _agendarTransformacaoPagina(pageAlvo, 1.0, 0);
    }

    function limparEstadoVisualizacao() {
        _pageViewOverrides.clear();
        _pendingTransforms.clear();
        _scrollAnchors.clear();
        _cancelarAlinhamentoPendente();
        _paginaAlvoTravada = null;
        _sincronizarPaginaNoScroll = false;
        _notificarEstadoVisualizacao(_currentPage);
    }

    function restaurarOverridesVisualizacao(mapaOverrides) {
        _pageViewOverrides.clear();
        if (!mapaOverrides || typeof mapaOverrides !== 'object') return;
        Object.entries(mapaOverrides).forEach(([pageKey, val]) => {
            const pageNum = parseInt(pageKey, 10);
            if (isNaN(pageNum) || pageNum < 1) return;
            const zoom = typeof val === 'number' ? 1.0 : (val.zoom ?? 1.0);
            const rotation = typeof val === 'number' ? val : (val.rotation ?? 0);
            const rotNorm = ((rotation % 360) + 360) % 360;
            if (zoom !== 1.0 || rotNorm !== 0) {
                _pageViewOverrides.set(pageNum, { zoom, rotation: rotNorm });
            }
        });
    }

    function _desmontarDocumentoAtual(opcoes = {}) {
        const { preservarOverrides = false, incrementarLoadSeq = false } = opcoes;

        // Incrementa a época ANTES de cancelar/limpar para invalidar qualquer Promise em voo
        _docEpoch++;
        if (incrementarLoadSeq) _loadSeq++;

        if (_pdfRenderObserver) {
            _pdfRenderObserver.disconnect();
            _pdfRenderObserver = null;
        }
        if (_pdfInteractiveObserver) {
            _pdfInteractiveObserver.disconnect();
            _pdfInteractiveObserver = null;
        }
        if (_pdfDestroyObserver) {
            _pdfDestroyObserver.disconnect();
            _pdfDestroyObserver = null;
        }
        if (_pdfReadTracker) {
            _pdfReadTracker.disconnect();
            _pdfReadTracker = null;
        }

        _resetarEstadoAgendador();

        document.querySelectorAll('.pdf-page-container').forEach(container => {
            descarregarPaginaElemento(container);
        });

        _activePages.clear();
        _pageMetadataCache.clear();
        _footerBoundaryCache.clear();
        _pageBaseDimensions.clear();
        _pendingTransforms.clear();
        _scrollAnchors.clear();
        _perfSamples.length = 0;
        _cancelarAlinhamentoPendente();
        _paginaAlvoTravada = null;
        _sincronizarPaginaNoScroll = false;
        _pageLabelsGlobais = null;

        if (!preservarOverrides) {
            _pageViewOverrides.clear();
        }

        const oldDoc = _pdfDoc;
        const oldTask = _loadingTask;
        _pdfDoc = null;
        _loadingTask = null;
        _destruirReferenciaDocumento(oldDoc, oldTask);
    }

    /* ================================================
       CARREGAMENTO TRANSACIONAL E RENDERIZAÇÃO
       ================================================ */
    function _obterVerbosityPdfJs() {
        let debugAtivo = false;
        try {
            debugAtivo = window.localStorage?.getItem('juris_debug_pdf') === '1';
        } catch {
            debugAtivo = false;
        }
        return debugAtivo
            ? (pdfjsLib.VerbosityLevel?.WARNINGS ?? 1)
            : (pdfjsLib.VerbosityLevel?.ERRORS ?? 0);
    }

    async function carregarPDF(file, modoOuRetomada = false) {
        if (!file) return { ok: false, motivo: 'arquivo_ausente' };

        let modo = 'novo';
        if (typeof modoOuRetomada === 'string') {
            modo = modoOuRetomada;
        } else if (modoOuRetomada && typeof modoOuRetomada === 'object' && modoOuRetomada.modo) {
            modo = modoOuRetomada.modo;
        } else if (modoOuRetomada === true) {
            modo = 'retomada';
        }

        const loadSeq = ++_loadSeq;

        let arrayBuffer;
        try {
            arrayBuffer = await file.arrayBuffer();
        } catch (err) {
            console.error('Erro na leitura do arquivo:', err);
            _deps.exibirToast('Não foi possível ler o arquivo selecionado.', 'erro');
            return { ok: false, motivo: 'erro_io' };
        }
        if (loadSeq !== _loadSeq) return { ok: false, motivo: 'substituido' };

        // 1. Calcula o hash SHA-256 uma única vez antes de o pdf.js transferir o ArrayBuffer ao Worker
        let comparacao = { coincide: true, hash: null, isLegado: false };
        if (typeof _deps.compararPdf === 'function') {
            comparacao = await _deps.compararPdf(arrayBuffer);
        } else if (modo !== 'novo' && typeof _deps.validarPdf === 'function') {
            const valido = await _deps.validarPdf(arrayBuffer);
            comparacao = { coincide: valido, hash: null, isLegado: false };
        }
        if (loadSeq !== _loadSeq) return { ok: false, motivo: 'substituido' };

        // 2. Abre o PDF candidato em memória SEM tocar no documento atual
        let novaTask = null;
        let novoDoc = null;
        try {
            const typedarray = new Uint8Array(arrayBuffer);
            novaTask = pdfjsLib.getDocument({
                data: typedarray,
                enableXfa: false,
                verbosity: _obterVerbosityPdfJs()
            });
            novoDoc = await novaTask.promise;
        } catch (err) {
            _destruirReferenciaDocumento(null, novaTask);
            console.error('Erro ao processar estrutura do PDF:', err);
            _deps.exibirToast('Erro ao ler o PDF. Verifique a integridade do arquivo.', 'erro');
            return { ok: false, motivo: 'pdf_invalido' };
        }

        if (loadSeq !== _loadSeq) {
            _destruirReferenciaDocumento(novoDoc, novaTask);
            return { ok: false, motivo: 'substituido' };
        }

        // 3. Inspeciona 1ª página (CNJ) e calcula o hash textual da última página do novoDoc
        let firstPage = null;
        let numeroCnjCapa = null;
        let novaUltimaPaginaHash = null;
        try {
            firstPage = await novoDoc.getPage(1);
            numeroCnjCapa = await _extrairNumeroCnjCapa(firstPage);
            novaUltimaPaginaHash = await _calcularHashTextoPagina(novoDoc, novoDoc.numPages);
        } catch (err) {
            _destruirReferenciaDocumento(novoDoc, novaTask);
            _deps.exibirToast('Não foi possível ler as páginas do PDF.', 'erro');
            return { ok: false, motivo: 'pagina_invalida' };
        }

        if (loadSeq !== _loadSeq) {
            if (firstPage && typeof firstPage.cleanup === 'function') {
                try { firstPage.cleanup(); } catch (_) {}
            }
            _destruirReferenciaDocumento(novoDoc, novaTask);
            return { ok: false, motivo: 'substituido' };
        }

        // 4. Se for retomada com divergência ou substituição (Hot-Swap), valida com o usuário
        if (modo !== 'novo' && (!comparacao.coincide || modo === 'substituicao')) {
            let aceito = false;
            if (typeof _deps.resolverDivergenciaPdf === 'function') {
                aceito = await _deps.resolverDivergenciaPdf({
                    hash: comparacao.hash,
                    coincide: comparacao.coincide,
                    numPaginas: novoDoc.numPages,
                    nomeArquivo: file.name,
                    numeroCnj: numeroCnjCapa,
                    novaUltimaPaginaHash,
                    inspecionarHashPagina: (numPag) => _calcularHashTextoPagina(novoDoc, numPag),
                    modo
                });
            } else {
                aceito = comparacao.coincide;
            }

            if (loadSeq !== _loadSeq) {
                if (firstPage && typeof firstPage.cleanup === 'function') {
                    try { firstPage.cleanup(); } catch (_) {}
                }
                _destruirReferenciaDocumento(novoDoc, novaTask);
                return { ok: false, motivo: 'substituido' };
            }

            if (!aceito) {
                if (firstPage && typeof firstPage.cleanup === 'function') {
                    try { firstPage.cleanup(); } catch (_) {}
                }
                _destruirReferenciaDocumento(novoDoc, novaTask);

                if (modo === 'retomada') {
                    const uploadInput = document.getElementById('pdf-upload');
                    if (uploadInput) {
                        uploadInput.value = '';
                        setTimeout(() => uploadInput.click(), 1200);
                    }
                }
                return { ok: false, motivo: 'recusado' };
            }
        }

        // 5. Se for sessão nova, registra no BackupManager com o hash já calculado
        if (modo === 'novo') {
            await _deps.iniciarSessaoBackup(file.name, {
                hash: comparacao.hash,
                numPaginas: novoDoc.numPages,
                processoCnj: numeroCnjCapa,
                ultimaPaginaHash: novaUltimaPaginaHash
            });
            if (loadSeq !== _loadSeq) {
                if (firstPage && typeof firstPage.cleanup === 'function') {
                    try { firstPage.cleanup(); } catch (_) {}
                }
                _destruirReferenciaDocumento(novoDoc, novaTask);
                return { ok: false, motivo: 'substituido' };
            }
        }

        // 6. Desmonta o documento antigo (incrementando _docEpoch e zerando o agendador) e assume o novoDoc
        const preservarOverrides = (modo !== 'novo');
        _desmontarDocumentoAtual({ preservarOverrides });
        _pdfDoc = novoDoc;
        _loadingTask = novaTask;
        _currentPage = 1;
        const activeEpoch = _docEpoch;
        const numPaginas = _pdfDoc.numPages;

        if (preservarOverrides) {
            for (const key of _pageViewOverrides.keys()) {
                if (key > numPaginas) _pageViewOverrides.delete(key);
            }
        }

        _vincularListenersLiberacaoTrava();
        document.getElementById('total-page-display').textContent = numPaginas;

        try {
            _pageLabelsGlobais = await _pdfDoc.getPageLabels();
        } catch (e) {
            _pageLabelsGlobais = null;
        }
        if (activeEpoch !== _docEpoch || loadSeq !== _loadSeq) return { ok: false, motivo: 'substituido' };

        _deps.habilitarFerramentas();

        const wrapper = document.getElementById('pdf-wrapper');
        wrapper.innerHTML = '';
        wrapper.style.display = 'flex';
        document.getElementById('pdf-placeholder').style.display = 'none';
        document.getElementById('floating-page-panel').style.display = 'flex';

        const scrollRoot = document.getElementById('pdf-container');

        // Raiz oculta (ex.: #pdf-stage em display:none na aba Anotações):
        // Usa o snapshot imutável da própria entrada para proteger todos os 4 observers em trocas de aba
        const raizOculta = (entry) =>
            !entry.rootBounds || entry.rootBounds.width === 0 || entry.rootBounds.height === 0;

        // 1) Zona Visual (1200px)
        _pdfRenderObserver = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (raizOculta(entry)) return;
                const container = entry.target;
                const pageNum = parseInt(container.dataset.pageNumber, 10);

                if (entry.isIntersecting) {
                    _renderZonePages.add(pageNum);
                    if (container.dataset.loaded === 'false') {
                        _enfileirarRenderizacao(pageNum, container);
                    }
                } else {
                    _renderZonePages.delete(pageNum);
                    if (container.dataset.loaded !== 'true') {
                        _cancelarRenderJob(pageNum, container);
                    }
                }
            });
        }, { root: scrollRoot, rootMargin: '1200px 0px', threshold: 0 });

        // 2) Zona Interativa (250px: garante TextLayer pronta na folha visível e na vizinha cross-page)
        _pdfInteractiveObserver = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (raizOculta(entry)) return;
                const container = entry.target;
                const pageNum = parseInt(container.dataset.pageNumber, 10);

                if (entry.isIntersecting) {
                    _interactiveZonePages.add(pageNum);
                    const jobTexto = _textLayerPending.get(pageNum);
                    if (jobTexto) {
                        _textLayerPending.delete(pageNum);
                        _montarCamadasInterativas(jobTexto);
                    }
                } else {
                    _interactiveZonePages.delete(pageNum);
                }
            });
        }, { root: scrollRoot, rootMargin: '250px 0px', threshold: 0 });

        // 3) Zona de Retenção/Descarte (3000px preservados)
        _pdfDestroyObserver = new IntersectionObserver((entries) => {
            let descarregou = false;
            entries.forEach(entry => {
                if (raizOculta(entry)) return;
                const container = entry.target;
                if (entry.isIntersecting) {
                    _activePages.add(container);
                } else {
                    _activePages.delete(container);
                    if (container.dataset.loaded !== 'false') {
                        descarregarPaginaElemento(container);
                        descarregou = true;
                    }
                }
            });
            if (descarregou && _inFlightRenders.size < MAX_CONCURRENT_RENDERS && _renderQueue.size > 0) {
                _processarFilaRender();
            }
        }, { root: scrollRoot, rootMargin: '3000px 0px', threshold: 0 });

        // 4) Tracker de Leitura (Atualiza display de página e HUD de visualização)
        _pdfReadTracker = new IntersectionObserver((entries) => {
            if (_paginaAlvoTravada !== null) return;
            entries.forEach(entry => {
                if (raizOculta(entry)) return;
                if (entry.isIntersecting) {
                    const pageNum = parseInt(entry.target.dataset.pageNumber, 10);
                    _currentPage = pageNum;
                    _deps.atualizarDisplayPaginador(pageNum);
                    _notificarEstadoVisualizacao(pageNum);
                }
            });
        }, { root: scrollRoot, rootMargin: '-15% 0px -80% 0px', threshold: 0 });

        const viewportCSS = firstPage.getViewport({ scale: BASE_SCALE });
        const fragment = document.createDocumentFragment();

        for (let i = 1; i <= numPaginas; i++) {
            const pageContainer = document.createElement('div');
            pageContainer.className = 'pdf-page-container';
            pageContainer.dataset.pageNumber = i;
            pageContainer.dataset.loaded = 'false';
            pageContainer.style.cssText = `
                width: ${viewportCSS.width}px;
                height: ${viewportCSS.height}px;
                position: relative;
                margin-bottom: 24px;
                background-color: var(--pdf-bg-color);
                box-shadow: var(--shadow-md);
            `;
            fragment.appendChild(pageContainer);

            _pdfRenderObserver.observe(pageContainer);
            _pdfInteractiveObserver.observe(pageContainer);
            _pdfDestroyObserver.observe(pageContainer);
            _pdfReadTracker.observe(pageContainer);
        }

        wrapper.appendChild(fragment);
        _notificarEstadoVisualizacao(_currentPage);

        if (numeroCnjCapa && typeof _deps.onProcessoIdentificado === 'function') {
            _deps.onProcessoIdentificado(numeroCnjCapa);
        }

        // Primeiro parâmetro: false quando 'novo' (retrocompatível com checagens booleanas legadas)
        await _deps.onPdfCarregado(modo === 'novo' ? false : modo, {
            modo,
            numPaginas,
            numeroCnj: numeroCnjCapa,
            hash: comparacao.hash,
            ultimaPaginaHash: novaUltimaPaginaHash
        });

        if (activeEpoch !== _docEpoch) return { ok: false, motivo: 'substituido' };

        return {
            ok: true,
            numPaginas,
            numeroCnj: numeroCnjCapa
        };
    }

    function _multiplicarMatriz2D(m1, m2) {
        if (window.pdfjsLib && pdfjsLib.Util && typeof pdfjsLib.Util.transform === 'function') {
            return pdfjsLib.Util.transform(m1, m2);
        }
        return [
            m1[0] * m2[0] + m1[2] * m2[1],
            m1[1] * m2[0] + m1[3] * m2[1],
            m1[0] * m2[2] + m1[2] * m2[3],
            m1[1] * m2[2] + m1[3] * m2[3],
            m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
            m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
        ];
    }

    /**
     * Divide itens que contêm "buracos" de múltiplos espaços onde um trecho em negrito/itálico
     * foi pintado por cima (padrão comum em PDFs convertidos para o PJe).
     */
    function _fatiarSobreposicoesComLacuna(linhaItens, viewport) {
        const resultado = [...linhaItens];
        const MAX_DIVISOES = 8;

        for (let i = 0; i < resultado.length; i++) {
            const bg = resultado[i];
            const str = bg.item.str;
            if (!str || str.length < 4 || !bg.vw || bg.vw <= 0 || !/ {2,}/.test(str)) continue;
            if ((bg.divisoes || 0) >= MAX_DIVISOES) continue;

            const sobreposto = resultado.find((fg, j) =>
                j !== i &&
                fg.item.str.trim() !== '' &&
                fg.item.str.trim() !== str.trim() &&
                fg.vx >= bg.vx - 2 &&
                fg.vx < (bg.vx + bg.vw) - 2
            );
            if (!sobreposto) continue;

            const fgCentro = sobreposto.vx + (sobreposto.vw / 2);
            const regexLacunas = / {2,}/g;
            let matchMelhor = null;
            let menorDist = Infinity;
            let m;

            while ((m = regexLacunas.exec(str)) !== null) {
                const fracIni = m.index / str.length;
                const fracFim = (m.index + m[0].length) / str.length;
                const lacIniX = bg.vx + bg.vw * fracIni;
                const lacFimX = bg.vx + bg.vw * fracFim;
                const lacCentro = (lacIniX + lacFimX) / 2;
                const dist = Math.abs(fgCentro - lacCentro);

                if (fgCentro >= lacIniX - bg.vh && fgCentro <= lacFimX + bg.vh && dist < menorDist) {
                    menorDist = dist;
                    matchMelhor = m;
                }
            }

            if (!matchMelhor) continue;

            const parteAntes = str.slice(0, matchMelhor.index).trimEnd();
            const parteDepoisIdx = matchMelhor.index + matchMelhor[0].length;
            const parteDepois = str.slice(parteDepoisIdx).trimStart();
            if (!parteAntes && !parteDepois) continue;

            const a = bg.item.transform[0];
            const b = bg.item.transform[1];
            const norm = Math.hypot(a, b) || 1;
            const ux = a / norm;
            const uy = b / norm;
            const widthPdf = bg.item.width || 0;

            const novosBlocos = [];

            if (parteAntes) {
                const ratioAntesFim = parteAntes.length / str.length;
                const itemAntes = {
                    ...bg.item,
                    str: parteAntes,
                    width: widthPdf * ratioAntesFim,
                    hasEOL: parteDepois ? false : bg.item.hasEOL
                };
                novosBlocos.push({
                    ...bg,
                    item: itemAntes,
                    vw: itemAntes.width * viewport.scale,
                    divisoes: (bg.divisoes || 0) + 1
                });
            }

            if (parteDepois) {
                const ratioDepoisIni = (str.length - parteDepois.length) / str.length;
                const itemDepois = {
                    ...bg.item,
                    str: parteDepois,
                    width: widthPdf * (1 - ratioDepoisIni),
                    transform: [
                        bg.item.transform[0], bg.item.transform[1],
                        bg.item.transform[2], bg.item.transform[3],
                        bg.item.transform[4] + ux * (widthPdf * ratioDepoisIni),
                        bg.item.transform[5] + uy * (widthPdf * ratioDepoisIni)
                    ],
                    hasEOL: bg.item.hasEOL
                };
                const mDepois = _multiplicarMatriz2D(viewport.transform, itemDepois.transform);
                novosBlocos.push({
                    ...bg,
                    item: itemDepois,
                    vx: mDepois[4],
                    vy: mDepois[5],
                    vw: itemDepois.width * viewport.scale,
                    divisoes: (bg.divisoes || 0) + 1
                });
            }

            if (novosBlocos.length === 0) continue;

            resultado.splice(i, 1, ...novosBlocos);
            i--; // Reavalia caso haja outro negrito na mesma linha
        }

        return resultado;
    }

    /**
     * Normaliza e reordena geometricamente os itens do TextContent antes da construção da .textLayer:
     * - Corrige palavras em negrito/itálico gravadas fora de ordem no stream do PDF;
     * - Elimina duplicações de falso negrito (faux-bold) e linhas de sublinhado textual (____);
     * - Preserva carimbos verticais laterais do PJe sem misturá-los ao corpo do texto;
     * - Mantém as coordenadas exatas para que o sublinhado/highlight funcione normalmente.
     */
    function _normalizarTextContentParaLeitura(textContent, viewport) {
        if (!textContent || !Array.isArray(textContent.items) || textContent.items.length === 0) {
            return textContent;
        }

        const scaleRatio = (viewport && viewport.scale) ? viewport.scale : BASE_SCALE;
        const horizontais = [];
        const naoHorizontais = [];
        const REGEX_SO_SUBLINHADO = /^[_‾\u0305\u0332\u0333\u0336]+$/;

        textContent.items.forEach((item, originalIdx) => {
            if (!item || typeof item.str !== 'string' || !Array.isArray(item.transform)) {
                naoHorizontais.push(item);
                return;
            }
            if (item.str === '') return; // Quebras de linha serão reconstruídas geometricamente via hasEOL

            const m = _multiplicarMatriz2D(viewport.transform, item.transform);
            const vx = m[4];
            const vy = m[5];
            const vh = Math.hypot(m[2], m[3]) || Math.hypot(m[0], m[1]) || ((item.height || 10) * viewport.scale) || (8 * scaleRatio);
            const vw = Math.max(0, (item.width || 0) * viewport.scale);

            // Separa carimbos verticais (ex: tarja lateral do PJe) do fluxo horizontal do documento
            const isHorizontal = Math.abs(m[0]) >= Math.abs(m[1]) && m[0] >= 0;
            if (!isHorizontal) {
                naoHorizontais.push({ ...item });
                return;
            }

            horizontais.push({ item, originalIdx, vx, vy, vw, vh });
        });

        // 1. Agrupamento por linhas visuais (de cima para baixo)
        horizontais.sort((a, b) => (a.vy - b.vy) || (a.vx - b.vx) || (a.originalIdx - b.originalIdx));

        const linhas = [];
        horizontais.forEach(w => {
            const ultimaLinha = linhas[linhas.length - 1];
            if (ultimaLinha) {
                const tolY = Math.max(2.33 * scaleRatio, Math.min(ultimaLinha.vhRef, w.vh) * 0.45);
                if (Math.abs(w.vy - ultimaLinha.vyMedio) <= tolY) {
                    ultimaLinha.itens.push(w);
                    const n = ultimaLinha.itens.length;
                    ultimaLinha.vyMedio = ((ultimaLinha.vyMedio * (n - 1)) + w.vy) / n;
                    ultimaLinha.vhRef = Math.max(ultimaLinha.vhRef, w.vh);
                    return;
                }
            }
            linhas.push({ vyMedio: w.vy, vhRef: w.vh, itens: [w] });
        });

        // 2. Reordenação horizontal, limpeza de falso negrito/sublinhado e reconstrução de espaços
        const itensOrdenados = [];

        linhas.forEach(linha => {
            // 2a. Remove sublinhados textuais ("_____") sobrepostos a texto real na mesma linha
            let itensLinha = linha.itens.filter((w, idx, arr) => {
                const limpo = w.item.str.trim();
                if (!REGEX_SO_SUBLINHADO.test(limpo)) return true;
                const temTextoSobreposto = arr.some((outro, j) => {
                    if (j === idx || REGEX_SO_SUBLINHADO.test(outro.item.str.trim())) return false;
                    return outro.vx < (w.vx + w.vw) && (outro.vx + outro.vw) > w.vx;
                });
                return !temTextoSobreposto;
            });

            // 2b. Resolve texto em negrito sobreposto a lacunas de espaços múltiplos
            itensLinha = _fatiarSobreposicoesComLacuna(itensLinha, viewport);

            // 2c. Ordena da esquerda para a direita (estável pelo índice original)
            itensLinha.sort((a, b) => (a.vx - b.vx) || (a.originalIdx - b.originalIdx));

            // 2d. Remove duplicatas de falso negrito (faux-bold pintado duas vezes na mesma posição)
            const deduplicados = [];
            itensLinha.forEach(curr => {
                const currTrim = curr.item.str.trim();
                const tolSobreposicao = Math.max(1.67 * scaleRatio, curr.vh * 0.28);
                if (currTrim !== '') {
                    let ehDuplicata = false;
                    for (let d = deduplicados.length - 1; d >= 0; d--) {
                        const prev = deduplicados[d];
                        if ((curr.vx - prev.vx) > tolSobreposicao) break;
                        if (prev.item.str.trim() === currTrim && Math.abs(curr.vy - prev.vy) <= tolSobreposicao) {
                            ehDuplicata = true;
                            break;
                        }
                    }
                    if (ehDuplicata) return;
                }
                deduplicados.push(curr);
            });

            // 2e. Reconstrói hasEOL apenas no final da linha visual e insere espaço no vão entre fontes trocadas
            deduplicados.forEach((curr, k) => {
                if (k > 0) {
                    const prev = deduplicados[k - 1];
                    const prevStr = prev.item.str;
                    const currStr = curr.item.str;
                    const gap = curr.vx - (prev.vx + prev.vw);
                    const precisaEspaco =
                        prevStr.length > 0 &&
                        currStr.length > 0 &&
                        !/\s$/.test(prevStr) &&
                        !/^[\s.,;:!?)\]»”"']/.test(currStr) &&
                        gap > Math.max(1.0 * scaleRatio, Math.min(prev.vh, curr.vh) * 0.16);

                    if (precisaEspaco && Number.isFinite(prev.item.width) && prev.item.width > 0) {
                        const a = prev.item.transform[0];
                        const b = prev.item.transform[1];
                        const norm = Math.hypot(a, b) || 1;
                        const ux = a / norm;
                        const uy = b / norm;
                        const gapPdf = Math.min(gap / viewport.scale, prev.item.height || 12);

                        itensOrdenados.push({
                            str: ' ',
                            dir: prev.item.dir || 'ltr',
                            width: Math.max(0.5, gapPdf),
                            height: prev.item.height || 10,
                            transform: [
                                prev.item.transform[0], prev.item.transform[1],
                                prev.item.transform[2], prev.item.transform[3],
                                prev.item.transform[4] + ux * prev.item.width,
                                prev.item.transform[5] + uy * prev.item.width
                            ],
                            fontName: prev.item.fontName,
                            hasEOL: false
                        });
                    }
                }

                itensOrdenados.push({
                    ...curr.item,
                    hasEOL: k === deduplicados.length - 1
                });
            });
        });

        return {
            ...textContent,
            items: [...itensOrdenados, ...naoHorizontais]
        };
    }

    function _registrarMetricaPagina(amostra) {
        _perfSamples.push(amostra);
        if (_perfSamples.length > MAX_PERF_SAMPLES) _perfSamples.shift();
    }

    function _destruirReferenciaDocumento(doc, task) {
        if (doc && typeof doc.destroy === 'function') {
            Promise.resolve(doc.destroy()).catch(() => {});
        } else if (task && typeof task.destroy === 'function') {
            Promise.resolve(task.destroy()).catch(() => {});
        }
    }

    function _agendarPosPintura(fn) {
        if (document.visibilityState !== 'visible') {
            setTimeout(fn, 0);
            return;
        }
        // rAF alinha ao próximo frame; setTimeout(0) executa após o paint desse frame
        requestAnimationFrame(() => {
            setTimeout(fn, 0);
        });
    }

    function _resetarEstadoAgendador() {
        clearTimeout(_fastScrollResetTimer);
        _fastScrollResetTimer = null;
        clearTimeout(_fastScrollFlushTimer);
        _fastScrollFlushTimer = null;
        if (_transformRafId) {
            cancelAnimationFrame(_transformRafId);
            _transformRafId = null;
        }
        if (_scrollSyncRafId) {
            cancelAnimationFrame(_scrollSyncRafId);
            _scrollSyncRafId = null;
        }

        if (_idleTextHandle !== null) {
            if (_idleTextUsesRic && typeof window.cancelIdleCallback === 'function') {
                window.cancelIdleCallback(_idleTextHandle);
            } else {
                clearTimeout(_idleTextHandle);
            }
            _idleTextHandle = null;
        }

        // Cancela de fato qualquer renderização ativa do documento anterior
        for (const info of _inFlightRenders.values()) {
            const c = info.container;
            if (!c) continue;
            c._renderSeq = (c._renderSeq || 0) + 1;
            if (c._renderTask) {
                try { c._renderTask.cancel(); } catch (_) {}
                c._renderTask = null;
            }
            if (c._pdfPageRef && typeof c._pdfPageRef.cleanup === 'function') {
                try { c._pdfPageRef.cleanup(); } catch (_) {}
                c._pdfPageRef = null;
            }
        }

        _isFastScrolling = false;
        _scrollDirection = 1;
        _lastScrollTop = 0;
        _lastScrollTime = performance.now();
        _renderZonePages.clear();
        _interactiveZonePages.clear();
        _renderQueue.clear();
        _inFlightRenders.clear();
        _textLayerPending.clear();
        _textLayerInFlight.clear();
    }

    function _enfileirarRenderizacao(pageNum, container, opcoes = {}) {
        if (!_pdfDoc || !container) return;
        const {
            isTransformUpdate = false,
            urgente = false,
            processarFila = true
        } = opcoes;

        const existente = _renderQueue.get(pageNum);
        const mergedTransform = isTransformUpdate || Boolean(existente?.isTransformUpdate);
        const mergedUrgente = urgente || Boolean(existente?.urgente);

        if (!mergedTransform && container.dataset.loaded === 'true') return;
        if (!mergedTransform && _inFlightRenders.has(pageNum)) return;

        // Em zoom/rotação, libera de imediato eventual render obsoleto da mesma página
        if (mergedTransform && _inFlightRenders.has(pageNum)) {
            container._renderSeq = (container._renderSeq || 0) + 1;
            if (container._renderTask) {
                try { container._renderTask.cancel(); } catch (_) {}
                container._renderTask = null;
            }
            _inFlightRenders.delete(pageNum);
        }

        // Estado 'queued' (sem shimmer/spinner) enquanto aguarda vaga ou desaceleração do scroll
        if (container.dataset.loaded === 'false') {
            container.dataset.loaded = 'queued';
        }
        _renderQueue.set(pageNum, { container, isTransformUpdate: mergedTransform, urgente: mergedUrgente });

        if (!processarFila) return;

        // Velocity gating: debounce SOMENTE em arraste rápido; leitura normal tem 0ms de atraso
        if (_isFastScrolling && !mergedUrgente && !mergedTransform) {
            if (_fastScrollFlushTimer === null) {
                _fastScrollFlushTimer = setTimeout(() => {
                    _fastScrollFlushTimer = null;
                    _processarFilaRender();
                }, FAST_SCROLL_DEBOUNCE_MS);
            }
            return;
        }

        _processarFilaRender();
    }

    function _cancelarRenderJob(pageNum, container, { processarFila = true, permitirCancelarTransform = false } = {}) {
        _renderQueue.delete(pageNum);
        _textLayerPending.delete(pageNum);

        const emVoo = _inFlightRenders.get(pageNum);
        if (emVoo && (permitirCancelarTransform || !emVoo.isTransformUpdate)) {
            if (container) {
                container._renderSeq = (container._renderSeq || 0) + 1;
                if (container._renderTask) {
                    try { container._renderTask.cancel(); } catch (_) {}
                    container._renderTask = null;
                }
                if (container._pdfPageRef && container.dataset.loaded !== 'true') {
                    try { container._pdfPageRef.cleanup(); } catch (_) {}
                    container._pdfPageRef = null;
                }
                if (container.dataset.loaded !== 'true') {
                    container.dataset.loaded = 'false';
                }
            }
            _inFlightRenders.delete(pageNum);
        } else if (container && (container.dataset.loaded === 'queued' || container.dataset.loaded === 'loading')) {
            container.dataset.loaded = 'false';
        }

        if (processarFila) _processarFilaRender();
    }

    function _processarFilaRender() {
        if (!_pdfDoc) return;

        while (_inFlightRenders.size < MAX_CONCURRENT_RENDERS && _renderQueue.size > 0) {
            let melhorPage = null;
            let melhorScore = Infinity;

            for (const [pNum, item] of _renderQueue.entries()) {
                if (!item.isTransformUpdate && !item.urgente && !_renderZonePages.has(pNum)) {
                    _renderQueue.delete(pNum);
                    if (item.container.dataset.loaded === 'queued' || item.container.dataset.loaded === 'loading') {
                        item.container.dataset.loaded = 'false';
                    }
                    continue;
                }

                const delta = pNum - _currentPage;
                const dist = Math.abs(delta);
                const naDirecaoScroll = (delta === 0) || ((delta * _scrollDirection) > 0);
                const bonus =
                    (item.isTransformUpdate ? -20000 : 0) +
                    (item.urgente ? -10000 : 0) +
                    (_interactiveZonePages.has(pNum) ? -1000 : 0) +
                    (naDirecaoScroll ? -10 : 0);
                const score = bonus + dist;

                if (score < melhorScore) {
                    melhorScore = score;
                    melhorPage = pNum;
                }
            }

            if (melhorPage === null) break;

            const item = _renderQueue.get(melhorPage);
            _renderQueue.delete(melhorPage);

            // Se houver render anterior nessa mesma página (ex.: novo zoom/rotação), cancela antes de substituir
            const anterior = _inFlightRenders.get(melhorPage);
            if (anterior) {
                item.container._renderSeq = (item.container._renderSeq || 0) + 1;
                if (item.container._renderTask) {
                    try { item.container._renderTask.cancel(); } catch (_) {}
                    item.container._renderTask = null;
                }
            }

            // SOMENTE ao adquirir vaga real no Worker o estado passa para 'loading' (ativa shimmer/spinner)
            if (item.container.dataset.loaded !== 'true') {
                item.container.dataset.loaded = 'loading';
            }

            const jobId = ++_renderJobSeq;
            _inFlightRenders.set(melhorPage, {
                jobId,
                container: item.container,
                isTransformUpdate: item.isTransformUpdate
            });

            _executarRenderJob(melhorPage, item.container, {
                isTransformUpdate: item.isTransformUpdate
            }).finally(() => {
                // Identidade por jobId: um .finally() antigo jamais apaga uma renderização nova
                if (_inFlightRenders.get(melhorPage)?.jobId === jobId) {
                    _inFlightRenders.delete(melhorPage);
                }
                _processarFilaRender();
                if (_inFlightRenders.size === 0 && _renderQueue.size === 0) {
                    _agendarTextoOcioso();
                }
            });
        }
    }

    function _aplicarCompensacaoScrollPosCommit(num, container, rotation) {
        const anchor = _scrollAnchors.get(num);
        if (anchor) {
            _scrollAnchors.delete(num);
            const scrollContainer = document.getElementById('pdf-container');
            if (scrollContainer) {
                const scRect = scrollContainer.getBoundingClientRect();
                const newPgRect = container.getBoundingClientRect();

                const targetTop =
                    scrollContainer.scrollTop +
                    (newPgRect.top - scRect.top) +
                    (newPgRect.height * anchor.ratioY) -
                    (scRect.height / 2);

                const effectiveRatioX = (rotation === anchor.baseRotation) ? anchor.ratioX : 0.5;
                const maxLeft = Math.max(0, scrollContainer.scrollWidth - scrollContainer.clientWidth);
                const rawTargetLeft = newPgRect.width > scRect.width
                    ? scrollContainer.scrollLeft +
                      (newPgRect.left - scRect.left) +
                      (newPgRect.width * effectiveRatioX) -
                      (scRect.width / 2)
                    : 0;

                scrollContainer.scrollTo({
                    top: Math.max(0, targetTop),
                    left: Math.max(0, Math.min(maxLeft, rawTargetLeft)),
                    behavior: 'auto'
                });
            }
            return;
        }

        if (_pendingBottomAlign && _pendingBottomAlign.pageNum === num) {
            _cancelarAlinhamentoPendente();
            const scrollContainer = document.getElementById('pdf-container');
            if (scrollContainer) {
                const adjustedTop = _calcularScrollTopPagina(scrollContainer, container, 'bottom');
                scrollContainer.scrollTo({ top: adjustedTop, left: 0, behavior: 'auto' });
            }
        }
    }

    async function _executarRenderJob(num, container, options = {}) {
        if (!_pdfDoc) return;

        const epoch = _docEpoch;
        const docRef = _pdfDoc;
        const { isTransformUpdate = false } = options;
        const isReRenderSemFlash = isTransformUpdate && container.dataset.loaded === 'true';
        const renderSeq = (container._renderSeq = (container._renderSeq || 0) + 1);

        if (container._renderTask) {
            try { container._renderTask.cancel(); } catch (_) {}
            container._renderTask = null;
        }

        if (isReRenderSemFlash) {
            container.classList.add('is-page-updating');
        } else {
            container.innerHTML = '';
        }

        const t0 = performance.now();
        if (_telemetryMarksEnabled) performance.mark(`jn-page-start-${num}`);

        let committed = false;

        try {
            const tGetPage = performance.now();
            const page = await _pdfDoc.getPage(num);
            const getPageMs = performance.now() - tGetPage;
            if (epoch !== _docEpoch || _pdfDoc !== docRef) {
                if (page && typeof page.cleanup === 'function') {
                    try { page.cleanup(); } catch (_) {}
                }
                return;
            }
            if (container._renderSeq !== renderSeq) return;

            container._pdfPageRef = page;

            const baseViewport = page.getViewport({ scale: BASE_SCALE });
            _pageBaseDimensions.set(num, { width: baseViewport.width, height: baseViewport.height });

            const { zoom, rotation } = getPageViewState(num);
            const finalScale = BASE_SCALE * zoom;
            const finalRotation = ((page.rotate || 0) + rotation) % 360;
            const viewport = page.getViewport({ scale: finalScale, rotation: finalRotation });

            // Nitidez nativa preservada (DPR integral + teto 16,7 MP)
            const rawDpr = window.devicePixelRatio || 1;
            const rawPixelArea = viewport.width * viewport.height * rawDpr * rawDpr;
            const effectiveDpr = rawPixelArea > MAX_CANVAS_PIXELS
                ? Math.max(1, Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, viewport.width * viewport.height)))
                : rawDpr;

            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d', { alpha: false });
            canvas.width = Math.floor(viewport.width * effectiveDpr);
            canvas.height = Math.floor(viewport.height * effectiveDpr);
            canvas.style.cssText = 'position: absolute; top: 0; left: 0; width: 100%; height: 100%; display: block;';

            canvas.addEventListener('contextlost', () => {
                if (!canvas.isConnected || epoch !== _docEpoch || container._renderSeq !== renderSeq) return;
                container.dataset.needsCanvasRecovery = 'true';
            });

            canvas.addEventListener('contextrestored', () => {
                if (!_pdfDoc || epoch !== _docEpoch || _pdfDoc !== docRef || !canvas.isConnected || container._renderSeq !== renderSeq) return;
                if (container.dataset.loaded !== 'true') return;
                container.dataset.needsCanvasRecovery = 'true';

                const abaVisivel = document.visibilityState === 'visible'
                    && (document.body.dataset.activeTab || 'leitura') === 'leitura';
                if (abaVisivel) {
                    const estavaInterativa = _interactiveZonePages.has(num);
                    descarregarPaginaElemento(container);
                    _renderZonePages.add(num);
                    if (estavaInterativa) _interactiveZonePages.add(num);
                    _enfileirarRenderizacao(num, container, { urgente: true });
                }
            });

            const transform = effectiveDpr !== 1 ? [effectiveDpr, 0, 0, effectiveDpr, 0, 0] : null;
            const tRender = performance.now();
            container._renderTask = page.render({
                canvasContext: ctx,
                transform: transform,
                viewport: viewport,
                background: 'rgb(255,255,255)'
            });

            await container._renderTask.promise;
            const renderMs = performance.now() - tRender;
            if (epoch !== _docEpoch || _pdfDoc !== docRef || container._renderSeq !== renderSeq) return;

            // Commit síncrono atômico no mesmo turno antes de qualquer paint do browser
            const textLayer = document.createElement('div');
            textLayer.className = 'textLayer';
            textLayer.style.setProperty('--scale-factor', viewport.scale);

            const highlightLayerDiv = document.createElement('div');
            highlightLayerDiv.className = 'highlightLayer';
            highlightLayerDiv.style.setProperty('--scale-factor', viewport.scale);

            const drawingLayerSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            drawingLayerSvg.setAttribute('class', 'drawingLayer');
            drawingLayerSvg.setAttribute('aria-hidden', 'true');

            container.style.width = Math.floor(viewport.width) + 'px';
            container.style.height = Math.floor(viewport.height) + 'px';
            container.classList.toggle('is-page-transformed', zoom !== 1.0 || rotation !== 0);
            container.replaceChildren(canvas, textLayer, highlightLayerDiv, drawingLayerSvg);

            // SEGURANÇA LGPD FAIL-CLOSED: tarjas e highlights executam imediatamente após anexar
            // (antes de qualquer outra rotina que possa lançar erro). Se falhar com tarjas ativas,
            // remove o canvas antes do repaint do navegador.
            try {
                _renderizarHighlightsDaPagina(num, highlightLayerDiv);
            } catch (hlErr) {
                console.error(`[PdfEngine] Erro ao aplicar highlights/tarjas na página ${num}:`, hlErr);
                if (window.RedactionManager?.temAnonimizacoes?.()) {
                    container.replaceChildren();
                    container.classList.remove('is-page-updating');
                    container.dataset.loaded = 'false';
                    delete container.dataset.textLoaded;
                    return;
                }
            }

            try {
                if (window.PdfDrawingManager && typeof PdfDrawingManager.renderizarPagina === 'function') {
                    PdfDrawingManager.renderizarPagina(num, drawingLayerSvg);
                }
            } catch (drawErr) {
                console.warn(`[PdfEngine] Falha isolada ao renderizar desenhos da página ${num}:`, drawErr);
            }

            container.classList.remove('is-page-updating');
            container.dataset.loaded = 'true';
            container.dataset.textLoaded = 'pending';
            delete container.dataset.needsCanvasRecovery;
            committed = true;

            // Compensação de scroll isolada (nunca afeta o estado visual nem as tarjas já aplicadas)
            try {
                _aplicarCompensacaoScrollPosCommit(num, container, rotation);
            } catch (scrollErr) {
                console.warn(`[PdfEngine] Falha isolada na compensação de scroll da página ${num}:`, scrollErr);
            }

            _registrarMetricaPagina({
                page: num,
                getPageMs: Math.round(getPageMs),
                renderMs: Math.round(renderMs),
                totalFase1Ms: Math.round(performance.now() - t0)
            });
            if (_telemetryMarksEnabled) {
                performance.mark(`jn-page-fase1-end-${num}`);
                performance.measure(`jn-page-fase1-${num}`, `jn-page-start-${num}`, `jn-page-fase1-end-${num}`);
            }

            // Fase 2: em transformUpdate (zoom/rotação), conclui direto;
            // na Zona Interativa (250px), aguarda o paint real do canvas (rAF + setTimeout 0);
            // no buffer distante (250px..1200px), fica em _textLayerPending até entrar na zona ou ociosidade.
            const jobTexto = { num, container, viewport, renderSeq, textLayer, docRef, epoch };
            if (isTransformUpdate) {
                await _montarCamadasInterativas(jobTexto);
            } else if (_interactiveZonePages.has(num) || num === _currentPage) {
                _textLayerPending.set(num, jobTexto);
                _agendarPosPintura(() => {
                    const pendente = _textLayerPending.get(num);
                    if (pendente && pendente.renderSeq === renderSeq && pendente.epoch === _docEpoch) {
                        _textLayerPending.delete(num);
                        _montarCamadasInterativas(pendente);
                    }
                });
            } else {
                _textLayerPending.set(num, jobTexto);
            }
        } catch (err) {
            if (err?.name !== 'RenderingCancelledException' && err?.name !== 'AbortException' && epoch === _docEpoch) {
                console.error('Erro ao renderizar página PDF:', err);
            }
            if (epoch === _docEpoch && container._renderSeq === renderSeq) {
                container.classList.remove('is-page-updating');
                if (!committed && !isReRenderSemFlash) container.dataset.loaded = 'false';
            }
        } finally {
            if (epoch === _docEpoch && container._renderSeq === renderSeq) {
                container._renderTask = null;
            }
        }
    }

    async function _montarCamadasInterativas(job) {
        const { num, container, viewport, renderSeq, textLayer, docRef, epoch } = job;
        if (!_pdfDoc || epoch !== _docEpoch || _pdfDoc !== docRef || container._renderSeq !== renderSeq || !container.contains(textLayer)) {
            return;
        }
        if (container.dataset.textLoaded === 'true' || _textLayerInFlight.get(num) === renderSeq) return;

        _textLayerInFlight.set(num, renderSeq);
        container.dataset.textLoaded = 'loading';

        try {
            const page = container._pdfPageRef || await _pdfDoc.getPage(num);
            if (epoch !== _docEpoch || _pdfDoc !== docRef || container._renderSeq !== renderSeq) return;

            const tTxt = performance.now();
            const textContent = await page.getTextContent();
            const textContentMs = performance.now() - tTxt;
            if (epoch !== _docEpoch || container._renderSeq !== renderSeq || !container.contains(textLayer)) return;

            const tNorm = performance.now();
            const textContentOrdenado = _normalizarTextContentParaLeitura(textContent, viewport);
            const normalizeMs = performance.now() - tNorm;

            const tLayer = performance.now();
            const tl = new pdfjsLib.TextLayer({
                textContentSource: textContentOrdenado,
                container: textLayer,
                viewport: viewport
            });
            await tl.render();
            const textLayerMs = performance.now() - tLayer;
            if (epoch !== _docEpoch || container._renderSeq !== renderSeq || !container.contains(textLayer)) return;

            container.dataset.textLoaded = 'true';

            const amostra = [..._perfSamples].reverse().find(s => s.page === num && s.textLayerMs === undefined);
            if (amostra) {
                amostra.textContentMs = Math.round(textContentMs);
                amostra.normalizeMs = Math.round(normalizeMs);
                amostra.textLayerMs = Math.round(textLayerMs);
            }

            if (!_pageMetadataCache.has(num)) {
                extrairMetadadosDaPagina(num, textContent).then(() => {
                    if (epoch === _docEpoch) _deps.atualizarDisplayPaginador(num);
                });
            }

            let annotationLayerDiv = null;
            try {
                const annotationData = await page.getAnnotations();
                if (annotationData && annotationData.length > 0 && epoch === _docEpoch && container._renderSeq === renderSeq && container.contains(textLayer)) {
                    annotationLayerDiv = document.createElement('div');
                    annotationLayerDiv.className = 'annotationLayer';
                    annotationLayerDiv.style.setProperty('--scale-factor', viewport.scale);
                    container.appendChild(annotationLayerDiv);

                    const annotationLayer = new pdfjsLib.AnnotationLayer({
                        page: page,
                        viewport: viewport,
                        div: annotationLayerDiv,
                        linkService: jurisLinkService,
                        renderInteractiveForms: false
                    });
                    await annotationLayer.render({
                        annotations: annotationData,
                        viewport: viewport,
                        intent: 'display',
                        linkService: jurisLinkService
                    });
                }
            } catch (annotErr) {
                if (annotationLayerDiv && annotationLayerDiv.isConnected) {
                    annotationLayerDiv.remove();
                } else {
                    container.querySelector(':scope > .annotationLayer')?.remove();
                }
                if (epoch === _docEpoch && container._renderSeq === renderSeq && annotErr?.name !== 'AbortException') {
                    console.warn(`[PdfEngine] Falha isolada ao renderizar anotações da página ${num}:`, annotErr);
                }
            }
        } catch (err) {
            if (err?.name !== 'RenderingCancelledException' && err?.name !== 'AbortException' && epoch === _docEpoch) {
                console.warn(`[PdfEngine] Falha na camada interativa da página ${num}:`, err);
            }
            // Permite nova tentativa se a página ainda estiver montada e válida
            if (epoch === _docEpoch && container._renderSeq === renderSeq && container.contains(textLayer) && _pdfDoc === docRef) {
                container.dataset.textLoaded = 'pending';
                _textLayerPending.set(num, job);
            }
        } finally {
            if (_textLayerInFlight.get(num) === renderSeq) {
                _textLayerInFlight.delete(num);
            }
        }
    }

    function _agendarTextoOcioso() {
        if (_textLayerPending.size === 0 || _idleTextHandle !== null) return;
        if (_inFlightRenders.size > 0 || _renderQueue.size > 0) return;

        const processarUm = async () => {
            _idleTextHandle = null;
            if (!_pdfDoc || _inFlightRenders.size > 0 || _renderQueue.size > 0 || _textLayerPending.size === 0) {
                return;
            }

            let alvo = null;
            let menorDist = Infinity;
            for (const pNum of _textLayerPending.keys()) {
                const d = Math.abs(pNum - _currentPage);
                if (d < menorDist) { menorDist = d; alvo = pNum; }
            }
            if (alvo === null) return;

            const job = _textLayerPending.get(alvo);
            _textLayerPending.delete(alvo);
            await _montarCamadasInterativas(job);

            if (_textLayerPending.size > 0) _agendarTextoOcioso();
        };

        if (typeof window.requestIdleCallback === 'function') {
            _idleTextUsesRic = true;
            _idleTextHandle = window.requestIdleCallback(processarUm, { timeout: 250 });
        } else {
            _idleTextUsesRic = false;
            _idleTextHandle = setTimeout(processarUm, 50);
        }
    }

    /* ================================================
       HIGHLIGHTS E MARCAÇÕES (DOM ISOLADO)
       ================================================ */
    function _renderizarHighlightsDaPagina(pageNum, highlightLayerDiv, cacheAgrupado = null) {
        highlightLayerDiv.innerHTML = ''; 
        const topicos = _deps.getTopicos();
        
        topicos.forEach(topico => {
            const borderCor = topico.cor;

            // Mapa O(N) de índice real -> número visual (ignora checkpoints)
            const mapaVisuais = window.JurisIndexUtils
                ? window.JurisIndexUtils.construirMapaVisual(topico.anotacoes)
                : new Map((topico.anotacoes || []).map((_, i) => [i, i + 1]));

            const desenharMarcacoes = (itens, parentRealIndex) => {
                if (!itens) return;
                itens.forEach((item, idx) => {
                    if (window.JurisIndexUtils && window.JurisIndexUtils.ehCheckpoint(item)) return;

                    const realIndex = (parentRealIndex !== undefined) ? parentRealIndex : idx;
                    const numIdeia = mapaVisuais.get(realIndex) ?? (realIndex + 1);

                    if ((item.tipo === 'texto' || item.tipo === 'imagem') && item.highlightRects && item.highlightRects.length > 0) {
                        // Filtra apenas os retângulos pertencentes à página atual (suporte a Captura Composta multi-página) + Projeção por página
                        const rectsNaPagina = item.highlightRects
                            .filter(r => (r.page ?? item.paginaFisica) === pageNum)
                            .map(r => _transformarRectParaViewportAtual(pageNum, r));

                        if (rectsNaPagina.length > 0) {
                            if (item.tipo === 'texto') {
                                rectsNaPagina.forEach(rect => {
                                    const marker = document.createElement('div');
                                    marker.className = 'pdf-highlight-rect';
                                    marker.style.top = rect.top + 'px';
                                    marker.style.left = rect.left + 'px';
                                    marker.style.width = rect.width + 'px';
                                    marker.style.height = rect.height + 'px';
                                    marker.style.borderBottom = `2.5px solid ${borderCor}`;
                                    highlightLayerDiv.appendChild(marker);
                                });
                            } else if (item.tipo === 'imagem') {
                                rectsNaPagina.forEach(rect => {
                                    const marker = document.createElement('div');
                                    marker.className = 'pdf-highlight-rect';
                                    marker.style.top = rect.top + 'px';
                                    marker.style.left = rect.left + 'px';
                                    marker.style.width = rect.width + 'px';
                                    marker.style.height = rect.height + 'px';
                                    marker.style.border = `1.5px dashed ${borderCor}`;
                                    highlightLayerDiv.appendChild(marker);
                                });
                            }

                            // O marcador circular numerado aparece APENAS na página âncora (início da anotação)
                            if (item.paginaFisica === pageNum) {
                                const firstRect = rectsNaPagina[0];
                                const badge = document.createElement('div');
                                badge.className = 'pdf-annotation-badge';
                                badge.style.backgroundColor = topico.cor;
                                if (window.TopicsManager && typeof window.TopicsManager.obterCorContraste === 'function') {
                                    badge.style.color = window.TopicsManager.obterCorContraste(topico.cor);
                                }
                                badge.innerText = numIdeia;

                                if (item.tipo === 'texto') {
                                    badge.style.top = (firstRect.top + (firstRect.height / 2)) + 'px';
                                    badge.style.transform = 'translateY(-50%)';
                                } else if (item.tipo === 'imagem') {
                                    badge.style.top = firstRect.top + 'px';
                                    badge.style.right = 'auto';
                                    badge.style.left = Math.max(4, firstRect.left - 28) + 'px';
                                }

                                badge.addEventListener('mouseenter', (e) => {
                                    const tooltip = document.getElementById('quick-intent-tooltip');
                                    if (!tooltip) return;
                                    tooltip.innerHTML = `<strong>Tópico Vinculado</strong>${topico.nome}<br><span style="font-size:0.75rem; color:#aab; display:block; margin-top:4px;">(Ctrl + Clique para acessar a anotação)</span>`;
                                    tooltip.style.display = 'block';
                                    tooltip.classList.remove('visible');

                                    let x = e.clientX + 15;
                                    let y = e.clientY + 15;
                                    const rect = tooltip.getBoundingClientRect();
                                    if (x + rect.width > window.innerWidth) x = e.clientX - rect.width - 15;
                                    if (y + rect.height > window.innerHeight) y = e.clientY - rect.height - 15;

                                    tooltip.style.left = `${x}px`;
                                    tooltip.style.top = `${y}px`;
                                    requestAnimationFrame(() => tooltip.classList.add('visible'));
                                });

                                badge.addEventListener('mouseleave', () => {
                                    const tooltip = document.getElementById('quick-intent-tooltip');
                                    if (tooltip) {
                                        tooltip.classList.remove('visible');
                                        setTimeout(() => { tooltip.style.display = 'none'; }, 200);
                                    }
                                });

                                // Gatilho de Viagem (Navegação Reversa)
                                badge.addEventListener('click', (e) => {
                                    if (e.ctrlKey && !e.shiftKey) {
                                        e.preventDefault();
                                        e.stopPropagation(); // Bloqueia propagação p/ o container e popups indesejados

                                        if (window.navegarParaAnotacao) {
                                            window.navegarParaAnotacao(topico.id, realIndex);
                                        }
                                    }
                                });

                                highlightLayerDiv.appendChild(badge);
                            }
                        }
                    }
                    if (item.itensCorrelacionados) {
                        desenharMarcacoes(item.itensCorrelacionados, realIndex);
                    }
                });
            };
            desenharMarcacoes(topico.anotacoes);
        });

        // Renderização Consolidada dos Alfinetes de Extração (Peças Gerais + Marcos Próprios)
        // Lazy-build por página (Fix M2) com indexação estrita por chave composta (`docTipo|polo`)
        const { zoom: pageZoom, rotation: pageRot } = getPageViewState(pageNum);
        if (pageRot === 0) {
            const alfinetesDaPagina = [];
            const podeClassificarPapel = Boolean(
                window.JurisPecas && typeof JurisPecas.classificarPapelMarco === 'function'
            );
            const obterChaveMarco = (m) => (window.JurisPecas && typeof JurisPecas.gerarChaveComposta === 'function')
                ? JurisPecas.gerarChaveComposta(m.docTipo, m.polo)
                : `${m.docTipo}|${m.polo || 'Comum'}`;

            const marcosGeraisTodos = _deps.getMarcosGerais() || [];
            const geraisNaPagina = marcosGeraisTodos.filter(m => m.pagina === pageNum);
            if (geraisNaPagina.length > 0) {
                let mapaParesGerais = cacheAgrupado?.gerais || null;
                if (!mapaParesGerais) {
                    mapaParesGerais = window.JurisPecas
                        ? new Map(JurisPecas.agruparPares(marcosGeraisTodos).map(p => [p.chave, p]))
                        : new Map();
                    if (cacheAgrupado) cacheAgrupado.gerais = mapaParesGerais;
                }

                geraisNaPagina.forEach(marco => {
                    const poloMarco = marco.polo || 'Comum';
                    const par = mapaParesGerais.get(obterChaveMarco(marco));
                    const papelInfo = podeClassificarPapel
                        ? JurisPecas.classificarPapelMarco(par, marco)
                        : {
                            papel: marco.fronteira === 'inicio' ? 'inicio_simples' : 'fim_simples',
                            isIntermediario: false,
                            ordemTrecho: 1,
                            totalTrechos: 1
                        };

                    alfinetesDaPagina.push({
                        marco,
                        papelInfo,
                        cor: '#4f46e5',
                        nomeTopico: 'Peças Gerais (Processo)',
                        isGeral: true,
                        vinculos: _deps.contarVinculosGeral(marco.docTipo, poloMarco)
                    });
                });
            }

            topicos.forEach(topico => {
                if (!Array.isArray(topico.marcosExtracao) || topico.marcosExtracao.length === 0) return;
                const marcosNaPagina = topico.marcosExtracao.filter(m => m.pagina === pageNum);
                if (marcosNaPagina.length === 0) return;

                let mapaParesTopico = cacheAgrupado?.porTopico?.get(topico.id) || null;
                if (!mapaParesTopico) {
                    mapaParesTopico = window.JurisPecas
                        ? new Map(JurisPecas.agruparPares(topico.marcosExtracao).map(p => [p.chave, p]))
                        : new Map();
                    if (cacheAgrupado?.porTopico) cacheAgrupado.porTopico.set(topico.id, mapaParesTopico);
                }

                marcosNaPagina.forEach(marco => {
                    const par = mapaParesTopico.get(obterChaveMarco(marco));
                    const papelInfo = podeClassificarPapel
                        ? JurisPecas.classificarPapelMarco(par, marco)
                        : {
                            papel: marco.fronteira === 'inicio' ? 'inicio_simples' : 'fim_simples',
                            isIntermediario: false,
                            ordemTrecho: 1,
                            totalTrechos: 1
                        };

                    alfinetesDaPagina.push({
                        marco,
                        papelInfo,
                        cor: topico.cor,
                        nomeTopico: topico.nome,
                        isGeral: false,
                        vinculos: 0
                    });
                });
            });

            alfinetesDaPagina.sort((a, b) => (a.marco.offsetY || 0) - (b.marco.offsetY || 0));

            const ultimaPosPorColuna = [];
            alfinetesDaPagina.forEach(({ marco, papelInfo, cor, nomeTopico, isGeral, vinculos }) => {
                const topPx = marco.offsetY * pageZoom;
                let coluna = 0;
                while (ultimaPosPorColuna[coluna] !== undefined && Math.abs(topPx - ultimaPosPorColuna[coluna]) < 24) {
                    coluna++;
                }
                ultimaPosPorColuna[coluna] = topPx;

                const pin = document.createElement('div');
                const classes = ['pdf-extrator-pin'];
                if (isGeral) classes.push('pdf-extrator-pin--geral');
                if (papelInfo.isIntermediario) classes.push('pdf-extrator-pin--intermediario');

                pin.className = classes.join(' ');
                pin.style.top = `${topPx}px`;
                // Passo de 28px (coluna 0 permanece em 4px — zero delta visual sem colisão)
                pin.style.left = `${4 + (coluna * 28)}px`;
                // Fix M1: borda grafite sutil aplicada pelo JS sem depender de !important no CSS
                pin.style.borderColor = papelInfo.isIntermediario ? 'rgba(15, 23, 42, 0.28)' : cor;
                pin.style.color = cor;

                // DATA-ATTRIBUTES para Event Delegation (Performance)
                pin.dataset.tooltipFronteira = marco.fronteira;
                pin.dataset.tooltipPapel = papelInfo.papel;
                pin.dataset.tooltipTrecho = String(papelInfo.ordemTrecho);
                pin.dataset.tooltipDoc = marco.docTipo;
                if (marco.docLabel) pin.dataset.tooltipDocLabel = marco.docLabel;
                pin.dataset.tooltipTopico = nomeTopico;
                pin.dataset.tooltipPolo = marco.polo || 'Comum';
                if (isGeral) pin.dataset.tooltipVinculos = String(vinculos);

                pin.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M16 11.78L20.24 16H13v6l-1 2-1-2v-6H3.76L8 11.78V4h1V2h6v2h1v7.78z"></path></svg>`;

                highlightLayerDiv.appendChild(pin);
            });
        }

        // Renderização de trechos provisórios da Captura Composta (TextCaptureManager)
        if (window.TextCaptureManager && typeof window.TextCaptureManager.obterHighlightsProvisoriosParaPagina === 'function') {
            const blocosProvisorios = window.TextCaptureManager.obterHighlightsProvisoriosParaPagina(pageNum);
            blocosProvisorios.forEach(bloco => {
                const rectsProjetados = bloco.rects.map(r => _transformarRectParaViewportAtual(pageNum, r));
                rectsProjetados.forEach(rect => {
                    const marker = document.createElement('div');
                    marker.className = 'pdf-highlight-rect is-draft-capture';
                    marker.style.top = rect.top + 'px';
                    marker.style.left = rect.left + 'px';
                    marker.style.width = rect.width + 'px';
                    marker.style.height = rect.height + 'px';
                    highlightLayerDiv.appendChild(marker);
                });

                if (bloco.mostrarBadge && rectsProjetados.length > 0) {
                    const firstRect = rectsProjetados[0];
                    const draftBadge = document.createElement('div');
                    draftBadge.className = 'pdf-annotation-badge is-draft-badge';
                    draftBadge.style.top = (firstRect.top + (firstRect.height / 2)) + 'px';
                    draftBadge.style.transform = 'translateY(-50%)';
                    draftBadge.title = `Trecho ${bloco.ordem} acumulado (aguardando conclusão)`;
                    draftBadge.textContent = `+${bloco.ordem}`;
                    highlightLayerDiv.appendChild(draftBadge);
                }
            });
        }

        if (window.RedactionManager && typeof window.RedactionManager.renderizarNaPagina === 'function') {
            window.RedactionManager.renderizarNaPagina(pageNum, highlightLayerDiv, _transformarRectParaViewportAtual);
        }
    }

    function sincronizarHighlightsGerais() {
        if (window.RedactionManager?.onSincronizacaoHighlights) {
            window.RedactionManager.onSincronizacaoHighlights();
        }
        const cacheAgrupado = { gerais: null, porTopico: new Map() };
        document.querySelectorAll('.pdf-page-container').forEach(container => {
            if (container.dataset.loaded === 'true') {
                const pageNum = parseInt(container.dataset.pageNumber, 10);
                const highlightLayerDiv = container.querySelector('.highlightLayer');
                if (highlightLayerDiv) {
                    _renderizarHighlightsDaPagina(pageNum, highlightLayerDiv, cacheAgrupado);
                }
            }
        });
    }

    function sincronizarDesenhosPagina(pageNum) {
        if (!window.PdfDrawingManager) return;
        const container = document.querySelector(`.pdf-page-container[data-page-number="${pageNum}"]`);
        if (container && container.dataset.loaded === 'true') {
            const svgEl = container.querySelector(':scope > .drawingLayer');
            if (svgEl) PdfDrawingManager.renderizarPagina(pageNum, svgEl);
        }
    }

    function sincronizarDesenhosGerais() {
        if (!window.PdfDrawingManager) return;
        document.querySelectorAll('.pdf-page-container').forEach(container => {
            if (container.dataset.loaded === 'true') {
                const pageNum = parseInt(container.dataset.pageNumber, 10);
                const svgEl = container.querySelector(':scope > .drawingLayer');
                if (svgEl) PdfDrawingManager.renderizarPagina(pageNum, svgEl);
            }
        });
    }

    function descarregarPaginaElemento(container) {
        container._renderSeq = (container._renderSeq || 0) + 1;

        const pageNum = parseInt(container.dataset.pageNumber, 10);
        if (!isNaN(pageNum)) {
            _renderZonePages.delete(pageNum);
            _interactiveZonePages.delete(pageNum);
            _cancelarRenderJob(pageNum, container, { processarFila: false, permitirCancelarTransform: true });
            _textLayerInFlight.delete(pageNum);
            _pendingTransforms.delete(pageNum);
            _scrollAnchors.delete(pageNum);
            if (_pendingBottomAlign && _pendingBottomAlign.pageNum === pageNum) {
                _cancelarAlinhamentoPendente();
            }
            if (window.RedactionManager?.onPaginaDescarregada) {
                window.RedactionManager.onPaginaDescarregada(pageNum);
            }
        }

        if (container._renderTask) {
            try { container._renderTask.cancel(); } catch (_) {}
            container._renderTask = null;
        }

        container.classList.remove('is-page-updating');
        container.dataset.loaded = 'false';
        delete container.dataset.needsCanvasRecovery;
        delete container.dataset.textLoaded;
        container.innerHTML = '';

        if (container._pdfPageRef && typeof container._pdfPageRef.cleanup === 'function') {
            try { container._pdfPageRef.cleanup(); } catch (_) {}
            container._pdfPageRef = null;
        }
    }

    function forcarReRenderizacaoVisiveis() {
        if (!_pdfDoc) return 0;
        let recuperadas = 0;

        _activePages.forEach(container => {
            if (container.dataset.loaded !== 'true') return;

            const canvas = container.querySelector('canvas');
            const ctx = canvas ? canvas.getContext('2d') : null;
            const contextoPerdido = Boolean(ctx && typeof ctx.isContextLost === 'function' && ctx.isContextLost());
            const marcadaParaRecuperacao = container.dataset.needsCanvasRecovery === 'true';
            const bitmapInvalido = !canvas || canvas.width === 0 || canvas.height === 0;

            if (marcadaParaRecuperacao || contextoPerdido || bitmapInvalido) {
                const pageNum = parseInt(container.dataset.pageNumber, 10);
                if (Number.isNaN(pageNum)) return;

                const estavaInterativa = _interactiveZonePages.has(pageNum);
                descarregarPaginaElemento(container);
                _renderZonePages.add(pageNum);
                if (estavaInterativa) _interactiveZonePages.add(pageNum);
                _enfileirarRenderizacao(pageNum, container, { urgente: true });
                recuperadas++;
            }
        });

        return recuperadas;
    }

    function encerrar() {
        _desmontarDocumentoAtual({ preservarOverrides: false, incrementarLoadSeq: true });
        _currentPage = 1;
    }

    return {
        BASE_SCALE,
        init,
        carregarPDF,
        sincronizarHighlightsGerais,
        sincronizarDesenhosPagina,
        sincronizarDesenhosGerais,
        obterRotuloPagina,
        getDisplayLabel,
        extrairMetadadosDaPagina,
        extrairDataAssinaturaPagina,
        extrairTextoPorRegiao,
        obterLimiteRodape,
        resolverPagina,
        goToPage: (pageNum, opcoes) => jurisLinkService.goTo(pageNum, opcoes),
        getPdfDoc: () => _pdfDoc,
        getCurrentPage: () => _currentPage,
        getPageViewState,
        getOverridesCount,
        normalizarRectParaBase,
        projetarRectParaViewport: _transformarRectParaViewportAtual,
        normalizarPontoParaBase,
        projetarPontoParaViewport,
        alterarZoomPaginaAtual,
        resetarZoomPaginaAtual,
        girarPaginaAtual,
        resetarVisualizacaoPaginaAtual,
        limparEstadoVisualizacao,
        restaurarOverridesVisualizacao,
        forcarReRenderizacaoVisiveis,
        encerrar,
        isRenderizacaoPrioritariaAtiva: () => _inFlightRenders.size > 0 || _renderQueue.size > 0,
        getPerfStats: () => {
            const n = _perfSamples.length;
            if (n === 0) return { amostras: 0 };
            const media = (campo) => {
                const vals = _perfSamples.map(s => s[campo]).filter(v => typeof v === 'number');
                return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : 0;
            };
            return {
                amostras: n,
                mediaGetPageMs: media('getPageMs'),
                mediaRenderMs: media('renderMs'),
                mediaFase1Ms: media('totalFase1Ms'),
                mediaTextContentMs: media('textContentMs'),
                mediaNormalizeMs: media('normalizeMs'),
                mediaTextLayerMs: media('textLayerMs'),
                ultimas: _perfSamples.slice(-10)
            };
        },
        setTelemetryEnabled: (ativo) => { _telemetryMarksEnabled = Boolean(ativo); }
    };
})();
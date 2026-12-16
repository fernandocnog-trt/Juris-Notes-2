/* ================================================
   redaction-manager.js — v1.0.0
   Motor de Anonimização por Tarja Preta (LGPD)
   - Híbrido: Cirúrgico (página/posição) + Global (processo inteiro)
   - Renderização por Canvas de Luminância (zero backdrop-filter / baixo VRAM)
   - Motor Textual Híbrido (Unicode c/ fronteiras + Esqueleto Alfanumérico)
   - Censura real de imagens PNG (on-capture e on-export)
   ================================================ */
window.RedactionManager = (function () {
    'use strict';

    const MARCADOR_ANONIMIZACAO = '[TRECHO ANONIMIZADO - LGPD]';
    const REMOVE_ARM_TIMEOUT_MS = 3000;
    const HIDE_PILL_DELAY_MS    = 220;
    const MAX_REDACTIONS        = 500;
    const MIN_LEN_LOCAL         = 2;
    const MIN_LEN_GLOBAL        = 4;
    const LIMIAR_ESQUELETO_LONGO = 20;

    let _itens = []; // [{ id, escopo: 'local'|'global', texto, textoPorPagina: { [p]: str }, paginaFisica, rects: [{page,top,left,width,height}], criadoEm }]
    let _inicializado = false;
    let _ocupado = false;

    // Cache espacial por página: Map<pageNum, { entries: [{ id, escopo, rect, firstRect }], ringEl }>
    const _pageRectsCache = new Map();

    // Estado da pílula flutuante de remoção em 2 tempos
    let _pillEl = null;
    let _hoveredId = null;
    let _hoveredPageNum = null;
    let _armingId = null;
    let _armingTimer = null;
    let _hidePillTimer = null;
    let _hoverRafId = null;
    let _lastPointerEvent = null;

    let _deps = {
        getTopicos: () => (typeof topicos !== 'undefined' ? topicos : []),
        getActiveTabId: () => (window.TopicsManager?.getActiveTabId?.() || null),
        exibirToast: (msg, tipo) => { if (typeof exibirToast === 'function') exibirToast(msg, tipo); },
        salvarBackup: () => { if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico(); },
        sincronizarHighlights: () => { if (typeof window.sincronizarHighlightsGerais === 'function') window.sincronizarHighlightsGerais(); },
        renderizarTopicos: () => { if (typeof renderizarTopicos === 'function') renderizarTopicos(); }
    };

    /* ── Utilitários Puros e Motor Textual Híbrido ── */

    function _gerarId() {
        return 'red-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
    }

    function _escapeRegExp(str) {
        return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    function _escapeHtml(str) {
        if (window.TopicsManager?.escaparHTML) return TopicsManager.escaparHTML(str);
        return String(str || '')
            .replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function _removerAcentosComMapa(str) {
        let norm = '';
        const mapa = []; // índice na string normalizada -> índice original em str
        for (let i = 0; i < str.length; i++) {
            const ch = str[i];
            const semAcento = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
            for (let k = 0; k < semAcento.length; k++) {
                norm += semAcento[k].toLowerCase();
                mapa.push(i);
            }
        }
        return { norm, mapa };
    }

    function _extrairEsqueletoAlfanumerico(str) {
        let esq = '';
        const mapa = []; // índice no esqueleto -> índice no texto original
        for (let i = 0; i < str.length; i++) {
            const ch = str[i];
            const base = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
            for (let k = 0; k < base.length; k++) {
                if (/[\p{L}\p{N}]/u.test(base[k])) {
                    esq += base[k];
                    mapa.push(i);
                }
            }
        }
        return { esq, mapa };
    }

    function _colapsarMarcadoresAdjacentes(texto) {
        if (!texto) return texto;
        const esc = _escapeRegExp(MARCADOR_ANONIMIZACAO);
        return texto.replace(new RegExp(`(?:${esc}[ \\t]*){2,}`, 'g'), MARCADOR_ANONIMIZACAO);
    }

    /**
     * Constrói RegExp Unicode com limites alfanuméricos dinâmicos
     * (não bloqueia parênteses/símbolos como "(11) 99999-0000" e bloqueia "de" em "decisão").
     */
    function _criarRegexUnicode(termo, exigirLimitesPalavra = true) {
        const limpo = String(termo || '').trim();
        if (limpo.length < 2) return null;
        const semAcento = limpo.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        const partes = semAcento.split(/\s+/).filter(Boolean).map(_escapeRegExp);
        if (partes.length === 0) return null;

        const corpo = partes.join('(?:-\\s+|\\s+)');
        const comecaAlfa = /^[\p{L}\p{N}]/u.test(semAcento);
        const terminaAlfa = /[\p{L}\p{N}]$/u.test(semAcento);
        const pre = (exigirLimitesPalavra && comecaAlfa) ? '(?<![\\p{L}\\p{N}])' : '';
        const pos = (exigirLimitesPalavra && terminaAlfa) ? '(?![\\p{L}\\p{N}])' : '';

        return new RegExp(`${pre}${corpo}${pos}`, 'giu');
    }

    /**
     * Aplica a substituição híbrida em um segmento puro (sem marcadores já emitidos).
     */
    function _substituirEmSegmentoPuro(textoOriginal, termo, substituirCom, exigirLimites) {
        if (!textoOriginal || !termo) return { texto: textoOriginal || '', substituicoes: 0 };

        const agulhaEsq = _extrairEsqueletoAlfanumerico(termo).esq;
        if (agulhaEsq.length >= LIMIAR_ESQUELETO_LONGO) {
            const { esq: palheiroEsq, mapa } = _extrairEsqueletoAlfanumerico(textoOriginal);
            if (!palheiroEsq || palheiroEsq.length < agulhaEsq.length) {
                return { texto: textoOriginal, substituicoes: 0 };
            }

            const ranges = [];
            let posBusca = 0;
            while (true) {
                const idx = palheiroEsq.indexOf(agulhaEsq, posBusca);
                if (idx === -1) break;
                const inicioReal = mapa[idx];
                const fimReal = mapa[idx + agulhaEsq.length - 1] + 1;
                ranges.push({ start: inicioReal, end: fimReal });
                posBusca = idx + agulhaEsq.length;
            }

            if (ranges.length === 0) return { texto: textoOriginal, substituicoes: 0 };

            let out = textoOriginal;
            for (let i = ranges.length - 1; i >= 0; i--) {
                out = out.slice(0, ranges[i].start) + substituirCom + out.slice(ranges[i].end);
            }
            return { texto: out, substituicoes: ranges.length };
        }

        // Regime 1: Termo curto/estruturado (preserva números de CPF, telefone, siglas)
        const regex = _criarRegexUnicode(termo, exigirLimites);
        if (!regex) return { texto: textoOriginal, substituicoes: 0 };

        const { norm, mapa } = _removerAcentosComMapa(textoOriginal);
        const ranges = [];
        let m;
        while ((m = regex.exec(norm)) !== null) {
            if (m[0].length === 0) { regex.lastIndex++; continue; }
            const startOrig = mapa[m.index];
            const endNormIdx = m.index + m[0].length - 1;
            const endOrig = (mapa[endNormIdx] ?? startOrig) + 1;
            ranges.push({ start: startOrig, end: endOrig });
        }

        if (ranges.length === 0) return { texto: textoOriginal, substituicoes: 0 };

        let out = textoOriginal;
        for (let i = ranges.length - 1; i >= 0; i--) {
            out = out.slice(0, ranges[i].start) + substituirCom + out.slice(ranges[i].end);
        }
        return { texto: out, substituicoes: ranges.length };
    }

    /**
     * Substitui um termo em `textoOriginal` protegendo ocorrências pré-existentes de
     * `MARCADOR_ANONIMIZACAO` (evita corrupção recursiva se o termo for "LGPD", "TRECHO", etc.).
     */
    function _substituirTermoHibrido(textoOriginal, termo, substituirCom = MARCADOR_ANONIMIZACAO, exigirLimites = true) {
        if (!textoOriginal || !termo) return { texto: textoOriginal || '', substituicoes: 0 };
        if (!textoOriginal.includes(MARCADOR_ANONIMIZACAO)) {
            return _substituirEmSegmentoPuro(textoOriginal, termo, substituirCom, exigirLimites);
        }

        const partes = textoOriginal.split(MARCADOR_ANONIMIZACAO);
        let totalSubst = 0;
        for (let i = 0; i < partes.length; i++) {
            if (!partes[i]) continue;
            const res = _substituirEmSegmentoPuro(partes[i], termo, substituirCom, exigirLimites);
            partes[i] = res.texto;
            totalSubst += res.substituicoes;
        }
        return { texto: partes.join(MARCADOR_ANONIMIZACAO), substituicoes: totalSubst };
    }

    function _textoContemTermoHibrido(textoOriginal, termo, exigirLimites = true) {
        if (!textoOriginal || !termo) return false;
        const agulhaEsq = _extrairEsqueletoAlfanumerico(termo).esq;
        if (agulhaEsq.length >= LIMIAR_ESQUELETO_LONGO) {
            return _extrairEsqueletoAlfanumerico(textoOriginal).esq.includes(agulhaEsq);
        }
        const regex = _criarRegexUnicode(termo, exigirLimites);
        if (!regex) return false;
        const { norm } = _removerAcentosComMapa(textoOriginal);
        return regex.test(norm);
    }

    function _rectsSeIntersectam(a, b, tolerancia = 2) {
        return !(
            (a.left + a.width)  < (b.left - tolerancia) ||
            (b.left + b.width)  < (a.left - tolerancia) ||
            (a.top  + a.height) < (b.top  - tolerancia) ||
            (b.top  + b.height) < (a.top  - tolerancia)
        );
    }

    /* ── Captura da Seleção no PDF (Incluindo textoPorPagina para Cross-Page) ── */

    function _extrairTextoPorPaginaDaSelecao(range, cachedPages) {
        const mapaTexto = {};
        if (!range || cachedPages.length <= 1) return mapaTexto;

        cachedPages.forEach(({ page, el }) => {
            try {
                const textLayer = el?.querySelector('.textLayer');
                if (!textLayer) return;
                const pageRange = document.createRange();
                pageRange.selectNodeContents(textLayer);

                if (range.compareBoundaryPoints(Range.START_TO_START, pageRange) > 0) {
                    pageRange.setStart(range.startContainer, range.startOffset);
                }
                if (range.compareBoundaryPoints(Range.END_TO_END, pageRange) < 0) {
                    pageRange.setEnd(range.endContainer, range.endOffset);
                }

                let trecho = pageRange.toString().trim();
                if (window.JurisUtils?.limparFormatacaoSelecaoPDF) {
                    trecho = window.JurisUtils.limparFormatacaoSelecaoPDF(trecho);
                }
                if (trecho) mapaTexto[page] = trecho;
            } catch (e) {
                // Fallback seguro caso range não intercepte textLayer
            }
        });

        return mapaTexto;
    }

    async function _capturarSelecaoNoPdf() {
        const selection = window.getSelection();
        if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return { erro: 'vazio' };

        let texto = selection.toString().trim();
        if (window.JurisUtils?.limparFormatacaoSelecaoPDF) {
            texto = window.JurisUtils.limparFormatacaoSelecaoPDF(texto);
        } else if (window.JurisUtils?.limparTextoPDF) {
            texto = window.JurisUtils.limparTextoPDF(texto);
        }

        if (texto.length < MIN_LEN_LOCAL) return { erro: 'curto' };

        const anchorEl = selection.anchorNode?.nodeType === 3 ? selection.anchorNode.parentNode : selection.anchorNode;
        const focusEl  = selection.focusNode?.nodeType === 3 ? selection.focusNode.parentNode : selection.focusNode;
        const anchorContainer = anchorEl?.closest?.('.pdf-page-container');
        const focusContainer  = focusEl?.closest?.('.pdf-page-container');

        if (!anchorContainer || !focusContainer) return { erro: 'fora_pdf' };

        const pA = parseInt(anchorContainer.dataset.pageNumber, 10);
        const pF = parseInt(focusContainer.dataset.pageNumber, 10);
        const minPage = Math.min(pA, pF);
        const maxPage = Math.max(pA, pF);

        const cachedPages = [];
        for (let i = minPage; i <= maxPage; i++) {
            const pageEl = document.querySelector(`.pdf-page-container[data-page-number="${i}"]`);
            if (pageEl) cachedPages.push({ page: i, el: pageEl, rect: pageEl.getBoundingClientRect() });
        }

        if (window.PdfEngine?.obterLimiteRodape) {
            await Promise.all(cachedPages.map(async p => {
                p.limiteRodape = await PdfEngine.obterLimiteRodape(p.page);
            }));
        }

        const range = selection.getRangeAt(0);
        const rawRects = Array.from(range.getClientRects());
        const mappedRects = [];

        rawRects.forEach(rect => {
            if (rect.width < 1 || rect.height < 1) return;
            const midY = rect.top + (rect.height / 2);
            const matched = cachedPages.find(p => midY >= p.rect.top && midY <= p.rect.bottom);
            if (!matched) return;

            const rawLocal = {
                page: matched.page,
                top: rect.top - matched.rect.top,
                left: rect.left - matched.rect.left,
                width: rect.width,
                height: rect.height
            };

            const baseRect = window.PdfEngine?.normalizarRectParaBase
                ? PdfEngine.normalizarRectParaBase(matched.page, rawLocal)
                : rawLocal;

            const baseMidY = baseRect.top + (baseRect.height / 2);
            if (matched.limiteRodape != null && baseMidY >= matched.limiteRodape) return;

            mappedRects.push({
                page: matched.page,
                top: Math.round(baseRect.top * 10) / 10,
                left: Math.round(baseRect.left * 10) / 10,
                width: Math.round(baseRect.width * 10) / 10,
                height: Math.round(baseRect.height * 10) / 10
            });
        });

        if (mappedRects.length === 0) return { erro: 'assinatura' };

        const paginasUnicas = [...new Set(mappedRects.map(r => r.page))];
        const textoPorPagina = paginasUnicas.length === 1
            ? { [paginasUnicas[0]]: texto }
            : _extrairTextoPorPaginaDaSelecao(range, cachedPages);

        return {
            erro: null,
            texto,
            textoPorPagina,
            rects: mappedRects,
            paginaFisica: mappedRects[0].page || minPage
        };
    }

    /* ── Verificação de Impacto Seletivo no Fichário (Evita Re-render Inútil) ── */

    function _algumCartaoNoTopicoAtivoAfetado(tarja) {
        const activeId = _deps.getActiveTabId();
        if (!activeId) return false;
        const lista = _deps.getTopicos() || [];
        const topicoAtivo = lista.find(t => t && t.id === activeId);
        if (!topicoAtivo || !Array.isArray(topicoAtivo.anotacoes)) return false;

        if (tarja.escopo === 'global') return true;

        const paginasTarja = new Set((tarja.rects || []).map(r => r.page));
        paginasTarja.add(tarja.paginaFisica);

        const checarCard = (card) => {
            if (!card) return false;
            if (paginasTarja.has(card.paginaFisica)) return true;
            if (Array.isArray(card.highlightRects)) {
                return card.highlightRects.some(r => paginasTarja.has(r.page ?? card.paginaFisica));
            }
            return false;
        };

        return topicoAtivo.anotacoes.some(an =>
            checarCard(an) || (Array.isArray(an.itensCorrelacionados) && an.itensCorrelacionados.some(checarCard))
        );
    }

    /* ── Ação do Botão na Barra Lateral ── */

    async function aplicarNaSelecao(event) {
        if (event) event.stopPropagation();
        if (_ocupado) return;
        if (!window.PdfEngine?.getPdfDoc?.()) {
            _deps.exibirToast('Carregue um PDF antes de aplicar tarjas.', 'aviso');
            return;
        }
        if (window.PdfDrawingManager?.isAtivo?.()) {
            _deps.exibirToast('Conclua o Desenho Livre (Esc) para selecionar texto e tarjar.', 'aviso');
            return;
        }
        if (_itens.length >= MAX_REDACTIONS) {
            _deps.exibirToast(`Limite de ${MAX_REDACTIONS} tarjas por processo atingido.`, 'aviso');
            return;
        }

        const isGlobal = Boolean(event && event.shiftKey);
        _ocupado = true;

        try {
            const captura = await _capturarSelecaoNoPdf();
            if (captura.erro) {
                const msgs = {
                    vazio: 'Selecione um trecho de texto no PDF antes de acionar a tarja.',
                    curto: `Selecione ao menos ${MIN_LEN_LOCAL} caracteres para anonimizar.`,
                    fora_pdf: 'A seleção precisa estar dentro do texto do PDF.',
                    assinatura: 'Seleção restrita à área de assinatura eletrônica.'
                };
                _deps.exibirToast(msgs[captura.erro] || msgs.vazio, 'aviso');
                return;
            }

            // Trava de segurança do modo Global contra termos curtos demais
            if (isGlobal) {
                const alfanumLen = _extrairEsqueletoAlfanumerico(captura.texto).esq.length;
                if (alfanumLen < MIN_LEN_GLOBAL) {
                    _deps.exibirToast(
                        `Para tarja GLOBAL (Shift+Clique), selecione ao menos ${MIN_LEN_GLOBAL} caracteres alfanuméricos. Para trechos menores, use clique simples (cirúrgico).`,
                        'aviso'
                    );
                    return;
                }
                if (alfanumLen <= 5) {
                    const confirmarCurto = confirm(
                        `⚠️ TARJA GLOBAL COM TERMO CURTO\n\n` +
                        `Você selecionou "${captura.texto}" (${alfanumLen} caracteres) em modo GLOBAL.\n` +
                        `Todas as ocorrências isoladas desse termo no processo serão anonimizadas.\n\n` +
                        `Deseja confirmar como tarja GLOBAL?`
                    );
                    if (!confirmarCurto) return;
                }
            }

            const jaExiste = _itens.find(it =>
                it.paginaFisica === captura.paginaFisica &&
                it.texto.toLowerCase() === captura.texto.toLowerCase() &&
                it.rects[0] &&
                Math.abs(it.rects[0].top - captura.rects[0].top) < 3 &&
                Math.abs(it.rects[0].left - captura.rects[0].left) < 3
            );

            if (jaExiste) {
                if (isGlobal && jaExiste.escopo !== 'global') {
                    jaExiste.escopo = 'global';
                    window.getSelection()?.removeAllRanges();
                    _atualizarUI();
                    _deps.sincronizarHighlights();
                    _deps.renderizarTopicos();
                    _deps.salvarBackup();
                    _deps.exibirToast('Tarja promovida para anonimização GLOBAL no processo.', 'sucesso');
                } else {
                    _deps.exibirToast('Este trecho já está anonimizado.', 'info');
                }
                return;
            }

            const novaTarja = {
                id: _gerarId(),
                escopo: isGlobal ? 'global' : 'local',
                texto: captura.texto,
                textoPorPagina: captura.textoPorPagina,
                paginaFisica: captura.paginaFisica,
                rects: captura.rects,
                criadoEm: Date.now()
            };

            _itens.push(novaTarja);
            window.getSelection()?.removeAllRanges();

            _atualizarUI();
            _deps.sincronizarHighlights();
            if (_algumCartaoNoTopicoAtivoAfetado(novaTarja)) {
                _deps.renderizarTopicos();
            }
            _deps.salvarBackup();

            const flLabel = window.PdfEngine?.getDisplayLabel?.(captura.paginaFisica) ?? captura.paginaFisica;
            _deps.exibirToast(
                isGlobal
                    ? `Tarja GLOBAL aplicada (fl. ${flLabel}): todas as ocorrências serão anonimizadas.`
                    : `Tarja cirúrgica aplicada na fl. ${flLabel}.`,
                'sucesso'
            );
        } finally {
            _ocupado = false;
        }
    }

    /* ── Renderização por Canvas de Luminância (Zero backdrop-filter / Zero VRAM excessiva) ── */

    function renderizarNaPagina(pageNum, highlightLayerDiv, projetarRectFn) {
        _pageRectsCache.delete(pageNum);
        if (!highlightLayerDiv || _itens.length === 0) return;

        const projetar = typeof projetarRectFn === 'function' ? projetarRectFn : (p, r) => r;
        const pageContainer = highlightLayerDiv.closest('.pdf-page-container');
        const srcCanvas = pageContainer ? pageContainer.querySelector(':scope > canvas') : null;

        const entries = [];
        let minLeft = Infinity, minTop = Infinity, maxRight = -Infinity, maxBottom = -Infinity;

        _itens.forEach(item => {
            const rectsProj = (item.rects || [])
                .filter(r => r.page === pageNum)
                .map(r => projetar(pageNum, r));

            if (rectsProj.length === 0) return;
            const firstRect = rectsProj[0];

            rectsProj.forEach(r => {
                minLeft   = Math.min(minLeft, r.left);
                minTop    = Math.min(minTop, r.top);
                maxRight  = Math.max(maxRight, r.left + r.width);
                maxBottom = Math.max(maxBottom, r.top + r.height);

                entries.push({
                    id: item.id,
                    escopo: item.escopo,
                    rect: r,
                    firstRect
                });
            });
        });

        if (entries.length === 0) return;

        // 1 único canvas dimensionado apenas ao bounding box união das tarjas da página
        const boxLeft = Math.max(0, Math.floor(minLeft) - 1);
        const boxTop  = Math.max(0, Math.floor(minTop) - 1);
        const cssW    = Math.max(1, Math.ceil(maxRight) - boxLeft + 2);
        const cssH    = Math.max(1, Math.ceil(maxBottom) - boxTop + 2);

        const redCanvas = document.createElement('canvas');
        redCanvas.className = 'pdf-redaction-canvas';
        redCanvas.style.left   = `${boxLeft}px`;
        redCanvas.style.top    = `${boxTop}px`;
        redCanvas.style.width  = `${cssW}px`;
        redCanvas.style.height = `${cssH}px`;

        const pageCssW = pageContainer ? (parseFloat(pageContainer.style.width) || pageContainer.clientWidth || 1) : 1;
        const pageCssH = pageContainer ? (parseFloat(pageContainer.style.height) || pageContainer.clientHeight || 1) : 1;
        const dprX = srcCanvas && srcCanvas.width  > 0 ? (srcCanvas.width / pageCssW)  : 1;
        const dprY = srcCanvas && srcCanvas.height > 0 ? (srcCanvas.height / pageCssH) : 1;

        redCanvas.width  = Math.max(1, Math.round(cssW * dprX));
        redCanvas.height = Math.max(1, Math.round(cssH * dprY));

        const ctx = redCanvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
            entries.forEach(({ rect, escopo }) => {
                const dx = Math.max(0, Math.floor((rect.left - boxLeft) * dprX));
                const dy = Math.max(0, Math.floor((rect.top  - boxTop)  * dprY));
                const dw = Math.max(1, Math.min(redCanvas.width  - dx, Math.ceil(rect.width  * dprX)));
                const dh = Math.max(1, Math.min(redCanvas.height - dy, Math.ceil(rect.height * dprY)));

                let pintouLuminancia = false;
                if (srcCanvas && srcCanvas.width > 0 && srcCanvas.height > 0) {
                    const sx = Math.max(0, Math.floor(rect.left * dprX));
                    const sy = Math.max(0, Math.floor(rect.top  * dprY));
                    const sw = Math.max(1, Math.min(srcCanvas.width  - sx, dw));
                    const sh = Math.max(1, Math.min(srcCanvas.height - sy, dh));

                    try {
                        ctx.drawImage(srcCanvas, sx, sy, sw, sh, dx, dy, sw, sh);
                        const imgData = ctx.getImageData(dx, dy, sw, sh);
                        const data = imgData.data;

                        // Remapeamento monocromático: papel claro (>=210) -> #0f172a; texto escuro (<=70) -> #ffffff
                        for (let p = 0; p < data.length; p += 4) {
                            const lum = (0.299 * data[p]) + (0.587 * data[p + 1]) + (0.114 * data[p + 2]);
                            let t = (lum - 70) / 140;
                            if (t < 0) t = 0;
                            else if (t > 1) t = 1;

                            data[p]     = (255 - t * 240) | 0; // 255 -> 15
                            data[p + 1] = (255 - t * 232) | 0; // 255 -> 23
                            data[p + 2] = (255 - t * 213) | 0; // 255 -> 42
                            data[p + 3] = 255;
                        }
                        ctx.putImageData(imgData, dx, dy);
                        pintouLuminancia = true;
                    } catch (e) {
                        pintouLuminancia = false;
                    }
                }

                if (!pintouLuminancia) {
                    ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
                    ctx.fillRect(dx, dy, dw, dh);
                }

                // Indicador lateral índigo para tarjas Globais
                if (escopo === 'global') {
                    ctx.fillStyle = '#818cf8';
                    ctx.fillRect(dx, dy, Math.max(2, Math.round(3 * dprX)), dh);
                }
            });
        }

        highlightLayerDiv.appendChild(redCanvas);

        // Anel leve reutilizável apenas para destacar a tarja sob hover/arming
        const ring = document.createElement('div');
        ring.className = 'pdf-redaction-focus-ring';
        highlightLayerDiv.appendChild(ring);

        _pageRectsCache.set(pageNum, { entries, ringEl: ring });
    }

    function onPaginaDescarregada(pageNum) {
        _pageRectsCache.delete(pageNum);
        if (_hoveredPageNum === pageNum) {
            _ocultarPillImediatamente();
        }
    }

    function onSincronizacaoHighlights() {
        _ocultarPillImediatamente();
    }

    /* ── Hover O(1) em Memória + Remoção em 2 Tempos ── */

    function _garantirPill() {
        if (_pillEl && document.body.contains(_pillEl)) return _pillEl;
        _pillEl = document.createElement('button');
        _pillEl.type = 'button';
        _pillEl.id = 'pdf-redaction-action-pill';
        _pillEl.className = 'pdf-redaction-action-pill';
        _pillEl.dataset.ignoreOutside = 'true';

        _pillEl.addEventListener('pointerenter', () => clearTimeout(_hidePillTimer));
        _pillEl.addEventListener('pointerleave', () => _agendarOcultarPill());
        _pillEl.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (_hoveredId) _tratarCliqueRemocao(_hoveredId);
        });

        document.body.appendChild(_pillEl);
        return _pillEl;
    }

    function _atualizarFocusRing(pageNum, idAlvo, isArming) {
        _pageRectsCache.forEach((dados, pNum) => {
            if (!dados.ringEl) return;
            if (pNum !== pageNum || !idAlvo) {
                dados.ringEl.classList.remove('is-visible', 'is-arming');
                return;
            }
            const entry = dados.entries.find(e => e.id === idAlvo);
            if (!entry) {
                dados.ringEl.classList.remove('is-visible', 'is-arming');
                return;
            }
            const r = entry.firstRect;
            dados.ringEl.style.left   = `${r.left}px`;
            dados.ringEl.style.top    = `${r.top}px`;
            dados.ringEl.style.width  = `${r.width}px`;
            dados.ringEl.style.height = `${r.height}px`;
            dados.ringEl.classList.add('is-visible');
            dados.ringEl.classList.toggle('is-arming', Boolean(isArming));
        });
    }

    function _atualizarConteudoPill(item) {
        const pill = _garantirPill();
        const estaArmado = (_armingId === item.id);
        pill.classList.toggle('is-arming', estaArmado);

        if (estaArmado) {
            pill.innerHTML = `<span>Confirmar remoção da tarja?</span>`;
            pill.title = 'Clique novamente para remover definitivamente esta tarja';
            return;
        }

        const tagEscopo = item.escopo === 'global'
            ? `<span class="pdf-redaction-scope-tag pdf-redaction-scope-tag--global">Global</span>`
            : `<span class="pdf-redaction-scope-tag">Local</span>`;

        pill.innerHTML = `${tagEscopo}<span>Remover tarja</span><span aria-hidden="true">✕</span>`;
        pill.title = 'Clique em 2 tempos para remover esta anonimização';
    }

    function _exibirPillParaItem(item, pageNum, pageClientRect, firstRect) {
        clearTimeout(_hidePillTimer);
        const pill = _garantirPill();
        _hoveredId = item.id;
        _hoveredPageNum = pageNum;
        _atualizarFocusRing(pageNum, item.id, _armingId === item.id);
        _atualizarConteudoPill(item);

        pill.classList.add('is-visible');
        const pillRect = pill.getBoundingClientRect();
        const MARGEM = 10;

        const anchorRight  = pageClientRect.left + firstRect.left + firstRect.width;
        const anchorTop    = pageClientRect.top  + firstRect.top;
        const anchorBottom = anchorTop + firstRect.height;

        let left = anchorRight - pillRect.width;
        left = Math.max(MARGEM, Math.min(left, window.innerWidth - pillRect.width - MARGEM));

        let top = anchorTop - pillRect.height - 6;
        if (top < MARGEM) top = anchorBottom + 6;

        pill.style.left = `${Math.round(left)}px`;
        pill.style.top  = `${Math.round(top)}px`;
    }

    function _desarmarRemocao() {
        clearTimeout(_armingTimer);
        _armingTimer = null;
        _armingId = null;
        if (_pillEl) _pillEl.classList.remove('is-arming');
        if (_hoveredPageNum && _hoveredId) {
            _atualizarFocusRing(_hoveredPageNum, _hoveredId, false);
        }
    }

    function _ocultarPillImediatamente() {
        clearTimeout(_hidePillTimer);
        _desarmarRemocao();
        _hoveredId = null;
        _hoveredPageNum = null;
        _atualizarFocusRing(null, null, false);
        if (_pillEl) _pillEl.classList.remove('is-visible');
    }

    function _agendarOcultarPill() {
        clearTimeout(_hidePillTimer);
        _hidePillTimer = setTimeout(() => {
            if (_pillEl && _pillEl.matches(':hover')) return;
            _ocultarPillImediatamente();
        }, HIDE_PILL_DELAY_MS);
    }

    function _tratarCliqueRemocao(id) {
        const item = _itens.find(it => it.id === id);
        if (!item) {
            _ocultarPillImediatamente();
            return;
        }

        if (_armingId === id) {
            const afetavaFichario = _algumCartaoNoTopicoAtivoAfetado(item);
            _itens = _itens.filter(it => it.id !== id);
            _ocultarPillImediatamente();
            _atualizarUI();
            _deps.sincronizarHighlights();
            if (afetavaFichario) _deps.renderizarTopicos();
            _deps.salvarBackup();
            _deps.exibirToast('Tarja de anonimização removida.', 'info');
            return;
        }

        _desarmarRemocao();
        _armingId = id;
        _atualizarFocusRing(_hoveredPageNum, id, true);
        _atualizarConteudoPill(item);

        _armingTimer = setTimeout(() => {
            const hovered = _hoveredId;
            _desarmarRemocao();
            if (hovered === id) {
                const aindaExiste = _itens.find(it => it.id === id);
                if (aindaExiste) _atualizarConteudoPill(aindaExiste);
            }
        }, REMOVE_ARM_TIMEOUT_MS);
    }

    function _inspecionarHoverPdf() {
        _hoverRafId = null;
        const e = _lastPointerEvent;
        if (!e || _itens.length === 0 || document.body.dataset.activeTab !== 'leitura') return;

        // Suprime pílula durante arrasto de seleção, seleção ativa não-colapsada ou modo desenho
        const sel = window.getSelection();
        if ((e.buttons & 1) !== 0 || (sel && !sel.isCollapsed) || window.PdfDrawingManager?.isAtivo?.()) {
            if (_hoveredId) _ocultarPillImediatamente();
            return;
        }

        const pageEl = e.target?.closest?.('.pdf-page-container');
        if (!pageEl) {
            if (_hoveredId) _agendarOcultarPill();
            return;
        }

        const pageNum = parseInt(pageEl.dataset.pageNumber, 10);
        const cache = _pageRectsCache.get(pageNum);
        if (!cache || cache.entries.length === 0) {
            if (_hoveredId) _agendarOcultarPill();
            return;
        }

        // Apenas 1 única leitura geométrica DOM por frame
        const pageRect = pageEl.getBoundingClientRect();
        const localX = e.clientX - pageRect.left;
        const localY = e.clientY - pageRect.top;

        let matchedEntry = null;
        for (let i = 0; i < cache.entries.length; i++) {
            const entry = cache.entries[i];
            const r = entry.rect;
            if (localX >= r.left - 2 && localX <= r.left + r.width + 2 &&
                localY >= r.top - 2  && localY <= r.top + r.height + 2) {
                matchedEntry = entry;
                break;
            }
        }

        if (matchedEntry) {
            const item = _itens.find(it => it.id === matchedEntry.id);
            if (item) {
                if (_hoveredId !== matchedEntry.id || _hoveredPageNum !== pageNum) {
                    if (_armingId && _armingId !== matchedEntry.id) _desarmarRemocao();
                    _exibirPillParaItem(item, pageNum, pageRect, matchedEntry.firstRect);
                } else {
                    clearTimeout(_hidePillTimer);
                }
            }
        } else if (_hoveredId) {
            _agendarOcultarPill();
        }
    }

    /* ── Filtragem Cirúrgica por Página (com Recorte Parcial Geométrico) ── */

    function _multiplicarMatriz2D(m1, m2) {
        if (window.pdfjsLib?.Util?.transform) return pdfjsLib.Util.transform(m1, m2);
        return [
            m1[0] * m2[0] + m1[2] * m2[1],
            m1[1] * m2[0] + m1[3] * m2[1],
            m1[0] * m2[2] + m1[2] * m2[3],
            m1[1] * m2[2] + m1[3] * m2[3],
            m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
            m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
        ];
    }

    function aplicarTarjasNaPaginaExtraida(pageNum, itensPagina, viewportBase) {
        if (!Array.isArray(itensPagina) || itensPagina.length === 0) return '';

        const tarjasNaPagina = _itens
            .map(item => ({
                item,
                rects: (item.rects || []).filter(r => r.page === pageNum)
            }))
            .filter(entry => entry.rects.length > 0);

        if (tarjasNaPagina.length === 0) {
            return itensPagina.map(it => (it.str || '') + (it.hasEOL ? '\n' : '')).join('');
        }

        const scaleBase = viewportBase?.scale || 1.5;
        let ultimaTarjaEmitidaId = null;
        const tarjasComMatchGeometrico = new Set();
        const partes = [];

        itensPagina.forEach(txtItem => {
            const str = txtItem.str || '';
            const eol = txtItem.hasEOL ? '\n' : '';

            if (!str.trim() || !Array.isArray(txtItem.transform) || !viewportBase) {
                partes.push(str + eol);
                return;
            }

            const m = _multiplicarMatriz2D(viewportBase.transform, txtItem.transform);
            const vx = m[4];
            const vy = m[5];
            const vh = Math.hypot(m[2], m[3]) || Math.hypot(m[0], m[1]) || ((txtItem.height || 10) * scaleBase);
            const vw = Math.max(1, (txtItem.width || 0) * scaleBase);

            const itemBox = {
                left: vx,
                top: vy - vh,
                width: vw,
                height: vh * 1.15
            };

            let tarjaCobrindoTotal = null;
            const cortesParciais = [];

            for (let i = 0; i < tarjasNaPagina.length; i++) {
                const { item: tarja, rects } = tarjasNaPagina[i];
                for (let j = 0; j < rects.length; j++) {
                    const r = rects[j];
                    if (!_rectsSeIntersectam(itemBox, r, 1.5)) continue;

                    const interLeft   = Math.max(itemBox.left, r.left);
                    const interRight  = Math.min(itemBox.left + itemBox.width, r.left + r.width);
                    const interTop    = Math.max(itemBox.top, r.top);
                    const interBottom = Math.min(itemBox.top + itemBox.height, r.top + r.height);
                    const fracH = Math.max(0, interRight - interLeft) / itemBox.width;
                    const fracV = Math.max(0, interBottom - interTop) / itemBox.height;

                    if (fracV >= 0.35 && fracH >= 0.78) {
                        tarjaCobrindoTotal = tarja;
                        break;
                    } else if (fracV >= 0.35 && fracH > 0.06) {
                        cortesParciais.push({ tarja, rect: r, interLeft, interRight });
                    }
                }
                if (tarjaCobrindoTotal) break;
            }

            if (tarjaCobrindoTotal) {
                tarjasComMatchGeometrico.add(tarjaCobrindoTotal.id);
                if (ultimaTarjaEmitidaId !== tarjaCobrindoTotal.id) {
                    partes.push(` ${MARCADOR_ANONIMIZACAO} ` + eol);
                    ultimaTarjaEmitidaId = tarjaCobrindoTotal.id;
                } else if (eol) {
                    partes.push(eol);
                }
                return;
            }

            if (cortesParciais.length > 0) {
                let textoEditado = str;
                let aplicouTextual = false;

                // 1ª tentativa: substituição exata/híbrida do texto da tarja dentro do item
                cortesParciais.forEach(({ tarja }) => {
                    const trechoAlvo = tarja.textoPorPagina?.[pageNum] || tarja.texto;
                    const res = _substituirTermoHibrido(textoEditado, trechoAlvo, MARCADOR_ANONIMIZACAO, false);
                    if (res.substituicoes > 0) {
                        textoEditado = res.texto;
                        tarjasComMatchGeometrico.add(tarja.id);
                        aplicouTextual = true;
                        ultimaTarjaEmitidaId = tarja.id;
                    }
                });

                // 2ª tentativa (bordas de seleção multi-span / cross-page): recorte geométrico proporcional
                if (!aplicouTextual) {
                    const intervalos = cortesParciais
                        .map(({ tarja, interLeft, interRight }) => {
                            tarjasComMatchGeometrico.add(tarja.id);
                            const fracIni = Math.max(0, (interLeft  - itemBox.left) / itemBox.width);
                            const fracFim = Math.min(1, (interRight - itemBox.left) / itemBox.width);
                            return {
                                tarjaId: tarja.id,
                                start: Math.max(0, Math.floor(fracIni * str.length)),
                                end:   Math.min(str.length, Math.ceil(fracFim * str.length))
                            };
                        })
                        .sort((a, b) => b.start - a.start);

                    intervalos.forEach(iv => {
                        if (iv.end <= iv.start) return;
                        const subst = (ultimaTarjaEmitidaId === iv.tarjaId) ? '' : ` ${MARCADOR_ANONIMIZACAO} `;
                        textoEditado = textoEditado.slice(0, iv.start) + subst + textoEditado.slice(iv.end);
                        ultimaTarjaEmitidaId = iv.tarjaId;
                    });
                }

                partes.push(textoEditado + eol);
                return;
            }

            ultimaTarjaEmitidaId = null;
            partes.push(str + eol);
        });

        let textoPagina = partes.join('');

        // Rede de segurança restrita a tarjas sem nenhum match geométrico na página
        tarjasNaPagina.forEach(({ item: tarja }) => {
            if (tarjasComMatchGeometrico.has(tarja.id)) return;
            const paginasUnicas = new Set((tarja.rects || []).map(r => r.page));
            const trechoPagina = tarja.textoPorPagina?.[pageNum]
                || (paginasUnicas.size <= 1 ? tarja.texto : null);
            if (!trechoPagina) return;

            const res = _substituirTermoHibrido(textoPagina, trechoPagina, MARCADOR_ANONIMIZACAO, false);
            textoPagina = res.texto;
        });

        return _colapsarMarcadoresAdjacentes(textoPagina);
    }

    /* ── Sanitização Global e Sanitização de Grafo Completo do Tópico ── */

    function sanitizarTextoGlobal(texto) {
        if (!texto || typeof texto !== 'string' || _itens.length === 0) return texto || '';

        const globais = _itens
            .filter(it => it.escopo === 'global' && it.texto && it.texto.trim().length >= MIN_LEN_GLOBAL)
            .sort((a, b) => b.texto.length - a.texto.length);

        if (globais.length === 0) return texto;

        let resultado = texto;
        globais.forEach(item => {
            resultado = _substituirTermoHibrido(resultado, item.texto, MARCADOR_ANONIMIZACAO, true).texto;
        });

        return _colapsarMarcadoresAdjacentes(resultado);
    }

    function obterTarjasDoCartao(cartao) {
        if (!cartao || _itens.length === 0) return [];
        const textoCartao = String(cartao.conteudo || '');
        const rectsCartao = Array.isArray(cartao.highlightRects) ? cartao.highlightRects : [];
        const encontradas = [];

        _itens.forEach(tarja => {
            if (tarja.escopo === 'global') {
                if (cartao.tipo === 'texto' && _textoContemTermoHibrido(textoCartao, tarja.texto, true)) {
                    encontradas.push(tarja);
                } else if (cartao.tipo === 'imagem' && rectsCartao.length > 0 && Array.isArray(tarja.rects)) {
                    const hit = rectsCartao.some(rc =>
                        tarja.rects.some(rt => rt.page === (rc.page ?? cartao.paginaFisica) && _rectsSeIntersectam(rc, rt, 2))
                    );
                    if (hit) encontradas.push(tarja);
                }
                return;
            }

            let intersectaGeom = false;
            if (rectsCartao.length > 0 && Array.isArray(tarja.rects)) {
                outer: for (let i = 0; i < rectsCartao.length; i++) {
                    const rc = rectsCartao[i];
                    const pagC = rc.page ?? cartao.paginaFisica;
                    for (let j = 0; j < tarja.rects.length; j++) {
                        const rt = tarja.rects[j];
                        if (rt.page === pagC && _rectsSeIntersectam(rc, rt, 2)) {
                            intersectaGeom = true;
                            break outer;
                        }
                    }
                }
            } else if (cartao.tipo === 'texto' && cartao.paginaFisica && tarja.paginaFisica === cartao.paginaFisica) {
                if (_textoContemTermoHibrido(textoCartao, tarja.texto, false)) intersectaGeom = true;
            }

            if (intersectaGeom) encontradas.push(tarja);
        });

        return encontradas;
    }

    function sanitizarConteudoCartao(cartao, textoBruto, tarjasPreCalculadas = null) {
        let out = String(textoBruto || '');
        if (!out || _itens.length === 0) return out;

        const tarjas = Array.isArray(tarjasPreCalculadas) ? tarjasPreCalculadas : obterTarjasDoCartao(cartao);
        const ordenadas = [...tarjas].sort((a, b) => b.texto.length - a.texto.length);
        let substituiuLocal = false;

        ordenadas.forEach(tarja => {
            const exigirLimites = tarja.escopo === 'global';
            const res = _substituirTermoHibrido(out, tarja.texto, MARCADOR_ANONIMIZACAO, exigirLimites);
            if (res.substituicoes > 0) {
                out = res.texto;
                if (tarja.escopo === 'local') substituiuLocal = true;
            }
        });

        // Caso o cartão seja um subtrecho totalmente contido dentro de uma tarja cirúrgica maior
        if (!substituiuLocal) {
            const esqOut = _extrairEsqueletoAlfanumerico(out).esq;
            const contidoEmLocal = esqOut.length >= 2 && ordenadas.some(t =>
                t.escopo === 'local' && _extrairEsqueletoAlfanumerico(t.texto).esq.includes(esqOut)
            );
            if (contidoEmLocal) out = MARCADOR_ANONIMIZACAO;
        }

        return _colapsarMarcadoresAdjacentes(sanitizarTextoGlobal(out));
    }

    /**
     * Gera um clone estrutural leve do tópico inteiro para exportação (sem duplicar Base64 de imagens),
     * sanitizando todo o grafo de texto: preâmbulo, diretrizes globais/tese, cartões, comentários,
     * degravações de áudio e subAnotacoes (que herdam automaticamente as tarjas locais do cartão pai).
     */
    function sanitizarTopicoParaExportacao(topico) {
        if (!topico || _itens.length === 0) return topico;

        const sanitizarListaNos = (lista, cartaoPai = null, tarjasPai = null) => {
            if (!Array.isArray(lista)) return [];
            return lista.map(no => {
                if (!no) return no;
                const textoLimpo = cartaoPai
                    ? sanitizarConteudoCartao(cartaoPai, no.texto || '', tarjasPai)
                    : sanitizarTextoGlobal(no.texto || '');
                return { ...no, texto: textoLimpo };
            });
        };

        const sanitizarCard = (card) => {
            if (!card || (card.tipo && card.tipo.startsWith('checkpoint'))) return card;
            const tarjasCard = obterTarjasDoCartao(card);
            const clone = { ...card };

            if (card.tipo === 'texto') {
                clone.conteudo = sanitizarConteudoCartao(card, card.conteudo || '', tarjasCard);
            } else if (card.tipo === 'audio' && card.conteudo) {
                try {
                    const ad = JSON.parse(card.conteudo);
                    if (ad && typeof ad === 'object') {
                        const adClone = { ...ad };
                        if (adClone.transcricao) adClone.transcricao = sanitizarTextoGlobal(adClone.transcricao);
                        if (adClone.oradorStr)   adClone.oradorStr   = sanitizarTextoGlobal(adClone.oradorStr);
                        clone.conteudo = JSON.stringify(adClone);
                    }
                } catch (e) { /* mantém original se JSON corrompido */ }
            }

            if (card.comentario) {
                clone.comentario = sanitizarConteudoCartao(card, card.comentario, tarjasCard);
            }

            if (Array.isArray(card.subAnotacoes)) {
                clone.subAnotacoes = sanitizarListaNos(card.subAnotacoes, card, tarjasCard);
            }

            if (Array.isArray(card.itensCorrelacionados)) {
                clone.itensCorrelacionados = card.itensCorrelacionados.map(sanitizarCard);
            }

            return clone;
        };

        const diretrizesPorTeseClone = {};
        if (topico.diretrizesPorTese && typeof topico.diretrizesPorTese === 'object') {
            Object.entries(topico.diretrizesPorTese).forEach(([chave, arr]) => {
                diretrizesPorTeseClone[chave] = sanitizarListaNos(arr);
            });
        }

        return {
            ...topico,
            alegacoes:   topico.alegacoes   ? sanitizarTextoGlobal(topico.alegacoes)   : topico.alegacoes,
            fundamentos: topico.fundamentos ? sanitizarTextoGlobal(topico.fundamentos) : topico.fundamentos,
            veredito:    topico.veredito    ? sanitizarTextoGlobal(topico.veredito)    : topico.veredito,
            diretrizesGlobais: sanitizarListaNos(topico.diretrizesGlobais),
            diretrizesPorTese: diretrizesPorTeseClone,
            anotacoes: Array.isArray(topico.anotacoes) ? topico.anotacoes.map(sanitizarCard) : []
        };
    }

    /* ── Decoração Visual na Aba Anotações e no Modo Leitura (Passagem Única Anti-Corrupção HTML) ── */

    function decorarHtmlCartao(htmlRenderizado, cartao) {
        const tarjas = obterTarjasDoCartao(cartao);
        if (tarjas.length === 0) {
            return { html: htmlRenderizado, temAnonimizacao: false, usouMarkInline: false, totalTarjas: 0 };
        }

        const ordenadas = [...tarjas].sort((a, b) => b.texto.length - a.texto.length);
        const partes = String(htmlRenderizado || '').split(/(<[^>]+>)/g);
        let usouMarkInline = false;

        for (let i = 0; i < partes.length; i += 2) {
            const segmentoOriginal = partes[i];
            if (!segmentoOriginal) continue;

            const { norm, mapa } = _removerAcentosComMapa(segmentoOriginal);
            const candidatos = [];

            ordenadas.forEach(tarja => {
                const textoEscapado = _escapeHtml(tarja.texto);
                const msgTooltip = tarja.escopo === 'global'
                    ? 'Trecho anonimizado (Global) — será substituído por [TRECHO ANONIMIZADO - LGPD] nas exportações para IA.'
                    : 'Trecho anonimizado — será substituído por [TRECHO ANONIMIZADO - LGPD] nas exportações para IA.';

                const regex = _criarRegexUnicode(textoEscapado, tarja.escopo === 'global');
                if (!regex) return;

                let m;
                while ((m = regex.exec(norm)) !== null) {
                    if (m[0].length === 0) { regex.lastIndex++; continue; }
                    const start = mapa[m.index];
                    const end = (mapa[m.index + m[0].length - 1] ?? start) + 1;
                    candidatos.push({ start, end, len: end - start, msgTooltip });
                }
            });

            if (candidatos.length === 0) continue;

            // Prioriza intervalos mais longos; descarta sobreposições antes de injetar HTML
            candidatos.sort((a, b) => (a.start - b.start) || (b.len - a.len));
            const aceitos = [];
            let ultimoFim = -1;
            candidatos.forEach(c => {
                if (c.start >= ultimoFim) {
                    aceitos.push(c);
                    ultimoFim = c.end;
                }
            });

            let outSeg = segmentoOriginal;
            for (let r = aceitos.length - 1; r >= 0; r--) {
                const { start, end, msgTooltip } = aceitos[r];
                const trecho = outSeg.slice(start, end);
                const marcado = `<mark class="redacted-inline-mark" data-redaction-tooltip="${_escapeHtml(msgTooltip)}">${trecho}</mark>`;
                outSeg = outSeg.slice(0, start) + marcado + outSeg.slice(end);
                usouMarkInline = true;
            }

            partes[i] = outSeg;
        }

        return {
            html: partes.join(''),
            temAnonimizacao: true,
            usouMarkInline,
            totalTarjas: tarjas.length
        };
    }

    /* ── Censura Real de Imagens PNG (On-Capture e On-Export para Ordem Inversa) ── */

    function aplicarCensuraEmRecorteCanvas(recorteCtx, pageNum, geo) {
        if (!recorteCtx || !geo || _itens.length === 0) return 0;
        const projetar = window.PdfEngine?.projetarRectParaViewport;
        if (typeof projetar !== 'function') return 0;

        const { srcX, srcY, srcW, srcH, outW, outH } = geo;
        const escalaX = outW / srcW;
        const escalaY = outH / srcH;
        let blocosCensurados = 0;

        recorteCtx.save();
        recorteCtx.fillStyle = '#000000';

        _itens.forEach(item => {
            (item.rects || [])
                .filter(r => r.page === pageNum)
                .forEach(rectBase => {
                    const r = projetar(pageNum, rectBase);
                    const interLeft   = Math.max(srcX, r.left);
                    const interTop    = Math.max(srcY, r.top);
                    const interRight  = Math.min(srcX + srcW, r.left + r.width);
                    const interBottom = Math.min(srcY + srcH, r.top + r.height);

                    if (interRight > interLeft && interBottom > interTop) {
                        const rx = Math.floor((interLeft - srcX) * escalaX) - 1;
                        const ry = Math.floor((interTop  - srcY) * escalaY) - 1;
                        const rw = Math.ceil((interRight  - interLeft) * escalaX) + 2;
                        const rh = Math.ceil((interBottom - interTop)  * escalaY) + 2;
                        recorteCtx.fillRect(rx, ry, rw, rh);
                        blocosCensurados++;
                    }
                });
        });

        recorteCtx.restore();
        return blocosCensurados;
    }

    /**
     * Re-censura dinamicamente uma imagem PNG já salva caso novas tarjas tenham sido
     * aplicadas sobre a sua área após o recorte (fecha vazamento C3 sem mutar o backup).
     */
    async function censurarImagemDataUrlSeNecessario(cartaoImagem) {
        if (!cartaoImagem || cartaoImagem.tipo !== 'imagem' || !cartaoImagem.conteudo) {
            return { dataUrl: cartaoImagem?.conteudo || '', censurada: false, alertaLegado: false };
        }
        if (_itens.length === 0) {
            return { dataUrl: cartaoImagem.conteudo, censurada: false, alertaLegado: false };
        }

        const cropRect = Array.isArray(cartaoImagem.highlightRects) ? cartaoImagem.highlightRects[0] : null;
        const pageNum = cropRect?.page ?? cartaoImagem.paginaFisica;
        if (!pageNum) return { dataUrl: cartaoImagem.conteudo, censurada: false, alertaLegado: false };

        const rectsTarjasNaPagina = _itens.flatMap(it => (it.rects || []).filter(r => r.page === pageNum));
        if (rectsTarjasNaPagina.length === 0) {
            return { dataUrl: cartaoImagem.conteudo, censurada: false, alertaLegado: false };
        }

        // Recorte legado sem coordenadas na mesma página que possui tarja: avisa o assessor
        if (!cropRect || !cropRect.width || !cropRect.height) {
            return { dataUrl: cartaoImagem.conteudo, censurada: false, alertaLegado: true };
        }

        const intersecoes = [];
        rectsTarjasNaPagina.forEach(rt => {
            const interLeft   = Math.max(cropRect.left, rt.left);
            const interTop    = Math.max(cropRect.top,  rt.top);
            const interRight  = Math.min(cropRect.left + cropRect.width,  rt.left + rt.width);
            const interBottom = Math.min(cropRect.top  + cropRect.height, rt.top  + rt.height);
            if (interRight > interLeft && interBottom > interTop) {
                intersecoes.push({
                    relX: (interLeft - cropRect.left) / cropRect.width,
                    relY: (interTop  - cropRect.top)  / cropRect.height,
                    relW: (interRight  - interLeft)   / cropRect.width,
                    relH: (interBottom - interTop)    / cropRect.height
                });
            }
        });

        if (intersecoes.length === 0) {
            return { dataUrl: cartaoImagem.conteudo, censurada: false, alertaLegado: false };
        }

        return new Promise((resolve) => {
            const img = new Image();
            img.onload = () => {
                try {
                    const canvas = document.createElement('canvas');
                    canvas.width  = img.naturalWidth  || img.width;
                    canvas.height = img.naturalHeight || img.height;
                    const ctx = canvas.getContext('2d');
                    ctx.drawImage(img, 0, 0);
                    ctx.fillStyle = '#000000';
                    intersecoes.forEach(iv => {
                        ctx.fillRect(
                            Math.floor(iv.relX * canvas.width) - 1,
                            Math.floor(iv.relY * canvas.height) - 1,
                            Math.ceil(iv.relW * canvas.width) + 2,
                            Math.ceil(iv.relH * canvas.height) + 2
                        );
                    });
                    resolve({ dataUrl: canvas.toDataURL('image/png'), censurada: true, alertaLegado: false });
                } catch (e) {
                    resolve({ dataUrl: cartaoImagem.conteudo, censurada: false, alertaLegado: true });
                }
            };
            img.onerror = () => resolve({ dataUrl: cartaoImagem.conteudo, censurada: false, alertaLegado: true });
            img.src = cartaoImagem.conteudo;
        });
    }

    /* ── Auditoria, Estatísticas e Gate Fail-Closed ── */

    function obterResumoAuditoria() {
        let locais = 0, globais = 0;
        _itens.forEach(it => {
            if (it.escopo === 'global') globais++;
            else locais++;
        });
        return { total: _itens.length, locais, globais };
    }

    function garantirProntoParaExportar() {
        return _inicializado;
    }

    /* ── Ciclo de Vida, UI e Persistência (.json) ── */

    function _atualizarUI() {
        const total = _itens.length;
        const btn = document.getElementById('btn-ferramenta-anonimizar');
        const badge = document.getElementById('badge-anonimizacoes');

        if (btn) btn.classList.toggle('has-redactions', total > 0);
        if (badge) {
            badge.style.display = total > 0 ? 'flex' : 'none';
            badge.textContent = total > 99 ? '99+' : String(total);
        }
    }

    function init(dependencies = {}) {
        _deps = { ..._deps, ...dependencies };
        if (_inicializado) return;
        _inicializado = true;

        const pdfWrapper = document.getElementById('pdf-wrapper');
        if (pdfWrapper) {
            pdfWrapper.addEventListener('pointermove', (e) => {
                if (_itens.length === 0) return;
                _lastPointerEvent = e;
                if (_hoverRafId === null) {
                    _hoverRafId = requestAnimationFrame(_inspecionarHoverPdf);
                }
            }, { passive: true });

            pdfWrapper.addEventListener('pointerleave', () => {
                if (_hoveredId) _agendarOcultarPill();
            }, { passive: true });
        }

        const pdfContainer = document.getElementById('pdf-container');
        if (pdfContainer) {
            pdfContainer.addEventListener('scroll', () => {
                if (_hoveredId) _ocultarPillImediatamente();
            }, { passive: true });
        }

        document.addEventListener('selectionchange', () => {
            if (!_hoveredId) return;
            const sel = window.getSelection();
            if (sel && !sel.isCollapsed) _ocultarPillImediatamente();
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && (_hoveredId || _armingId)) {
                _ocultarPillImediatamente();
            }
        }, { passive: true });

        _atualizarUI();
    }

    function getState() {
        if (_itens.length === 0) return null;
        return {
            versao: 1,
            itens: _itens.map(it => ({
                id: it.id,
                escopo: it.escopo === 'global' ? 'global' : 'local',
                texto: it.texto,
                textoPorPagina: it.textoPorPagina ? { ...it.textoPorPagina } : undefined,
                paginaFisica: it.paginaFisica,
                rects: (it.rects || []).map(r => ({ ...r })),
                criadoEm: it.criadoEm
            }))
        };
    }

    function setState(dados) {
        _ocultarPillImediatamente();
        _pageRectsCache.clear();
        _itens = [];

        if (dados && typeof dados === 'object' && Array.isArray(dados.itens)) {
            dados.itens.slice(0, MAX_REDACTIONS).forEach(raw => {
                if (!raw || typeof raw.texto !== 'string' || !raw.texto.trim()) return;
                const rectsValidos = Array.isArray(raw.rects)
                    ? raw.rects.filter(r =>
                        r && Number.isInteger(r.page) &&
                        Number.isFinite(r.top) && Number.isFinite(r.left) &&
                        Number.isFinite(r.width) && Number.isFinite(r.height)
                    ).map(r => ({
                        page: r.page, top: r.top, left: r.left, width: r.width, height: r.height
                    }))
                    : [];

                const textoPorPaginaValido = (raw.textoPorPagina && typeof raw.textoPorPagina === 'object')
                    ? Object.fromEntries(
                        Object.entries(raw.textoPorPagina)
                            .filter(([k, v]) => Number.isInteger(Number(k)) && typeof v === 'string' && v.trim())
                            .map(([k, v]) => [Number(k), v.trim()])
                    )
                    : undefined;

                _itens.push({
                    id: (typeof raw.id === 'string' && raw.id.trim()) ? raw.id.trim() : _gerarId(),
                    escopo: raw.escopo === 'global' ? 'global' : 'local',
                    texto: raw.texto.trim(),
                    textoPorPagina: textoPorPaginaValido,
                    paginaFisica: Number.isInteger(raw.paginaFisica) ? raw.paginaFisica : (rectsValidos[0]?.page || 1),
                    rects: rectsValidos,
                    criadoEm: Number.isFinite(raw.criadoEm) ? raw.criadoEm : Date.now()
                });
            });
        }

        _atualizarUI();
        // Só ressincroniza highlights se o PDF já estiver carregado no DOM
        if (window.PdfEngine?.getPdfDoc?.()) {
            _deps.sincronizarHighlights();
        }
    }

    function reset() {
        _ocultarPillImediatamente();
        _pageRectsCache.clear();
        _itens = [];
        _atualizarUI();
        if (window.PdfEngine?.getPdfDoc?.()) {
            _deps.sincronizarHighlights();
        }
    }

    return {
        MARCADOR_ANONIMIZACAO,
        init,
        aplicarNaSelecao,
        renderizarNaPagina,
        onPaginaDescarregada,
        onSincronizacaoHighlights,
        aplicarTarjasNaPaginaExtraida,
        sanitizarTextoGlobal,
        obterTarjasDoCartao,
        sanitizarConteudoCartao,
        sanitizarTopicoParaExportacao,
        decorarHtmlCartao,
        aplicarCensuraEmRecorteCanvas,
        censurarImagemDataUrlSeNecessario,
        obterResumoAuditoria,
        garantirProntoParaExportar,
        temAnonimizacoes: () => _itens.length > 0,
        getState,
        setState,
        reset
    };
})();
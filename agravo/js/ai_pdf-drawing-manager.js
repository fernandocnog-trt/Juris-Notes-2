/* ================================================
   ai_pdf-drawing-manager.js — v1.2.0
   Motor Vetorial (SVG) de Desenho Livre sobre o PDF (Módulo AI)
   ================================================ */
window.PdfDrawingManager = (function () {
    'use strict';

    const SVG_NS = 'http://www.w3.org/2000/svg';
    const PREFS_STORAGE_KEY = 'juris_drawing_prefs';
    const ALLOWED_COLORS = Object.freeze(['#c62828', '#1a3a5c', '#2e7d32', '#7b1fa2', '#1e293b']);
    const ALLOWED_SIZES  = Object.freeze([2.2, 4, 7]);
    const DEFAULT_COLOR  = '#c62828';
    const DEFAULT_SIZE   = 4;

    const MIN_POINT_DIST_SQ    = 6.25;  // ~2.5px no espaço canônico durante captura
    const RDP_EPSILON          = 0.6;   // Tolerância Ramer–Douglas–Peucker (px canônicos)
    const SHIFT_SNAP_RAD       = (4 * Math.PI) / 180; // ±4° para alinhar H/V na tela
    const MAX_POINTS           = 4000;
    const MAX_STROKES_PER_PAGE = 800;
    const MAX_UNDO_STACK       = 40;
    const CLEAR_ARM_TIMEOUT_MS = 3000;

    let _ativo = false;
    let _ferramenta = 'pen'; // 'pen' | 'eraser'
    let _corAtual = DEFAULT_COLOR;
    let _espessuraAtual = DEFAULT_SIZE;
    let _ocultoVisualmente = false;
    let _dicaAtivacaoExibida = false;

    let _tracosPorPagina = new Map(); // Map<pageNum, Array<{ id, color, width, points }>>
    let _undoStack = [];
    let _desenhoEmCurso = null;

    let _armingClearPage = null;
    let _armingClearTimer = null;
    let _inicializado = false;

    let _deps = {
        exibirToast: (msg, tipo) => {
            if (typeof exibirToast === 'function') exibirToast(msg, tipo);
        },
        salvarBackup: () => {
            if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
        }
    };

    /* ── Utilitários de Modais (Guarda Unificada: JurisBackdrop + Ferramentas Compartilhadas) ── */

    function _isElementoVisivel(el) {
        if (!el || !el.isConnected || el.hidden) return false;
        if (el.getAttribute('aria-hidden') === 'true') return false;
        if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
        if (el.classList.contains('is-hidden') || el.classList.contains('hidden')) return false;
        if (el.style.display === 'none') return false;
        const cs = window.getComputedStyle(el);
        return (
            cs.display !== 'none' &&
            cs.visibility !== 'hidden' &&
            parseFloat(cs.opacity) > 0 &&
            el.getClientRects().length > 0
        );
    }

    function _existeModalAberto() {
        // Delegação SSOT para a guarda global do Lote 1 (evita varredura DOM e falsos positivos)
        if (typeof window.isOverlayModalAtivo === 'function') {
            if (window.isOverlayModalAtivo()) return true;
            // Painel de áudio principal (não-modal) pode estar aberto sobre o PDF
            return _isElementoVisivel(document.getElementById('audio-player-panel'));
        }
        if (window.JurisBackdrop && typeof window.JurisBackdrop.isOpen === 'function' && window.JurisBackdrop.isOpen()) {
            return true;
        }
        if (window.FavoritosPanelManager && typeof window.FavoritosPanelManager.isAberto === 'function' && window.FavoritosPanelManager.isAberto()) {
            return true;
        }
        if (document.querySelector('.jcs-options-portal')) return true;

        const promptBackdrop = document.getElementById('juris-prompt-backdrop');
        if (promptBackdrop && promptBackdrop.classList.contains('is-active')) return true;

        const sharedBackdrop = document.getElementById('shared-tools-backdrop');
        if (sharedBackdrop && (sharedBackdrop.classList.contains('is-visible') || sharedBackdrop.style.display === 'block')) {
            return true;
        }

        const modais = document.querySelectorAll(
            '.crop-wizard-popup, .text-edit-modal, .doc-modal, [role="dialog"], [role="alertdialog"], #classification-popup, #audio-player-panel, .mini-audio-modal, #balanca-painel, #modal-tracker-config'
        );
        for (let i = 0; i < modais.length; i++) {
            if (_isElementoVisivel(modais[i])) return true;
        }
        return false;
    }

    /* ── Utilitários de Geometria e Serialização Compacta ── */

    function _gerarId() {
        return 'drw-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
    }

    function _arredondar(v) {
        return Math.round(v * 10) / 10;
    }

    function _codificarPontos(pts) {
        return pts.map(([x, y]) => `${x},${y}`).join(' ');
    }

    function _decodificarPontos(rawPts) {
        // Suporta formato compacto "x,y x,y" (C2) e fallback retrocompatível para array [[x,y]]
        if (typeof rawPts === 'string') {
            const trimmed = rawPts.trim();
            if (!trimmed) return [];
            const tokens = trimmed.split(/\s+/);
            const limite = Math.min(tokens.length, MAX_POINTS);
            const resultado = [];
            for (let i = 0; i < limite; i++) {
                const sep = tokens[i].indexOf(',');
                if (sep === -1) continue;
                const x = Number(tokens[i].slice(0, sep));
                const y = Number(tokens[i].slice(sep + 1));
                if (Number.isFinite(x) && Number.isFinite(y)) {
                    resultado.push([_arredondar(x), _arredondar(y)]);
                }
            }
            return resultado;
        }

        if (Array.isArray(rawPts)) {
            const limite = Math.min(rawPts.length, MAX_POINTS);
            const resultado = [];
            for (let i = 0; i < limite; i++) {
                const pt = rawPts[i];
                if (Array.isArray(pt) && pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
                    resultado.push([_arredondar(pt[0]), _arredondar(pt[1])]);
                }
            }
            return resultado;
        }

        return [];
    }

    function _distPontoSegmentoSq(p, a, b) {
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        if (dx === 0 && dy === 0) {
            const ex = p[0] - a[0];
            const ey = p[1] - a[1];
            return ex * ex + ey * ey;
        }
        let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy);
        t = Math.max(0, Math.min(1, t));
        const px = a[0] + t * dx;
        const py = a[1] + t * dy;
        const ex = p[0] - px;
        const ey = p[1] - py;
        return ex * ex + ey * ey;
    }

    /**
     * Simplificação Ramer–Douglas–Peucker iterativa (pilha explícita, imune a stack overflow).
     * Reduz 40%–60% dos pontos sem perda visual perceptível.
     */
    function _simplificarRDP(pontos, epsilon) {
        const n = pontos.length;
        if (n <= 2) return pontos;

        const epsSq = epsilon * epsilon;
        const manter = new Uint8Array(n);
        manter[0] = 1;
        manter[n - 1] = 1;

        const pilha = [[0, n - 1]];
        while (pilha.length > 0) {
            const [inicio, fim] = pilha.pop();
            let maxDistSq = -1;
            let idxMax = -1;

            const a = pontos[inicio];
            const b = pontos[fim];
            for (let i = inicio + 1; i < fim; i++) {
                const dSq = _distPontoSegmentoSq(pontos[i], a, b);
                if (dSq > maxDistSq) {
                    maxDistSq = dSq;
                    idxMax = i;
                }
            }

            if (maxDistSq > epsSq && idxMax !== -1) {
                manter[idxMax] = 1;
                if (idxMax - inicio > 1) pilha.push([inicio, idxMax]);
                if (fim - idxMax > 1) pilha.push([idxMax, fim]);
            }
        }

        const out = [];
        for (let i = 0; i < n; i++) {
            if (manter[i]) out.push(pontos[i]);
        }
        return out;
    }

    /**
     * Alinha o ponto final em coordenadas de tela (viewport) quando o ângulo fica
     * a até ±4° da horizontal ou vertical — funciona corretamente mesmo em página girada.
     */
    function _alinharPontoRetaNaTela(origemView, alvoView) {
        const dx = alvoView[0] - origemView[0];
        const dy = alvoView[1] - origemView[1];
        if (dx === 0 && dy === 0) return alvoView;

        const ang = Math.atan2(Math.abs(dy), Math.abs(dx));
        if (ang <= SHIFT_SNAP_RAD) {
            return [_arredondar(alvoView[0]), _arredondar(origemView[1])];
        }
        if ((Math.PI / 2 - ang) <= SHIFT_SNAP_RAD) {
            return [_arredondar(origemView[0]), _arredondar(alvoView[1])];
        }
        return [_arredondar(alvoView[0]), _arredondar(alvoView[1])];
    }

    function _construirPathD(pontosProjetados) {
        if (!Array.isArray(pontosProjetados) || pontosProjetados.length === 0) return '';
        const p0 = pontosProjetados[0];
        if (pontosProjetados.length === 1) {
            return `M ${p0[0]} ${p0[1]} L ${_arredondar(p0[0] + 0.1)} ${_arredondar(p0[1] + 0.1)}`;
        }
        if (pontosProjetados.length === 2) {
            const p1 = pontosProjetados[1];
            return `M ${p0[0]} ${p0[1]} L ${p1[0]} ${p1[1]}`;
        }

        // Curvas Bézier quadráticas de ponto médio para suavidade orgânica
        let d = `M ${p0[0]} ${p0[1]}`;
        for (let i = 1; i < pontosProjetados.length - 1; i++) {
            const cur = pontosProjetados[i];
            const nxt = pontosProjetados[i + 1];
            const midX = _arredondar((cur[0] + nxt[0]) / 2);
            const midY = _arredondar((cur[1] + nxt[1]) / 2);
            d += ` Q ${cur[0]} ${cur[1]} ${midX} ${midY}`;
        }
        const ultimo = pontosProjetados[pontosProjetados.length - 1];
        d += ` L ${ultimo[0]} ${ultimo[1]}`;
        return d;
    }

    /* ── Preferências do Usuário (Prioridade 2) e Cursor Dinâmico ── */

    function _carregarPreferencias() {
        try {
            const raw = localStorage.getItem(PREFS_STORAGE_KEY);
            if (!raw) return;
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') return;
            if (ALLOWED_COLORS.includes(parsed.color)) _corAtual = parsed.color;
            const w = Number(parsed.width);
            if (ALLOWED_SIZES.includes(w)) _espessuraAtual = w;
        } catch (_) {
            // Falha silenciosa: mantém padrões seguros
        }
    }

    function _salvarPreferencias() {
        try {
            localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify({
                color: _corAtual,
                width: _espessuraAtual
            }));
        } catch (_) {}
    }

    function _atualizarCursorDinamico() {
        const diametro = _espessuraAtual <= 2.5 ? 8 : (_espessuraAtual <= 5 ? 12 : 16);
        const box = diametro + 6;
        const centro = box / 2;
        const raio = diametro / 2;
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${box}" height="${box}" viewBox="0 0 ${box} ${box}">`
            + `<circle cx="${centro}" cy="${centro}" r="${raio + 1.4}" fill="none" stroke="#ffffff" stroke-width="1.6"/>`
            + `<circle cx="${centro}" cy="${centro}" r="${raio}" fill="${_corAtual}" fill-opacity="0.9" stroke="#0f172a" stroke-opacity="0.45" stroke-width="0.8"/>`
            + `</svg>`;
        const hot = Math.round(centro);
        const dataUri = `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${hot} ${hot}, crosshair`;
        document.documentElement.style.setProperty('--drawing-cursor', dataUri);
    }

    /* ── Renderização Vetorial por Página ── */

    function _projetarPontosDaPagina(pageNum, pontosCanonic) {
        const projetar = (window.PdfEngine && typeof PdfEngine.projetarPontoParaViewport === 'function')
            ? (x, y) => PdfEngine.projetarPontoParaViewport(pageNum, x, y)
            : (x, y) => ({ x, y });

        return pontosCanonic.map(([bx, by]) => {
            const pt = projetar(bx, by);
            return [_arredondar(pt.x), _arredondar(pt.y)];
        });
    }

    function _criarGrupoSvgTraco(pageNum, traco, zoom) {
        const d = _construirPathD(_projetarPontosDaPagina(pageNum, traco.points));
        if (!d) return null;

        const g = document.createElementNS(SVG_NS, 'g');
        g.setAttribute('class', 'pdf-drawing-item');
        g.dataset.strokeId = traco.id;

        const strokeWidthVisual = _arredondar(traco.width * zoom);
        const hitWidth = Math.max(16, Math.round(strokeWidthVisual + 12));

        // Caminho invisível alargado: clique fácil e preciso na borracha
        const hitPath = document.createElementNS(SVG_NS, 'path');
        hitPath.setAttribute('class', 'pdf-drawing-hit');
        hitPath.setAttribute('d', d);
        hitPath.setAttribute('stroke-width', String(hitWidth));

        const visualPath = document.createElementNS(SVG_NS, 'path');
        visualPath.setAttribute('class', 'pdf-drawing-stroke');
        visualPath.setAttribute('d', d);
        visualPath.setAttribute('stroke', traco.color);
        visualPath.setAttribute('stroke-width', String(strokeWidthVisual));

        g.appendChild(hitPath);
        g.appendChild(visualPath);
        return g;
    }

    function renderizarPagina(pageNum, svgEl) {
        if (!svgEl) return;
        svgEl.replaceChildren();

        const lista = _tracosPorPagina.get(pageNum);
        if (!lista || lista.length === 0) return;

        const zoom = (window.PdfEngine && typeof PdfEngine.getPageViewState === 'function')
            ? PdfEngine.getPageViewState(pageNum).zoom
            : 1.0;

        const fragment = document.createDocumentFragment();
        lista.forEach(traco => {
            const g = _criarGrupoSvgTraco(pageNum, traco, zoom);
            if (g) fragment.appendChild(g);
        });
        svgEl.appendChild(fragment);
    }

    function _sincronizarPaginaNoDom(pageNum) {
        if (window.PdfEngine && typeof PdfEngine.sincronizarDesenhosPagina === 'function') {
            PdfEngine.sincronizarDesenhosPagina(pageNum);
        }
    }

    /* ── UI e Estado dos Controles ── */

    function _desarmarLimparPagina() {
        if (_armingClearTimer !== null) {
            clearTimeout(_armingClearTimer);
            _armingClearTimer = null;
        }
        _armingClearPage = null;
        const btnClear = document.getElementById('btn-drawing-clear-page');
        if (btnClear) {
            btnClear.classList.remove('is-arming');
            btnClear.title = 'Limpar rabiscos desta página (2 cliques para confirmar)';
        }
    }

    function _atualizarUI() {
        const emLeitura = (document.body.dataset.activeTab || 'leitura') === 'leitura';
        const temPdf = Boolean(window.PdfEngine && PdfEngine.getPdfDoc());
        const haDesenhos = _tracosPorPagina.size > 0;

        document.body.classList.toggle('modo-desenho-ativo', _ativo && emLeitura && temPdf);
        document.body.classList.toggle('modo-desenho-borracha', _ativo && _ferramenta === 'eraser');
        document.body.classList.toggle('pdf-drawings-hidden', _ocultoVisualmente);

        const btnSidebar = document.getElementById('btn-ferramenta-desenho');
        if (btnSidebar) {
            btnSidebar.classList.toggle('ativo', _ativo);
            btnSidebar.classList.toggle('has-hidden-drawings', _ocultoVisualmente && haDesenhos);
            btnSidebar.setAttribute('aria-pressed', String(_ativo));
            btnSidebar.title = _ocultoVisualmente && haDesenhos
                ? 'Desenho Livre (há rabiscos ocultos — Alt+L)'
                : (_ativo ? 'Desativar Desenho Livre (Esc ou Alt+L)' : 'Desenho Livre no PDF (Alt+L)');
        }

        const dock = document.getElementById('pdf-drawing-dock');
        if (dock) {
            dock.hidden = !(_ativo && emLeitura && temPdf);
        }

        const btnPen = document.getElementById('btn-drawing-pen');
        const btnEraser = document.getElementById('btn-drawing-eraser');
        if (btnPen) {
            btnPen.classList.toggle('is-active', _ferramenta === 'pen');
            btnPen.setAttribute('aria-pressed', String(_ferramenta === 'pen'));
        }
        if (btnEraser) {
            btnEraser.classList.toggle('is-active', _ferramenta === 'eraser');
            btnEraser.setAttribute('aria-pressed', String(_ferramenta === 'eraser'));
        }

        document.querySelectorAll('#pdf-drawing-dock .drawing-color-swatch').forEach(btn => {
            const ativa = btn.dataset.drawingColor === _corAtual;
            btn.classList.toggle('is-active', ativa);
            btn.setAttribute('aria-pressed', String(ativa));
        });

        document.querySelectorAll('#pdf-drawing-dock .drawing-size-btn').forEach(btn => {
            const ativa = Math.abs(parseFloat(btn.dataset.drawingSize) - _espessuraAtual) < 0.05;
            btn.classList.toggle('is-active', ativa);
            btn.setAttribute('aria-pressed', String(ativa));
        });

        const btnUndo = document.getElementById('btn-drawing-undo');
        if (btnUndo) btnUndo.disabled = _undoStack.length === 0;

        const btnEye = document.getElementById('btn-drawing-toggle-visibility');
        if (btnEye) {
            btnEye.classList.toggle('is-active', _ocultoVisualmente);
            btnEye.classList.toggle('is-hidden-state', _ocultoVisualmente);
            btnEye.setAttribute('aria-pressed', String(_ocultoVisualmente));
            btnEye.title = _ocultoVisualmente
                ? 'Exibir rabiscos novamente'
                : 'Ocultar temporariamente os rabiscos na visualização';
        }

        const hiddenPill = document.getElementById('pdf-drawings-hidden-pill');
        if (hiddenPill) {
            hiddenPill.hidden = !(_ocultoVisualmente && !_ativo && emLeitura && temPdf && haDesenhos);
        }
    }

    function _empilharUndo(acao) {
        _undoStack.push(acao);
        if (_undoStack.length > MAX_UNDO_STACK) _undoStack.shift();
    }

    function _apagarTracoPorId(pageNum, strokeId) {
        const lista = _tracosPorPagina.get(pageNum);
        if (!lista) return;
        const idx = lista.findIndex(t => t.id === strokeId);
        if (idx === -1) return;

        const [removido] = lista.splice(idx, 1);
        if (lista.length === 0) _tracosPorPagina.delete(pageNum);

        _empilharUndo({ tipo: 'delete', pageNum, index: idx, traco: removido });
        _sincronizarPaginaNoDom(pageNum);
        _atualizarUI();
        _deps.salvarBackup(); // Persistência imediata delegada ao BackupManager (C3)
    }

    function _atualizarPreviaEmCurso(isShift) {
        if (!_desenhoEmCurso) return;
        const { tempPath, pontosView, ultimoPontoView } = _desenhoEmCurso;
        if (isShift && pontosView.length >= 1) {
            const pontaAlinhada = _alinharPontoRetaNaTela(pontosView[0], ultimoPontoView);
            tempPath.setAttribute('d', _construirPathD([pontosView[0], pontaAlinhada]));
        } else {
            tempPath.setAttribute('d', _construirPathD(pontosView));
        }
    }

    function _finalizarDesenhoAtivo(cancelar = false, isShiftFinal = false) {
        if (!_desenhoEmCurso) return;
        const {
            pageNum,
            svgEl,
            pointerId,
            tempPath,
            pontosCanonic,
            pontosView,
            ultimoPontoView
        } = _desenhoEmCurso;
        _desenhoEmCurso = null;

        try {
            if (svgEl && svgEl.hasPointerCapture && svgEl.hasPointerCapture(pointerId)) {
                svgEl.releasePointerCapture(pointerId);
            }
        } catch (_) {}

        if (tempPath && tempPath.parentNode) tempPath.remove();
        if (cancelar || pontosCanonic.length === 0) return;

        const listaAtual = _tracosPorPagina.get(pageNum);
        if (listaAtual && listaAtual.length >= MAX_STROKES_PER_PAGE) {
            _deps.exibirToast(`Limite de ${MAX_STROKES_PER_PAGE} rabiscos nesta página atingido.`, 'aviso');
            return;
        }

        let pontosFinais;
        if (isShiftFinal && pontosView.length >= 1) {
            // Prioridade 2: alinha na tela e converte as duas pontas para o espaço canônico
            const pontaView = _alinharPontoRetaNaTela(pontosView[0], ultimoPontoView);
            const normalizar = (window.PdfEngine && typeof PdfEngine.normalizarPontoParaBase === 'function')
                ? (x, y) => PdfEngine.normalizarPontoParaBase(pageNum, x, y)
                : (x, y) => ({ x, y });
            const pFimBase = normalizar(pontaView[0], pontaView[1]);
            pontosFinais = [
                pontosCanonic[0],
                [_arredondar(pFimBase.x), _arredondar(pFimBase.y)]
            ];
        } else {
            // Simplificação RDP iterativa (C2 + otimização de payload)
            pontosFinais = _simplificarRDP(pontosCanonic, RDP_EPSILON);
        }

        const novoTraco = {
            id: _gerarId(),
            color: _corAtual,
            width: _espessuraAtual,
            points: pontosFinais
        };

        if (!_tracosPorPagina.has(pageNum)) _tracosPorPagina.set(pageNum, []);
        _tracosPorPagina.get(pageNum).push(novoTraco);

        _empilharUndo({ tipo: 'add', pageNum, strokeId: novoTraco.id });
        _sincronizarPaginaNoDom(pageNum);
        _atualizarUI();
        _deps.salvarBackup(); // Persistência imediata delegada ao BackupManager (C3)
    }

    /* ── Handlers de Eventos (Pointer + Dock + Teclado) ── */

    function _handlePointerDown(e) {
        if (!_ativo || e.button !== 0) return;

        // C1: localiza sempre pela página carregada (nunca perde eventos mesmo se oculto)
        const pageContainer = e.target.closest('.pdf-page-container');
        if (!pageContainer || pageContainer.dataset.loaded !== 'true') return;
        const svgEl = pageContainer.querySelector(':scope > .drawingLayer');
        if (!svgEl) return;

        const pageNum = parseInt(pageContainer.dataset.pageNumber, 10);
        if (isNaN(pageNum)) return;

        _desarmarLimparPagina();

        // Borracha por clique: guarda dupla impede apagar traços invisíveis
        if (_ferramenta === 'eraser') {
            if (_ocultoVisualmente) return;
            const hitItem = e.target.closest('.pdf-drawing-item');
            if (hitItem && hitItem.dataset.strokeId) {
                e.preventDefault();
                e.stopPropagation();
                _apagarTracoPorId(pageNum, hitItem.dataset.strokeId);
            }
            return;
        }

        // Caneta com camada oculta: reexibe automaticamente antes de riscar (C1)
        if (_ocultoVisualmente) {
            _ocultoVisualmente = false;
            _atualizarUI();
            _deps.exibirToast('Rabiscos reexibidos para o novo desenho.', 'info');
        }

        e.preventDefault();
        const rect = pageContainer.getBoundingClientRect();
        const localX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
        const localY = Math.max(0, Math.min(rect.height, e.clientY - rect.top));

        const basePt = (window.PdfEngine && typeof PdfEngine.normalizarPontoParaBase === 'function')
            ? PdfEngine.normalizarPontoParaBase(pageNum, localX, localY)
            : { x: localX, y: localY };

        const ptCanonic = [_arredondar(basePt.x), _arredondar(basePt.y)];
        const ptView = [_arredondar(localX), _arredondar(localY)];
        const zoom = (window.PdfEngine && typeof PdfEngine.getPageViewState === 'function')
            ? PdfEngine.getPageViewState(pageNum).zoom
            : 1.0;

        const tempPath = document.createElementNS(SVG_NS, 'path');
        tempPath.setAttribute('class', 'pdf-drawing-stroke');
        tempPath.setAttribute('stroke', _corAtual);
        tempPath.setAttribute('stroke-width', String(_arredondar(_espessuraAtual * zoom)));
        tempPath.setAttribute('d', _construirPathD([ptView]));
        svgEl.appendChild(tempPath);

        try { svgEl.setPointerCapture(e.pointerId); } catch (_) {}

        _desenhoEmCurso = {
            pageNum,
            pageContainer,
            svgEl,
            pointerId: e.pointerId,
            tempPath,
            pontosCanonic: [ptCanonic],
            pontosView: [ptView],
            ultimoPontoView: ptView
        };
    }

    function _handlePointerMove(e) {
        if (!_desenhoEmCurso || e.pointerId !== _desenhoEmCurso.pointerId) return;
        e.preventDefault();

        const { pageNum, pageContainer, pontosCanonic, pontosView } = _desenhoEmCurso;
        // 1 única leitura geométrica antes do loop de eventos coalescidos (evita layout thrashing)
        const rect = pageContainer.getBoundingClientRect();
        const normalizar = (window.PdfEngine && typeof PdfEngine.normalizarPontoParaBase === 'function')
            ? (x, y) => PdfEngine.normalizarPontoParaBase(pageNum, x, y)
            : (x, y) => ({ x, y });

        const coalescidos = (typeof e.getCoalescedEvents === 'function') ? e.getCoalescedEvents() : [];
        const eventos = coalescidos.length > 0 ? coalescidos : [e];
        let houveAlteracao = false;

        for (let i = 0; i < eventos.length; i++) {
            const ev = eventos[i];
            const localX = Math.max(0, Math.min(rect.width, ev.clientX - rect.left));
            const localY = Math.max(0, Math.min(rect.height, ev.clientY - rect.top));
            const ptViewAtual = [_arredondar(localX), _arredondar(localY)];
            _desenhoEmCurso.ultimoPontoView = ptViewAtual;

            if (pontosCanonic.length >= MAX_POINTS) continue;

            const basePt = normalizar(localX, localY);
            const bx = _arredondar(basePt.x);
            const by = _arredondar(basePt.y);
            const ultimo = pontosCanonic[pontosCanonic.length - 1];
            const dx = bx - ultimo[0];
            const dy = by - ultimo[1];

            if ((dx * dx + dy * dy) >= MIN_POINT_DIST_SQ) {
                pontosCanonic.push([bx, by]);
                pontosView.push(ptViewAtual);
                houveAlteracao = true;
            }
        }

        if (houveAlteracao || e.shiftKey) {
            _atualizarPreviaEmCurso(e.shiftKey);
        }
    }

    function _handlePointerUp(e) {
        if (!_desenhoEmCurso || e.pointerId !== _desenhoEmCurso.pointerId) return;
        _finalizarDesenhoAtivo(false, e.shiftKey);
    }

    function _handlePointerCancel(e) {
        if (!_desenhoEmCurso || e.pointerId !== _desenhoEmCurso.pointerId) return;
        _finalizarDesenhoAtivo(true, false);
    }

    function _handleDockClick(e) {
        const colorBtn = e.target.closest('[data-drawing-color]');
        if (colorBtn) {
            _desarmarLimparPagina();
            const cor = colorBtn.dataset.drawingColor;
            if (ALLOWED_COLORS.includes(cor)) {
                _corAtual = cor;
                _ferramenta = 'pen';
                _salvarPreferencias();
                _atualizarCursorDinamico();
                _atualizarUI();
            }
            return;
        }

        const sizeBtn = e.target.closest('[data-drawing-size]');
        if (sizeBtn) {
            _desarmarLimparPagina();
            const tam = parseFloat(sizeBtn.dataset.drawingSize);
            if (ALLOWED_SIZES.includes(tam)) {
                _espessuraAtual = tam;
                _ferramenta = 'pen';
                _salvarPreferencias();
                _atualizarCursorDinamico();
                _atualizarUI();
            }
            return;
        }

        const actionBtn = e.target.closest('[data-drawing-action]');
        if (!actionBtn) return;

        const action = actionBtn.dataset.drawingAction;
        if (action !== 'clear-page') _desarmarLimparPagina();

        if (action === 'tool-pen') {
            _ferramenta = 'pen';
            _atualizarUI();
        } else if (action === 'tool-eraser') {
            _ferramenta = 'eraser';
            _atualizarUI();
        } else if (action === 'undo') {
            desfazer();
        } else if (action === 'clear-page') {
            solicitarLimparPaginaAtual();
        } else if (action === 'toggle-visibility') {
            definirVisibilidade(_ocultoVisualmente);
        } else if (action === 'close') {
            desativar();
        }
    }

    function _handleKeydown(e) {
        if (e.defaultPrevented || e.isComposing) return;

        // Reação imediata ao segurar Shift com traço em andamento
        if (e.key === 'Shift' && _desenhoEmCurso) {
            _atualizarPreviaEmCurso(true);
            return;
        }

        // Guarda unificada: bloqueia atalhos quando houver modal AI ou ferramenta compartilhada aberta
        if (_existeModalAberto()) return;

        const el = document.activeElement;
        if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) {
            return;
        }

        // Restringe atalhos de desenho à aba de leitura do PDF com documento carregado
        if ((document.body.dataset.activeTab || 'leitura') !== 'leitura' || !window.PdfEngine?.getPdfDoc?.()) {
            return;
        }

        // Atalho Alt+L (Lápis — M5: sem conflito com Chrome/Windows)
        if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey && !e.repeat && e.code === 'KeyL') {
            e.preventDefault();
            alternar();
            return;
        }

        if (!_ativo) return;

        if (e.key === 'Escape' && !e.repeat) {
            e.preventDefault();
            e.stopPropagation();
            if (_desenhoEmCurso) {
                _finalizarDesenhoAtivo(true, false);
            } else {
                desativar();
            }
            return;
        }

        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z') {
            e.preventDefault();
            e.stopPropagation();
            desfazer();
        }
    }

    function _handleKeyup(e) {
        if (e.key === 'Shift' && _desenhoEmCurso) {
            _atualizarPreviaEmCurso(false);
        }
    }

    /* ── API Pública ── */

    function init(dependencies = {}) {
        _deps = { ..._deps, ...dependencies };
        if (_inicializado) return;
        _inicializado = true;

        _carregarPreferencias();
        _atualizarCursorDinamico();

        const wrapper = document.getElementById('pdf-wrapper');
        if (wrapper) {
            wrapper.addEventListener('pointerdown', _handlePointerDown);
            wrapper.addEventListener('pointermove', _handlePointerMove);
            wrapper.addEventListener('pointerup', _handlePointerUp);
            wrapper.addEventListener('pointercancel', _handlePointerCancel);
        }

        const dock = document.getElementById('pdf-drawing-dock');
        if (dock) dock.addEventListener('click', _handleDockClick);

        document.addEventListener('keydown', _handleKeydown);
        document.addEventListener('keyup', _handleKeyup);
        _atualizarUI();
    }

    function ativar() {
        if (!window.PdfEngine || !PdfEngine.getPdfDoc()) {
            _deps.exibirToast('Carregue um PDF antes de desenhar.', 'aviso');
            return;
        }

        // Defesa contra colisão no AI: fecha popup de classificação e encerra ferramentas exclusivas
        const popupClassif = document.getElementById('classification-popup');
        if (popupClassif && popupClassif.style.display === 'flex' && typeof fecharPopupClassificacao === 'function') {
            fecharPopupClassificacao();
        }
        if (typeof modoRecorteAtivo !== 'undefined' && modoRecorteAtivo && typeof cancelarRecorteWizard === 'function') {
            cancelarRecorteWizard();
        }
        if (typeof modoExtratorAtivo !== 'undefined' && modoExtratorAtivo && typeof cancelarMarcadorExtracao === 'function') {
            cancelarMarcadorExtracao();
        }

        if (window.getSelection) window.getSelection().removeAllRanges();

        _ativo = true;
        _ferramenta = 'pen';
        _desarmarLimparPagina();
        _atualizarCursorDinamico();
        _atualizarUI();

        // A2: dica única por sessão evita poluir o singleton de toast
        if (!_dicaAtivacaoExibida) {
            _dicaAtivacaoExibida = true;
            _deps.exibirToast('Modo desenho ativo (segure Shift p/ linha reta · Esc p/ sair).', 'info');
        }
    }

    function desativar() {
        if (!_ativo) return;
        _finalizarDesenhoAtivo(true, false);
        _desarmarLimparPagina();
        _ativo = false;
        _ferramenta = 'pen';
        _atualizarUI();
    }

    function alternar() {
        if (_ativo) desativar();
        else ativar();
    }

    function desfazer() {
        if (_undoStack.length === 0) return;
        const ultima = _undoStack.pop();

        if (ultima.tipo === 'add') {
            const lista = _tracosPorPagina.get(ultima.pageNum);
            if (lista) {
                const idx = lista.findIndex(t => t.id === ultima.strokeId);
                if (idx !== -1) lista.splice(idx, 1);
                if (lista.length === 0) _tracosPorPagina.delete(ultima.pageNum);
            }
        } else if (ultima.tipo === 'delete') {
            if (!_tracosPorPagina.has(ultima.pageNum)) _tracosPorPagina.set(ultima.pageNum, []);
            const lista = _tracosPorPagina.get(ultima.pageNum);
            const pos = Math.min(ultima.index, lista.length);
            lista.splice(pos, 0, ultima.traco);
        } else if (ultima.tipo === 'clear-page') {
            _tracosPorPagina.set(ultima.pageNum, ultima.tracos.map(t => ({
                ...t,
                points: t.points.map(pt => [pt[0], pt[1]])
            })));
        }

        _sincronizarPaginaNoDom(ultima.pageNum);
        _atualizarUI();
        _deps.salvarBackup();

        // M4: informa claramente quando o desfazer afetou outra folha fora da viewport
        const paginaAtual = window.PdfEngine ? PdfEngine.getCurrentPage() : ultima.pageNum;
        if (ultima.pageNum !== paginaAtual) {
            const label = window.PdfEngine ? PdfEngine.getDisplayLabel(ultima.pageNum) : ultima.pageNum;
            _deps.exibirToast(`Desfeito na fl. ${label}.`, 'info');
        }
    }

    function solicitarLimparPaginaAtual() {
        const pageNum = window.PdfEngine ? PdfEngine.getCurrentPage() : 0;
        const lista = _tracosPorPagina.get(pageNum);
        if (!lista || lista.length === 0) {
            _desarmarLimparPagina();
            _deps.exibirToast('Não há rabiscos na página atual para limpar.', 'info');
            return;
        }

        const label = window.PdfEngine ? PdfEngine.getDisplayLabel(pageNum) : pageNum;

        // Proteção contra rolagem entre o 1º e o 2º clique: exige confirmação na mesma folha
        if (_armingClearPage !== pageNum) {
            _desarmarLimparPagina();
            _armingClearPage = pageNum;
            const btnClear = document.getElementById('btn-drawing-clear-page');
            if (btnClear) {
                btnClear.classList.add('is-arming');
                btnClear.title = `Clique novamente para confirmar limpeza da fl. ${label}`;
            }
            _deps.exibirToast(`Clique novamente na lixeira para apagar os rabiscos da fl. ${label}.`, 'aviso');
            _armingClearTimer = setTimeout(_desarmarLimparPagina, CLEAR_ARM_TIMEOUT_MS);
            return;
        }

        _desarmarLimparPagina();
        const copiaAnterior = lista.map(t => ({ ...t, points: t.points.map(pt => [pt[0], pt[1]]) }));
        _tracosPorPagina.delete(pageNum);
        _empilharUndo({ tipo: 'clear-page', pageNum, tracos: copiaAnterior });

        _sincronizarPaginaNoDom(pageNum);
        _atualizarUI();
        _deps.salvarBackup();
        _deps.exibirToast(`Rabiscos da fl. ${label} removidos (Ctrl+Z para desfazer).`, 'sucesso');
    }

    function definirVisibilidade(exibir) {
        _ocultoVisualmente = !exibir;
        _atualizarUI();
    }

    function sincronizarVisibilidadeAba(aba) {
        if (aba !== 'leitura' && _ativo) {
            desativar();
        } else {
            _atualizarUI();
        }
    }

    function getState() {
        if (_tracosPorPagina.size === 0) return null;
        const paginas = {};
        _tracosPorPagina.forEach((lista, pageNum) => {
            if (Array.isArray(lista) && lista.length > 0) {
                paginas[String(pageNum)] = lista.map(t => ({
                    id: t.id,
                    color: t.color,
                    width: t.width,
                    pts: _codificarPontos(t.points)
                }));
            }
        });
        return Object.keys(paginas).length > 0 ? { versao: 1, paginas } : null;
    }

    function setState(dados) {
        reset();
        if (!dados || typeof dados !== 'object' || !dados.paginas || typeof dados.paginas !== 'object') {
            return;
        }

        Object.entries(dados.paginas).forEach(([pageKey, lista]) => {
            const pageNum = parseInt(pageKey, 10);
            if (!Number.isInteger(pageNum) || pageNum <= 0 || !Array.isArray(lista)) return;

            const limpos = [];
            const limiteTracos = Math.min(lista.length, MAX_STROKES_PER_PAGE);

            for (let i = 0; i < limiteTracos; i++) {
                const raw = lista[i];
                if (!raw || typeof raw !== 'object') continue;

                const pontosValidos = _decodificarPontos(raw.pts !== undefined ? raw.pts : raw.points);
                if (pontosValidos.length === 0) continue;

                const corSegura = ALLOWED_COLORS.includes(raw.color) ? raw.color : DEFAULT_COLOR;
                const tamNum = Number(raw.width);
                const tamSeguro = ALLOWED_SIZES.includes(tamNum) ? tamNum : DEFAULT_SIZE;
                const idSeguro = (typeof raw.id === 'string' && raw.id.trim()) ? raw.id.trim() : _gerarId();

                limpos.push({ id: idSeguro, color: corSegura, width: tamSeguro, points: pontosValidos });
            }

            if (limpos.length > 0) _tracosPorPagina.set(pageNum, limpos);
        });

        _atualizarUI();
        if (window.PdfEngine && typeof PdfEngine.sincronizarDesenhosGerais === 'function') {
            PdfEngine.sincronizarDesenhosGerais();
        }
    }

    function reset() {
        _finalizarDesenhoAtivo(true, false);
        _desarmarLimparPagina();

        // Preferências (_corAtual, _espessuraAtual) pertencem ao usuário e não são apagadas no reset
        _ativo = false;
        _ferramenta = 'pen';
        _ocultoVisualmente = false;
        _tracosPorPagina.clear();
        _undoStack = [];
        _atualizarUI();

        if (window.PdfEngine && typeof PdfEngine.sincronizarDesenhosGerais === 'function') {
            PdfEngine.sincronizarDesenhosGerais();
        }
    }

    return {
        init,
        ativar,
        desativar,
        alternar,
        desfazer,
        solicitarLimparPaginaAtual,
        definirVisibilidade,
        sincronizarVisibilidadeAba,
        renderizarPagina,
        isAtivo: () => _ativo,
        temDesenhos: () => _tracosPorPagina.size > 0,
        getState,
        setState,
        reset
    };
})();
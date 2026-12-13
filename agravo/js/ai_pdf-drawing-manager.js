/* ================================================
   ai_pdf-drawing-manager.js — v2.0.0
   Motor Vetorial (SVG) Unificado de Desenho Livre (PDF + Anotações — Módulo AI)
   ================================================ */
window.PdfDrawingManager = (function () {
    'use strict';

    const SVG_NS = 'http://www.w3.org/2000/svg';
    const PREFS_STORAGE_KEY = 'juris_drawing_prefs';
    const ALLOWED_COLORS = Object.freeze(['#c62828', '#1a3a5c', '#2e7d32', '#7b1fa2', '#1e293b']);
    const ALLOWED_SIZES  = Object.freeze([2.2, 4, 7]);
    const DEFAULT_COLOR  = '#c62828';
    const DEFAULT_SIZE   = 4;

    const MIN_POINT_DIST_SQ     = 6.25;  // ~2.5px durante captura
    const RDP_EPSILON           = 0.6;   // Tolerância Ramer–Douglas–Peucker
    const SHIFT_SNAP_RAD        = (4 * Math.PI) / 180; // ±4° para alinhar H/V na tela
    const MAX_POINTS            = 4000;
    const MAX_STROKES_PER_SCOPE = 800;
    const MAX_UNDO_STACK        = 40;
    const CLEAR_ARM_TIMEOUT_MS  = 3000;

    // Parâmetros da Ancoragem Híbrida Inteligente (Aba Anotações)
    const ANCHOR_EDGE_SNAP_PX     = 6;     // Margem conservadora p/ setas na moldura sem invadir gaps (10–20px)
    const REFLOW_WIDTH_TOLERANCE  = 0.15;  // ±15%: acima disso esmaece sem apagar
    const TEXT_REWRITE_LOSS_LIMIT = 0.32;  // >= 32% de perda das palavras originais -> descarte automático
    const TEXT_SIG_MIN_TOKENS     = 4;     // Piso mínimo p/ evitar falsos positivos em imagens/títulos curtos
    const TEXT_SIG_MAX_TOKENS     = 32;    // Limite compacto (~150 bytes/traço, sem texto em claro)

    const INTERNAL_SCROLLER_SELECTOR = '.preamble-body-text, .juris-scroll-fade-body, .scrollable-stack-text, .pilha-editavel-desc';
    const SEMANTIC_TEXT_SELECTOR = '.sub-text-content, .preamble-body-text, .card-texto, .pilha-editavel-desc, .audio-degravacao-text, .scrollable-stack-text, .hierarquia-titulo';

    let _ativo = false;
    let _ferramenta = 'pen'; // 'pen' | 'eraser'
    let _corAtual = DEFAULT_COLOR;
    let _espessuraAtual = DEFAULT_SIZE;
    let _ocultoPorAba = { leitura: false, historico: false };
    let _ultimaAbaConhecida = 'leitura';
    let _dicaAtivacaoExibida = false;

    let _tracosPorPagina = new Map(); // Map<pageNum, Array<{ id, color, width, points }>>
    let _tracosPorTopico = new Map(); // Map<topicoId, Array<{ id, color, width, anchor, inScroll, refW, sig, points }>>
    let _undoStacks = { leitura: [], historico: [] };
    let _desenhoEmCurso = null;

    let _armingClearKey = null;
    let _armingClearTimer = null;
    let _notesSyncRafId = null;
    let _notesAuditPending = false;
    let _notesResizeObserver = null;
    let _notesZenObserver = null;
    let _inicializado = false;

    let _deps = {
        getTopicos: () => (typeof topicos !== 'undefined' && Array.isArray(topicos) ? topicos : []),
        getActiveTabId: () => (window.TopicsManager?.getActiveTabId?.() || null),
        exibirToast: (msg, tipo) => {
            if (typeof exibirToast === 'function') exibirToast(msg, tipo);
        },
        salvarBackup: () => {
            if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
        }
    };

    /* ── Helpers de Contexto (Processo vs. Anotações) ── */

    function _obterAbaAtiva() {
        return document.body.dataset.activeTab === 'historico' ? 'historico' : 'leitura';
    }

    function _obterTopicoAtivoId() {
        return _deps.getActiveTabId ? _deps.getActiveTabId() : null;
    }

    function _obterNomeTopico(topicoId) {
        const lista = _deps.getTopicos ? _deps.getTopicos() : [];
        const alvo = lista.find(t => t && t.id === topicoId);
        return alvo?.nome || 'Tópico';
    }

    function _podeDesenharNaAba(aba = _obterAbaAtiva()) {
        if (aba === 'leitura') {
            return Boolean(window.PdfEngine && PdfEngine.getPdfDoc());
        }
        const lista = _deps.getTopicos ? _deps.getTopicos() : [];
        return lista.length > 0 && Boolean(_obterTopicoAtivoId());
    }

    function _temDesenhosNaAba(aba = _obterAbaAtiva()) {
        if (aba === 'leitura') return _tracosPorPagina.size > 0;
        const activeId = _obterTopicoAtivoId();
        if (!activeId) return false;
        const lista = _tracosPorTopico.get(activeId);
        return Boolean(lista && lista.length > 0);
    }

    /* ── Assinatura Compacta de Texto (Detecção de Reescrita sem Vazar Conteúdo) ── */

    function _extrairTextoSemantico(anchorEl) {
        if (!anchorEl) return '';
        const blocos = anchorEl.querySelectorAll(SEMANTIC_TEXT_SELECTOR);
        if (blocos.length === 0) return '';
        let texto = '';
        for (let i = 0; i < blocos.length; i++) {
            texto += ' ' + (blocos[i].textContent || '');
        }
        return texto.trim();
    }

    function _hashPalavraCurto(palavra) {
        let h = 0x811c9dc5;
        for (let i = 0; i < palavra.length; i++) {
            h ^= palavra.charCodeAt(i);
            h = Math.imul(h, 0x01000193);
        }
        return ((h >>> 0) & 0xfffff).toString(36);
    }

    function _extrairHashesTexto(texto) {
        if (!texto) return [];
        const norm = texto
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '');
        const matches = norm.match(/[a-z0-9]{3,}/g);
        if (!matches || matches.length === 0) return [];

        const vistos = new Set();
        const hashes = [];
        for (let i = 0; i < matches.length; i++) {
            const h = _hashPalavraCurto(matches[i]);
            if (!vistos.has(h)) {
                vistos.add(h);
                hashes.push(h);
            }
        }
        return hashes;
    }

    function _calcularAssinaturaTexto(anchorEl) {
        const hashes = _extrairHashesTexto(_extrairTextoSemantico(anchorEl));
        if (hashes.length < TEXT_SIG_MIN_TOKENS) return null;

        if (hashes.length <= TEXT_SIG_MAX_TOKENS) {
            return hashes.join(' ');
        }

        const passo = (hashes.length - 1) / (TEXT_SIG_MAX_TOKENS - 1);
        const amostra = [];
        for (let i = 0; i < TEXT_SIG_MAX_TOKENS; i++) {
            amostra.push(hashes[Math.round(i * passo)]);
        }
        return amostra.join(' ');
    }

    function _textoTeveReescritaRelevante(sigOriginal, anchorEl) {
        if (!sigOriginal || typeof sigOriginal !== 'string') return false;
        const tokensOrig = sigOriginal.trim().split(/\s+/).filter(Boolean);
        if (tokensOrig.length < TEXT_SIG_MIN_TOKENS) return false;

        const setAtual = new Set(_extrairHashesTexto(_extrairTextoSemantico(anchorEl)));
        if (setAtual.size === 0) return true;

        let retidos = 0;
        for (let i = 0; i < tokensOrig.length; i++) {
            if (setAtual.has(tokensOrig[i])) retidos++;
        }
        const taxaPerda = 1 - (retidos / tokensOrig.length);
        return taxaPerda >= TEXT_REWRITE_LOSS_LIMIT;
    }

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

    function _criarGrupoSvgDePontos(traco, pontosProjetados, {
        escalaTraco = 1.0,
        zenDimmed = false,
        reflowMismatch = false,
        onDarkSurface = false,
        clipPathId = null
    } = {}) {
        const d = _construirPathD(pontosProjetados);
        if (!d) return null;

        const classes = ['pdf-drawing-item'];
        if (zenDimmed) classes.push('is-zen-dimmed');
        if (reflowMismatch) classes.push('is-reflow-mismatch');

        const g = document.createElementNS(SVG_NS, 'g');
        g.setAttribute('class', classes.join(' '));
        g.dataset.strokeId = traco.id;
        if (traco.anchor) g.dataset.anchorKey = traco.anchor;
        if (clipPathId) g.setAttribute('clip-path', `url(#${clipPathId})`);

        const strokeWidthVisual = _arredondar(traco.width * escalaTraco);
        const hitWidth = Math.max(16, Math.round(strokeWidthVisual + 12));

        const hitPath = document.createElementNS(SVG_NS, 'path');
        hitPath.setAttribute('class', 'pdf-drawing-hit');
        hitPath.setAttribute('d', d);
        hitPath.setAttribute('stroke-width', String(hitWidth));
        g.appendChild(hitPath);

        // Halo vetorial leve para contraste sobre Diretrizes Globais (#274b72) e Notas Ocultas (#2d3748)
        if (onDarkSurface) {
            const haloPath = document.createElementNS(SVG_NS, 'path');
            haloPath.setAttribute('class', 'pdf-drawing-halo');
            haloPath.setAttribute('d', d);
            haloPath.setAttribute('stroke-width', String(_arredondar(strokeWidthVisual + 3)));
            g.appendChild(haloPath);
        }

        const visualPath = document.createElementNS(SVG_NS, 'path');
        visualPath.setAttribute('class', 'pdf-drawing-stroke');
        visualPath.setAttribute('d', d);
        visualPath.setAttribute('stroke', traco.color);
        visualPath.setAttribute('stroke-width', String(strokeWidthVisual));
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
            const g = _criarGrupoSvgDePontos(traco, _projetarPontosDaPagina(pageNum, traco.points), {
                escalaTraco: zoom
            });
            if (g) fragment.appendChild(g);
        });
        svgEl.appendChild(fragment);
    }

    function _sincronizarPaginaNoDom(pageNum) {
        if (window.PdfEngine && typeof PdfEngine.sincronizarDesenhosPagina === 'function') {
            PdfEngine.sincronizarDesenhosPagina(pageNum);
        }
    }

    /* ── Renderização Vetorial: Anotações (Ancoragem Híbrida + Scrollers + Auditoria DOM) ── */

    function _ehSuperficieEscura(el) {
        if (!el) return false;
        return Boolean(el.matches('.nivel-global .annotation-card') || el.closest('.is-nota-interna'));
    }

    function _elementoFocadoNoZen(anchorEl) {
        if (!anchorEl) return false;
        if (anchorEl.classList.contains('zen-focused')) return true;
        if (anchorEl.closest('.sub-annotation-item.is-zen-focused')) return true;
        const masterWrapper = anchorEl.closest('.main-card-wrapper.is-zen-focused');
        if (masterWrapper && anchorEl.parentElement === masterWrapper) {
            return !masterWrapper.querySelector('.correlated-item-wrapper .annotation-card.zen-focused');
        }
        return false;
    }

    function _distanciaPontoRetangulo(x, y, rect) {
        const dx = x < rect.left ? rect.left - x : (x > rect.right ? x - rect.right : 0);
        const dy = y < rect.top ? rect.top - y : (y > rect.bottom ? y - rect.bottom : 0);
        return Math.hypot(dx, dy);
    }

    function _localizarAncoraSobPonteiro(clientX, clientY) {
        const contentEl = document.getElementById('topics-tab-content');
        if (!contentEl) return null;

        const candidatos = contentEl.querySelectorAll('[data-draw-anchor]');
        let melhorProximo = null;
        let menorDist = ANCHOR_EDGE_SNAP_PX;

        for (let i = 0; i < candidatos.length; i++) {
            const el = candidatos[i];
            const rect = el.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) continue;

            if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
                const scrollEl = el.querySelector(INTERNAL_SCROLLER_SELECTOR);
                let inScroll = false;
                let scrollRect = null;
                if (scrollEl) {
                    const sr = scrollEl.getBoundingClientRect();
                    if (sr.width > 0 && sr.height > 0 && clientX >= sr.left && clientX <= sr.right && clientY >= sr.top && clientY <= sr.bottom) {
                        inScroll = true;
                        scrollRect = sr;
                    }
                }
                return { key: el.dataset.drawAnchor, el, rect, inScroll, scrollEl: inScroll ? scrollEl : null, scrollRect };
            }

            const dist = _distanciaPontoRetangulo(clientX, clientY, rect);
            if (dist <= menorDist) {
                menorDist = dist;
                melhorProximo = { key: el.dataset.drawAnchor, el, rect, inScroll: false, scrollEl: null, scrollRect: null };
            }
        }

        return melhorProximo;
    }

    function _encontrarScrollerInternoSobCursor(clientX, clientY) {
        const contentEl = document.getElementById('topics-tab-content');
        if (!contentEl) return null;

        const scrollers = contentEl.querySelectorAll(INTERNAL_SCROLLER_SELECTOR);
        for (let i = 0; i < scrollers.length; i++) {
            const el = scrollers[i];
            if (el.scrollHeight <= el.clientHeight + 1) continue;
            const r = el.getBoundingClientRect();
            if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
                return el;
            }
        }
        return null;
    }

    function sincronizarDesenhosAnotacoes({ auditarIntegridade = false } = {}) {
        const svgEl = document.getElementById('notes-drawing-layer');
        const defsEl = document.getElementById('notes-drawing-defs');
        const committedEl = document.getElementById('notes-drawing-committed');
        const contentEl = document.getElementById('topics-tab-content');
        if (!svgEl || !defsEl || !committedEl || !contentEl) return;

        const activeId = _obterTopicoAtivoId();
        const lista = activeId ? _tracosPorTopico.get(activeId) : null;

        if (!lista || lista.length === 0) {
            defsEl.replaceChildren();
            committedEl.replaceChildren();
            _atualizarUI();
            return;
        }

        const stageRect = svgEl.getBoundingClientRect();
        const abaVisivel = stageRect.width > 0 && stageRect.height > 0;

        const mapaAncoras = new Map();
        const isZenAtivo = contentEl.classList.contains('zen-mode-ativo');

        contentEl.querySelectorAll('[data-draw-anchor]').forEach(el => {
            const key = el.dataset.drawAnchor;
            if (!key) return;
            const rect = abaVisivel ? el.getBoundingClientRect() : null;
            const scrollEl = el.querySelector(INTERNAL_SCROLLER_SELECTOR);
            const scrollRect = (abaVisivel && scrollEl) ? scrollEl.getBoundingClientRect() : null;

            mapaAncoras.set(key, {
                el,
                rect,
                scrollEl,
                scrollRect,
                scrollTop: scrollEl ? scrollEl.scrollTop : 0,
                scrollLeft: scrollEl ? scrollEl.scrollLeft : 0,
                onDarkSurface: _ehSuperficieEscura(el),
                zenFocused: isZenAtivo ? _elementoFocadoNoZen(el) : false
            });
        });

        // Auditoria de integridade sob demanda (somente pós-renderização estável com âncoras presentes)
        if (auditarIntegridade && mapaAncoras.size > 0) {
            const descartadosPorTexto = [];
            let removeuOrfaos = false;
            const mantidos = [];

            for (let i = 0; i < lista.length; i++) {
                const traco = lista[i];
                if (!traco.anchor) {
                    mantidos.push(traco);
                    continue;
                }

                const infoAncora = mapaAncoras.get(traco.anchor);
                if (!infoAncora) {
                    removeuOrfaos = true;
                    continue;
                }

                if (traco.sig && _textoTeveReescritaRelevante(traco.sig, infoAncora.el)) {
                    descartadosPorTexto.push({ index: i, traco });
                    continue;
                }

                mantidos.push(traco);
            }

            if (removeuOrfaos || descartadosPorTexto.length > 0) {
                if (mantidos.length > 0) _tracosPorTopico.set(activeId, mantidos);
                else _tracosPorTopico.delete(activeId);

                if (descartadosPorTexto.length > 0) {
                    _empilharUndo('historico', {
                        tipo: 'auto-discard',
                        topicoId: activeId,
                        itens: descartadosPorTexto
                    });
                    const n = descartadosPorTexto.length;
                    _deps.exibirToast(
                        `${n} rabisco(s) removido(s) após edição relevante de texto (Ctrl+Z para desfazer).`,
                        'info'
                    );
                }

                _deps.salvarBackup();
            }
        }

        if (!abaVisivel) {
            _atualizarUI();
            return;
        }

        const listaAtual = _tracosPorTopico.get(activeId) || [];
        const defsFrag = document.createDocumentFragment();
        const itemsFrag = document.createDocumentFragment();
        const clipIdsPorAncora = new Map();
        let clipSeq = 0;

        listaAtual.forEach(traco => {
            let pontosProjetados;
            let zenDimmed = false;
            let reflowMismatch = false;
            let onDarkSurface = false;
            let clipPathId = null;

            if (traco.anchor) {
                const info = mapaAncoras.get(traco.anchor);
                if (!info || !info.rect || info.rect.width === 0 || info.rect.height === 0) return;

                onDarkSurface = info.onDarkSurface;
                zenDimmed = isZenAtivo && !info.zenFocused;

                const larguraBase = (traco.inScroll && info.scrollRect) ? info.scrollRect.width : info.rect.width;
                if (traco.refW > 0 && larguraBase > 0) {
                    const deltaW = Math.abs(larguraBase - traco.refW) / traco.refW;
                    reflowMismatch = deltaW > REFLOW_WIDTH_TOLERANCE;
                }

                if (traco.inScroll && info.scrollEl && info.scrollRect && info.scrollRect.width > 0 && info.scrollRect.height > 0) {
                    const offX = (info.scrollRect.left - stageRect.left) - info.scrollLeft;
                    const offY = (info.scrollRect.top - stageRect.top) - info.scrollTop;
                    pontosProjetados = traco.points.map(([rx, ry]) => [
                        _arredondar(offX + rx),
                        _arredondar(offY + ry)
                    ]);

                    const temOverflowInterno =
                        info.scrollEl.scrollHeight > info.scrollEl.clientHeight + 1 ||
                        info.scrollEl.scrollWidth > info.scrollEl.clientWidth + 1;

                    if (temOverflowInterno) {
                        if (!clipIdsPorAncora.has(traco.anchor)) {
                            const cid = `notes-clip-${clipSeq++}`;
                            const cp = document.createElementNS(SVG_NS, 'clipPath');
                            cp.setAttribute('id', cid);
                            const rectEl = document.createElementNS(SVG_NS, 'rect');
                            rectEl.setAttribute('x', String(_arredondar((info.scrollRect.left - stageRect.left) + (info.scrollEl.clientLeft || 0))));
                            rectEl.setAttribute('y', String(_arredondar((info.scrollRect.top - stageRect.top) + (info.scrollEl.clientTop || 0))));
                            rectEl.setAttribute('width', String(_arredondar(info.scrollEl.clientWidth)));
                            rectEl.setAttribute('height', String(_arredondar(info.scrollEl.clientHeight)));
                            cp.appendChild(rectEl);
                            defsFrag.appendChild(cp);
                            clipIdsPorAncora.set(traco.anchor, cid);
                        }
                        clipPathId = clipIdsPorAncora.get(traco.anchor);
                    }
                } else {
                    const offX = info.rect.left - stageRect.left;
                    const offY = info.rect.top - stageRect.top;
                    pontosProjetados = traco.points.map(([rx, ry]) => [
                        _arredondar(offX + rx),
                        _arredondar(offY + ry)
                    ]);
                }
            } else {
                pontosProjetados = traco.points;
                zenDimmed = isZenAtivo;
            }

            const g = _criarGrupoSvgDePontos(traco, pontosProjetados, {
                escalaTraco: 1.0,
                zenDimmed,
                reflowMismatch,
                onDarkSurface,
                clipPathId
            });
            if (g) itemsFrag.appendChild(g);
        });

        // Atualiza apenas defs e committed — nunca toca em #notes-drawing-preview
        defsEl.replaceChildren(defsFrag);
        committedEl.replaceChildren(itemsFrag);
        _atualizarUI();
    }

    function agendarSincronizacaoAnotacoes({ auditarIntegridade = false } = {}) {
        if (auditarIntegridade) _notesAuditPending = true;
        if (_notesSyncRafId !== null) return;
        _notesSyncRafId = requestAnimationFrame(() => {
            _notesSyncRafId = null;
            const deveAuditar = _notesAuditPending;
            _notesAuditPending = false;
            sincronizarDesenhosAnotacoes({ auditarIntegridade: deveAuditar });
        });
    }

    /* ── Hooks Determinísticos para Tópicos em Background ── */

    function removerTopico(topicoId) {
        if (!topicoId) return;
        const idStr = String(topicoId);
        _tracosPorTopico.delete(idStr);
        _undoStacks.historico = _undoStacks.historico.filter(a => a.topicoId !== idStr);
        if (_ativo && _obterAbaAtiva() === 'historico' && !_podeDesenharNaAba('historico')) {
            desativar();
        } else {
            _atualizarUI();
        }
        agendarSincronizacaoAnotacoes();
    }

    function descartarAncorasDeCartoes(topicoOrigemId, cartoesMovidos) {
        if (!topicoOrigemId || !Array.isArray(cartoesMovidos) || cartoesMovidos.length === 0) return;
        const lista = _tracosPorTopico.get(topicoOrigemId);
        if (!lista || lista.length === 0) return;

        const ancorasParaRemover = new Set();
        const prefixosParaRemover = [];

        cartoesMovidos.forEach(an => {
            if (!an || !an.uuid) return;
            ancorasParaRemover.add(`card:${an.uuid}`);
            ancorasParaRemover.add(`obice:${an.uuid}`);
            ancorasParaRemover.add(`tese:${an.uuid}`);
            prefixosParaRemover.push(
                `sub:${an.uuid}:`,
                `pilha:${an.uuid}:`,
                `sub:obice:${an.uuid}:`,
                `pilha:obice:${an.uuid}:`,
                `sub:tese:${an.uuid}:`,
                `pilha:tese:${an.uuid}:`,
                `pilha-proc:${an.uuid}:`,
                `sub:pilha-proc:${an.uuid}:`
            );
            if (Array.isArray(an.subAnotacoes)) {
                an.subAnotacoes.forEach(s => {
                    if (s?.uuid) ancorasParaRemover.add(`sub:${an.uuid}:${s.uuid}`);
                    if (s?.grupoId) ancorasParaRemover.add(`pilha:${an.uuid}:${s.grupoId}`);
                });
            }
            if (Array.isArray(an.itensCorrelacionados)) {
                an.itensCorrelacionados.forEach(ic => {
                    if (!ic) return;
                    if (ic.uuid) {
                        ancorasParaRemover.add(`card:${ic.uuid}`);
                        prefixosParaRemover.push(`sub:${ic.uuid}:`);
                    }
                    if (ic.pilhaProcId) {
                        ancorasParaRemover.add(`pilha-proc:${an.uuid}:${ic.pilhaProcId}`);
                        prefixosParaRemover.push(`sub:pilha-proc:${an.uuid}:${ic.pilhaProcId}:`);
                    }
                });
            }
        });

        const deveRemover = (anchor) => {
            if (!anchor) return false;
            if (ancorasParaRemover.has(anchor)) return true;
            for (let i = 0; i < prefixosParaRemover.length; i++) {
                if (anchor.startsWith(prefixosParaRemover[i])) return true;
            }
            return false;
        };

        const filtrados = lista.filter(t => !deveRemover(t.anchor));
        if (filtrados.length !== lista.length) {
            if (filtrados.length > 0) _tracosPorTopico.set(topicoOrigemId, filtrados);
            else _tracosPorTopico.delete(topicoOrigemId);
            _atualizarUI();
        }
    }

    /* ── UI e Estado dos Controles ── */

    function _desarmarLimpar() {
        if (_armingClearTimer !== null) {
            clearTimeout(_armingClearTimer);
            _armingClearTimer = null;
        }
        _armingClearKey = null;
        const btnClear = document.getElementById('btn-drawing-clear-page');
        if (btnClear) {
            const emHistorico = _obterAbaAtiva() === 'historico';
            btnClear.classList.remove('is-arming');
            btnClear.title = emHistorico
                ? 'Limpar rabiscos deste tópico (2 cliques para confirmar)'
                : 'Limpar rabiscos desta página (2 cliques para confirmar)';
        }
    }

    function _atualizarUI() {
        const abaAtiva = _obterAbaAtiva();
        const podeDesenhar = _podeDesenharNaAba(abaAtiva);
        const modoAtivoEfetivo = _ativo && podeDesenhar;
        const ocultoNestaAba = Boolean(_ocultoPorAba[abaAtiva]);
        const haDesenhosNestaAba = _temDesenhosNaAba(abaAtiva);

        document.body.classList.toggle('modo-desenho-ativo', modoAtivoEfetivo);
        document.body.classList.toggle('modo-desenho-borracha', modoAtivoEfetivo && _ferramenta === 'eraser');
        document.body.classList.toggle('pdf-drawings-hidden', Boolean(_ocultoPorAba.leitura));
        document.body.classList.toggle('notes-drawings-hidden', Boolean(_ocultoPorAba.historico));

        const btnSidebar = document.getElementById('btn-ferramenta-desenho');
        if (btnSidebar) {
            btnSidebar.disabled = !podeDesenhar;
            btnSidebar.classList.toggle('ativo', modoAtivoEfetivo);
            btnSidebar.classList.toggle('has-hidden-drawings', ocultoNestaAba && haDesenhosNestaAba);
            btnSidebar.setAttribute('aria-pressed', String(modoAtivoEfetivo));
            btnSidebar.title = !podeDesenhar
                ? (abaAtiva === 'leitura'
                    ? 'Desenho Livre (carregue um PDF para ativar)'
                    : 'Desenho Livre (crie um tópico para ativar)')
                : (ocultoNestaAba && haDesenhosNestaAba
                    ? 'Desenho Livre (há rabiscos ocultos nesta aba — Alt+L)'
                    : (modoAtivoEfetivo ? 'Desativar Desenho Livre (Esc ou Alt+L)' : 'Desenho Livre (Alt+L)'));
        }

        const dock = document.getElementById('pdf-drawing-dock');
        if (dock) dock.hidden = !modoAtivoEfetivo;

        const btnPen = document.getElementById('btn-drawing-pen');
        const btnEraser = document.getElementById('btn-drawing-eraser');
        if (btnPen) {
            btnPen.classList.toggle('is-active', _ferramenta === 'pen');
            btnPen.setAttribute('aria-pressed', String(_ferramenta === 'pen'));
        }
        if (btnEraser) {
            btnEraser.classList.toggle('is-active', _ferramenta === 'eraser');
            btnEraser.setAttribute('aria-pressed', String(_ferramenta === 'eraser'));
            btnEraser.title = abaAtiva === 'historico'
                ? 'Borracha por clique (clique num traço · Shift+Clique limpa todos os rabiscos do card)'
                : 'Borracha por clique (clique em um traço para apagá-lo por inteiro)';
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
        if (btnUndo) btnUndo.disabled = _undoStacks[abaAtiva].length === 0;

        const btnClear = document.getElementById('btn-drawing-clear-page');
        if (btnClear && !btnClear.classList.contains('is-arming')) {
            btnClear.title = abaAtiva === 'historico'
                ? 'Limpar rabiscos deste tópico (2 cliques para confirmar)'
                : 'Limpar rabiscos desta página (2 cliques para confirmar)';
        }

        const btnEye = document.getElementById('btn-drawing-toggle-visibility');
        if (btnEye) {
            btnEye.classList.toggle('is-active', ocultoNestaAba);
            btnEye.classList.toggle('is-hidden-state', ocultoNestaAba);
            btnEye.setAttribute('aria-pressed', String(ocultoNestaAba));
            btnEye.title = ocultoNestaAba
                ? 'Exibir rabiscos novamente nesta aba'
                : 'Ocultar temporariamente os rabiscos nesta aba';
        }

        const hiddenPill = document.getElementById('pdf-drawings-hidden-pill');
        if (hiddenPill) {
            hiddenPill.hidden = !(ocultoNestaAba && !modoAtivoEfetivo && podeDesenhar && haDesenhosNestaAba);
        }
    }

    function _empilharUndo(aba, acao) {
        const pilha = _undoStacks[aba];
        if (!pilha) return;
        pilha.push(acao);
        if (pilha.length > MAX_UNDO_STACK) pilha.shift();
    }

    function _apagarTracoPdf(pageNum, strokeId) {
        const lista = _tracosPorPagina.get(pageNum);
        if (!lista) return;
        const idx = lista.findIndex(t => t.id === strokeId);
        if (idx === -1) return;

        const [removido] = lista.splice(idx, 1);
        if (lista.length === 0) _tracosPorPagina.delete(pageNum);

        _empilharUndo('leitura', { tipo: 'delete', pageNum, index: idx, traco: removido });
        _sincronizarPaginaNoDom(pageNum);
        _atualizarUI();
        _deps.salvarBackup();
    }

    function _apagarTracoAnotacoes(topicoId, strokeId, limparCardInteiro = false) {
        const lista = _tracosPorTopico.get(topicoId);
        if (!lista) return;
        const idx = lista.findIndex(t => t.id === strokeId);
        if (idx === -1) return;

        const alvo = lista[idx];
        if (limparCardInteiro && alvo.anchor) {
            const removidos = [];
            const mantidos = [];
            for (let i = 0; i < lista.length; i++) {
                if (lista[i].anchor === alvo.anchor) removidos.push({ index: i, traco: lista[i] });
                else mantidos.push(lista[i]);
            }
            if (mantidos.length > 0) _tracosPorTopico.set(topicoId, mantidos);
            else _tracosPorTopico.delete(topicoId);

            _empilharUndo('historico', { tipo: 'clear-anchor', topicoId, itens: removidos });
            agendarSincronizacaoAnotacoes();
            _deps.salvarBackup();
            _deps.exibirToast(`${removidos.length} rabisco(s) do card removido(s) (Ctrl+Z para desfazer).`, 'sucesso');
            return;
        }

        const [removido] = lista.splice(idx, 1);
        if (lista.length === 0) _tracosPorTopico.delete(topicoId);

        _empilharUndo('historico', { tipo: 'delete', topicoId, index: idx, traco: removido });
        agendarSincronizacaoAnotacoes();
        _deps.salvarBackup();
    }

    function _atualizarPreviaEmCurso(isShift) {
        if (!_desenhoEmCurso) return;
        const { tempPath, tempHalo, pontosView, ultimoPontoView } = _desenhoEmCurso;
        const d = (isShift && pontosView.length >= 1)
            ? _construirPathD([pontosView[0], _alinharPontoRetaNaTela(pontosView[0], ultimoPontoView)])
            : _construirPathD(pontosView);
        tempPath.setAttribute('d', d);
        if (tempHalo) tempHalo.setAttribute('d', d);
    }

    function _finalizarDesenhoAtivo(cancelar = false, isShiftFinal = false) {
        if (!_desenhoEmCurso) return;
        const ctx = _desenhoEmCurso;
        _desenhoEmCurso = null;

        try {
            if (ctx.captureEl && ctx.captureEl.hasPointerCapture && ctx.captureEl.hasPointerCapture(ctx.pointerId)) {
                ctx.captureEl.releasePointerCapture(ctx.pointerId);
            }
        } catch (_) {}

        if (ctx.tempGroup && ctx.tempGroup.parentNode) ctx.tempGroup.remove();
        if (ctx.tempPath && ctx.tempPath.parentNode) ctx.tempPath.remove();
        if (cancelar || ctx.pontosArmazenados.length === 0) return;

        if (ctx.escopo === 'pdf') {
            const listaAtual = _tracosPorPagina.get(ctx.pageNum);
            if (listaAtual && listaAtual.length >= MAX_STROKES_PER_SCOPE) {
                _deps.exibirToast(`Limite de ${MAX_STROKES_PER_SCOPE} rabiscos nesta página atingido.`, 'aviso');
                return;
            }

            let pontosFinais;
            if (isShiftFinal && ctx.pontosView.length >= 1) {
                const pontaView = _alinharPontoRetaNaTela(ctx.pontosView[0], ctx.ultimoPontoView);
                const normalizar = (window.PdfEngine && typeof PdfEngine.normalizarPontoParaBase === 'function')
                    ? (x, y) => PdfEngine.normalizarPontoParaBase(ctx.pageNum, x, y)
                    : (x, y) => ({ x, y });
                const pFimBase = normalizar(pontaView[0], pontaView[1]);
                pontosFinais = [ctx.pontosArmazenados[0], [_arredondar(pFimBase.x), _arredondar(pFimBase.y)]];
            } else {
                pontosFinais = _simplificarRDP(ctx.pontosArmazenados, RDP_EPSILON);
            }

            const novoTraco = {
                id: _gerarId(),
                color: _corAtual,
                width: _espessuraAtual,
                points: pontosFinais
            };

            if (!_tracosPorPagina.has(ctx.pageNum)) _tracosPorPagina.set(ctx.pageNum, []);
            _tracosPorPagina.get(ctx.pageNum).push(novoTraco);

            _empilharUndo('leitura', { tipo: 'add', pageNum: ctx.pageNum, strokeId: novoTraco.id });
            _sincronizarPaginaNoDom(ctx.pageNum);
            _atualizarUI();
            _deps.salvarBackup();
            return;
        }

        // Escopo Anotações (Ancoragem Híbrida + Scroller + Largura + Assinatura de Texto)
        const listaAtual = _tracosPorTopico.get(ctx.topicoId);
        if (listaAtual && listaAtual.length >= MAX_STROKES_PER_SCOPE) {
            _deps.exibirToast(`Limite de ${MAX_STROKES_PER_SCOPE} rabiscos neste tópico atingido.`, 'aviso');
            return;
        }

        let pontosFinais;
        if (isShiftFinal && ctx.pontosView.length >= 1) {
            const pontaView = _alinharPontoRetaNaTela(ctx.pontosView[0], ctx.ultimoPontoView);
            const scrollX = ctx.scrollEl ? ctx.scrollEl.scrollLeft : 0;
            const scrollY = ctx.scrollEl ? ctx.scrollEl.scrollTop : 0;
            const dx = _arredondar((pontaView[0] - ctx.originOffsetX) + scrollX);
            const dy = _arredondar((pontaView[1] - ctx.originOffsetY) + scrollY);
            pontosFinais = [ctx.pontosArmazenados[0], [dx, dy]];
        } else {
            pontosFinais = _simplificarRDP(ctx.pontosArmazenados, RDP_EPSILON);
        }

        const novoTraco = {
            id: _gerarId(),
            color: _corAtual,
            width: _espessuraAtual,
            anchor: ctx.anchorKey,
            inScroll: Boolean(ctx.inScroll),
            refW: ctx.refW,
            sig: ctx.sig,
            points: pontosFinais
        };

        if (!_tracosPorTopico.has(ctx.topicoId)) _tracosPorTopico.set(ctx.topicoId, []);
        _tracosPorTopico.get(ctx.topicoId).push(novoTraco);

        _empilharUndo('historico', { tipo: 'add', topicoId: ctx.topicoId, strokeId: novoTraco.id });
        agendarSincronizacaoAnotacoes();
        _deps.salvarBackup();
    }

    /* ── Handlers de Eventos (Pointer + Dock + Teclado) ── */

    function _handlePdfPointerDown(e) {
        if (!_ativo || e.button !== 0 || _obterAbaAtiva() !== 'leitura') return;
        if (_existeModalAberto()) return;

        const pageContainer = e.target.closest('.pdf-page-container');
        if (!pageContainer || pageContainer.dataset.loaded !== 'true') return;
        const svgEl = pageContainer.querySelector(':scope > .drawingLayer');
        if (!svgEl) return;

        const pageNum = parseInt(pageContainer.dataset.pageNumber, 10);
        if (isNaN(pageNum)) return;

        _desarmarLimpar();

        if (_ferramenta === 'eraser') {
            if (_ocultoPorAba.leitura) return;
            const hitItem = e.target.closest('.pdf-drawing-item');
            if (hitItem && hitItem.dataset.strokeId) {
                e.preventDefault();
                e.stopPropagation();
                _apagarTracoPdf(pageNum, hitItem.dataset.strokeId);
            }
            return;
        }

        if (_ocultoPorAba.leitura) {
            _ocultoPorAba.leitura = false;
            _atualizarUI();
            _deps.exibirToast('Rabiscos do PDF reexibidos para o novo desenho.', 'info');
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
            escopo: 'pdf',
            pageNum,
            pageContainer,
            captureEl: svgEl,
            pointerId: e.pointerId,
            tempPath,
            tempHalo: null,
            tempGroup: null,
            pontosArmazenados: [ptCanonic],
            pontosView: [ptView],
            ultimoPontoView: ptView
        };
    }

    function _handleNotesPointerDown(e) {
        if (!_ativo || e.button !== 0 || _obterAbaAtiva() !== 'historico') return;
        if (_existeModalAberto()) return;

        const topicoId = _obterTopicoAtivoId();
        const svgEl = document.getElementById('notes-drawing-layer');
        const previewEl = document.getElementById('notes-drawing-preview');
        if (!topicoId || !svgEl || !previewEl) return;

        _desarmarLimpar();

        if (_ferramenta === 'eraser') {
            if (_ocultoPorAba.historico) return;
            const hitItem = e.target.closest('.pdf-drawing-item');
            if (hitItem && hitItem.dataset.strokeId) {
                e.preventDefault();
                e.stopPropagation();
                _apagarTracoAnotacoes(topicoId, hitItem.dataset.strokeId, e.shiftKey);
            }
            return;
        }

        if (_ocultoPorAba.historico) {
            _ocultoPorAba.historico = false;
            _atualizarUI();
            _deps.exibirToast('Rabiscos das Anotações reexibidos para o novo desenho.', 'info');
        }

        e.preventDefault();
        const stageRect = svgEl.getBoundingClientRect();
        const localX = Math.max(0, Math.min(stageRect.width, e.clientX - stageRect.left));
        const localY = Math.max(0, Math.min(stageRect.height, e.clientY - stageRect.top));

        const hit = _localizarAncoraSobPonteiro(e.clientX, e.clientY);
        const anchorKey = hit ? hit.key : null;
        const inScroll = Boolean(hit && hit.inScroll && hit.scrollEl && hit.scrollRect);
        const scrollEl = inScroll ? hit.scrollEl : null;

        const baseRect = inScroll ? hit.scrollRect : (hit ? hit.rect : null);
        const originOffsetX = baseRect ? (baseRect.left - stageRect.left) : 0;
        const originOffsetY = baseRect ? (baseRect.top - stageRect.top) : 0;
        const scrollLeft = scrollEl ? scrollEl.scrollLeft : 0;
        const scrollTop = scrollEl ? scrollEl.scrollTop : 0;

        const refW = baseRect ? Math.round(baseRect.width) : 0;
        const sig = hit ? _calcularAssinaturaTexto(hit.el) : null;
        const onDarkSurface = Boolean(hit && _ehSuperficieEscura(hit.el));

        const ptView = [_arredondar(localX), _arredondar(localY)];
        const ptStored = [
            _arredondar((localX - originOffsetX) + scrollLeft),
            _arredondar((localY - originOffsetY) + scrollTop)
        ];

        // Prévia isolada em #notes-drawing-preview (nunca destruída por sincronizações de fundo)
        const tempGroup = document.createElementNS(SVG_NS, 'g');
        let tempHalo = null;
        if (onDarkSurface) {
            tempHalo = document.createElementNS(SVG_NS, 'path');
            tempHalo.setAttribute('class', 'pdf-drawing-halo');
            tempHalo.setAttribute('stroke-width', String(_arredondar(_espessuraAtual + 3)));
            tempHalo.setAttribute('d', _construirPathD([ptView]));
            tempGroup.appendChild(tempHalo);
        }

        const tempPath = document.createElementNS(SVG_NS, 'path');
        tempPath.setAttribute('class', 'pdf-drawing-stroke');
        tempPath.setAttribute('stroke', _corAtual);
        tempPath.setAttribute('stroke-width', String(_espessuraAtual));
        tempPath.setAttribute('d', _construirPathD([ptView]));
        tempGroup.appendChild(tempPath);
        previewEl.appendChild(tempGroup);

        try { svgEl.setPointerCapture(e.pointerId); } catch (_) {}

        _desenhoEmCurso = {
            escopo: 'notes',
            topicoId,
            svgEl,
            captureEl: svgEl,
            pointerId: e.pointerId,
            tempGroup,
            tempHalo,
            tempPath,
            anchorKey,
            inScroll,
            scrollEl,
            originOffsetX,
            originOffsetY,
            refW,
            sig,
            pontosArmazenados: [ptStored],
            pontosView: [ptView],
            ultimoPontoView: ptView
        };
    }

    function _handleNotesWheel(e) {
        if (!_ativo || _obterAbaAtiva() !== 'historico') return;
        const scroller = _encontrarScrollerInternoSobCursor(e.clientX, e.clientY);
        if (!scroller) return;

        const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
        const maxScroll = scroller.scrollHeight - scroller.clientHeight;
        const indoParaBaixo = dy > 0 && scroller.scrollTop < maxScroll - 1;
        const indoParaCima = dy < 0 && scroller.scrollTop > 1;

        if (indoParaBaixo || indoParaCima) {
            e.preventDefault();
            scroller.scrollTop += dy;
        }
    }

    function _handleInternalScroll(e) {
        if (_obterAbaAtiva() !== 'historico') return;
        const alvo = e.target;
        if (!alvo || alvo.id === 'history-container') return;
        if (typeof alvo.matches === 'function' && alvo.matches(INTERNAL_SCROLLER_SELECTOR) && _temDesenhosNaAba('historico')) {
            agendarSincronizacaoAnotacoes();
        }
    }

    function _handlePointerMove(e) {
        if (!_desenhoEmCurso || e.pointerId !== _desenhoEmCurso.pointerId) return;
        if (_existeModalAberto()) {
            _finalizarDesenhoAtivo(true, false);
            return;
        }
        e.preventDefault();

        const ctx = _desenhoEmCurso;
        const coalescidos = (typeof e.getCoalescedEvents === 'function') ? e.getCoalescedEvents() : [];
        const eventos = coalescidos.length > 0 ? coalescidos : [e];
        let houveAlteracao = false;

        if (ctx.escopo === 'pdf') {
            const rect = ctx.pageContainer.getBoundingClientRect();
            const normalizar = (window.PdfEngine && typeof PdfEngine.normalizarPontoParaBase === 'function')
                ? (x, y) => PdfEngine.normalizarPontoParaBase(ctx.pageNum, x, y)
                : (x, y) => ({ x, y });

            for (let i = 0; i < eventos.length; i++) {
                const ev = eventos[i];
                const localX = Math.max(0, Math.min(rect.width, ev.clientX - rect.left));
                const localY = Math.max(0, Math.min(rect.height, ev.clientY - rect.top));
                const ptViewAtual = [_arredondar(localX), _arredondar(localY)];
                ctx.ultimoPontoView = ptViewAtual;

                if (ctx.pontosArmazenados.length >= MAX_POINTS) continue;

                const basePt = normalizar(localX, localY);
                const bx = _arredondar(basePt.x);
                const by = _arredondar(basePt.y);
                const ultimo = ctx.pontosArmazenados[ctx.pontosArmazenados.length - 1];
                const dx = bx - ultimo[0];
                const dy = by - ultimo[1];

                if ((dx * dx + dy * dy) >= MIN_POINT_DIST_SQ) {
                    ctx.pontosArmazenados.push([bx, by]);
                    ctx.pontosView.push(ptViewAtual);
                    houveAlteracao = true;
                }
            }
        } else {
            const stageRect = ctx.svgEl.getBoundingClientRect();
            const scrollX = ctx.scrollEl ? ctx.scrollEl.scrollLeft : 0;
            const scrollY = ctx.scrollEl ? ctx.scrollEl.scrollTop : 0;

            for (let i = 0; i < eventos.length; i++) {
                const ev = eventos[i];
                const localX = Math.max(0, Math.min(stageRect.width, ev.clientX - stageRect.left));
                const localY = Math.max(0, Math.min(stageRect.height, ev.clientY - stageRect.top));
                const ptViewAtual = [_arredondar(localX), _arredondar(localY)];
                ctx.ultimoPontoView = ptViewAtual;

                if (ctx.pontosArmazenados.length >= MAX_POINTS) continue;

                const rx = _arredondar((localX - ctx.originOffsetX) + scrollX);
                const ry = _arredondar((localY - ctx.originOffsetY) + scrollY);
                const ultimo = ctx.pontosArmazenados[ctx.pontosArmazenados.length - 1];
                const dx = rx - ultimo[0];
                const dy = ry - ultimo[1];

                if ((dx * dx + dy * dy) >= MIN_POINT_DIST_SQ) {
                    ctx.pontosArmazenados.push([rx, ry]);
                    ctx.pontosView.push(ptViewAtual);
                    houveAlteracao = true;
                }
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
            _desarmarLimpar();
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
            _desarmarLimpar();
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
        if (action !== 'clear-page') _desarmarLimpar();

        if (action === 'tool-pen') {
            _ferramenta = 'pen';
            _atualizarUI();
        } else if (action === 'tool-eraser') {
            _ferramenta = 'eraser';
            _atualizarUI();
        } else if (action === 'undo') {
            desfazer();
        } else if (action === 'clear-page') {
            solicitarLimparAlvoAtual();
        } else if (action === 'toggle-visibility') {
            const abaAtual = _obterAbaAtiva();
            definirVisibilidade(_ocultoPorAba[abaAtual], abaAtual);
        } else if (action === 'close') {
            desativar();
        }
    }

    function _handleKeydown(e) {
        if (e.defaultPrevented || e.isComposing) return;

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

        if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey && !e.repeat && e.code === 'KeyL') {
            if (_podeDesenharNaAba(_obterAbaAtiva())) {
                e.preventDefault();
                alternar();
            }
            return;
        }

        // Ctrl+Z na aba Anotações também permite desfazer descarte automático recente mesmo com dock fechado
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z') {
            const abaAtual = _obterAbaAtiva();
            const pilha = _undoStacks[abaAtual];
            const topo = pilha && pilha.length > 0 ? pilha[pilha.length - 1] : null;
            if (_ativo || (abaAtual === 'historico' && topo && topo.tipo === 'auto-discard')) {
                e.preventDefault();
                e.stopPropagation();
                desfazer();
            }
            return;
        }

        if (!_ativo) return;

        if (e.key === 'Escape' && !e.repeat) {
            e.preventDefault();
            e.stopPropagation();
            if (_desenhoEmCurso) _finalizarDesenhoAtivo(true, false);
            else desativar();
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

        _ultimaAbaConhecida = _obterAbaAtiva();
        _carregarPreferencias();
        _atualizarCursorDinamico();

        const wrapper = document.getElementById('pdf-wrapper');
        if (wrapper) {
            wrapper.addEventListener('pointerdown', _handlePdfPointerDown);
            wrapper.addEventListener('pointermove', _handlePointerMove);
            wrapper.addEventListener('pointerup', _handlePointerUp);
            wrapper.addEventListener('pointercancel', _handlePointerCancel);
        }

        const notesLayer = document.getElementById('notes-drawing-layer');
        if (notesLayer) {
            notesLayer.addEventListener('pointerdown', _handleNotesPointerDown);
            notesLayer.addEventListener('pointermove', _handlePointerMove);
            notesLayer.addEventListener('pointerup', _handlePointerUp);
            notesLayer.addEventListener('pointercancel', _handlePointerCancel);
            notesLayer.addEventListener('wheel', _handleNotesWheel, { passive: false });
        }

        const historyContainer = document.getElementById('history-container');
        if (historyContainer) {
            historyContainer.addEventListener('scroll', _handleInternalScroll, { capture: true, passive: true });
        }

        const topicsContent = document.getElementById('topics-tab-content');
        if (topicsContent) {
            // Sincroniza rabiscos ao término de transições verticais (transition: top 0.3s) dos Nós Elásticos no AI
            topicsContent.addEventListener('transitionend', (e) => {
                if (e.propertyName === 'top' && e.target && e.target.classList && e.target.classList.contains('sub-annotation-item')) {
                    if (_obterAbaAtiva() === 'historico' && _temDesenhosNaAba('historico')) {
                        agendarSincronizacaoAnotacoes();
                    }
                }
            }, { passive: true });

            if (typeof ResizeObserver !== 'undefined') {
                _notesResizeObserver = new ResizeObserver(() => {
                    if (_obterAbaAtiva() === 'historico' && _temDesenhosNaAba('historico')) {
                        agendarSincronizacaoAnotacoes();
                    }
                });
                _notesResizeObserver.observe(topicsContent);
            }

            // Observa subárvore com filtro estrito p/ classes Zen (detecta troca direta de card em foco)
            if (typeof MutationObserver !== 'undefined') {
                _notesZenObserver = new MutationObserver((mutations) => {
                    if (_obterAbaAtiva() !== 'historico' || !_temDesenhosNaAba('historico')) return;
                    for (let i = 0; i < mutations.length; i++) {
                        const m = mutations[i];
                        if (m.target === topicsContent) {
                            agendarSincronizacaoAnotacoes();
                            return;
                        }
                        if (topicsContent.classList.contains('zen-mode-ativo')) {
                            const cls = m.target.classList;
                            if (cls && (cls.contains('zen-focused') || cls.contains('is-zen-focused') || (m.oldValue && m.oldValue.includes('zen-focused')))) {
                                agendarSincronizacaoAnotacoes();
                                return;
                            }
                        }
                    }
                });
                _notesZenObserver.observe(topicsContent, {
                    attributes: true,
                    attributeOldValue: true,
                    attributeFilter: ['class'],
                    subtree: true
                });
            }
        }

        // Salvaguardas nativas contra perda de foco/janela durante um traço em curso
        window.addEventListener('blur', () => {
            if (_desenhoEmCurso) _finalizarDesenhoAtivo(true, false);
        });
        document.addEventListener('visibilitychange', () => {
            if (document.hidden && _desenhoEmCurso) _finalizarDesenhoAtivo(true, false);
        });

        const dock = document.getElementById('pdf-drawing-dock');
        if (dock) dock.addEventListener('click', _handleDockClick);

        document.addEventListener('keydown', _handleKeydown);
        document.addEventListener('keyup', _handleKeyup);
        _atualizarUI();
    }

    function ativar() {
        const abaAtual = _obterAbaAtiva();
        if (!_podeDesenharNaAba(abaAtual)) {
            const msg = abaAtual === 'leitura'
                ? 'Carregue um PDF antes de desenhar.'
                : 'Crie ao menos um Tópico antes de desenhar nas Anotações.';
            _deps.exibirToast(msg, 'aviso');
            return;
        }

        if (abaAtual === 'leitura') {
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
        }

        if (window.getSelection) window.getSelection().removeAllRanges();

        _ativo = true;
        _ferramenta = 'pen';
        _desarmarLimpar();
        _atualizarCursorDinamico();
        _atualizarUI();

        if (!_dicaAtivacaoExibida) {
            _dicaAtivacaoExibida = true;
            _deps.exibirToast('Modo desenho ativo (segure Shift p/ linha reta · Esc p/ sair).', 'info');
        }
    }

    function desativar() {
        if (!_ativo) return;
        _finalizarDesenhoAtivo(true, false);
        _desarmarLimpar();
        _ativo = false;
        _ferramenta = 'pen';
        _atualizarUI();
    }

    function alternar() {
        if (_ativo) desativar();
        else ativar();
    }

    function _revalidarAssinaturaAoRestaurar(traco, topicoId) {
        if (!traco.anchor) return traco;
        if (topicoId !== _obterTopicoAtivoId()) {
            return { ...traco, sig: null };
        }
        const contentEl = document.getElementById('topics-tab-content');
        if (!contentEl) return { ...traco, sig: null };
        const el = Array.from(contentEl.querySelectorAll('[data-draw-anchor]'))
            .find(n => n.dataset.drawAnchor === traco.anchor);
        if (!el) return { ...traco, sig: null };

        const baseEl = (traco.inScroll && el.querySelector(INTERNAL_SCROLLER_SELECTOR)) || el;
        const rect = baseEl.getBoundingClientRect();
        return {
            ...traco,
            refW: rect.width > 0 ? Math.round(rect.width) : traco.refW,
            sig: _calcularAssinaturaTexto(el)
        };
    }

    function desfazer() {
        const abaAtual = _obterAbaAtiva();
        const pilha = _undoStacks[abaAtual];
        if (!pilha || pilha.length === 0) return;

        const ultima = pilha.pop();

        if (abaAtual === 'leitura') {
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
                lista.splice(Math.min(ultima.index, lista.length), 0, ultima.traco);
            } else if (ultima.tipo === 'clear-page') {
                _tracosPorPagina.set(ultima.pageNum, ultima.tracos.map(t => ({
                    ...t,
                    points: t.points.map(pt => [pt[0], pt[1]])
                })));
            }

            _sincronizarPaginaNoDom(ultima.pageNum);
            _atualizarUI();
            _deps.salvarBackup();

            const paginaAtual = window.PdfEngine ? PdfEngine.getCurrentPage() : ultima.pageNum;
            if (ultima.pageNum !== paginaAtual) {
                const label = window.PdfEngine ? PdfEngine.getDisplayLabel(ultima.pageNum) : ultima.pageNum;
                _deps.exibirToast(`Desfeito na fl. ${label}.`, 'info');
            }
            return;
        }

        // Undo da aba Anotações
        if (ultima.tipo === 'add') {
            const lista = _tracosPorTopico.get(ultima.topicoId);
            if (lista) {
                const idx = lista.findIndex(t => t.id === ultima.strokeId);
                if (idx !== -1) lista.splice(idx, 1);
                if (lista.length === 0) _tracosPorTopico.delete(ultima.topicoId);
            }
        } else if (ultima.tipo === 'delete') {
            if (!_tracosPorTopico.has(ultima.topicoId)) _tracosPorTopico.set(ultima.topicoId, []);
            const lista = _tracosPorTopico.get(ultima.topicoId);
            lista.splice(Math.min(ultima.index, lista.length), 0, ultima.traco);
        } else if (ultima.tipo === 'clear-topic') {
            _tracosPorTopico.set(ultima.topicoId, ultima.tracos.map(t => ({
                ...t,
                points: t.points.map(pt => [pt[0], pt[1]])
            })));
        } else if (ultima.tipo === 'clear-anchor' || ultima.tipo === 'auto-discard') {
            if (!_tracosPorTopico.has(ultima.topicoId)) _tracosPorTopico.set(ultima.topicoId, []);
            const lista = _tracosPorTopico.get(ultima.topicoId);
            const deveRevalidar = ultima.tipo === 'auto-discard';
            ultima.itens.forEach(({ index, traco }) => {
                const restaurado = deveRevalidar ? _revalidarAssinaturaAoRestaurar(traco, ultima.topicoId) : traco;
                lista.splice(Math.min(index, lista.length), 0, restaurado);
            });
            if (deveRevalidar) {
                _deps.exibirToast(`${ultima.itens.length} rabisco(s) restaurado(s).`, 'sucesso');
            }
        }

        agendarSincronizacaoAnotacoes();
        _deps.salvarBackup();

        const topicoAtualId = _obterTopicoAtivoId();
        if (ultima.topicoId !== topicoAtualId) {
            _deps.exibirToast(`Desfeito no tópico "${_obterNomeTopico(ultima.topicoId)}".`, 'info');
        }
    }

    function solicitarLimparAlvoAtual() {
        const abaAtual = _obterAbaAtiva();

        if (abaAtual === 'leitura') {
            const pageNum = window.PdfEngine ? PdfEngine.getCurrentPage() : 0;
            const lista = _tracosPorPagina.get(pageNum);
            if (!lista || lista.length === 0) {
                _desarmarLimpar();
                _deps.exibirToast('Não há rabiscos na página atual para limpar.', 'info');
                return;
            }

            const label = window.PdfEngine ? PdfEngine.getDisplayLabel(pageNum) : pageNum;
            const chaveArm = `pdf:${pageNum}`;

            if (_armingClearKey !== chaveArm) {
                _desarmarLimpar();
                _armingClearKey = chaveArm;
                const btnClear = document.getElementById('btn-drawing-clear-page');
                if (btnClear) {
                    btnClear.classList.add('is-arming');
                    btnClear.title = `Clique novamente para confirmar limpeza da fl. ${label}`;
                }
                _deps.exibirToast(`Clique novamente na lixeira para apagar os rabiscos da fl. ${label}.`, 'aviso');
                _armingClearTimer = setTimeout(_desarmarLimpar, CLEAR_ARM_TIMEOUT_MS);
                return;
            }

            _desarmarLimpar();
            const copiaAnterior = lista.map(t => ({ ...t, points: t.points.map(pt => [pt[0], pt[1]]) }));
            _tracosPorPagina.delete(pageNum);
            _empilharUndo('leitura', { tipo: 'clear-page', pageNum, tracos: copiaAnterior });

            _sincronizarPaginaNoDom(pageNum);
            _atualizarUI();
            _deps.salvarBackup();
            _deps.exibirToast(`Rabiscos da fl. ${label} removidos (Ctrl+Z para desfazer).`, 'sucesso');
            return;
        }

        const topicoId = _obterTopicoAtivoId();
        const lista = topicoId ? _tracosPorTopico.get(topicoId) : null;
        if (!lista || lista.length === 0) {
            _desarmarLimpar();
            _deps.exibirToast('Não há rabiscos neste tópico para limpar.', 'info');
            return;
        }

        const nomeTopico = _obterNomeTopico(topicoId);
        const chaveArm = `notes:${topicoId}`;

        if (_armingClearKey !== chaveArm) {
            _desarmarLimpar();
            _armingClearKey = chaveArm;
            const btnClear = document.getElementById('btn-drawing-clear-page');
            if (btnClear) {
                btnClear.classList.add('is-arming');
                btnClear.title = `Clique novamente para confirmar limpeza de "${nomeTopico}"`;
            }
            _deps.exibirToast(`Clique novamente na lixeira para apagar os rabiscos de "${nomeTopico}".`, 'aviso');
            _armingClearTimer = setTimeout(_desarmarLimpar, CLEAR_ARM_TIMEOUT_MS);
            return;
        }

        _desarmarLimpar();
        const copiaAnterior = lista.map(t => ({ ...t, points: t.points.map(pt => [pt[0], pt[1]]) }));
        _tracosPorTopico.delete(topicoId);
        _empilharUndo('historico', { tipo: 'clear-topic', topicoId, tracos: copiaAnterior });

        agendarSincronizacaoAnotacoes();
        _deps.salvarBackup();
        _deps.exibirToast(`Rabiscos de "${nomeTopico}" removidos (Ctrl+Z para desfazer).`, 'sucesso');
    }

    function definirVisibilidade(exibir, abaAlvo = _obterAbaAtiva()) {
        const chave = abaAlvo === 'historico' ? 'historico' : 'leitura';
        _ocultoPorAba[chave] = !exibir;
        _atualizarUI();
    }

    function sincronizarVisibilidadeAba(aba) {
        const novaAba = aba === 'historico' ? 'historico' : 'leitura';
        const mudouDeAba = novaAba !== _ultimaAbaConhecida;
        _ultimaAbaConhecida = novaAba;

        // Só desativa a caneta quando o usuário realmente trocou de aba
        if (mudouDeAba && _ativo) {
            desativar();
        } else {
            if (mudouDeAba) _desarmarLimpar();
            _atualizarUI();
        }

        if (novaAba === 'historico') {
            agendarSincronizacaoAnotacoes();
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

    function getNotesState() {
        if (_tracosPorTopico.size === 0) return null;
        const topicosMap = {};
        _tracosPorTopico.forEach((lista, topicoId) => {
            if (Array.isArray(lista) && lista.length > 0) {
                topicosMap[String(topicoId)] = lista.map(t => {
                    const obj = {
                        id: t.id,
                        color: t.color,
                        width: t.width,
                        pts: _codificarPontos(t.points)
                    };
                    if (t.anchor) obj.anchor = t.anchor;
                    if (t.inScroll) obj.inScroll = true;
                    if (t.refW > 0) obj.refW = t.refW;
                    if (t.sig) obj.sig = t.sig;
                    return obj;
                });
            }
        });
        return Object.keys(topicosMap).length > 0 ? { versao: 1, topicos: topicosMap } : null;
    }

    function setState(dadosPdf, dadosAnotacoes = null) {
        reset();

        if (dadosPdf && typeof dadosPdf === 'object' && dadosPdf.paginas && typeof dadosPdf.paginas === 'object') {
            Object.entries(dadosPdf.paginas).forEach(([pageKey, lista]) => {
                const pageNum = parseInt(pageKey, 10);
                if (!Number.isInteger(pageNum) || pageNum <= 0 || !Array.isArray(lista)) return;

                const limpos = [];
                const limite = Math.min(lista.length, MAX_STROKES_PER_SCOPE);
                for (let i = 0; i < limite; i++) {
                    const raw = lista[i];
                    if (!raw || typeof raw !== 'object') continue;
                    const pontosValidos = _decodificarPontos(raw.pts !== undefined ? raw.pts : raw.points);
                    if (pontosValidos.length === 0) continue;

                    limpos.push({
                        id: (typeof raw.id === 'string' && raw.id.trim()) ? raw.id.trim() : _gerarId(),
                        color: ALLOWED_COLORS.includes(raw.color) ? raw.color : DEFAULT_COLOR,
                        width: ALLOWED_SIZES.includes(Number(raw.width)) ? Number(raw.width) : DEFAULT_SIZE,
                        points: pontosValidos
                    });
                }

                if (limpos.length > 0) _tracosPorPagina.set(pageNum, limpos);
            });
        }

        if (dadosAnotacoes && typeof dadosAnotacoes === 'object' && dadosAnotacoes.topicos && typeof dadosAnotacoes.topicos === 'object') {
            Object.entries(dadosAnotacoes.topicos).forEach(([topicoId, lista]) => {
                if (!topicoId || !Array.isArray(lista)) return;

                const limpos = [];
                const limite = Math.min(lista.length, MAX_STROKES_PER_SCOPE);
                for (let i = 0; i < limite; i++) {
                    const raw = lista[i];
                    if (!raw || typeof raw !== 'object') continue;
                    const pontosValidos = _decodificarPontos(raw.pts !== undefined ? raw.pts : raw.points);
                    if (pontosValidos.length === 0) continue;

                    const refW = Number(raw.refW);
                    limpos.push({
                        id: (typeof raw.id === 'string' && raw.id.trim()) ? raw.id.trim() : _gerarId(),
                        color: ALLOWED_COLORS.includes(raw.color) ? raw.color : DEFAULT_COLOR,
                        width: ALLOWED_SIZES.includes(Number(raw.width)) ? Number(raw.width) : DEFAULT_SIZE,
                        anchor: (typeof raw.anchor === 'string' && raw.anchor.trim()) ? raw.anchor.trim() : null,
                        inScroll: Boolean(raw.inScroll),
                        refW: (Number.isFinite(refW) && refW > 0) ? Math.round(refW) : 0,
                        sig: (typeof raw.sig === 'string' && raw.sig.trim()) ? raw.sig.trim() : null,
                        points: pontosValidos
                    });
                }

                if (limpos.length > 0) _tracosPorTopico.set(String(topicoId), limpos);
            });
        }

        _atualizarUI();
        if (window.PdfEngine && typeof PdfEngine.sincronizarDesenhosGerais === 'function') {
            PdfEngine.sincronizarDesenhosGerais();
        }
        agendarSincronizacaoAnotacoes(); // Sem auditarIntegridade aqui: aguarda renderizarFichario() concluir
    }

    function reset() {
        _finalizarDesenhoAtivo(true, false);
        _desarmarLimpar();
        if (_notesSyncRafId !== null) {
            cancelAnimationFrame(_notesSyncRafId);
            _notesSyncRafId = null;
        }
        _notesAuditPending = false;

        // Preferências (_corAtual, _espessuraAtual) pertencem ao usuário e não são apagadas no reset
        _ativo = false;
        _ferramenta = 'pen';
        _ocultoPorAba = { leitura: false, historico: false };
        _tracosPorPagina.clear();
        _tracosPorTopico.clear();
        _undoStacks = { leitura: [], historico: [] };
        _atualizarUI();

        const defsEl = document.getElementById('notes-drawing-defs');
        const committedEl = document.getElementById('notes-drawing-committed');
        const previewEl = document.getElementById('notes-drawing-preview');
        if (defsEl) defsEl.replaceChildren();
        if (committedEl) committedEl.replaceChildren();
        if (previewEl) previewEl.replaceChildren();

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
        solicitarLimparAlvoAtual,
        solicitarLimparPaginaAtual: solicitarLimparAlvoAtual, // Alias retrocompatível
        definirVisibilidade,
        sincronizarVisibilidadeAba,
        sincronizarEstadoUI: _atualizarUI,
        sincronizarDesenhosAnotacoes,
        agendarSincronizacaoAnotacoes,
        removerTopico,
        descartarAncorasDeCartoes,
        renderizarPagina,
        isAtivo: () => _ativo,
        temDesenhos: () => _tracosPorPagina.size > 0 || _tracosPorTopico.size > 0,
        getState,
        getNotesState,
        setState,
        reset
    };
})();
/* ================================================
   ed_backdrop-manager.js — v1.2.1 (ED)
   Controlador LIFO Centralizado de Backdrops e Camadas Modais
   ================================================ */
window.JurisBackdrop = (function () {
    'use strict';

    const VERSION = '1.2.1';
    const STACKED_UNDER_CLASS = 'juris-backdrop--stacked-under';
    const EXTERNAL_DIALOG_SELECTOR =
        '[role="dialog"], [role="alertdialog"], .crop-wizard-popup, .doc-modal, .safe-cut-modal';
    const BG_INERT_SELECTORS = ['.sidebar', '.main-content', '#multi-capture-dock'];
    const EXTERNAL_BACKDROP_IDS = new Set([
        'juris-prompt-backdrop',
        'favoritos-panel-backdrop',
        'shared-tools-backdrop',
        'backdrop-juris-prompts',
        'backdrop-jp-form',
        'backdrop-jp-gen',
        'backdrop-pangea-gab',
        'backdrop-pangea-view',
        'backdrop-pangea-sync'
    ]);
    const EXTERNAL_BACKDROP_PREFIXES = ['backdrop-juris-', 'backdrop-jp-', 'backdrop-pangea-'];
    const FAMILY3_BACKDROP_IDS = [
        'reading-mode-backdrop',
        'outline-view-backdrop',
        'minuta-view-backdrop'
    ];
    const ALL_BACKDROP_SELECTOR =
        '[id$="-backdrop"], .juris-backdrop, .safe-cut-backdrop, .modal-backdrop-modern, .mini-audio-backdrop';

    const stack = [];
    const boundBackdrops = new WeakSet();
    const managedModals = new WeakSet();
    let _debug = false;

    function _isExternalBackdrop(el) {
        if (!el || !el.id) return false;
        return EXTERNAL_BACKDROP_IDS.has(el.id) ||
            EXTERNAL_BACKDROP_PREFIXES.some(prefix => el.id.startsWith(prefix));
    }

    function _log(action, detail) {
        if (_debug) console.debug(`[JurisBackdrop] ${action}`, detail);
    }

    function _emitChange(action, id) {
        try {
            document.dispatchEvent(new CustomEvent('jurisbackdrop:change', {
                detail: { action, id: id || null, depth: stack.length, top: getTop() }
            }));
        } catch (_) {}
    }

    function _resolveElement(ref) {
        if (!ref) return null;
        if (ref instanceof HTMLElement) return ref;
        if (typeof ref === 'string') {
            return (ref.startsWith('#') || ref.startsWith('.'))
                ? document.querySelector(ref)
                : document.getElementById(ref);
        }
        return null;
    }

    function _readCssTokenInt(tokenName, fallback) {
        const raw = window.getComputedStyle(document.documentElement).getPropertyValue(tokenName).trim();
        const parsed = parseInt(raw, 10);
        return Number.isFinite(parsed) ? parsed : fallback;
    }

    function _readComputedZ(el, fallback) {
        if (!el) return fallback;
        const parsed = parseInt(window.getComputedStyle(el).zIndex, 10);
        return Number.isFinite(parsed) ? parsed : fallback;
    }

    /**
     * Teto dinâmico em duas faixas derivado dos Design Tokens CSS:
     * - Faixa Padrão (baseZ < --z-juris-prompt): teto em promptZ - 2 (4998; backdrop <= 4997)
     * - Faixa Elevada (baseZ >= --z-juris-prompt, Etapa 3): prioriza --z-toast-feedback (9000 no ED)
     *   antes de --z-toast (mantido em 3000 no ED para tooltips), garantindo teto acima de SafeCut (6001).
     */
    function _getCeilingForBaseZ(baseZ) {
        const promptZ = _readCssTokenInt('--z-juris-prompt', 5000);
        if (baseZ < promptZ) {
            return Math.max(promptZ - 2, baseZ + 1);
        }
        const toastFeedbackZ = _readCssTokenInt('--z-toast-feedback', 0);
        const toastLegacyZ = _readCssTokenInt('--z-toast', 0);
        const effectiveToastZ = toastFeedbackZ > promptZ
            ? toastFeedbackZ
            : (toastLegacyZ > promptZ ? toastLegacyZ : 9000);
        return Math.max(effectiveToastZ - 10, baseZ + 1);
    }

    function _detectDisplayMode(backdropEl, explicitMode) {
        if (explicitMode === 'legacy' || explicitMode === 'class') return explicitMode;
        if (
            backdropEl.classList.contains('juris-backdrop--legacy') ||
            backdropEl.id === 'wizard-backdrop' ||
            backdropEl.style.display === 'none'
        ) {
            return 'legacy';
        }
        return 'class';
    }

    function _isElementVisible(el) {
        if (!el || !el.isConnected) return false;
        const st = window.getComputedStyle(el);
        if (
            st.display === 'none' ||
            st.visibility === 'hidden' ||
            st.pointerEvents === 'none' ||
            parseFloat(st.opacity) === 0
        ) {
            return false;
        }
        return el.getClientRects().length > 0;
    }

    function _isElementFocusableAndVisible(el) {
        if (!el || !el.isConnected || el === document.body || el === document.documentElement) return false;
        if (el.disabled || el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
        if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
        return el.getClientRects().length > 0;
    }

    function _restoreFocusSafely(el) {
        if (!_isElementFocusableAndVisible(el)) return;
        try {
            el.focus({ preventScroll: true });
        } catch (_) {
            try { el.focus(); } catch (__) {}
        }
    }

    /**
     * Trava declarativamente o plano de fundo (.sidebar, .main-content, #multi-capture-dock)
     * com `inert` enquanto houver ao menos 1 modal na pilha.
     * Sempre liberado ANTES de restaurar o foco ao fechar o último modal.
     */
    function _syncBackgroundInert() {
        const shouldLock = stack.length > 0;
        BG_INERT_SELECTORS.forEach(sel => {
            const el = document.querySelector(sel);
            if (el) el.inert = shouldLock;
        });
    }

    /**
     * Detecta qualquer camada externa não gerenciada (dropdowns, JurisPrompt, Favoritos,
     * ferramentas compartilhadas ou modais Etapa 3) visivelmente acima do topo atual da pilha.
     */
    function _hasExternalOverlayAbove() {
        if (document.querySelector('.jcs-options-portal')) return true;

        const promptEl = document.getElementById('juris-prompt-backdrop');
        if (promptEl && promptEl.classList.contains('is-active')) return true;

        const favPanel = document.getElementById('favoritos-panel');
        if (favPanel && favPanel.classList.contains('is-active')) return true;

        const top = stack.length > 0 ? stack[stack.length - 1] : null;
        if (!top) return false;

        const sharedBk = document.getElementById('shared-tools-backdrop');
        if (sharedBk && _isElementVisible(sharedBk)) {
            const sharedModalZ = _readComputedZ(sharedBk, 4060) + 1;
            if (sharedModalZ >= top.appliedModalZ) return true;
        }

        const candidates = document.querySelectorAll(EXTERNAL_DIALOG_SELECTOR);
        for (let i = 0; i < candidates.length; i++) {
            const el = candidates[i];
            if (managedModals.has(el) || stack.some(e => e.modalEl === el || e.backdropEl === el ||
                (e.modalEl && (e.modalEl.contains(el) || el.contains(e.modalEl))))) {
                continue;
            }
            if (!_isElementVisible(el)) continue;

            const extZ = _readComputedZ(el, 0);
            if (extZ > top.appliedModalZ) return true;
            if (extZ === top.appliedModalZ && top.modalEl &&
                (top.modalEl.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) {
                return true;
            }
        }
        return false;
    }

    function _showBackdrop(entry) {
        const el = entry.backdropEl;
        if (!el) return;
        // Backdrops são puramente decorativos: sempre aria-hidden="true"
        el.setAttribute('aria-hidden', 'true');
        if (entry.displayMode === 'legacy') {
            el.style.display = 'block';
        }
        if (entry.visibleClass) {
            el.classList.add(entry.visibleClass);
        }
    }

    function _hideBackdrop(entry) {
        const el = entry.backdropEl;
        if (!el) return;
        el.classList.remove(STACKED_UNDER_CLASS);
        if (entry.visibleClass) {
            el.classList.remove(entry.visibleClass);
        }
        if (entry.displayMode === 'legacy') {
            el.style.display = 'none';
        }
        el.setAttribute('aria-hidden', 'true');
        el.style.zIndex = entry.prevBackdropZIndex;
    }

    function _syncStack() {
        _syncBackgroundInert();
        if (stack.length === 0) return;

        let ceilingModalZ = 0;
        const topEntry = stack[stack.length - 1];

        for (let i = 0; i < stack.length; i++) {
            const entry = stack[i];
            const isTop = (i === stack.length - 1);
            const maxZ = _getCeilingForBaseZ(entry.baseZ);

            let targetBackdropZ = entry.baseZ;
            if (i > 0 && targetBackdropZ <= ceilingModalZ) {
                targetBackdropZ = Math.min(ceilingModalZ + 1, maxZ - 1);
            }

            let targetModalZ = Math.max(entry.modalNaturalZ, targetBackdropZ + 1);
            if (targetModalZ > maxZ) {
                targetModalZ = maxZ;
                targetBackdropZ = Math.min(targetBackdropZ, maxZ - 1);
            }

            entry.appliedBackdropZ = targetBackdropZ;
            entry.appliedModalZ = targetModalZ;
            ceilingModalZ = targetModalZ;

            if (i > 0 || targetBackdropZ !== entry.baseZ) {
                entry.backdropEl.style.zIndex = String(targetBackdropZ);
            } else {
                entry.backdropEl.style.zIndex = entry.prevBackdropZIndex;
            }

            if (entry.modalEl) {
                if (i > 0 || targetModalZ !== entry.modalNaturalZ) {
                    entry.modalEl.style.zIndex = String(targetModalZ);
                } else {
                    entry.modalEl.style.zIndex = entry.prevModalZIndex;
                }
                // Desabilita foco/interação de modais enterrados na pilha
                if (!isTop && entry.modalEl !== topEntry.modalEl) {
                    entry.modalEl.inert = true;
                } else {
                    entry.modalEl.inert = false;
                }
            }

            if (!isTop && entry.backdropEl !== topEntry.backdropEl) {
                entry.backdropEl.classList.add(STACKED_UNDER_CLASS);
            }
        }

        topEntry.backdropEl.classList.remove(STACKED_UNDER_CLASS);
        _showBackdrop(topEntry);
        if (topEntry.modalEl) topEntry.modalEl.inert = false;
    }

    function _requestClose(entry, reason, force = false) {
        if (!entry || entry.closing) return;
        if (typeof entry.onClose === 'function') {
            entry.closing = true;
            try {
                entry.onClose({ reason, force, id: entry.id });
            } finally {
                entry.closing = false;
            }
        } else {
            close(entry.id, { restoreFocus: !force });
        }
    }

    function _bindBackdropClick(backdropEl) {
        if (boundBackdrops.has(backdropEl)) return;
        boundBackdrops.add(backdropEl);

        backdropEl.addEventListener('click', (e) => {
            if (e.target !== backdropEl) return;
            const topEntry = stack.length > 0 ? stack[stack.length - 1] : null;
            if (!topEntry || topEntry.backdropEl !== backdropEl) return;
            if (!topEntry.closeOnBackdropClick) return;
            if (_hasExternalOverlayAbove()) return;

            e.stopPropagation();
            _requestClose(topEntry, 'backdrop', false);
        });
    }

    // Registro IMEDIATO na avaliação do módulo (2º script na fila) garantindo
    // precedência real na fase de bolha de `document` sobre todos os consumidores.
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || e.defaultPrevented || e.repeat || e.isComposing) return;
        if (stack.length === 0) return;
        if (_hasExternalOverlayAbove()) return;

        const topEntry = stack[stack.length - 1];
        e.preventDefault();
        e.stopImmediatePropagation();

        if (!topEntry.closeOnEsc) return;
        _requestClose(topEntry, 'escape', false);
    });

    function _cancelPendingInitialFocus(entry) {
        if (!entry) return;
        if (entry._focusRaf1 !== null) { cancelAnimationFrame(entry._focusRaf1); entry._focusRaf1 = null; }
        if (entry._focusRaf2 !== null) { cancelAnimationFrame(entry._focusRaf2); entry._focusRaf2 = null; }
        if (entry._focusTimer !== null) { clearTimeout(entry._focusTimer); entry._focusTimer = null; }
    }

    function _resolveInitialFocusTarget(entry) {
        if (!entry || !entry.initialFocus) return null;
        if (typeof entry.initialFocus === 'function') {
            const res = entry.initialFocus(entry.modalEl);
            return res instanceof HTMLElement ? res : null;
        }
        if (entry.initialFocus instanceof HTMLElement) return entry.initialFocus;
        if (typeof entry.initialFocus === 'string') {
            return (entry.modalEl && entry.modalEl.querySelector(entry.initialFocus))
                || document.querySelector(entry.initialFocus);
        }
        return null;
    }

    /**
     * Foco inicial resiliente a `transition: visibility` (ex.: SafeCut / Transitar Volumes).
     * Só executa enquanto a entrada continuar sendo o topo da pilha LIFO.
     */
    function _applyInitialFocus(entry) {
        if (!entry || !entry.initialFocus) return;
        _cancelPendingInitialFocus(entry);

        const tentarFocar = (tentativa = 0) => {
            if (stack[stack.length - 1] !== entry) return;
            const target = _resolveInitialFocusTarget(entry);
            if (!target) return;

            const st = window.getComputedStyle(target);
            const visivel = st.display !== 'none'
                && st.visibility !== 'hidden'
                && target.getClientRects().length > 0;

            if (visivel && _isElementFocusableAndVisible(target)) {
                try { target.focus({ preventScroll: true }); }
                catch (_) { try { target.focus(); } catch (__) {} }
                if (document.activeElement === target) return;
            }

            if (tentativa === 0) {
                entry._focusRaf1 = requestAnimationFrame(() => {
                    entry._focusRaf1 = null;
                    entry._focusRaf2 = requestAnimationFrame(() => {
                        entry._focusRaf2 = null;
                        tentarFocar(1);
                    });
                });
            } else if (tentativa < 5) {
                entry._focusTimer = setTimeout(() => {
                    entry._focusTimer = null;
                    tentarFocar(tentativa + 1);
                }, 60);
            }
        };

        tentarFocar(0);
    }

    function open(config) {
        if (!config || !config.id) {
            console.warn('[JurisBackdrop] open() exige um "id" válido.');
            return null;
        }

        const backdropEl = _resolveElement(config.backdropEl);
        if (!backdropEl) {
            console.warn(`[JurisBackdrop] Backdrop não encontrado para "${config.id}".`);
            return null;
        }

        const modalEl = _resolveElement(config.modalEl);
        if (modalEl) managedModals.add(modalEl);
        _bindBackdropClick(backdropEl);

        const existingIdx = stack.findIndex(item => item.id === config.id);
        const existingEntry = existingIdx !== -1 ? stack.splice(existingIdx, 1)[0] : null;
        if (existingEntry) _cancelPendingInitialFocus(existingEntry);

        const backdropOwner = (existingEntry && existingEntry.backdropEl === backdropEl)
            ? existingEntry
            : stack.find(item => item.backdropEl === backdropEl);

        const modalOwner = (existingEntry && modalEl && existingEntry.modalEl === modalEl)
            ? existingEntry
            : (modalEl ? stack.find(item => item.modalEl === modalEl) : null);

        const prevBackdropZIndex = backdropOwner ? backdropOwner.prevBackdropZIndex : backdropEl.style.zIndex;
        const prevModalZIndex = modalEl
            ? (modalOwner ? modalOwner.prevModalZIndex : modalEl.style.zIndex)
            : '';

        const baseZ = Number.isFinite(config.baseZ)
            ? config.baseZ
            : (backdropOwner ? backdropOwner.baseZ : _readComputedZ(backdropEl, 4000));

        const modalNaturalZ = modalEl
            ? (modalOwner ? modalOwner.modalNaturalZ : _readComputedZ(modalEl, baseZ + 1))
            : baseZ + 1;

        const returnFocusEl = config.returnFocusEl !== undefined
            ? config.returnFocusEl
            : (existingEntry ? existingEntry.returnFocusEl : document.activeElement);

        const entry = {
            id: config.id,
            backdropEl,
            modalEl,
            onClose: typeof config.onClose === 'function' ? config.onClose : null,
            closeOnBackdropClick: config.closeOnBackdropClick !== false,
            closeOnEsc: config.closeOnEsc !== false,
            returnFocusEl: returnFocusEl || null,
            initialFocus: config.initialFocus || null,
            _focusRaf1: null,
            _focusRaf2: null,
            _focusTimer: null,
            displayMode: _detectDisplayMode(backdropEl, config.displayMode),
            visibleClass: config.visibleClass === undefined ? 'is-visible' : config.visibleClass,
            baseZ,
            modalNaturalZ,
            appliedBackdropZ: baseZ,
            appliedModalZ: modalNaturalZ,
            prevBackdropZIndex,
            prevModalZIndex,
            closing: false
        };

        if (existingEntry && existingEntry.backdropEl !== backdropEl) {
            const oldStillUsed = stack.some(item => item.backdropEl === existingEntry.backdropEl);
            if (!oldStillUsed) _hideBackdrop(existingEntry);
        }

        stack.push(entry);
        _showBackdrop(entry);
        _syncStack();
        _applyInitialFocus(entry);

        _log('open', getStack());
        _emitChange('open', entry.id);

        return {
            id: entry.id,
            zIndexBackdrop: entry.appliedBackdropZ,
            zIndexModal: entry.appliedModalZ
        };
    }

    /**
     * Troca atômica sem piscar (open destino -> close origem), herdando returnFocusEl
     * para preservar integralmente a cadeia de retorno de foco em fluxos multi-etapa.
     */
    function replace(fromId, config) {
        if (!config || !config.id) return null;
        const fromEntry = fromId ? stack.find(item => item.id === fromId) : null;
        const inheritedFocus = config.returnFocusEl !== undefined
            ? config.returnFocusEl
            : (fromEntry ? fromEntry.returnFocusEl : document.activeElement);

        const res = open({ ...config, returnFocusEl: inheritedFocus });
        if (fromEntry && fromId !== config.id) {
            close(fromId, { restoreFocus: false });
        }
        _log('replace', { fromId, toId: config.id, stack: getStack() });
        return res;
    }

    function close(id, options = {}) {
        const idx = stack.findIndex(item => item.id === id);
        if (idx === -1) return false;

        const wasTop = (idx === stack.length - 1);
        const [entry] = stack.splice(idx, 1);
        _cancelPendingInitialFocus(entry);

        if (entry.modalEl) {
            const modalStillUsed = stack.some(item => item.modalEl === entry.modalEl);
            if (!modalStillUsed) {
                entry.modalEl.style.zIndex = entry.prevModalZIndex;
                entry.modalEl.inert = false;
            }
            if (document.activeElement && entry.modalEl.contains(document.activeElement)) {
                try { document.activeElement.blur(); } catch (_) {}
            }
        }

        const backdropStillUsed = stack.some(item => item.backdropEl === entry.backdropEl);
        if (!backdropStillUsed) {
            _hideBackdrop(entry);
        }

        // _syncStack() libera background inert ANTES da restauração de foco
        _syncStack();

        if (options.restoreFocus !== false && wasTop) {
            if (stack.length === 0) {
                _restoreFocusSafely(entry.returnFocusEl);
            } else {
                const newTop = stack[stack.length - 1];
                if (_isElementFocusableAndVisible(entry.returnFocusEl) &&
                    newTop.modalEl && newTop.modalEl.contains(entry.returnFocusEl)) {
                    _restoreFocusSafely(entry.returnFocusEl);
                }
            }
        }

        _log('close', { id, stack: getStack() });
        _emitChange('close', id);
        return true;
    }

    function closeTop(reason = 'api') {
        if (stack.length === 0) return false;
        _requestClose(stack[stack.length - 1], reason, false);
        return true;
    }

    /**
     * Fecha toda a pilha executando os teardowns de negócio via onClose({ reason, force }).
     * - force = true (ex.: encerrarSessao): ignora guards de confirmação e impede reabertura de pais;
     *   se algum consumidor ainda falhar em fechar, força ocultação do modal + remoção da pilha.
     * - force = false: para imediatamente se algum modal recusar fechamento (nunca deixa modal sem fundo).
     */
    function closeAll(options = {}) {
        const reason = options.reason || 'session-end';
        const force = options.force !== false;
        let safetyCounter = stack.length + 10;

        while (stack.length > 0 && safetyCounter-- > 0) {
            const top = stack[stack.length - 1];
            const prevLen = stack.length;

            if (typeof top.onClose === 'function') {
                _requestClose(top, reason, force);
            } else {
                if (top.modalEl) {
                    if (top.visibleClass && top.modalEl.classList.contains(top.visibleClass)) {
                        top.modalEl.classList.remove(top.visibleClass);
                    } else {
                        top.modalEl.style.display = 'none';
                    }
                }
                close(top.id, { restoreFocus: false });
            }

            // Verifica se o item continuou no topo (recusou fechar ou esqueceu close())
            if (stack.length >= prevLen && stack[stack.length - 1]?.id === top.id) {
                if (!force) break;
                if (top.modalEl) {
                    if (top.visibleClass && top.modalEl.classList.contains(top.visibleClass)) {
                        top.modalEl.classList.remove(top.visibleClass);
                    } else {
                        top.modalEl.style.display = 'none';
                    }
                }
                close(top.id, { restoreFocus: false });
            }
        }
    }

    function isOpen(id) {
        if (id === undefined) return stack.length > 0;
        return stack.some(item => item.id === id);
    }

    function getTop() {
        if (stack.length === 0) return null;
        const t = stack[stack.length - 1];
        return {
            id: t.id,
            backdropId: t.backdropEl?.id || null,
            modalId: t.modalEl?.id || null,
            appliedBackdropZ: t.appliedBackdropZ,
            appliedModalZ: t.appliedModalZ,
            closeOnEsc: t.closeOnEsc,
            closeOnBackdropClick: t.closeOnBackdropClick
        };
    }

    function getStack() {
        return stack.map(item => ({
            id: item.id,
            backdropId: item.backdropEl?.id || null,
            modalId: item.modalEl?.id || null,
            appliedBackdropZ: item.appliedBackdropZ,
            appliedModalZ: item.appliedModalZ,
            closeOnEsc: item.closeOnEsc,
            closeOnBackdropClick: item.closeOnBackdropClick
        }));
    }

    function audit() {
        const issues = [];

        const backgroundInert = BG_INERT_SELECTORS.map(sel => {
            const el = document.querySelector(sel);
            return { selector: sel, found: Boolean(el), inert: Boolean(el?.inert) };
        });
        const expectedInert = stack.length > 0;
        const inertMismatch = backgroundInert.filter(b => b.found && b.inert !== expectedInert);
        if (inertMismatch.length > 0) {
            issues.push(`backgroundInert divergente (esperado=${expectedInert}): ${inertMismatch.map(i => i.selector).join(', ')}`);
        }

        const managedBackdrops = new Set(stack.map(e => e.backdropEl));
        const orphanVisibleBackdrops = [];
        const inlineOnclickBackdrops = [];

        document.querySelectorAll(ALL_BACKDROP_SELECTOR).forEach(el => {
            if (_isExternalBackdrop(el)) return;
            if (el.hasAttribute('onclick')) {
                inlineOnclickBackdrops.push(el.id || el.className);
            }
            if (_isElementVisible(el) && !managedBackdrops.has(el)) {
                orphanVisibleBackdrops.push(el.id || el.className);
            }
        });

        if (orphanVisibleBackdrops.length > 0) {
            issues.push(`Backdrops visíveis fora do stack: ${orphanVisibleBackdrops.join(', ')}`);
        }

        const inlineStyleFamily3Backdrops = [];
        FAMILY3_BACKDROP_IDS.forEach(id => {
            const el = document.getElementById(id);
            if (el && el.getAttribute('style')) {
                inlineStyleFamily3Backdrops.push(id);
            }
        });

        let zIndexOrderValid = true;
        let stackedUnderValid = true;
        let prevModalZ = -Infinity;
        const topEntry = stack.length > 0 ? stack[stack.length - 1] : null;

        stack.forEach((entry, idx) => {
            const isTop = (idx === stack.length - 1);
            const maxZ = _getCeilingForBaseZ(entry.baseZ);
            if (
                entry.appliedBackdropZ >= entry.appliedModalZ ||
                entry.appliedModalZ > maxZ ||
                entry.appliedBackdropZ <= prevModalZ
            ) {
                zIndexOrderValid = false;
                issues.push(`z-index inválido em "${entry.id}" (bk=${entry.appliedBackdropZ}, modal=${entry.appliedModalZ}, max=${maxZ})`);
            }
            prevModalZ = entry.appliedModalZ;

            const hasUnder = entry.backdropEl.classList.contains(STACKED_UNDER_CLASS);
            if (isTop && hasUnder) {
                stackedUnderValid = false;
                issues.push(`Topo "${entry.id}" possui ${STACKED_UNDER_CLASS}`);
            } else if (!isTop && entry.backdropEl !== topEntry.backdropEl && !hasUnder) {
                stackedUnderValid = false;
                issues.push(`Camada inferior "${entry.id}" sem ${STACKED_UNDER_CLASS}`);
            }
        });

        const bodyOverflowLeaked = (stack.length === 0 && document.body.style.overflow === 'hidden');
        if (bodyOverflowLeaked) {
            issues.push('document.body.style.overflow === "hidden" com stack vazio');
        }

        return {
            version: VERSION,
            ok: issues.length === 0,
            stackDepth: stack.length,
            stack: getStack(),
            backgroundInert,
            orphanVisibleBackdrops,
            inlineOnclickBackdrops,
            inlineStyleFamily3Backdrops,
            zIndexOrderValid,
            stackedUnderValid,
            bodyOverflowLeaked,
            issues
        };
    }

    return Object.freeze({
        version: VERSION,
        open,
        replace,
        close,
        closeTop,
        closeAll,
        isOpen,
        getTop,
        getStack,
        sync: _syncStack,
        audit,
        setDebug: (flag) => { _debug = Boolean(flag); },
        isDebug: () => _debug
    });
})();
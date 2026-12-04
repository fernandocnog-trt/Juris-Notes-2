/* ================================================
   backdrop-manager.js — v1.2.0
   Controlador LIFO Centralizado de Backdrops e Camadas Modais
   ================================================ */
window.JurisBackdrop = (function () {
    'use strict';

    const STACKED_UNDER_CLASS = 'juris-backdrop--stacked-under';
    const EXTERNAL_DIALOG_SELECTOR =
        '[role="dialog"], [role="alertdialog"], .crop-wizard-popup, .doc-modal, .safe-cut-modal';
    const BG_INERT_SELECTORS = ['.sidebar', '.main-content', '#multi-capture-dock', '#scroll-fab-container'];

    const stack = [];
    const boundBackdrops = new WeakSet();
    let _debug = false;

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
     * - Modais comuns (baseZ < --z-juris-prompt): teto em promptZ - 2 (4998; backdrop <= 4997)
     * - Modais elevados (baseZ >= --z-juris-prompt, Etapa 3): teto em toastZ - 10 (6990)
     */
    function _getCeilingForBaseZ(baseZ) {
        const promptZ = _readCssTokenInt('--z-juris-prompt', 5000);
        if (baseZ < promptZ) {
            return Math.max(promptZ - 2, baseZ + 1);
        }
        const toastZ = _readCssTokenInt('--z-toast', 7000);
        return Math.max(toastZ - 10, baseZ + 1);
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
        if (!el || !el.isConnected || el.inert) return false;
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
     * Detecta qualquer camada externa não gerenciada (dropdowns, JurisPrompt ou modais Etapa 3)
     * visivelmente acima do topo atual da pilha.
     */
    function _hasExternalOverlayAbove() {
        if (document.querySelector('.jcs-options-portal')) return true;

        const promptEl = document.getElementById('juris-prompt-backdrop');
        if (promptEl && promptEl.classList.contains('is-active') &&
            !stack.some(e => e.backdropEl === promptEl || e.modalEl === promptEl)) {
            return true;
        }

        const favPanel = document.getElementById('favoritos-panel');
        if (favPanel && favPanel.classList.contains('is-active') &&
            !stack.some(e => e.modalEl === favPanel || e.backdropEl === favPanel)) {
            return true;
        }

        const top = stack.length > 0 ? stack[stack.length - 1] : null;
        if (!top) return false;

        const candidates = document.querySelectorAll(EXTERNAL_DIALOG_SELECTOR);
        for (let i = 0; i < candidates.length; i++) {
            const el = candidates[i];
            if (stack.some(e => e.modalEl === el || e.backdropEl === el ||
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
        // Backdrops isolados são decorativos (aria-hidden="true").
        // Quando o backdrop envolve o próprio dialog (ex.: #juris-prompt-backdrop),
        // remove-se aria-hidden para compatibilidade máxima com leitores de tela (WAI-ARIA 1.2).
        const wrapsModal = Boolean(entry.modalEl && el.contains(entry.modalEl));
        if (wrapsModal) {
            el.removeAttribute('aria-hidden');
        } else {
            el.setAttribute('aria-hidden', 'true');
        }
        if (entry.displayMode === 'legacy') {
            el.style.display = 'block';
        }
        if (entry.visibleClass) {
            el.classList.add(entry.visibleClass);
        }
    }

    function _applyInitialFocus(entry, spec) {
        const modal = entry.modalEl;
        if (!spec || !modal || modal.contains(document.activeElement)) return;

        let alvo = spec === 'modal'
            ? modal
            : (typeof spec === 'string' ? modal.querySelector(spec) : spec);

        if (!alvo || (alvo !== modal && !_isElementFocusableAndVisible(alvo))) {
            alvo = modal;
        }
        if (alvo === modal && !modal.hasAttribute('tabindex')) {
            modal.setAttribute('tabindex', '-1');
        }
        _restoreFocusSafely(alvo);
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

            // Promoção de faixa: garante invariante visual (camada superior nunca fica abaixo da anterior)
            const effectiveBaseZ = (i > 0 && entry.baseZ <= ceilingModalZ)
                ? ceilingModalZ + 1
                : entry.baseZ;
            const maxZ = _getCeilingForBaseZ(effectiveBaseZ);

            let targetBackdropZ = Math.min(effectiveBaseZ, maxZ - 1);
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

        let pointerStartedInside = false;

        // pointerdown cobre mouse, toque e caneta de forma unificada
        backdropEl.addEventListener('pointerdown', (e) => {
            pointerStartedInside = (e.target !== backdropEl);
        });

        backdropEl.addEventListener('click', (e) => {
            const startedInside = pointerStartedInside;
            pointerStartedInside = false;

            if (e.target !== backdropEl) return;
            // Protege contra drag-select de dentro do modal sem quebrar .click() sintético de QA
            if (e.isTrusted && startedInside) return;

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
        _bindBackdropClick(backdropEl);

        const existingIdx = stack.findIndex(item => item.id === config.id);
        const existingEntry = existingIdx !== -1 ? stack.splice(existingIdx, 1)[0] : null;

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
        _applyInitialFocus(entry, config.initialFocus);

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

        const activeEl = document.activeElement;
        if (activeEl && (
            (entry.modalEl && entry.modalEl.contains(activeEl)) ||
            (entry.backdropEl && entry.backdropEl.contains(activeEl))
        )) {
            try { activeEl.blur(); } catch (_) {}
        }

        if (entry.modalEl) {
            const modalStillUsed = stack.some(item => item.modalEl === entry.modalEl);
            if (!modalStillUsed) {
                entry.modalEl.style.zIndex = entry.prevModalZIndex;
                entry.modalEl.inert = false;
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
        const managedBackdrops = new Set(stack.map(e => e.backdropEl));

        // 1. Invariante de Z-index monotônico e stacked-under
        for (let i = 0; i < stack.length; i++) {
            const cur = stack[i];
            const isTop = (i === stack.length - 1);
            if (cur.appliedBackdropZ >= cur.appliedModalZ) {
                issues.push(`[${cur.id}] appliedBackdropZ (${cur.appliedBackdropZ}) >= appliedModalZ (${cur.appliedModalZ})`);
            }
            if (i > 0 && cur.appliedBackdropZ <= stack[i - 1].appliedModalZ) {
                issues.push(`[${cur.id}] sobreposição Z com camada inferior "${stack[i - 1].id}"`);
            }
            if (!isTop && cur.backdropEl !== stack[stack.length - 1].backdropEl &&
                !cur.backdropEl.classList.contains(STACKED_UNDER_CLASS)) {
                issues.push(`[${cur.id}] backdrop inferior sem classe ${STACKED_UNDER_CLASS}`);
            }
            if (isTop && cur.backdropEl.classList.contains(STACKED_UNDER_CLASS)) {
                issues.push(`[${cur.id}] backdrop do topo marcado indevidamente como ${STACKED_UNDER_CLASS}`);
            }
            if (!isTop && cur.modalEl && cur.modalEl !== stack[stack.length - 1].modalEl && !cur.modalEl.inert) {
                issues.push(`[${cur.id}] modal enterrado sem inert=true`);
            }
        }

        // 2. Consistência do inert de fundo
        const expectedInert = stack.length > 0;
        BG_INERT_SELECTORS.forEach(sel => {
            const el = document.querySelector(sel);
            if (el && Boolean(el.inert) !== expectedInert) {
                issues.push(`BG "${sel}" com inert=${el.inert} (esperado ${expectedInert})`);
            }
        });

        // 3. Backdrops visíveis órfãos fora da pilha
        document.querySelectorAll('.juris-backdrop, .modal-backdrop-modern, .safe-cut-backdrop, .juris-prompt-backdrop, .favoritos-panel-backdrop, .mini-audio-backdrop').forEach(el => {
            if (!managedBackdrops.has(el) && _isElementVisible(el)) {
                issues.push(`Backdrop visível órfão fora da pilha: #${el.id || el.className}`);
            }
        });

        return { ok: issues.length === 0, depth: stack.length, stack: getStack(), issues };
    }

    return Object.freeze({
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
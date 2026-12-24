/* ================================================
   ai_app-core.js — v2.10.0
   ORQUESTRADOR CENTRAL E INFRAESTRUTURA DA APLICAÇÃO (AI)
   ================================================ */
window.JURIS_MODULE = 'AI';

// Utilitário para evitar Layout Thrashing e Flickering
window.RenderCycle = {
    awaitNextFrame: () => new Promise(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
    })
};

/* Helper centralizado de detecção de modais/overlays (AI + Compartilhados):
   Cobre 100% do JurisBackdrop em O(1), #shared-tools-backdrop (Juris Relatório/Prompts),
   portais DropdownManager e todos os modais externos (ex.: PangeaGAB 4051/5011). */
window.isOverlayModalAtivo = function() {
    if (window.JurisBackdrop && window.JurisBackdrop.isOpen()) return true;
    if (document.querySelector('.jcs-options-portal')) return true;

    const sharedBackdrop = document.getElementById('shared-tools-backdrop');
    if (sharedBackdrop && sharedBackdrop.style.display !== 'none' && (
        sharedBackdrop.classList.contains('is-visible') ||
        sharedBackdrop.style.display === 'block'
    )) {
        return true;
    }

    const candidatos = document.querySelectorAll('[role="dialog"], [role="alertdialog"], .doc-modal, .crop-wizard-popup, .text-edit-modal');
    for (let i = 0; i < candidatos.length; i++) {
        const el = candidatos[i];
        if (!el.isConnected || el.hidden || el.getAttribute('aria-hidden') === 'true') continue;
        if (el.closest('[hidden], [aria-hidden="true"]')) continue;
        const st = window.getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) continue;
        if (el.getClientRects().length === 0) continue;
        return true;
    }
    return false;
};

/* ================================================
   MÓDULO DA SPLASH SCREEN (GERENCIADOR DE ESTADO E EVENT LOOP)
   ================================================ */
window.SplashScreenManager = (function() {
    let splashEl = null;
    let textEl = null;
    const DEFAULT_TEXT = "Organizar ideias. Fazer justiça.";
    const SPLASH_FADE_CLEAR_MS = 320; // Ponto do fade-out de 480ms em que o cabeçalho já está nítido
    let initialLoadPromise = null;
    let _hideStartedAt = 0;
    const _pendingExitEntries = new Set();

    function init() {
        splashEl = document.getElementById('juris-splash');
        textEl = document.getElementById('splash-dynamic-text');
        initialLoadPromise = new Promise(resolve => setTimeout(resolve, 1500));
    }

    function _dispararSaidaPendente(delayMs) {
        if (_pendingExitEntries.size === 0) return;
        const entradas = Array.from(_pendingExitEntries);
        _pendingExitEntries.clear();
        entradas.forEach(entry => {
            if (entry.cancelled) return;
            entry.timerId = setTimeout(() => {
                entry.timerId = null;
                if (!entry.cancelled) entry.cb();
            }, delayMs);
        });
    }

    async function showWithYield(mensagem = DEFAULT_TEXT) {
        if (!splashEl) return;
        _hideStartedAt = 0;
        if (textEl) textEl.textContent = mensagem;
        splashEl.classList.remove('is-hidden');
        return new Promise(resolve => {
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    setTimeout(resolve, 50);
                });
            });
        });
    }

    function hide() {
        if (!splashEl) return;
        const estavaAberta = !splashEl.classList.contains('is-hidden');
        splashEl.classList.add('is-hidden');
        if (estavaAberta) {
            _hideStartedAt = performance.now();
            _dispararSaidaPendente(240);
        }
    }

    async function hideInitialLoad() {
        if (initialLoadPromise) await initialLoadPromise;
        hide();
    }

    /**
     * Executa `cb` somente quando a splash não estiver mais encobrindo a interface
     * (cobre splash aberta, fade-out em curso de 480ms e splash já oculta).
     * Retorna uma função `cancel()` para abortar a execução se o estado mudar antes.
     */
    function aguardarSaidaVisual(cb) {
        const entry = { cb, cancelled: false, timerId: null, rafId: null };
        const cancel = () => {
            entry.cancelled = true;
            _pendingExitEntries.delete(entry);
            if (entry.timerId !== null) clearTimeout(entry.timerId);
            if (entry.rafId !== null) cancelAnimationFrame(entry.rafId);
        };

        const prefereSemAnimacao = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (!splashEl || prefereSemAnimacao) {
            cb();
            return cancel;
        }

        const estaAberta = !splashEl.classList.contains('is-hidden');
        if (estaAberta) {
            _pendingExitEntries.add(entry);
            return cancel;
        }

        const decorrido = _hideStartedAt > 0 ? (performance.now() - _hideStartedAt) : SPLASH_FADE_CLEAR_MS;
        const restante = Math.max(0, Math.round(SPLASH_FADE_CLEAR_MS - decorrido));

        if (restante > 16) {
            entry.timerId = setTimeout(() => {
                entry.timerId = null;
                if (!entry.cancelled) cb();
            }, restante);
        } else {
            entry.rafId = requestAnimationFrame(() => {
                entry.rafId = null;
                if (!entry.cancelled) cb();
            });
        }
        return cancel;
    }

    return { init, showWithYield, hide, hideInitialLoad, aguardarSaidaVisual };
})();

/* ================================================
   JURIS PROMPT: MOTOR UNIVERSAL DE INPUT (V2 - Produção)
   ================================================ */
window.JurisPrompt = (function() {
    let _resolvePromise = null;
    let _isBusy = false;
    let _elementos = {};
    let _closeTimer = null;

    function _cacheDOM() {
        if (_elementos.backdrop) return true;
        const backdrop = document.getElementById('juris-prompt-backdrop');
        if (!backdrop) return false;

        _elementos = {
            backdrop: backdrop,
            modal: document.getElementById('juris-prompt-modal'),
            title: document.getElementById('juris-prompt-title-text'),
            message: document.getElementById('juris-prompt-message'),
            input: document.getElementById('juris-prompt-input')
        };
        return true;
    }

    function _existeDialogoExternoAcimaDe(zAtual) {
        const candidatos = document.querySelectorAll('[role="dialog"], [role="alertdialog"], .doc-modal, .crop-wizard-popup');
        for (let i = 0; i < candidatos.length; i++) {
            const el = candidatos[i];
            if (el === _elementos.backdrop || el === _elementos.modal || (_elementos.backdrop && _elementos.backdrop.contains(el))) continue;
            if (!el.isConnected || el.hidden || el.getAttribute('aria-hidden') === 'true') continue;
            if (el.closest('[hidden], [aria-hidden="true"]')) continue;
            const st = window.getComputedStyle(el);
            if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) continue;
            if (el.getClientRects().length === 0) continue;
            const extZ = parseInt(st.zIndex, 10) || 0;
            if (extZ > zAtual) return true;
        }
        return false;
    }

    function _handleKeydown(e) {
        if (e.isComposing) return;

        // Se outro modal do JurisBackdrop foi empilhado acima do JurisPrompt, delega ao topo LIFO
        if (window.JurisBackdrop && window.JurisBackdrop.isOpen()) {
            const top = window.JurisBackdrop.getTop();
            if (top && top.id !== 'juris-prompt') return;
        }

        // Se existir diálogo externo com z-index superior (ex.: PangeaGAB #modal-pangea-view/sync em 5011), delega
        const zPrompt = parseInt(window.getComputedStyle(_elementos.backdrop).zIndex, 10) || 5000;
        if (_existeDialogoExternoAcimaDe(zPrompt)) return;

        if (e.key === 'Escape') {
            if (e.repeat) return;
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            _fechar(null);
        } else if (e.key === 'Enter') {
            e.preventDefault();
            _fechar(_elementos.input.value);
        } else if (e.key === 'Tab') {
            _trapFocus(e);
        }
    }

    function _handleClick(e) {
        const action = e.target.closest('[data-action]')?.dataset.action;
        if (action === 'cancel') {
            _fechar(null);
        } else if (action === 'confirm') {
            _fechar(_elementos.input.value);
        }
    }

    function _trapFocus(e) {
        const focusables = _elementos.modal.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];

        if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
        }
    }

    function ask(titulo, mensagem, placeholder = '', valorInicial = '') {
        return new Promise((resolve) => {
            if (_isBusy) {
                console.warn('[JurisPrompt] Requisição ignorada: Prompt já está em uso.');
                return resolve(null);
            }
            if (!_cacheDOM()) {
                console.error('[JurisPrompt] Elementos ausentes no DOM.');
                return resolve(null);
            }

            if (_closeTimer !== null) {
                clearTimeout(_closeTimer);
                _closeTimer = null;
            }

            _isBusy = true;
            _resolvePromise = resolve;

            _elementos.title.innerHTML = titulo;
            _elementos.message.textContent = mensagem;
            _elementos.input.placeholder = placeholder;
            _elementos.input.value = valorInicial || '';

            _elementos.backdrop.addEventListener('click', _handleClick);
            // Mantido em captura (blindado por topo LIFO e z-index externo) pois módulos do Passo 1 registram Escape em bolha antes do JurisBackdrop
            document.addEventListener('keydown', _handleKeydown, true);

            if (window.JurisBackdrop) {
                window.JurisBackdrop.open({
                    id: 'juris-prompt',
                    backdropEl: _elementos.backdrop,
                    modalEl: _elementos.modal,
                    isWrapper: true,
                    displayMode: 'class',
                    visibleClass: 'is-active',
                    closeOnBackdropClick: true,
                    closeOnEsc: false,
                    onClose: ({ force }) => _fechar(null, { force })
                });
            } else {
                _elementos.backdrop.removeAttribute('aria-hidden');
                _elementos.backdrop.classList.add('is-active');
            }

            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    if (_isBusy) {
                        _elementos.input.focus();
                        _elementos.input.select();
                    }
                });
            });
        });
    }

    function _fechar(valor, opcoes = {}) {
        if (!_isBusy) return;
        const force = Boolean(opcoes && opcoes.force);

        _elementos.backdrop.removeEventListener('click', _handleClick);
        document.removeEventListener('keydown', _handleKeydown, true);
        _isBusy = false;

        if (window.JurisBackdrop) {
            window.JurisBackdrop.close('juris-prompt', { restoreFocus: !force });
        } else {
            _elementos.backdrop.classList.remove('is-active');
            _elementos.backdrop.setAttribute('aria-hidden', 'true');
        }

        const finalizar = () => {
            _closeTimer = null;
            if (_resolvePromise) {
                const resolver = _resolvePromise;
                _resolvePromise = null;
                resolver(valor);
            }
        };

        if (force) {
            finalizar();
        } else {
            _closeTimer = setTimeout(finalizar, 300);
        }
    }

    return { ask };
})();

/* ================================================
   ESTADO GLOBAL DA APLICAÇÃO (ORQUESTRADOR)
   ================================================ */
let topicos              = [];     
let modoRetomada         = false;  
let _encerrarTimer       = null;   
let _encerrarConfirmando = false;  
let _sessaoPossuiAudio   = false;  

let _tempHighlightState = {
    rects: null,
    paginaFisica: null
};

/* ================================================
   CARTUCHO DO NÚMERO DO PROCESSO (SINGLE LISTENER + SSOT)
   ================================================ */
let _numeroProcessoCurto = '';
let _processoCopiedTimer = null;
let _cancelarRevelacaoCartucho = null;

/** Fonte única de verdade para módulos externos consultarem o número curto do processo. */
window.getNumeroProcessoCurto = function() {
    return _numeroProcessoCurto;
};

function _copiarTextoAreaTransferencia(texto) {
    if (navigator.clipboard && window.isSecureContext) {
        return navigator.clipboard.writeText(texto);
    }
    return new Promise((resolve, reject) => {
        const textArea = document.createElement('textarea');
        textArea.value = texto;
        textArea.style.position = 'fixed';
        textArea.style.opacity = '0';
        document.body.appendChild(textArea);
        textArea.focus();
        textArea.select();
        const executou = document.execCommand('copy');
        document.body.removeChild(textArea);
        if (executou) resolve();
        else reject(new Error('Comando legado de cópia falhou'));
    });
}

function inicializarCartuchoProcesso() {
    const btnNumero = document.getElementById('tag-numero-processo');
    if (!btnNumero || btnNumero.dataset.bound === 'true') return;
    btnNumero.dataset.bound = 'true';

    // Botão irmão de #tab-leitura: Enter/Espaço disparam click nativamente
    // e o clique nunca atinge #tab-leitura (sem necessidade de stopPropagation).
    btnNumero.addEventListener('click', async () => {
        const numero = _numeroProcessoCurto || btnNumero.dataset.numero || '';
        if (!numero) return;

        try {
            await _copiarTextoAreaTransferencia(numero);
            btnNumero.classList.add('is-copied');

            const liveRegion = document.getElementById('tab-copy-live-region');
            if (liveRegion) {
                liveRegion.textContent = '';
                requestAnimationFrame(() => {
                    liveRegion.textContent = `Número do processo ${numero} copiado.`;
                });
            }

            clearTimeout(_processoCopiedTimer);
            _processoCopiedTimer = setTimeout(() => {
                btnNumero.classList.remove('is-copied');
            }, 1600);

            exibirToast(`Processo ${numero} copiado!`, 'sucesso');
        } catch (err) {
            console.warn('[AppCore-AI] Erro no Clipboard API:', err);
            exibirToast('Seu navegador bloqueou a cópia. Copie manualmente.', 'erro');
        }
    });
}

function definirNumeroProcesso(numeroCurto) {
    const numero = typeof numeroCurto === 'string' ? numeroCurto.trim() : '';
    if (!numero) {
        limparNumeroProcesso();
        return;
    }

    const btnNumero = document.getElementById('tag-numero-processo');
    const valorEl = document.getElementById('tag-numero-processo-valor');
    const cartucho = document.getElementById('cartridge-processo');
    const track = document.getElementById('cartridge-processo-track');

    _numeroProcessoCurto = numero;
    if (!btnNumero) return;

    clearTimeout(_processoCopiedTimer);
    if (_cancelarRevelacaoCartucho) {
        _cancelarRevelacaoCartucho();
        _cancelarRevelacaoCartucho = null;
    }

    const jaEstavaExpandido = Boolean(cartucho && cartucho.classList.contains('has-meta'));

    // Popula o dado e remove hidden imediatamente para manter SSOT e DOM sincronizados
    if (valorEl) valorEl.textContent = numero;
    btnNumero.dataset.numero = numero;
    btnNumero.classList.remove('is-copied');
    btnNumero.title = `Clique para copiar ${numero} (sem sair da aba atual)`;
    btnNumero.setAttribute('aria-label', `Copiar número do processo ${numero}`);
    btnNumero.hidden = false;
    btnNumero.style.display = 'inline-flex';
    if (track) track.inert = false;

    if (!cartucho) return;

    if (jaEstavaExpandido) {
        cartucho.classList.add('has-meta');
        return;
    }

    // Expande 0fr -> 1fr somente quando a splash já liberou a visualização da barra superior
    _cancelarRevelacaoCartucho = SplashScreenManager.aguardarSaidaVisual(() => {
        _cancelarRevelacaoCartucho = null;
        if (_numeroProcessoCurto === numero) {
            cartucho.classList.add('has-meta');
        }
    });
}

function limparNumeroProcesso() {
    _numeroProcessoCurto = '';
    clearTimeout(_processoCopiedTimer);
    if (_cancelarRevelacaoCartucho) {
        _cancelarRevelacaoCartucho();
        _cancelarRevelacaoCartucho = null;
    }

    const btnNumero = document.getElementById('tag-numero-processo');
    const valorEl = document.getElementById('tag-numero-processo-valor');
    const cartucho = document.getElementById('cartridge-processo');
    const track = document.getElementById('cartridge-processo-track');

    if (cartucho) cartucho.classList.remove('has-meta');
    if (track) track.inert = true;
    if (valorEl) valorEl.textContent = '';

    if (btnNumero) {
        delete btnNumero.dataset.numero;
        btnNumero.classList.remove('is-copied');
        btnNumero.hidden = true;
        btnNumero.style.display = 'none';
    }
}

/* ================================================
   MÓDULO INDICADOR DO TÓPICO ATIVO NA ABA INATIVA (PROCESSO ↔ ANOTAÇÕES — AI)
   (Exibe cor do tópico e tooltip instantâneo no cartucho da aba inativa)
   ================================================ */
window.AbaAnotacoesIndicator = (function() {
    'use strict';

    const MARGEM_VIEWPORT = 12;
    const GAP_VERTICAL = 10;
    const MARGEM_SETA = 14;
    const ARIA_LABEL_HISTORICO_FALLBACK = 'Anotações — Agravo de Instrumento';

    let _initialized = false;
    let _domCached = false;
    let _visivel = false;
    let _tabKeyVisivel = null;
    let _topicoAtivo = null;
    let _rafId = null;
    let _alvos = {};
    let _els = {};

    function _resolverAlvo(tabKey, btnId, cartridgeId, ariaBaseFallback, preservarAttrPadrao, copyBtnId = null) {
        const btn = document.getElementById(btnId);
        const cartucho = document.getElementById(cartridgeId);
        const slot = btn?.closest('.tab-slot')
            || document.querySelector(`.tab-slot[data-tab="${tabKey}"]`);
        if (!btn || !cartucho || !slot) return null;

        const attrInicial = preservarAttrPadrao
            ? ((btn.getAttribute('aria-label') || '').trim() || ariaBaseFallback)
            : null;

        return {
            tabKey,
            btn,
            cartucho,
            slot,
            label: btn.querySelector('.tab-cartridge__label') || null,
            copyBtn: copyBtnId ? document.getElementById(copyBtnId) : null,
            ariaBase: attrInicial || ariaBaseFallback,
            ariaPadraoAttr: attrInicial
        };
    }

    function _cacheDOM() {
        if (_domCached) return true;

        const alvos = {};
        const leitura = _resolverAlvo('leitura', 'tab-leitura', 'cartridge-processo', 'Processo', false, 'tag-numero-processo');
        const historico = _resolverAlvo('historico', 'tab-historico', 'cartridge-anotacoes', ARIA_LABEL_HISTORICO_FALLBACK, true);

        if (leitura) alvos.leitura = leitura;
        if (historico) alvos.historico = historico;

        if (Object.keys(alvos).length === 0) return false;

        _alvos = alvos;
        _els = {
            tooltip: document.getElementById('tab-topic-tooltip'),
            dotEl: document.getElementById('tab-topic-tooltip-dot'),
            nameEl: document.getElementById('tab-topic-tooltip-name')
        };
        _domCached = true;
        return true;
    }

    function _cancelarFramePendente() {
        if (_rafId !== null) {
            cancelAnimationFrame(_rafId);
            _rafId = null;
        }
    }

    function _haOverlayRapido() {
        if (window.JurisBackdrop && typeof window.JurisBackdrop.isOpen === 'function' && window.JurisBackdrop.isOpen()) {
            return true;
        }
        const sharedBackdrop = document.getElementById('shared-tools-backdrop');
        if (sharedBackdrop && sharedBackdrop.style.display !== 'none' && (
            sharedBackdrop.classList.contains('is-visible') ||
            sharedBackdrop.style.display === 'block'
        )) {
            return true;
        }
        return false;
    }

    function _limparAriaDescribedBy(excetoTabKey = null) {
        Object.values(_alvos).forEach(alvo => {
            if (alvo.tabKey === excetoTabKey) return;
            if (alvo.btn.hasAttribute('aria-describedby')) {
                alvo.btn.removeAttribute('aria-describedby');
            }
        });
    }

    function ocultar() {
        _cancelarFramePendente();
        if (!_visivel) return;
        _visivel = false;
        _tabKeyVisivel = null;

        if (_els.tooltip) {
            _els.tooltip.classList.remove('is-visible');
            _els.tooltip.setAttribute('aria-hidden', 'true');
        }
        _limparAriaDescribedBy();
    }

    /**
     * Posiciona e exibe o tooltip em um único requestAnimationFrame (padrão FastDOM):
     * 1. Bloco Read: valida overlays (via isOverlayModalAtivo) e mede geometria sem escritas prévias.
     * 2. Bloco Write: aplica coordenadas calculadas e revela o elemento.
     */
    function _agendarExibicao(tabKey) {
        if (!_initialized && !_cacheDOM()) return;
        const abaAtiva = document.body.dataset.activeTab || 'leitura';
        if (!tabKey || tabKey === abaAtiva) return;
        if (_haOverlayRapido()) return;
        const alvo = _alvos[tabKey];
        if (!alvo || !_topicoAtivo || !_topicoAtivo.nome || !_els.tooltip) return;

        _cancelarFramePendente();
        _rafId = requestAnimationFrame(() => {
            _rafId = null;
            const abaAtual = document.body.dataset.activeTab || 'leitura';
            if (tabKey === abaAtual) return;
            if (typeof window.isOverlayModalAtivo === 'function' ? window.isOverlayModalAtivo() : _haOverlayRapido()) return;
            if (alvo.copyBtn && alvo.copyBtn.matches(':hover')) return;
            if (!_topicoAtivo || !_topicoAtivo.nome || !_els.tooltip) return;

            // FASE 1 — LEITURAS GEOMÉTRICAS (layout limpo; texto já atualizado em atualizar())
            const cartuchoRect = alvo.cartucho.getBoundingClientRect();
            const anchorRect = alvo.label
                ? alvo.label.getBoundingClientRect()
                : cartuchoRect;
            const tipWidth = _els.tooltip.offsetWidth;
            const viewportWidth = window.innerWidth;

            if (cartuchoRect.width === 0 || tipWidth === 0) return;

            const anchorCenterX = anchorRect.left + (anchorRect.width / 2);
            const left = Math.max(
                MARGEM_VIEWPORT,
                Math.min(anchorCenterX - (tipWidth / 2), viewportWidth - tipWidth - MARGEM_VIEWPORT)
            );
            const top = cartuchoRect.bottom + GAP_VERTICAL;
            const arrowLeft = Math.max(MARGEM_SETA, Math.min(anchorCenterX - left, tipWidth - MARGEM_SETA));

            // FASE 2 — ESCRITAS EM LOTE
            _els.tooltip.style.left = `${Math.round(left)}px`;
            _els.tooltip.style.top = `${Math.round(top)}px`;
            _els.tooltip.style.setProperty('--tooltip-arrow-left', `${Math.round(arrowLeft)}px`);
            _els.tooltip.classList.add('is-visible');
            _els.tooltip.setAttribute('aria-hidden', 'false');
            _limparAriaDescribedBy(tabKey);
            alvo.btn.setAttribute('aria-describedby', 'tab-topic-tooltip');
            _visivel = true;
            _tabKeyVisivel = tabKey;
        });
    }

    function _handleKeydown(e) {
        if (e.key === 'Escape' && (_visivel || _rafId !== null)) {
            ocultar();
        }
    }

    function init() {
        if (_initialized || !_cacheDOM()) return;
        _initialized = true;

        Object.entries(_alvos).forEach(([tabKey, alvo]) => {
            alvo.slot.addEventListener('pointerenter', (e) => {
                if (e.pointerType === 'touch') return;
                if (alvo.copyBtn && (alvo.copyBtn.matches(':hover') || (e.target instanceof Node && alvo.copyBtn.contains(e.target)))) {
                    return;
                }
                _agendarExibicao(tabKey);
            });

            alvo.slot.addEventListener('pointerleave', ocultar);

            // Handoff limpo com o botão copiável do número do processo (#tag-numero-processo)
            if (alvo.copyBtn) {
                alvo.copyBtn.addEventListener('pointerenter', ocultar);
                alvo.copyBtn.addEventListener('pointerleave', (e) => {
                    if (e.pointerType === 'touch') return;
                    if (e.relatedTarget instanceof Node && alvo.slot.contains(e.relatedTarget)) {
                        _agendarExibicao(tabKey);
                    }
                });
            }

            alvo.btn.addEventListener('focus', () => {
                if (alvo.btn.matches(':focus-visible')) {
                    _agendarExibicao(tabKey);
                }
            });

            alvo.btn.addEventListener('blur', ocultar);
        });

        // Listeners passivos de descarte: garantem que o tooltip nunca fique flutuando fora de contexto
        document.addEventListener('scroll', ocultar, { capture: true, passive: true });
        document.addEventListener('pointerdown', ocultar, { capture: true, passive: true });
        document.addEventListener('keydown', _handleKeydown, { passive: true });
        window.addEventListener('resize', ocultar, { passive: true });
        window.addEventListener('blur', ocultar);
    }

    function reset() {
        if (!_initialized && !_cacheDOM()) return;

        _topicoAtivo = null;
        Object.values(_alvos).forEach(alvo => {
            alvo.cartucho.classList.remove('has-active-topic');
            alvo.cartucho.style.removeProperty('--active-topic-bg');
            alvo.cartucho.style.removeProperty('--active-topic-fg');
            if (alvo.ariaPadraoAttr !== null) {
                alvo.btn.setAttribute('aria-label', alvo.ariaPadraoAttr);
            } else {
                alvo.btn.removeAttribute('aria-label');
            }
        });

        if (_els.nameEl) _els.nameEl.textContent = '';
        ocultar();
    }

    function atualizar(topicoAtivo) {
        if (!_initialized && !_cacheDOM()) return;

        if (!topicoAtivo || !topicoAtivo.cor) {
            reset();
            return;
        }

        const nomeLimpo = String(topicoAtivo.nome || '').trim();
        const corTexto = (window.TopicsManager && typeof TopicsManager.obterCorContraste === 'function')
            ? TopicsManager.obterCorContraste(topicoAtivo.cor)
            : '#1a1a1a';

        _topicoAtivo = {
            id: topicoAtivo.id,
            nome: nomeLimpo,
            cor: topicoAtivo.cor
        };

        // Atualiza ambos os cartuchos e o conteúdo do tooltip antecipadamente (fora do hover);
        // o CSS (.tab-slot:not(:has(.tab-btn.active))) decide declarativamente qual aba recebe a cor.
        Object.values(_alvos).forEach(alvo => {
            alvo.cartucho.style.setProperty('--active-topic-bg', topicoAtivo.cor);
            alvo.cartucho.style.setProperty('--active-topic-fg', corTexto);
            alvo.cartucho.classList.add('has-active-topic');

            if (nomeLimpo) {
                alvo.btn.setAttribute('aria-label', `${alvo.ariaBase} (Tópico ativo: ${nomeLimpo})`);
            } else if (alvo.ariaPadraoAttr !== null) {
                alvo.btn.setAttribute('aria-label', alvo.ariaPadraoAttr);
            } else {
                alvo.btn.removeAttribute('aria-label');
            }
        });

        if (_els.nameEl) _els.nameEl.textContent = nomeLimpo;
        if (_els.dotEl) _els.dotEl.style.backgroundColor = topicoAtivo.cor;

        if (!nomeLimpo) {
            ocultar();
        } else if (_visivel && _tabKeyVisivel) {
            // Se o tooltip já estiver visível durante uma atualização programática, reposiciona no próximo frame
            _agendarExibicao(_tabKeyVisivel);
        }
    }

    return { init, atualizar, ocultar, reset };
})();

/* ================================================
   MOTOR GLOBAL DE SINCRONIZAÇÃO (Ponte)
   ================================================ */
window.sincronizarHighlightsGerais = function() {
    if (window.PdfEngine) window.PdfEngine.sincronizarHighlightsGerais();
};

/* ================================================
   MOTOR DE HIGIENIZAÇÃO DE TEXTO (JURIS UTILS)
   ================================================ */
window.JurisUtils = window.JurisUtils || {};

const _encontrarMaiorSubstringComum = (s1, s2) => {
    if (!s1 || !s2) return "";
    let maxLen = 0, endIdx = 0;
    const prev = new Uint16Array(s2.length + 1);
    const curr = new Uint16Array(s2.length + 1);
    for (let i = 1; i <= s1.length; i++) {
        for (let j = 1; j <= s2.length; j++) {
            if (s1[i - 1] === s2[j - 1]) {
                curr[j] = prev[j - 1] + 1;
                if (curr[j] > maxLen) { maxLen = curr[j]; endIdx = i; }
            } else { curr[j] = 0; }
        }
        prev.set(curr);
    }
    return s1.substring(endIdx - maxLen, endIdx);
};

window.JurisUtils.removerTrechoFuzzy = function(textoBruto, amostraTarget, marcadorLGPD, isAgulhaEsqueleto = false) {
    if (!textoBruto || !amostraTarget) return textoBruto;
    const fallbackMarcador = '\n\n[AVISO DE SISTEMA: Dados estruturais ou sensíveis ocultados.]\n\n';
    const tagFinal = marcadorLGPD !== undefined ? marcadorLGPD : fallbackMarcador;

    let esqueletoAgulha = amostraTarget;
    
    if (!isAgulhaEsqueleto) {
        const agulhaMatches = [...amostraTarget.toLowerCase().matchAll(/[\p{L}]/gu)];
        if (agulhaMatches.length < 15) return textoBruto; 
        esqueletoAgulha = agulhaMatches.map(m => m[0]).join('');
    }

    const palheiroMatches = [...textoBruto.toLowerCase().matchAll(/[\p{L}]/gu)];
    if (palheiroMatches.length === 0) return textoBruto;
    const esqueletoPalheiro = palheiroMatches.map(m => m[0]).join('');

    const rangesParaSubstituir = [];
    let startIndex = 0;

    while (true) {
        const pos = esqueletoPalheiro.indexOf(esqueletoAgulha, startIndex);
        if (pos === -1) break;

        const inicioReal = palheiroMatches[pos].index;
        const fimRealObj = palheiroMatches[pos + esqueletoAgulha.length - 1];
        const fimReal = fimRealObj.index + fimRealObj[0].length; 

        rangesParaSubstituir.push({ start: inicioReal, end: fimReal });
        startIndex = pos + esqueletoAgulha.length;
    }

    if (rangesParaSubstituir.length === 0) return textoBruto;

    let resultadoFinal = textoBruto;
    for (let i = rangesParaSubstituir.length - 1; i >= 0; i--) {
        const { start, end } = rangesParaSubstituir[i];
        resultadoFinal = resultadoFinal.substring(0, start) + tagFinal + resultadoFinal.substring(end);
    }

    return resultadoFinal;
};

window.JurisUtils.descobrirRuidosEstruturais = function(textoPagA, textoPagB) {
    const esqA = [...textoPagA.toLowerCase().matchAll(/[\p{L}]/gu)].map(m => m[0]).join('');
    const esqB = [...textoPagB.toLowerCase().matchAll(/[\p{L}]/gu)].map(m => m[0]).join('');
    if (esqA.length < 50 || esqB.length < 50) return [];
    
    const ruidos = [];
    const lcsTopo = _encontrarMaiorSubstringComum(esqA.substring(0, 300), esqB.substring(0, 300));
    if (lcsTopo.length >= 15) ruidos.push(lcsTopo);
    
    const lcsBase = _encontrarMaiorSubstringComum(esqA.substring(Math.max(0, esqA.length - 300)), esqB.substring(Math.max(0, esqB.length - 300)));
    if (lcsBase.length >= 15 && lcsBase !== lcsTopo) ruidos.push(lcsBase);
    
    return ruidos;
};

window.JurisUtils.criarRegexDeRepeticao = function(textoExemplo) {
    if (!textoExemplo || typeof textoExemplo !== 'string') return null;

    // 1. PRÉ-LIMPEZA ESTRATÉGICA
    let snippet = (typeof this.limparTextoPDF === 'function') 
        ? this.limparTextoPDF(textoExemplo) 
        : textoExemplo.trim();
    
    // Tolerância levemente ajustada para 20 caracteres para facilitar o uso
    if (snippet.length < 20) return null; 

    // 2. Escapa caracteres sensíveis de Regex (., /, (, ), etc)
    let pattern = snippet.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    
    // 3. TOLERÂNCIA NUMÉRICA (Fuzzy Digits)
    pattern = pattern.replace(/\d+/g, '[\\d\\s]+');

    // 4. TOLERÂNCIA DE PONTUAÇÃO (Fuzzy Punctuation)
    pattern = pattern.replace(/[-–—_]/g, '[-–—_\\s]*');
    
    // 5. TOLERÂNCIA DE ESPAÇAMENTO 
    pattern = pattern.replace(/\s+/g, '\\s+');
    
    // 6. Retorna a regra com uma "gordura" nas bordas
    return new RegExp('\\s*' + pattern + '\\s*', 'gi');
};

window.JurisUtils.limparTextoPDF = function(texto) {
        if (!texto || typeof texto !== 'string') return '';
        return texto
            // 1. [NOVO] FILTRO LGPD (Execução Primária)
            // Limita a captura à própria linha do rodapé, evitando vazamento para a página seguinte.
            .replace(/(?:Documento\s+assinado\s+eletronicamente\s+por|Assinado\s+(?:digitalmente|eletronicamente)\s+por|Signatário(?:\(a\))?[:\s])[^\n]*(?=\n|$)/gi, ' ')
            // 2. Normalização Linguística: Remove hifens de divisão silábica
        // Protege listas e nomenclaturas mistas (ex: art. 10-A)
        .replace(/([\p{L}])-\r?\n\s*([\p{L}])/gu, '$1$2')
        // 3. Reconstrução Estrutural: Emenda linhas quebradas simples. 
        // Protege parágrafos reais (preserva \n\n ou \r\n\r\n)
        .replace(/([^\n\r])\r?\n([^\n\r])/g, '$1 $2')
        // 4. Polimento Final: Colapsa espaços duplos criados pela junção
        // e pelo apagamento da assinatura no passo 1.
        .replace(/ {2,}/g, ' ')
        .trim();
};

window.JurisUtils.limparEscapeMarkdown = function(texto) {
    if (!texto || typeof texto !== 'string') return '';
    return texto.replace(/\\([\\`*_{}\[\]()#+\-.!])/g, '$1');
};

(function() {
    const REGEX_TAGS_HTML_SEGURAS = /<\/?[a-z][a-z0-9]*(?:\s[^>]*)?>/gi;
    const REGEX_FORMATACAO_UNICODE = /[\u00AD\u0305\u0332\u0333\u0336\u200B-\u200F\u202A-\u202E\uFEFF]/g;
    const REGEX_ESPACOS_ESPECIAIS = /[\t\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;
    const REGEX_SUBLINHADO_RESIDUAL = /(?:^|\s)_{3,}(?=\s|$)/g;
    const REGEX_ESTILO_TEXTO_PURO = /\*\*([\s\S]*?)\*\*|__([\s\S]*?)__|\[\[\/?(?:u|size(?::[^\]]+)?)\]\]/g;
    const REGEX_MARCACOES_INTERNAS = /\[\[(?:\/?size(?::[^\]]+)?|\/?u)\]\]/gi;
    const REGEX_CPF_LGPD = /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g;
    const REGEX_CNPJ_LGPD = /\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g;
    const REGEX_EMAIL_LGPD = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
    // Exige DDD ou celular 9xxxx-xxxx para não mascarar períodos contratuais como "2020-2024"
    const REGEX_TEL_LGPD = /(?:\+?55\s?)?(?:\(\d{2}\)\s?|\b\d{2}\s+)(?:9\d{4}|\d{4})-?\d{4}\b|\b9\d{4}-\d{4}\b/g;

    /**
     * SSOT de sanitização LGPD/PII e higienização estrutural para envio a APIs de IA.
     * @param {string} textoBruto
     * @param {number} [limiteCaracteres=1500]
     * @param {{ neutralizarDelimitadores?: boolean }} [opcoes={}]
     * @returns {string}
     */
    window.JurisUtils.sanitizarParaIA = function(textoBruto, limiteCaracteres = 1500, opcoes = {}) {
        if (!textoBruto || typeof textoBruto !== 'string') return '';

        // 1. Remove apenas tags HTML válidas (preserva comparações como "jornada < 6h e intervalo > 15min")
        let texto = textoBruto.replace(REGEX_TAGS_HTML_SEGURAS, ' ');
        texto = window.JurisUtils.limparTextoPDF(texto);
        texto = window.JurisUtils.limparEscapeMarkdown(texto);
        texto = texto.replace(REGEX_MARCACOES_INTERNAS, '');

        // 2. Mascaramento automático de PII (LGPD)
        texto = texto
            .replace(REGEX_CPF_LGPD, '[CPF OCULTADO]')
            .replace(REGEX_CNPJ_LGPD, '[CNPJ OCULTADO]')
            .replace(REGEX_EMAIL_LGPD, '[EMAIL OCULTADO]')
            .replace(REGEX_TEL_LGPD, '[TELEFONE OCULTADO]');

        // 3. Integração direta com QuickRedactManager.sanitizarString() (sem custo de leitura DOM)
        if (window.QuickRedactManager && typeof window.QuickRedactManager.sanitizarString === 'function') {
            texto = window.QuickRedactManager.sanitizarString(texto);
        } else if (typeof document !== 'undefined') {
            const chipsAtivos = document.querySelectorAll('#lista-chips-lgpd .redact-chip');
            chipsAtivos.forEach(chip => {
                const termo = chip.firstChild?.textContent?.trim();
                if (termo && termo.length >= 2) {
                    const escapado = termo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                    texto = texto.replace(new RegExp(escapado, 'gi'), '[DADO PESSOAL OCULTADO - LGPD]');
                }
            });
        }

        // 3.5. Integração com Tarjas Globais (RedactionManager — LGPD)
        if (window.RedactionManager && typeof window.RedactionManager.sanitizarTextoGlobal === 'function') {
            texto = window.RedactionManager.sanitizarTextoGlobal(texto);
        }

        // 4. Neutraliza delimitadores XML residuais preservando sentido comparativo
        if (opcoes.neutralizarDelimitadores !== false) {
            texto = texto.replace(/</g, '‹').replace(/>/g, '›');
        }

        texto = texto.replace(/\s+/g, ' ').trim();
        return texto.length > limiteCaracteres
            ? texto.slice(0, limiteCaracteres).trimEnd() + '...'
            : texto;
    };

    window.JurisUtils.limparFormatacaoSelecaoPDF = function(texto) {
        if (!texto || typeof texto !== 'string') return '';

        let limpo = texto
            .replace(REGEX_TAGS_HTML_SEGURAS, ' ')
            .replace(REGEX_FORMATACAO_UNICODE, '')
            .replace(REGEX_ESPACOS_ESPECIAIS, ' ')
            .replace(REGEX_SUBLINHADO_RESIDUAL, ' ')
            .replace(REGEX_ESTILO_TEXTO_PURO, (_, boldMd, underMd) => boldMd || underMd || '');

        limpo = window.JurisUtils.limparTextoPDF(limpo);

        // Corrige espaço residual entre palavra em negrito e pontuação em fonte regular (ex.: "fatos ,")
        return limpo
            .replace(/ +([,;:])/g, '$1')
            .replace(/ +([.!?])(?!\.)/g, '$1')
            .trim();
    };
})();

/**
 * Normaliza strings livres para nomes de arquivo portáveis (ASCII/snake_case),
 * com proteção contra nomes compostos apenas por símbolos e limite de comprimento.
 * @param {string} texto
 * @param {{ fallback?: string, maxLength?: number }} [opcoes]
 * @returns {string}
 */
window.JurisUtils.slugifyArquivo = function(texto, opcoes = {}) {
    const opts = (opcoes && typeof opcoes === 'object') ? opcoes : {};
    const fallback = (typeof opts.fallback === 'string' && opts.fallback.trim())
        ? opts.fallback.trim()
        : 'documento';
    const maxLength = (Number.isInteger(opts.maxLength) && opts.maxLength > 0)
        ? opts.maxLength
        : 64;

    const slug = String(texto || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/gi, '_')
        .replace(/^_+|_+$/g, '')
        .toLowerCase()
        .slice(0, maxLength)
        .replace(/_+$/g, '');

    return slug || fallback;
};

/* ================================================
   CONTROLE DE INTERFACE DE AUTENTICAÇÃO
   ================================================ */
window.toggleLoginMenu = function(event) {
    event.stopPropagation();
    const menu = document.getElementById('login-menu');
    const jurisMenu = document.getElementById('juris-menu');
    const isVisible = menu.style.display === 'flex';
    
    if (jurisMenu && jurisMenu.style.display === 'flex') {
        jurisMenu.style.display = 'none';
    }
    
    if (!isVisible) {
        menu.style.display = 'flex';
        const rect = event.currentTarget.getBoundingClientRect();
        menu.style.left = (rect.right + 12) + 'px';
        menu.style.top = rect.top + 'px';
        setTimeout(() => document.getElementById('login-email').focus(), 50);
    } else {
        menu.style.display = 'none';
    }
};

/* ================================================
   MÓDULO DE ATALHOS FLUTUANTES (SHORTCUT MANAGER V2.1 - SMART FABS AI)
   ================================================ */
window.ShortcutManager = (function() {
    let state = { embargosAutora: null, embargosReu: null, embargosReu2: null, acordao: null };
    let currentEditingType = null;
    let isCustomizing = false;
    let hoveredType = null; 
    
    const originalIcons = {};
    const baseOrder = ['embargosAutora', 'embargosReu', 'embargosReu2', 'acordao'];
    const ICON_KEYS  = ['star', 'search', 'cash', 'chat', 'clock', 'sun'];
    const COLOR_KEYS = ['fuchsia', 'purple', 'teal', 'orange', 'cyan'];
    
    const safeIcon  = i => ICON_KEYS.includes(i) ? i : 'star';
    const safeColor = c => COLOR_KEYS.includes(c) ? c : 'fuchsia';

    const baseColors = { 
        embargosAutora: 'is-active-alvo-autora', embargosReu: 'is-active-alvo-re', 
        embargosReu2: 'is-active-alvo-re2', acordao: 'is-active-acordao' 
    };
    const baseRotulos = { 
        embargosAutora: 'Agravo (Autora)', embargosReu: 'Agravo (Ré 1)', 
        embargosReu2: 'Agravo (Ré 2)', acordao: 'Decisão Denegatória' 
    };

    function init() {
        Object.keys(state).forEach(type => {
            const btn = document.getElementById(getFabId(type));
            if (btn && !originalIcons[type]) {
                originalIcons[type] = btn.innerHTML;
            }
        });
        bindSmartFabEvents();
        updateUI();
    }
    
    function getTypeFromFabId(id) {
        const map = {
            'fab-embargos-autora': 'embargosAutora', 'fab-embargos-reu': 'embargosReu',
            'fab-embargos-reu2': 'embargosReu2', 'fab-acordao': 'acordao'
        };
        return map[id] || null;
    }
    
    function bindSmartFabEvents() {
        Object.keys(state).forEach(type => {
            const btn = document.getElementById(getFabId(type));
            if (!btn) return;
            btn.addEventListener('mouseenter', () => { hoveredType = type; });
            btn.addEventListener('mouseleave', () => { if (hoveredType === type) hoveredType = null; });
            btn.addEventListener('contextmenu', (event) => {
                event.preventDefault(); event.stopPropagation(); abrirCustomizacao(type);
            });
        });

        document.addEventListener('keydown', (event) => {
            if (!event.ctrlKey || !event.shiftKey || event.code !== 'KeyK') return;
            const activeEl = document.activeElement;
            if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'SELECT' || activeEl.isContentEditable)) return;
            if (window.isOverlayModalAtivo && window.isOverlayModalAtivo()) return;

            let targetType = hoveredType;
            if (!targetType && activeEl && activeEl.classList.contains('fab-shortcut')) {
                targetType = getTypeFromFabId(activeEl.id);
            }
            if (!targetType) return;
            event.preventDefault(); event.stopPropagation(); abrirCustomizacao(targetType);
        });
    }

    async function _commitShortcut(type, payload) {
        const isRecurso = ['embargosAutora', 'embargosReu', 'embargosReu2'].includes(type);
        const payloadComOrigem = payload
            ? { ...payload, origem: 'manual' }
            : null;

        state[type] = payloadComOrigem;

        // Para botões de Agravo, reconcilia antes de finalizar feedback para refletir o vínculo real
        if (window.PecaContextManager && isRecurso) {
            window.PecaContextManager.reconciliarRecursosComAlfinete({
                permitirPreencherAtalho: false
            });
        }

        updateUI();

        if (!payloadComOrigem) {
            exibirToast('Atalho revertido para o padrão.', 'sucesso');
        } else if (isRecurso && !payloadComOrigem.isCustom && window.PecaContextManager) {
            const ivAtivo = window.PecaContextManager.obterIntervaloPeca?.(type);
            if (ivAtivo) {
                exibirToast(`Atalho configurado para fl. ${payloadComOrigem.page}! Peça vinculada ao reconhecimento automático.`, 'sucesso');
            } else {
                exibirToast(`Atalho salvo na fl. ${payloadComOrigem.page}. Para ativar o pulsar e a detecção automática desta peça, marque Início e Fim em Peças Gerais.`, 'info');
            }
        } else {
            exibirToast(`Atalho configurado para fl. ${payloadComOrigem.page}!`, 'sucesso');
        }

        if (typeof salvarBackupAutomatico === 'function') await salvarBackupAutomatico();
    }

    function _buildTooltipText(type, rotulo, page, isEmpty, isCustom) {
        const prefix = isCustom ? '' : '⭐ ';
        if (isEmpty) {
            return `${prefix}${rotulo} — sem página\n[Ctrl+Clique] Capturar página\n[Botão direito] Customizar`;
        }

        const base = `${prefix}${rotulo} (fl. ${page})`;
        if (!isCustom && ['embargosAutora', 'embargosReu', 'embargosReu2'].includes(type)) {
            const temIntervalo = Boolean(window.PecaContextManager?.obterIntervaloPeca?.(type));
            if (!temIntervalo) {
                return `${base}\nSem intervalo mapeado — marque Início e Fim em Peças Gerais\n[Shift+Clique] Editar · [Botão direito] Customizar`;
            }
        }
        return `${base}\n[Shift+Clique] Editar\n[Botão direito] Customizar`;
    }

    function _reorderDOM() {
        const container = document.getElementById('scroll-fab-container');
        const anchor = document.getElementById('btn-scroll-top');
        if (!container || !anchor) return;

        const custom = [], padrao = [];
        baseOrder.forEach(t => (state[t]?.isCustom ? custom : padrao).push(t));
        custom.sort((a, b) => (state[a].customizedAt || 0) - (state[b].customizedAt || 0));

        const desired = [...padrao, ...custom].map(t => document.getElementById(getFabId(t))).filter(Boolean);
        const current = [...container.children].filter(el => desired.includes(el));
        const same = desired.length === current.length && desired.every((el, i) => el === current[i]);

        if (!same) {
            const focado = document.activeElement;
            desired.forEach(el => container.insertBefore(el, anchor));
            if (focado && focado !== document.activeElement) focado.focus({ preventScroll: true });
        }
        
        desired.forEach(el => el.classList.remove('is-last-shortcut'));
        if (desired.length > 0) desired[desired.length - 1].classList.add('is-last-shortcut');
    }

    function updateUI() {
        Object.keys(state).forEach(type => {
            const btn = document.getElementById(getFabId(type));
            if (!btn) return;
            if (!originalIcons[type]) originalIcons[type] = btn.innerHTML;

            btn.className = 'fab-btn fab-shortcut'; 
            btn.removeAttribute('data-tooltip');
            btn.title = ''; 
            
            const data = state[type];
            const config = (typeof data === 'number') ? { page: data } : data;
            const isEmpty = !config || !config.page;
            const isCustom = !isEmpty && config.isCustom;
            
            const rotulo = isCustom ? (config.label || 'Favorito') : baseRotulos[type];
            const tooltipText = _buildTooltipText(type, rotulo, config?.page, isEmpty, isCustom);

            if (isEmpty) {
                btn.classList.add('is-empty');
                btn.setAttribute('data-tooltip', tooltipText);
                btn.innerHTML = originalIcons[type];
            } else {
                const colorSegura = isCustom ? safeColor(config.color) : '';
                const corClass = isCustom ? `is-active-${colorSegura}` : baseColors[type];
                btn.classList.add(corClass);
                btn.setAttribute('data-tooltip', tooltipText);
                
                if (isCustom) {
                    const iconSeguro = safeIcon(config.icon);
                    btn.innerHTML = `<svg viewBox="0 0 24 24"><use href="#icon-fab-${iconSeguro}"></use></svg>`;
                } else {
                    btn.innerHTML = originalIcons[type];
                }
            }
        });
        _reorderDOM();
        if (window.PecaContextManager) window.PecaContextManager.sincronizarPulsoAtivo();
    }
    
    function abrirCustomizacao(type) {
        if (!window.PdfEngine || !PdfEngine.getPdfDoc()) { exibirToast('Carregue um PDF.', 'aviso'); return; }
        const currentPage = PdfEngine.getCurrentPage();
        const dadoAtual = state[type];
        const paginaAtual = (!dadoAtual || !dadoAtual.page) ? currentPage : (typeof dadoAtual === 'number' ? dadoAtual : dadoAtual.page);
        abrirModal(type, true, paginaAtual);
    }

    async function handleClick(type, event) {
        if (!Object.prototype.hasOwnProperty.call(state, type)) {
            if ((type === 'favorito' || type === 'fav1' || type === 'fav2' || type === 'fav3') && window.FavoritosPanelManager) {
                if (event && event.ctrlKey && !event.shiftKey && !event.altKey) {
                    event.preventDefault();
                    event.stopPropagation();
                    window.FavoritosPanelManager.abrirComInclusao();
                } else {
                    window.FavoritosPanelManager.toggle();
                }
            }
            return;
        }

        if (!window.PdfEngine || !PdfEngine.getPdfDoc()) { exibirToast('Carregue um PDF.', 'aviso'); return; }
        const currentPage = PdfEngine.getCurrentPage();

        if (event.ctrlKey && !event.shiftKey && !event.altKey) {
            event.preventDefault(); event.stopPropagation();
            if (currentPage > 0) {
                const payload = state[type]?.isCustom ? { ...state[type], page: currentPage } : { page: currentPage };
                await _commitShortcut(type, payload);
            }
            return; 
        }

        if (state[type] === null || event.shiftKey) {
            const paginaExistente = state[type] === null ? '' : (typeof state[type] === 'number' ? state[type] : state[type].page);
            abrirModal(type, false, paginaExistente);
        } else {
            const targetPage = typeof state[type] === 'number' ? state[type] : state[type].page;
            PdfEngine.goToPage(targetPage);
        }
    }

    function abrirModal(type, customMode = false, suggestedPage = '') {
        currentEditingType = type;
        isCustomizing = customMode || (state[type] && state[type].isCustom);

        const titleEl = document.getElementById('shortcut-modal-title');
        if(titleEl) titleEl.textContent = isCustomizing ? 'Customizar Botão - Página:' : `Página para: ${baseRotulos[type]}`;
        
        document.getElementById('shortcut-page-input').value = suggestedPage;
        document.getElementById('shortcut-custom-fields').style.display = isCustomizing ? 'block' : 'none';
        
        if (isCustomizing && state[type] && state[type].isCustom) {
            document.getElementById('shortcut-label-input').value = state[type].label || '';
            const colorVal = safeColor(state[type].color);
            const radioColor = document.querySelector(`input[name="shortcut_color"][value="${colorVal}"]`);
            if(radioColor) radioColor.checked = true;

            const iconVal = safeIcon(state[type].icon);
            const radioIcon = document.querySelector(`input[name="shortcut_icon"][value="${iconVal}"]`);
            if(radioIcon) radioIcon.checked = true;
        } else {
            document.getElementById('shortcut-label-input').value = '';
            const firstColor = document.querySelector('input[name="shortcut_color"][value="fuchsia"]');
            if(firstColor) firstColor.checked = true;
            const firstIcon = document.querySelector('input[name="shortcut_icon"][value="star"]');
            if (firstIcon) firstIcon.checked = true;
        }

        const modal = document.getElementById('shortcut-modal');
        const backdrop = document.getElementById('shortcut-modal-backdrop');
        const fabOrigem = document.getElementById(getFabId(type));

        if (modal) modal.style.display = 'flex';
        if (window.JurisBackdrop) {
            window.JurisBackdrop.open({
                id: 'shortcut-modal',
                backdropEl: backdrop,
                modalEl: modal,
                closeOnEsc: true,
                closeOnBackdropClick: true,
                returnFocusEl: fabOrigem || document.activeElement,
                initialFocus: '#shortcut-page-input',
                onClose: ({ force }) => fecharModal({ restoreFocus: !force })
            });
        } else {
            if (backdrop) backdrop.style.display = 'block';
            setTimeout(() => document.getElementById('shortcut-page-input')?.focus(), 50);
        }
    }

    async function salvarModal() {
        if (!currentEditingType) return;
        const pageVal = document.getElementById('shortcut-page-input').value.trim();
        const parsedPage = parseInt(pageVal, 10);
        
        if (pageVal === '') {
            await _commitShortcut(currentEditingType, null);
        } else if (!isNaN(parsedPage) && parsedPage > 0) {
            let payload = { page: parsedPage };
            
            if (isCustomizing) {
                const label = document.getElementById('shortcut-label-input').value.trim() || 'Favorito';
                const colorRaw = document.querySelector('input[name="shortcut_color"]:checked')?.value;
                const iconRaw = document.querySelector('input[name="shortcut_icon"]:checked')?.value;
                
                payload = { 
                    page: parsedPage, 
                    isCustom: true, 
                    label, 
                    color: safeColor(colorRaw), 
                    icon: safeIcon(iconRaw),
                    customizedAt: Date.now()
                };
            }
            
            await _commitShortcut(currentEditingType, payload);
        } else {
            exibirToast('Número de página inválido.', 'erro'); 
            return;
        }
        fecharModal();
    }
    
    function fecharModal(options = {}) {
        const restoreFocus = options && options.restoreFocus !== undefined ? options.restoreFocus : true;
        currentEditingType = null;
        const modal = document.getElementById('shortcut-modal');
        if (modal) modal.style.display = 'none';

        if (window.JurisBackdrop) {
            window.JurisBackdrop.close('shortcut-modal', { restoreFocus });
        } else {
            const backdrop = document.getElementById('shortcut-modal-backdrop');
            if (backdrop) backdrop.style.display = 'none';
        }
    }

    function getFabId(type) {
        const map = {
            embargosAutora: 'fab-embargos-autora', embargosReu: 'fab-embargos-reu',
            embargosReu2: 'fab-embargos-reu2', acordao: 'fab-acordao'
        };
        return map[type];
    }

    function getBaseRotulo(type) {
        return baseRotulos[type] || type;
    }

    function preencherSeVazio(mapaPaginas) {
        if (!mapaPaginas || typeof mapaPaginas !== 'object') return [];
        const preenchidos = [];

        Object.entries(mapaPaginas).forEach(([type, page]) => {
            if (!Object.prototype.hasOwnProperty.call(state, type)) return;
            if (!Number.isInteger(page) || page <= 0) return;

            const atual = state[type];
            const paginaAtual = (typeof atual === 'number') ? atual : atual?.page;
            if (paginaAtual || atual?.isCustom) return;

            // Procedência explícita 'auto': impede ciclo de autoalimentação caso os marcos sejam excluídos
            state[type] = { page, origem: 'auto' };
            preenchidos.push(type);
        });

        if (preenchidos.length > 0) {
            updateUI();
        }
        return preenchidos;
    }

    return { 
        init, handleClick, updateUI, fecharModal, salvarModal,
        preencherSeVazio, getFabId, getBaseRotulo,
        getState: () => state,
        setState: (newState) => {
            const nextState = {
                embargosAutora: null,
                embargosReu: null,
                embargosReu2: null,
                acordao: null
            };
            if (newState && typeof newState === 'object') {
                baseOrder.forEach(type => {
                    if (Object.prototype.hasOwnProperty.call(newState, type)) {
                        nextState[type] = newState[type] ?? null;
                    }
                });
            }
            state = nextState;
            updateUI();
        },
        reset: () => { 
            state = { embargosAutora: null, embargosReu: null, embargosReu2: null, acordao: null }; 
            updateUI(); 
        },
        toggleVisibility: (show) => { 
            Object.keys(state).forEach(type => {
                const btn = document.getElementById(getFabId(type));
                if (btn) btn.style.display = show ? 'flex' : 'none';
            });
            if (window.FavoritosPanelManager) window.FavoritosPanelManager.toggleVisibility(show);
        }
    };
})();

/* ================================================
   MÓDULO DE MARCADORES DE DOCUMENTOS (FAVORITOS PANEL MANAGER V2.0 - AI)
   ================================================ */
window.FavoritosPanelManager = (function () {
    'use strict';

    const MAX_NOME_LEN = 80;
    const DELETE_ARM_TIMEOUT_MS = 3000;
    const SVG_NS = 'http://www.w3.org/2000/svg';

    let _items = [];
    let _termoBusca = '';
    let _aberto = false;
    let _barraInclusaoAberta = false;
    let _paginaPendente = null;
    let _rotuloPendente = '';
    let _initialized = false;
    let _focusRafId = null;
    let _fabVisivel = false;
    let _armingDeleteId = null;
    let _armingDeleteTimer = null;
    let _trashSvgProto = null;
    let _checkSvgProto = null;
    let _editingId = null;
    let _autoDescartados = new Set();
    let _editSvgProto = null;
    let _cancelSvgProto = null;

    function _gerarId() {
        return 'fav-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
    }

    function _normalizarTexto(texto) {
        return String(texto || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .trim();
    }

    function _obterPdfDoc() {
        return (window.PdfEngine && typeof PdfEngine.getPdfDoc === 'function')
            ? PdfEngine.getPdfDoc()
            : null;
    }

    function _obterPaginaAtual() {
        if (!_obterPdfDoc()) return null;
        const page = typeof PdfEngine.getCurrentPage === 'function' ? PdfEngine.getCurrentPage() : 0;
        return Number.isInteger(page) && page > 0 ? page : null;
    }

    function _obterRotuloPagina(page) {
        if (window.PdfEngine && typeof PdfEngine.getDisplayLabel === 'function') {
            const label = PdfEngine.getDisplayLabel(page);
            if (label !== undefined && label !== null && String(label).trim() !== '') {
                return String(label).trim();
            }
        }
        return String(page);
    }

    function _resolverRotuloExibicao(item) {
        const pageStr = String(item.page);
        const rotuloSalvo = (item.rotulo !== undefined && item.rotulo !== null && String(item.rotulo).trim() !== '')
            ? String(item.rotulo).trim()
            : '';

        // PdfEngine.getDisplayLabel(page) devolve o índice físico para páginas ainda não
        // renderizadas (_pageMetadataCache vazio após retomada de sessão); manter
        // `liveStr !== pageStr || !rotuloSalvo` evita perder o rótulo `fls.` salvo no backup.
        if (_obterPdfDoc() && typeof PdfEngine.getDisplayLabel === 'function') {
            const labelVivo = PdfEngine.getDisplayLabel(item.page);
            if (labelVivo !== undefined && labelVivo !== null && String(labelVivo).trim() !== '') {
                const liveStr = String(labelVivo).trim();
                if (liveStr !== pageStr || !rotuloSalvo) {
                    return liveStr;
                }
            }
        }

        return rotuloSalvo || pageStr;
    }

    function _ordenarItens() {
        _items.sort((a, b) => (a.page - b.page) || (a.criadoEm - b.criadoEm));
    }

    function _criarIconeLixeiraSvg() {
        if (!_trashSvgProto) {
            const svg = document.createElementNS(SVG_NS, 'svg');
            svg.setAttribute('viewBox', '0 0 24 24');
            svg.setAttribute('width', '15');
            svg.setAttribute('height', '15');
            svg.setAttribute('fill', 'none');
            svg.setAttribute('stroke', 'currentColor');
            svg.setAttribute('stroke-width', '2');
            svg.setAttribute('stroke-linecap', 'round');
            svg.setAttribute('stroke-linejoin', 'round');
            svg.setAttribute('aria-hidden', 'true');

            const polyline = document.createElementNS(SVG_NS, 'polyline');
            polyline.setAttribute('points', '3 6 5 6 21 6');
            svg.appendChild(polyline);

            const path = document.createElementNS(SVG_NS, 'path');
            path.setAttribute('d', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2');
            svg.appendChild(path);

            _trashSvgProto = svg;
        }
        return _trashSvgProto.cloneNode(true);
    }

    function _criarIconeCheckSvg() {
        if (!_checkSvgProto) {
            const svg = document.createElementNS(SVG_NS, 'svg');
            svg.setAttribute('viewBox', '0 0 24 24');
            svg.setAttribute('width', '15');
            svg.setAttribute('height', '15');
            svg.setAttribute('fill', 'none');
            svg.setAttribute('stroke', 'currentColor');
            svg.setAttribute('stroke-width', '2.5');
            svg.setAttribute('stroke-linecap', 'round');
            svg.setAttribute('stroke-linejoin', 'round');
            svg.setAttribute('aria-hidden', 'true');

            const polyline = document.createElementNS(SVG_NS, 'polyline');
            polyline.setAttribute('points', '20 6 9 17 4 12');
            svg.appendChild(polyline);

            _checkSvgProto = svg;
        }
        return _checkSvgProto.cloneNode(true);
    }

    function _criarIconeEditarSvg() {
        if (!_editSvgProto) {
            const svg = document.createElementNS(SVG_NS, 'svg');
            svg.setAttribute('viewBox', '0 0 24 24');
            svg.setAttribute('width', '14');
            svg.setAttribute('height', '14');
            svg.setAttribute('fill', 'none');
            svg.setAttribute('stroke', 'currentColor');
            svg.setAttribute('stroke-width', '2');
            svg.setAttribute('stroke-linecap', 'round');
            svg.setAttribute('stroke-linejoin', 'round');
            svg.setAttribute('aria-hidden', 'true');

            const p1 = document.createElementNS(SVG_NS, 'path');
            p1.setAttribute('d', 'M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7');
            svg.appendChild(p1);

            const p2 = document.createElementNS(SVG_NS, 'path');
            p2.setAttribute('d', 'M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z');
            svg.appendChild(p2);

            _editSvgProto = svg;
        }
        return _editSvgProto.cloneNode(true);
    }

    function _criarIconeCancelarSvg() {
        if (!_cancelSvgProto) {
            const svg = document.createElementNS(SVG_NS, 'svg');
            svg.setAttribute('viewBox', '0 0 24 24');
            svg.setAttribute('width', '14');
            svg.setAttribute('height', '14');
            svg.setAttribute('fill', 'none');
            svg.setAttribute('stroke', 'currentColor');
            svg.setAttribute('stroke-width', '2.2');
            svg.setAttribute('stroke-linecap', 'round');
            svg.setAttribute('stroke-linejoin', 'round');
            svg.setAttribute('aria-hidden', 'true');

            const l1 = document.createElementNS(SVG_NS, 'line');
            l1.setAttribute('x1', '18'); l1.setAttribute('y1', '6');
            l1.setAttribute('x2', '6');  l1.setAttribute('y2', '18');
            svg.appendChild(l1);

            const l2 = document.createElementNS(SVG_NS, 'line');
            l2.setAttribute('x1', '6');  l2.setAttribute('y1', '6');
            l2.setAttribute('x2', '18'); l2.setAttribute('y2', '18');
            svg.appendChild(l2);

            _cancelSvgProto = svg;
        }
        return _cancelSvgProto.cloneNode(true);
    }

    function _sanitizarItem(raw) {
        if (!raw || typeof raw !== 'object') return null;
        const page = Number.isInteger(raw.page) ? raw.page : parseInt(raw.page, 10);
        if (!Number.isInteger(page) || page <= 0) return null;

        const nome = typeof raw.nome === 'string' ? raw.nome.trim().slice(0, MAX_NOME_LEN) : '';
        if (!nome) return null;

        const id = (typeof raw.id === 'string' && raw.id.trim()) ? raw.id.trim() : _gerarId();
        const rotulo = (raw.rotulo !== undefined && raw.rotulo !== null && String(raw.rotulo).trim() !== '')
            ? String(raw.rotulo).trim()
            : String(page);
        const criadoEm = (typeof raw.criadoEm === 'number' && Number.isFinite(raw.criadoEm))
            ? raw.criadoEm
            : Date.now();

        const origem = (raw.origem === 'alfinete') ? 'alfinete' : 'manual';
        const autoDocTipo = (typeof raw.autoDocTipo === 'string' && raw.autoDocTipo.trim())
            ? raw.autoDocTipo.trim()
            : null;
        const editadoManualmente = Boolean(raw.editadoManualmente);

        return { id, nome, page, rotulo, criadoEm, origem, autoDocTipo, editadoManualmente };
    }

    function _parseFavoritoLegado(entry, fallbackIndex = 0) {
        if (entry === null || entry === undefined) return null;

        let raw = entry;
        let defaultLabel = 'Favorito';
        if (typeof entry === 'object' && Object.prototype.hasOwnProperty.call(entry, 'raw')) {
            raw = entry.raw;
            if (typeof entry.defaultLabel === 'string' && entry.defaultLabel.trim()) {
                defaultLabel = entry.defaultLabel.trim();
            }
        }
        if (raw === null || raw === undefined) return null;

        let pageLegada = null;
        let nomeLegado = defaultLabel;
        let criadoEmLegado = Date.now() + fallbackIndex;

        if (typeof raw === 'number') {
            pageLegada = Number.isInteger(raw) && raw > 0 ? raw : null;
        } else if (typeof raw === 'object') {
            const parsed = Number.isInteger(raw.page) ? raw.page : parseInt(raw.page, 10);
            if (Number.isInteger(parsed) && parsed > 0) {
                pageLegada = parsed;
            }
            if (typeof raw.label === 'string' && raw.label.trim()) {
                nomeLegado = raw.label.trim().slice(0, MAX_NOME_LEN);
            }
            if (typeof raw.customizedAt === 'number' && Number.isFinite(raw.customizedAt)) {
                criadoEmLegado = raw.customizedAt;
            }
        }

        if (!pageLegada) return null;
        return {
            id: _gerarId(),
            nome: nomeLegado,
            page: pageLegada,
            rotulo: String(pageLegada),
            criadoEm: criadoEmLegado,
            origem: 'manual',
            autoDocTipo: null,
            editadoManualmente: false
        };
    }

    function _itemCorrespondeBusca(item, termoNorm) {
        if (!termoNorm) return true;
        const nomeNorm = _normalizarTexto(item.nome);
        const rotuloVivoNorm = _normalizarTexto(_resolverRotuloExibicao(item));
        const rotuloSalvoNorm = _normalizarTexto(item.rotulo);
        const pageStr = String(item.page);
        return nomeNorm.includes(termoNorm)
            || rotuloVivoNorm.includes(termoNorm)
            || (rotuloSalvoNorm && rotuloSalvoNorm.includes(termoNorm))
            || pageStr.includes(termoNorm)
            || `fl. ${rotuloVivoNorm}`.includes(termoNorm)
            || `fl ${rotuloVivoNorm}`.includes(termoNorm);
    }

    function _obterItemElementoPorId(id) {
        const listEl = document.getElementById('favoritos-list');
        if (!listEl || !id) return null;
        const itens = listEl.querySelectorAll('.favoritos-item[data-fav-id]');
        for (let i = 0; i < itens.length; i++) {
            if (itens[i].dataset.favId === id) return itens[i];
        }
        return null;
    }

    function _atualizarOrigemTransicao() {
        const panel = document.getElementById('favoritos-panel');
        if (!panel) return;

        const fab = document.getElementById('fab-favorito');
        if (!fab) {
            panel.style.setProperty('--fav-origin-x', '0px');
            panel.style.setProperty('--fav-origin-y', '0px');
            return;
        }

        const rect = fab.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) {
            panel.style.setProperty('--fav-origin-x', '0px');
            panel.style.setProperty('--fav-origin-y', '0px');
            return;
        }

        const dx = Math.round((rect.left + rect.width / 2) - (window.innerWidth / 2));
        const dy = Math.round((rect.top + rect.height / 2) - (window.innerHeight / 2));
        panel.style.setProperty('--fav-origin-x', `${dx}px`);
        panel.style.setProperty('--fav-origin-y', `${dy}px`);
    }

    function _obterFocaveisVisiveis(panel) {
        if (!panel) return [];
        const candidatos = panel.querySelectorAll(
            'button:not([disabled]), input:not([disabled]), [href], select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        );
        return Array.from(candidatos).filter(
            el => !el.hidden && el.getClientRects().length > 0 && !el.closest('[hidden], [inert], [aria-hidden="true"]')
        );
    }

    function _trapFocus(e) {
        const panel = document.getElementById('favoritos-panel');
        if (!panel || !_aberto) return;

        const focaveis = _obterFocaveisVisiveis(panel);
        if (focaveis.length === 0) {
            e.preventDefault();
            panel.focus({ preventScroll: true });
            return;
        }

        const primeiro = focaveis[0];
        const ultimo = focaveis[focaveis.length - 1];
        const ativo = document.activeElement;

        if (e.shiftKey) {
            if (ativo === primeiro || ativo === panel || !panel.contains(ativo)) {
                e.preventDefault();
                ultimo.focus({ preventScroll: true });
            }
        } else if (ativo === ultimo || !panel.contains(ativo)) {
            e.preventDefault();
            primeiro.focus({ preventScroll: true });
        }
    }

    function _handleDocumentEscape(e) {
        if (!_aberto || e.key !== 'Escape') return;
        const promptBackdrop = document.getElementById('juris-prompt-backdrop');
        if (promptBackdrop && promptBackdrop.classList.contains('is-active')) return;
        const sharedBackdrop = document.getElementById('shared-tools-backdrop');
        if (sharedBackdrop && sharedBackdrop.style.display === 'block') return;
        const thesisBackdrop = document.getElementById('redirecionar-nos-tese-backdrop');
        if (thesisBackdrop && thesisBackdrop.style.display && thesisBackdrop.style.display !== 'none') return;

        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        tratarEscape();
    }

    function _limparConfirmacaoExclusao() {
        if (_armingDeleteTimer !== null) {
            clearTimeout(_armingDeleteTimer);
            _armingDeleteTimer = null;
        }
        if (!_armingDeleteId) return;

        const prevId = _armingDeleteId;
        _armingDeleteId = null;

        const itemEl = _obterItemElementoPorId(prevId);
        if (!itemEl) return;

        itemEl.classList.remove('is-arming-delete');
        const btnDelete = itemEl.querySelector('button[data-action="delete"]');
        if (btnDelete) {
            const item = _items.find(it => it.id === prevId);
            const nome = item ? item.nome : '';
            btnDelete.textContent = '';
            btnDelete.appendChild(_criarIconeLixeiraSvg());
            btnDelete.setAttribute('aria-label', nome ? `Excluir marcador ${nome}` : 'Excluir marcador');
            btnDelete.title = 'Excluir marcador';
        }
    }

    function init() {
        if (_initialized) return;
        _initialized = true;

        const fab = document.getElementById('fab-favorito');
        const backdrop = document.getElementById('favoritos-panel-backdrop');
        const panel = document.getElementById('favoritos-panel');
        const nomeInput = document.getElementById('favoritos-nome-input');
        const searchInput = document.getElementById('favoritos-search-input');

        if (fab) {
            if (fab.hasAttribute('onclick')) fab.removeAttribute('onclick');
            _fabVisivel = fab.style.display !== 'none' && !fab.hidden;
            fab.addEventListener('click', (e) => {
                if (e.ctrlKey && !e.shiftKey && !e.altKey) {
                    e.preventDefault();
                    e.stopPropagation();
                    abrirComInclusao();
                } else {
                    toggle();
                }
            });
        }

        if (backdrop && !window.JurisBackdrop) {
            backdrop.addEventListener('click', (e) => {
                if (e.target === backdrop) fechar(true);
            });
        }

        if (panel) {
            panel.inert = true;

            panel.addEventListener('click', (e) => {
                const btn = e.target.closest('button[data-action]');
                if (!btn || !panel.contains(btn)) {
                    _limparConfirmacaoExclusao();
                    return;
                }

                const action = btn.dataset.action;
                if (action === 'delete') {
                    e.stopPropagation();
                    const id = btn.dataset.favId || btn.closest('[data-fav-id]')?.dataset.favId;
                    if (id) solicitarExclusao(id);
                    return;
                }

                _limparConfirmacaoExclusao();

                if (action === 'add') {
                    alternarBarraInclusao();
                } else if (action === 'close') {
                    fechar(true);
                } else if (action === 'confirm') {
                    confirmarInclusao();
                } else if (action === 'cancel') {
                    fecharBarraInclusao(true);
                } else if (action === 'clear') {
                    limparBusca();
                } else if (action === 'jump') {
                    const id = btn.dataset.favId || btn.closest('[data-fav-id]')?.dataset.favId;
                    if (id) navegarPara(id);
                } else if (action === 'edit') {
                    const id = btn.dataset.favId || btn.closest('[data-fav-id]')?.dataset.favId;
                    if (id) iniciarEdicao(id);
                } else if (action === 'save-edit') {
                    const id = btn.dataset.favId || btn.closest('[data-fav-id]')?.dataset.favId;
                    if (id) confirmarEdicao(id);
                } else if (action === 'cancel-edit') {
                    cancelarEdicao(true);
                }
            });

            panel.addEventListener('keydown', (e) => {
                if (_aberto && e.key === 'Tab') {
                    _trapFocus(e);
                }
            });
        }

        if (nomeInput) {
            nomeInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    confirmarInclusao();
                }
            });
        }

        if (searchInput) {
            searchInput.addEventListener('input', (e) => {
                filtrar(e.target.value);
            });

            searchInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    const listEl = document.getElementById('favoritos-list');
                    const firstBtn = listEl ? listEl.querySelector('button[data-action="jump"]') : null;
                    if (firstBtn) {
                        const id = firstBtn.dataset.favId || firstBtn.closest('[data-fav-id]')?.dataset.favId;
                        if (id) {
                            e.preventDefault();
                            navegarPara(id);
                        }
                    }
                }
            });
        }

        atualizarBotaoEstrela();
        renderizarLista();
    }

    function isAberto() {
        return _aberto;
    }

    function toggle() {
        if (_aberto) fechar(true);
        else abrir();
    }

    function abrir(opcoes = {}) {
        if (!_obterPdfDoc()) {
            if (typeof exibirToast === 'function') exibirToast('Carregue um PDF.', 'aviso');
            return;
        }

        const panel = document.getElementById('favoritos-panel');
        if (!panel || _aberto) return;

        const backdrop = document.getElementById('favoritos-panel-backdrop');
        const fab = document.getElementById('fab-favorito');
        const searchInput = document.getElementById('favoritos-search-input');
        const btnLimpar = document.getElementById('btn-fav-limpar-busca');

        _termoBusca = '';
        if (searchInput) searchInput.value = '';
        if (btnLimpar) btnLimpar.hidden = true;

        _aberto = true;
        renderizarLista();

        panel.inert = false;
        panel.style.transition = 'none';
        _atualizarOrigemTransicao();
        void panel.offsetWidth; // Posiciona imediatamente sobre a estrela antes da transição GPU
        panel.style.transition = '';

        panel.classList.add('is-active');
        panel.setAttribute('aria-hidden', 'false');

        if (fab) {
            fab.classList.add('is-panel-open');
            fab.setAttribute('aria-expanded', 'true');
        }

        if (window.JurisBackdrop) {
            window.JurisBackdrop.open({
                id: 'favoritos-panel',
                backdropEl: backdrop,
                modalEl: panel,
                displayMode: 'class',
                visibleClass: 'is-active',
                keepInertOnClose: true,
                closeOnBackdropClick: true,
                closeOnEsc: true,
                returnFocusEl: fab || document.activeElement,
                onClose: ({ reason, force }) => {
                    if (force) {
                        fechar(false);
                    } else if (reason === 'escape') {
                        tratarEscape();
                    } else {
                        fechar(true);
                    }
                }
            });
        } else {
            if (backdrop) {
                backdrop.classList.add('is-active');
                backdrop.setAttribute('aria-hidden', 'false');
            }
            document.addEventListener('keydown', _handleDocumentEscape, true);
        }

        if (_focusRafId !== null) {
            cancelAnimationFrame(_focusRafId);
            _focusRafId = null;
        }

        if (!opcoes || opcoes.focarPadrao !== false) {
            _focusRafId = requestAnimationFrame(() => {
                _focusRafId = null;
                if (!_aberto) return;
                const alvo = _items.length > 0
                    ? document.getElementById('favoritos-search-input')
                    : document.getElementById('btn-fav-abrir-inclusao');
                if (alvo && typeof alvo.focus === 'function') {
                    alvo.focus({ preventScroll: true });
                }
            });
        }
    }

    function abrirComInclusao() {
        if (!_obterPdfDoc()) {
            if (typeof exibirToast === 'function') exibirToast('Carregue um PDF.', 'aviso');
            return;
        }

        if (!_aberto) {
            abrir({ focarPadrao: false });
        } else if (_focusRafId !== null) {
            cancelAnimationFrame(_focusRafId);
            _focusRafId = null;
        }

        const page = _obterPaginaAtual();
        const sugestaoNome = (page && window.PecaContextManager?.obterTituloSugeridoParaFavorito)
            ? window.PecaContextManager.obterTituloSugeridoParaFavorito(page)
            : '';

        abrirBarraInclusao({ sugestaoNome });
    }

    function fechar(devolverFoco = true) {
        const deveDevolverFoco = devolverFoco !== false;
        const panel = document.getElementById('favoritos-panel');
        const backdrop = document.getElementById('favoritos-panel-backdrop');
        const fab = document.getElementById('fab-favorito');

        if (_focusRafId !== null) {
            cancelAnimationFrame(_focusRafId);
            _focusRafId = null;
        }

        document.removeEventListener('keydown', _handleDocumentEscape, true);
        _limparConfirmacaoExclusao();
        _editingId = null;

        if (_barraInclusaoAberta) {
            fecharBarraInclusao(false);
        }

        const estavaAberto = _aberto;
        _aberto = false;

        if (estavaAberto) {
            _atualizarOrigemTransicao();
        }

        if (panel && document.activeElement && panel.contains(document.activeElement) && typeof document.activeElement.blur === 'function') {
            document.activeElement.blur();
        }

        if (panel) {
            panel.classList.remove('is-active');
            panel.setAttribute('aria-hidden', 'true');
            panel.inert = true;
        }
        if (fab) {
            fab.classList.remove('is-panel-open');
            fab.setAttribute('aria-expanded', 'false');
        }

        if (window.JurisBackdrop) {
            // JurisBackdrop libera BG_INERT_SELECTORS (incluindo #scroll-fab-container)
            // ANTES de restaurar o foco no #fab-favorito e preserva panel.inert = true
            window.JurisBackdrop.close('favoritos-panel', {
                restoreFocus: deveDevolverFoco && estavaAberto
            });
            if (panel) panel.inert = true;
        } else {
            if (backdrop) {
                backdrop.classList.remove('is-active');
                backdrop.setAttribute('aria-hidden', 'true');
            }
            const botaoVisivel = Boolean(
                fab && _fabVisivel && !fab.hidden && fab.style.display !== 'none' && fab.offsetParent !== null
            );
            if (deveDevolverFoco && estavaAberto && botaoVisivel && typeof fab.focus === 'function') {
                fab.focus({ preventScroll: true });
            }
        }
    }

    function tratarEscape() {
        if (_editingId) {
            cancelarEdicao(true);
            return;
        }
        if (_armingDeleteId) {
            _limparConfirmacaoExclusao();
            return;
        }

        const addBar = document.getElementById('favoritos-add-bar');
        if (_barraInclusaoAberta || (addBar && addBar.classList.contains('is-visible'))) {
            fecharBarraInclusao(true);
            return;
        }

        const searchInput = document.getElementById('favoritos-search-input');
        if (searchInput && document.activeElement === searchInput && _termoBusca.trim().length > 0) {
            limparBusca();
            return;
        }

        fechar(true);
    }

    function alternarBarraInclusao() {
        const addBar = document.getElementById('favoritos-add-bar');
        const visivel = _barraInclusaoAberta || Boolean(addBar && addBar.classList.contains('is-visible'));
        if (visivel) fecharBarraInclusao(true);
        else abrirBarraInclusao();
    }

    function abrirBarraInclusao(opcoes = {}) {
        if (!_obterPdfDoc()) {
            if (typeof exibirToast === 'function') exibirToast('Carregue um PDF para marcar documentos.', 'aviso');
            return;
        }

        const page = typeof PdfEngine.getCurrentPage === 'function' ? PdfEngine.getCurrentPage() : 0;
        if (!Number.isInteger(page) || page <= 0) {
            if (typeof exibirToast === 'function') exibirToast('Não foi possível identificar a página atual do PDF.', 'aviso');
            return;
        }

        _limparConfirmacaoExclusao();
        if (_editingId) {
            _editingId = null;
            renderizarLista();
        }

        const rotulo = _obterRotuloPagina(page);
        const sugestaoNome = (opcoes && typeof opcoes.sugestaoNome === 'string')
            ? opcoes.sugestaoNome.trim().slice(0, MAX_NOME_LEN)
            : '';

        _paginaPendente = page;
        _rotuloPendente = rotulo;
        _barraInclusaoAberta = true;

        const addBar = document.getElementById('favoritos-add-bar');
        const pageBadge = document.getElementById('favoritos-add-page-badge');
        const nomeInput = document.getElementById('favoritos-nome-input');
        const btnAbrir = document.getElementById('btn-fav-abrir-inclusao');

        if (pageBadge) pageBadge.textContent = `fl. ${rotulo}`;
        if (addBar) {
            addBar.classList.add('is-visible');
            addBar.setAttribute('aria-hidden', 'false');
        }
        if (btnAbrir) btnAbrir.setAttribute('aria-expanded', 'true');

        if (nomeInput) {
            // Ctrl+Clique na Estrela pré-preenche com cursor no final para acréscimo imediato de observação;
            // clique simples -> botão '+' mantém o campo vazio para entrada 100% manual.
            nomeInput.value = sugestaoNome;
            requestAnimationFrame(() => {
                if (!_barraInclusaoAberta) return;
                nomeInput.focus({ preventScroll: true });
                if (sugestaoNome) {
                    const fim = nomeInput.value.length;
                    nomeInput.setSelectionRange(fim, fim);
                }
            });
        }
    }

    function fecharBarraInclusao(focarBotao = true) {
        const deveFocarBotao = focarBotao !== false;
        _barraInclusaoAberta = false;
        _paginaPendente = null;
        _rotuloPendente = '';

        const addBar = document.getElementById('favoritos-add-bar');
        const nomeInput = document.getElementById('favoritos-nome-input');
        const btnAbrir = document.getElementById('btn-fav-abrir-inclusao');

        if (deveFocarBotao && btnAbrir && typeof btnAbrir.focus === 'function') {
            btnAbrir.focus({ preventScroll: true });
        } else if (addBar && document.activeElement && addBar.contains(document.activeElement) && typeof document.activeElement.blur === 'function') {
            document.activeElement.blur();
        }

        if (addBar) {
            addBar.classList.remove('is-visible');
            addBar.setAttribute('aria-hidden', 'true');
        }
        if (nomeInput) nomeInput.value = '';
        if (btnAbrir) btnAbrir.setAttribute('aria-expanded', 'false');
    }

    async function confirmarInclusao() {
        const nomeInput = document.getElementById('favoritos-nome-input');
        const nome = nomeInput ? nomeInput.value.trim().slice(0, MAX_NOME_LEN) : '';
        if (!nome) {
            if (typeof exibirToast === 'function') exibirToast('Informe um nome para identificar o documento.', 'aviso');
            if (nomeInput && typeof nomeInput.focus === 'function') nomeInput.focus({ preventScroll: true });
            return;
        }

        let page = _paginaPendente;
        if (!Number.isInteger(page) || page <= 0) {
            page = _obterPaginaAtual();
        }
        if (!Number.isInteger(page) || page <= 0) {
            if (typeof exibirToast === 'function') exibirToast('Carregue um PDF para salvar o marcador.', 'aviso');
            return;
        }

        _limparConfirmacaoExclusao();

        const existenteNaPagina = _items.find(it => it.page === page);
        const rotulo = _rotuloPendente || _obterRotuloPagina(page);
        const novoItem = {
            id: _gerarId(),
            nome,
            page,
            rotulo,
            criadoEm: Date.now(),
            origem: 'manual',
            autoDocTipo: null,
            editadoManualmente: false
        };

        _items.push(novoItem);
        _ordenarItens();
        fecharBarraInclusao(false);

        if (_termoBusca.trim().length > 0) {
            _termoBusca = '';
            const searchInput = document.getElementById('favoritos-search-input');
            const btnLimpar = document.getElementById('btn-fav-limpar-busca');
            if (searchInput) searchInput.value = '';
            if (btnLimpar) btnLimpar.hidden = true;
        }

        renderizarLista();
        // Reconcilia ANTES do backup e evita duplo paint (atualizarBotaoEstrela roda 1 única vez)
        const resRec = window.PecaContextManager?.reconciliarRecursosComAlfinete?.({ permitirPreencherAtalho: false });
        if (!resRec?.atualizouIntervalo) {
            atualizarBotaoEstrela();
        }

        const novoItemEl = _obterItemElementoPorId(novoItem.id);
        if (novoItemEl && typeof novoItemEl.scrollIntoView === 'function') {
            novoItemEl.scrollIntoView({ block: 'nearest' });
        }

        const btnAbrir = document.getElementById('btn-fav-abrir-inclusao');
        if (_aberto && btnAbrir && typeof btnAbrir.focus === 'function') {
            btnAbrir.focus({ preventScroll: true });
        }

        if (typeof exibirToast === 'function') {
            const msg = existenteNaPagina
                ? `Marcador "${nome}" salvo na fl. ${rotulo} (fl. já possuía "${existenteNaPagina.nome}").`
                : `Marcador "${nome}" salvo na fl. ${rotulo}.`;
            exibirToast(msg, 'sucesso');
        }
        if (typeof salvarBackupAutomatico === 'function') {
            await salvarBackupAutomatico();
        }
    }

    function solicitarExclusao(id) {
        const item = _items.find(it => it.id === id);
        if (!item) {
            _limparConfirmacaoExclusao();
            return;
        }

        if (_armingDeleteId === id) {
            _limparConfirmacaoExclusao();
            excluir(id);
            return;
        }

        _limparConfirmacaoExclusao();
        _armingDeleteId = id;

        const itemEl = _obterItemElementoPorId(id);
        if (itemEl) {
            itemEl.classList.add('is-arming-delete');
            const btnDelete = itemEl.querySelector('button[data-action="delete"]');
            if (btnDelete) {
                btnDelete.textContent = '';
                btnDelete.appendChild(_criarIconeCheckSvg());
                btnDelete.setAttribute('aria-label', `Confirmar exclusão de ${item.nome}`);
                btnDelete.title = 'Clique novamente para confirmar exclusão';
            }
        }

        _armingDeleteTimer = setTimeout(() => {
            _limparConfirmacaoExclusao();
        }, DELETE_ARM_TIMEOUT_MS);
    }

    async function excluir(id) {
        _limparConfirmacaoExclusao();

        const idx = _items.findIndex(item => item.id === id);
        if (idx === -1) return;

        const [removido] = _items.splice(idx, 1);
        if (removido.autoDocTipo) {
            const regraRem = window.JurisPecas?.obterRegraFavoritoAuto?.(removido.autoDocTipo) || null;
            _autoDescartados.add(regraRem ? regraRem.docTipo : removido.autoDocTipo);
        }
        if (_editingId === id) _editingId = null;
        renderizarLista();
        const resRec = window.PecaContextManager?.reconciliarRecursosComAlfinete?.({ permitirPreencherAtalho: false });
        if (!resRec?.atualizouIntervalo) {
            atualizarBotaoEstrela();
        }

        if (_aberto) {
            const alvo = _items.length > 0
                ? document.getElementById('favoritos-search-input')
                : document.getElementById('btn-fav-abrir-inclusao');
            if (alvo && typeof alvo.focus === 'function') {
                alvo.focus({ preventScroll: true });
            }
        }

        if (typeof exibirToast === 'function') {
            exibirToast(`Marcador "${removido.nome}" removido.`, 'info');
        }
        if (typeof salvarBackupAutomatico === 'function') {
            await salvarBackupAutomatico();
        }
    }

    function navegarPara(id) {
        const item = _items.find(it => it.id === id);
        if (!item) return;

        const pdfDoc = _obterPdfDoc();
        if (!pdfDoc) {
            if (typeof exibirToast === 'function') {
                exibirToast('Carregue um PDF para acessar este marcador.', 'aviso');
            }
            return;
        }

        if (item.page > pdfDoc.numPages || item.page < 1) {
            if (typeof exibirToast === 'function') {
                exibirToast('Página fora do limite do PDF atual.', 'aviso');
            }
            return;
        }

        if (typeof PdfEngine.goToPage === 'function') {
            PdfEngine.goToPage(item.page);
        }
        fechar(true);
    }

    function filtrar(val = '') {
        _limparConfirmacaoExclusao();
        _editingId = null;
        _termoBusca = String(val ?? '');

        const searchInput = document.getElementById('favoritos-search-input');
        if (searchInput && searchInput.value !== _termoBusca) {
            searchInput.value = _termoBusca;
        }

        const btnLimpar = document.getElementById('btn-fav-limpar-busca');
        if (btnLimpar) {
            btnLimpar.hidden = _termoBusca.trim().length === 0;
        }

        renderizarLista();
    }

    function limparBusca() {
        _limparConfirmacaoExclusao();
        _editingId = null;
        _termoBusca = '';
        const searchInput = document.getElementById('favoritos-search-input');
        const btnLimpar = document.getElementById('btn-fav-limpar-busca');

        if (searchInput) {
            searchInput.value = '';
            if (_aberto && typeof searchInput.focus === 'function') {
                searchInput.focus({ preventScroll: true });
            }
        }
        if (btnLimpar) btnLimpar.hidden = true;

        renderizarLista();
    }

    function iniciarEdicao(id) {
        const item = _items.find(it => it.id === id);
        if (!item) return;

        _limparConfirmacaoExclusao();
        if (_barraInclusaoAberta) fecharBarraInclusao(false);
        _editingId = id;
        renderizarLista();

        requestAnimationFrame(() => {
            if (!_aberto || _editingId !== id) return;
            const itemEl = _obterItemElementoPorId(id);
            const input = itemEl ? itemEl.querySelector('.favoritos-item__edit-input') : null;
            if (input) {
                input.focus({ preventScroll: true });
                const fim = input.value.length;
                input.setSelectionRange(fim, fim);
            }
        });
    }

    function cancelarEdicao(focarItem = false) {
        if (!_editingId) return;
        const idAnterior = _editingId;
        _editingId = null;
        renderizarLista();

        if (focarItem && _aberto) {
            const itemEl = _obterItemElementoPorId(idAnterior);
            const alvoFoco = itemEl?.querySelector('button[data-action="edit"]')
                || document.getElementById('favoritos-search-input');
            alvoFoco?.focus({ preventScroll: true });
        }
    }

    async function confirmarEdicao(id) {
        const item = _items.find(it => it.id === id);
        if (!item) {
            cancelarEdicao(false);
            return;
        }

        const itemEl = _obterItemElementoPorId(id);
        const input = itemEl ? itemEl.querySelector('.favoritos-item__edit-input') : null;
        const novoNome = input ? input.value.trim().slice(0, MAX_NOME_LEN) : '';

        if (!novoNome) {
            if (typeof exibirToast === 'function') exibirToast('O nome do marcador não pode ficar vazio.', 'aviso');
            if (input) input.focus({ preventScroll: true });
            return;
        }

        const mudou = novoNome !== item.nome;
        item.nome = novoNome;
        if (mudou) item.editadoManualmente = true;

        _editingId = null;
        renderizarLista();

        if (mudou) {
            const resRec = window.PecaContextManager?.reconciliarRecursosComAlfinete?.({ permitirPreencherAtalho: false });
            if (!resRec?.atualizouIntervalo) atualizarBotaoEstrela();
            if (typeof exibirToast === 'function') exibirToast(`Marcador atualizado para "${novoNome}".`, 'sucesso');
            if (typeof salvarBackupAutomatico === 'function') await salvarBackupAutomatico();
        }

        if (_aberto) {
            const elAtualizado = _obterItemElementoPorId(id);
            const alvoFoco = elAtualizado?.querySelector('button[data-action="jump"]')
                || document.getElementById('favoritos-search-input')
                || document.getElementById('btn-fav-abrir-inclusao');
            alvoFoco?.focus({ preventScroll: true });
        }
    }

    function _obterPaginaInicialPeca(par) {
        if (!par) return null;
        const pags = (Array.isArray(par.trechos) && par.trechos.length > 0)
            ? par.trechos.flatMap(t => [t.inicio?.pagina, t.fim?.pagina])
            : [par.inicio?.pagina, par.fim?.pagina];
        const validas = pags.filter(n => Number.isInteger(n) && n > 0);
        return validas.length > 0 ? Math.min(...validas) : null;
    }

    function _mesmoDocTipoOuAlias(chaveItem, docTipo, regra = null) {
        if (!chaveItem) return false;
        if (chaveItem === docTipo) return true;
        if (!regra) return false;
        if (chaveItem === regra.docTipo) return true;
        return Array.isArray(regra.aliases) && regra.aliases.includes(chaveItem);
    }

    function _itemCorrespondeAoDocTipo(item, docTipo, nomePadrao, regra = null) {
        if (_mesmoDocTipoOuAlias(item.autoDocTipo, docTipo, regra)) return true;
        if (_normalizarTexto(item.nome) === _normalizarTexto(nomePadrao)) return true;
        const cl = window.JurisPecas?.classificarNomeLivre?.(item.nome);
        return Boolean(cl && cl.extratorDocTipo && _mesmoDocTipoOuAlias(cl.extratorDocTipo, docTipo, regra));
    }

    /**
     * Ponto de entrada explícito chamado por ai_interaction-tools.js e ai_general-pins-manager.js
     * ANTES de PecaContextManager.reconciliarRecursosComAlfinete(), garantindo 1 único ciclo de paint.
     *
     * @param {string} docTipo
     * @param {{ pecasGerais?: Array, removerSeAusente?: boolean, forcarReativacao?: boolean, atualizarUI?: boolean }} [opcoes]
     */
    function sincronizarComAlfinete(docTipo, opcoes = {}) {
        const opts = (opcoes && typeof opcoes === 'object') ? opcoes : {};
        const removerSeAusente = Boolean(opts.removerSeAusente);
        const forcarReativacao = opts.forcarReativacao !== false;
        const atualizarUI = opts.atualizarUI !== false;

        if (!docTipo) return { acao: 'invalido', item: null };

        const pecasGerais = Array.isArray(opts.pecasGerais)
            ? opts.pecasGerais
            : (window.GeneralPinsManager?.obterPecasAgrupadas?.() || []);
        const par = pecasGerais.find(p => p && p.docTipo === docTipo) || null;
        const regra = window.JurisPecas?.obterRegraFavoritoAuto?.(docTipo, par?.docLabel || null) || null;
        const chaveDescarte = regra ? regra.docTipo : docTipo;

        const finalizar = (resultado) => {
            if (_aberto) renderizarLista();
            if (atualizarUI) atualizarBotaoEstrela();
            return resultado;
        };

        // CASO A: Todos os marcos desta peça foram removidos de Peças Gerais
        if (!par) {
            if (!removerSeAusente) return { acao: 'ausente', item: null };
            const idxExistente = _items.findIndex(it => _mesmoDocTipoOuAlias(it.autoDocTipo, docTipo, regra));
            if (idxExistente === -1) return { acao: 'nenhum_vinculo', item: null };

            const existente = _items[idxExistente];
            if (existente.origem === 'alfinete' && !existente.editadoManualmente) {
                const [removido] = _items.splice(idxExistente, 1);
                if (_editingId === removido.id) _editingId = null;
                return finalizar({ acao: 'removido', item: { ...removido } });
            }

            // Item manual ou renomeado pelo usuário: preserva e converte para independente
            existente.origem = 'manual';
            existente.autoDocTipo = null;
            return finalizar({ acao: 'desvinculado', item: { ...existente } });
        }

        // CASO B: Peça não pertence às elegíveis ativas (Opção A)
        if (!regra) return { acao: 'nao_elegivel', item: null };

        // CASO C: Peça ainda incompleta ou fora do limite do PDF atual
        if (!par.completa || par.invalida) {
            if (!removerSeAusente) return { acao: 'incompleta', item: null };
            const idxIncomp = _items.findIndex(
                it => _mesmoDocTipoOuAlias(it.autoDocTipo, docTipo, regra) && it.origem === 'alfinete' && !it.editadoManualmente
            );
            if (idxIncomp !== -1) {
                const [removido] = _items.splice(idxIncomp, 1);
                if (_editingId === removido.id) _editingId = null;
                return finalizar({ acao: 'removido', item: { ...removido } });
            }
            // Se editadoManualmente === true e ainda resta 1 marco (ex.: trocando Início), preserva vínculo intacto
            return { acao: 'incompleta_preservada', item: null };
        }

        // CASO D: Peça completa e válida — aplica critério da página inicial marcada no Alfinete (ext.min)
        if (forcarReativacao) {
            _autoDescartados.delete(chaveDescarte);
            _autoDescartados.delete(docTipo);
        } else if (_autoDescartados.has(chaveDescarte) || _autoDescartados.has(docTipo)) {
            return { acao: 'descartado', item: null };
        }

        const page = _obterPaginaInicialPeca(par);
        if (!Number.isInteger(page) || page <= 0) return { acao: 'invalido', item: null };

        const rotuloFinal = _obterRotuloPagina(page);
        const nomeBase = String(par.docLabel || regra.rotuloPadrao || par.nome || docTipo)
            .trim()
            .slice(0, MAX_NOME_LEN);

        // 1. Já existe favorito vinculado a este docTipo (ou alias) -> atualiza página e preserva nome manual/editado
        const vinculado = _items.find(it => _mesmoDocTipoOuAlias(it.autoDocTipo, docTipo, regra));
        if (vinculado) {
            const mudouPagina = vinculado.page !== page;
            const preservarNome = (vinculado.origem === 'manual' || vinculado.editadoManualmente);

            vinculado.autoDocTipo = docTipo;
            vinculado.page = page;
            vinculado.rotulo = rotuloFinal;
            if (!preservarNome && nomeBase) {
                vinculado.nome = nomeBase;
            }
            _ordenarItens();
            return finalizar({
                acao: mudouPagina ? 'atualizado' : 'inalterado',
                item: { ...vinculado }
            });
        }

        // 2. Já existe favorito manual equivalente na mesma página -> vincula sem forjar editadoManualmente nem duplicar
        const manualNaMesmaPagina = _items.find(
            it => it.page === page && _itemCorrespondeAoDocTipo(it, docTipo, nomeBase, regra)
        );
        if (manualNaMesmaPagina) {
            manualNaMesmaPagina.autoDocTipo = docTipo;
            return finalizar({ acao: 'vinculado_existente', item: { ...manualNaMesmaPagina } });
        }

        // 3. Verifica se há marcador manual equivalente em outra página apenas para aviso transparente no toast
        const manualEmOutraPagina = _items.find(
            it => it.page !== page && _itemCorrespondeAoDocTipo(it, docTipo, nomeBase, regra)
        );

        const novoItem = {
            id: _gerarId(),
            nome: nomeBase,
            page,
            rotulo: rotuloFinal,
            criadoEm: Date.now(),
            origem: 'alfinete',
            autoDocTipo: docTipo,
            editadoManualmente: false
        };

        _items.push(novoItem);
        _ordenarItens();
        return finalizar({
            acao: 'criado',
            item: { ...novoItem },
            alertaManualOutraPagina: manualEmOutraPagina
                ? { nome: manualEmOutraPagina.nome, rotulo: _resolverRotuloExibicao(manualEmOutraPagina) }
                : null
        });
    }

    function renderizarLista() {
        _limparConfirmacaoExclusao();

        const listEl = document.getElementById('favoritos-list');
        const emptyState = document.getElementById('favoritos-empty-state');
        if (!listEl) return;

        const termoNorm = _normalizarTexto(_termoBusca);
        const filtrados = termoNorm
            ? _items.filter(item => _itemCorrespondeBusca(item, termoNorm))
            : _items;

        const paginaAtual = _obterPaginaAtual();
        const itemTag = (listEl.tagName === 'UL' || listEl.tagName === 'OL') ? 'li' : 'div';
        const fragment = document.createDocumentFragment();

        filtrados.forEach(item => {
            const rotuloExibicao = _resolverRotuloExibicao(item);
            const itemEl = document.createElement(itemTag);
            itemEl.className = 'favoritos-item';
            itemEl.setAttribute('role', 'listitem');
            itemEl.dataset.favId = item.id;

            const isCurrent = paginaAtual !== null && item.page === paginaAtual;
            if (isCurrent) {
                itemEl.classList.add('is-current-page');
            }

            if (item.id === _editingId) {
                itemEl.classList.add('is-editing');

                const inputEdit = document.createElement('input');
                inputEdit.type = 'text';
                inputEdit.className = 'favoritos-input favoritos-item__edit-input';
                inputEdit.value = item.nome;
                inputEdit.maxLength = MAX_NOME_LEN;
                inputEdit.setAttribute('aria-label', `Novo nome para marcador na fl. ${rotuloExibicao}`);
                inputEdit.addEventListener('keydown', (ev) => {
                    if (ev.key === 'Enter' && !ev.isComposing) {
                        ev.preventDefault();
                        ev.stopPropagation();
                        confirmarEdicao(item.id);
                    }
                });

                const pageSpanEdit = document.createElement('span');
                pageSpanEdit.className = 'favoritos-item__page';
                pageSpanEdit.textContent = `fl. ${rotuloExibicao}`;

                const actionsEdit = document.createElement('div');
                actionsEdit.className = 'favoritos-item__edit-actions';

                const btnSave = document.createElement('button');
                btnSave.type = 'button';
                btnSave.className = 'favoritos-icon-btn favoritos-icon-btn--confirm';
                btnSave.dataset.action = 'save-edit';
                btnSave.dataset.favId = item.id;
                btnSave.setAttribute('aria-label', 'Salvar novo nome do marcador');
                btnSave.title = 'Salvar (Enter)';
                btnSave.appendChild(_criarIconeCheckSvg());

                const btnCancel = document.createElement('button');
                btnCancel.type = 'button';
                btnCancel.className = 'favoritos-icon-btn favoritos-icon-btn--cancel';
                btnCancel.dataset.action = 'cancel-edit';
                btnCancel.dataset.favId = item.id;
                btnCancel.setAttribute('aria-label', 'Cancelar edição');
                btnCancel.title = 'Cancelar (Esc)';
                btnCancel.appendChild(_criarIconeCancelarSvg());

                actionsEdit.appendChild(btnSave);
                actionsEdit.appendChild(btnCancel);

                itemEl.appendChild(inputEdit);
                itemEl.appendChild(pageSpanEdit);
                itemEl.appendChild(actionsEdit);
                fragment.appendChild(itemEl);
                return;
            }

            const btnJump = document.createElement('button');
            btnJump.type = 'button';
            btnJump.className = 'favoritos-item__jump';
            btnJump.dataset.action = 'jump';
            btnJump.dataset.favId = item.id;
            if (isCurrent) {
                btnJump.setAttribute('aria-current', 'page');
            }

            const nomeSpan = document.createElement('span');
            nomeSpan.className = 'favoritos-item__name';
            nomeSpan.textContent = item.nome;
            nomeSpan.title = item.nome;
            btnJump.appendChild(nomeSpan);

            if (item.origem === 'alfinete') {
                const autoBadge = document.createElement('span');
                autoBadge.className = 'favoritos-item__auto-badge';
                autoBadge.textContent = 'Auto';
                autoBadge.title = 'Incluído automaticamente pelo Alfinete (Peças Gerais)';
                btnJump.appendChild(autoBadge);
            }

            const pageSpan = document.createElement('span');
            pageSpan.className = 'favoritos-item__page';
            pageSpan.textContent = `fl. ${rotuloExibicao}`;
            if (rotuloExibicao !== String(item.page)) {
                pageSpan.title = `Página física ${item.page}`;
            }
            btnJump.appendChild(pageSpan);

            const btnEdit = document.createElement('button');
            btnEdit.type = 'button';
            btnEdit.className = 'favoritos-icon-btn favoritos-icon-btn--edit';
            btnEdit.dataset.action = 'edit';
            btnEdit.dataset.favId = item.id;
            btnEdit.setAttribute('aria-label', `Renomear marcador ${item.nome}`);
            btnEdit.title = 'Renomear marcador (ex.: acrescentar tema entre parênteses)';
            btnEdit.appendChild(_criarIconeEditarSvg());

            const btnDelete = document.createElement('button');
            btnDelete.type = 'button';
            btnDelete.className = 'favoritos-icon-btn favoritos-icon-btn--delete';
            btnDelete.dataset.action = 'delete';
            btnDelete.dataset.favId = item.id;
            btnDelete.setAttribute('aria-label', `Excluir marcador ${item.nome}`);
            btnDelete.title = 'Excluir marcador';
            btnDelete.appendChild(_criarIconeLixeiraSvg());

            itemEl.appendChild(btnJump);
            itemEl.appendChild(btnEdit);
            itemEl.appendChild(btnDelete);
            fragment.appendChild(itemEl);
        });

        listEl.textContent = '';
        listEl.appendChild(fragment);
        listEl.hidden = filtrados.length === 0;

        if (emptyState) {
            emptyState.hidden = filtrados.length > 0;
            if (filtrados.length === 0) {
                emptyState.textContent = _items.length === 0
                    ? 'Nenhum documento marcado ainda. Clique em + para salvar a página atual.'
                    : 'Nenhum marcador encontrado para esta busca.';
            }
        }
    }

    function atualizarBotaoEstrela() {
        const total = _items.length;
        const fab = document.getElementById('fab-favorito');
        const badge = document.getElementById('fab-favorito-badge');
        const panelCount = document.getElementById('favoritos-panel-count');
        const ctxEstrela = window.PecaContextManager?.obterContextoEstrelaAtivo?.() || null;

        if (fab) {
            fab.classList.toggle('has-bookmarks', total > 0);
            fab.classList.toggle('is-reading-piece', Boolean(ctxEstrela));
            fab.classList.toggle('is-reading-geral', Boolean(ctxEstrela && ctxEstrela.pulseVariant === 'geral'));
            fab.classList.toggle('is-reading-favorito', Boolean(ctxEstrela && ctxEstrela.pulseVariant === 'favorito'));

            if (ctxEstrela) {
                // Nota conhecida (M4): páginas ainda não renderizadas podem exibir número físico até a 1ª renderização
                const labelIni = _obterRotuloPagina(ctxEstrela.inicio);
                const labelFim = _obterRotuloPagina(ctxEstrela.fim);
                const faixa = labelIni === labelFim ? `fl. ${labelIni}` : `fls. ${labelIni}–${labelFim}`;
                const sufixoEst = ctxEstrela.fimEstimado ? ', fim estimado' : '';
                const prefixo = ctxEstrela.pulseVariant === 'geral' ? '📌 Peça Geral ativa' : '⭐ Marcador ativo';
                const linhaContagem = total > 0
                    ? `Marcadores de Documentos (${total}) · [Ctrl+Clique] Marcar pág. atual`
                    : 'Marcadores de Documentos · [Ctrl+Clique] Marcar pág. atual';

                fab.setAttribute('data-tooltip', `${prefixo}: ${ctxEstrela.rotulo} (${faixa}${sufixoEst})\n${linhaContagem}`);
                fab.setAttribute('aria-label', total > 0
                    ? `Marcadores de Documentos (${total}) — Peça ativa: ${ctxEstrela.rotulo}`
                    : `Marcadores de Documentos — Peça ativa: ${ctxEstrela.rotulo}`);
            } else {
                fab.setAttribute('data-tooltip', total > 0
                    ? `Marcadores de Documentos (${total})\n[Ctrl+Clique] Marcar página atual`
                    : 'Marcadores de Documentos — clique para abrir\n[Ctrl+Clique] Marcar página atual');
                fab.setAttribute('aria-label', total > 0 ? `Marcadores de Documentos (${total})` : 'Marcadores de Documentos');
            }
        }

        if (badge) {
            badge.textContent = total > 99 ? '99+' : String(total);
            badge.hidden = total === 0;
        }
        if (panelCount) panelCount.textContent = String(total);
    }

    function toggleVisibility(show) {
        const visivel = Boolean(show);
        _fabVisivel = visivel;

        const fab = document.getElementById('fab-favorito');
        if (fab) {
            fab.style.display = visivel ? 'flex' : 'none';
        }

        if (!visivel && _aberto) {
            fechar(false);
        }
    }

    function getState() {
        return _items.map(item => ({ ...item }));
    }

    function setState(lista, favoritosLegados = null) {
        _limparConfirmacaoExclusao();
        _editingId = null;
        _autoDescartados.clear();
        if (_aberto) fechar(false);
        else if (_barraInclusaoAberta) fecharBarraInclusao(false);

        _termoBusca = '';
        const searchInput = document.getElementById('favoritos-search-input');
        const btnLimpar = document.getElementById('btn-fav-limpar-busca');
        if (searchInput) searchInput.value = '';
        if (btnLimpar) btnLimpar.hidden = true;

        if (Array.isArray(lista)) {
            const idsVistos = new Set();
            _items = [];
            lista.forEach(raw => {
                const sanitizado = _sanitizarItem(raw);
                if (!sanitizado) return;
                while (idsVistos.has(sanitizado.id)) {
                    sanitizado.id = _gerarId();
                }
                idsVistos.add(sanitizado.id);
                _items.push(sanitizado);
            });
            _ordenarItens();
        } else if (favoritosLegados !== null && favoritosLegados !== undefined) {
            const entradas = Array.isArray(favoritosLegados) ? favoritosLegados : [favoritosLegados];
            const idsVistos = new Set();
            _items = [];
            entradas.forEach((entry, idx) => {
                const migrado = _parseFavoritoLegado(entry, idx);
                if (!migrado) return;
                while (idsVistos.has(migrado.id)) {
                    migrado.id = _gerarId();
                }
                idsVistos.add(migrado.id);
                _items.push(migrado);
            });
            _ordenarItens();
        } else {
            _items = [];
        }

        atualizarBotaoEstrela();
        renderizarLista();
    }

    function reset() {
        _limparConfirmacaoExclusao();
        _editingId = null;
        _autoDescartados.clear();
        if (_aberto) fechar(false);
        else if (_barraInclusaoAberta) fecharBarraInclusao(false);

        _items = [];
        _termoBusca = '';
        _paginaPendente = null;
        _rotuloPendente = '';

        const searchInput = document.getElementById('favoritos-search-input');
        const btnLimpar = document.getElementById('btn-fav-limpar-busca');
        if (searchInput) searchInput.value = '';
        if (btnLimpar) btnLimpar.hidden = true;

        atualizarBotaoEstrela();
        renderizarLista();
    }

    return {
        init,
        toggle,
        abrir,
        abrirComInclusao,
        fechar,
        isAberto,
        tratarEscape,
        alternarBarraInclusao,
        abrirBarraInclusao,
        fecharBarraInclusao,
        confirmarInclusao,
        iniciarEdicao,
        confirmarEdicao,
        cancelarEdicao,
        sincronizarComAlfinete,
        solicitarExclusao,
        excluir,
        navegarPara,
        filtrar,
        limparBusca,
        renderizarLista,
        atualizarBotaoEstrela,
        toggleVisibility,
        getState,
        setState,
        reset
    };
})();

/* ================================================
   MÓDULO DE CONTEXTO DE PEÇAS PROCESSUAIS (PECA CONTEXT MANAGER V2.1 - AI)
   ================================================ */
window.PecaContextManager = (function () {
    'use strict';

    const getParserVersion = () =>
        (window.PjeParser && Number.isInteger(window.PjeParser.PARSER_VERSION))
            ? window.PjeParser.PARSER_VERSION
            : 6;

    const PECAS_PRINCIPAIS = Object.freeze([
        'embargosAutora',
        'embargosReu',
        'embargosReu2',
        'acordao'
    ]);

    const ATALHO_PARA_DOC_TIPO = Object.freeze({
        embargosAutora: 'recurso_autora',
        embargosReu: 'recurso_re',
        embargosReu2: 'recurso_re2',
        acordao: 'sentenca'
    });

    // Derivado do mapa mestre para eliminar duplicação preservando o contrato público
    const DOC_TIPO_RECURSO_PARA_ATALHO = Object.freeze(
        Object.fromEntries(
            ['embargosAutora', 'embargosReu', 'embargosReu2'].map(k => [ATALHO_PARA_DOC_TIPO[k], k])
        )
    );

    const ROTULOS_DECISAO = Object.freeze({
        decisao_denegatoria: 'Decisão Denegatória',
        acordao: 'Acórdão',
        embargos: 'Decisão de Embargos',
        sentenca: 'Sentença'
    });

    const ROTULOS_RECURSO_TRANCADO = Object.freeze({
        recurso_ordinario: 'Recurso Ordinário Trancado',
        agravo_peticao: 'Agravo de Petição Trancado'
    });

    const _criarIntervalosVazios = () => ({
        embargosAutora: null,
        embargosReu: null,
        embargosReu2: null,
        acordao: null
    });

    const _criarIntervalosSumarioVazios = () => ({
        acordao: null
    });

    const DOC_TIPO_BASE_PARA_ATALHO = Object.freeze({
        sentenca: 'acordao'
    });

    const DOC_TIPOS_DEDICADOS = new Set([
        ...Object.keys(DOC_TIPO_RECURSO_PARA_ATALHO),
        ...Object.keys(DOC_TIPO_BASE_PARA_ATALHO)
    ]);

    let _versao = getParserVersion();
    let _analisado = false;
    let _encontrado = false;
    let _pdfHash = null;
    let _totalPaginasPdf = 0;
    let _primeiraPaginaSumario = null;
    let _fronteirasSumario = [];
    let _decisoes = [];
    let _agravosInstrumento = [];
    let _recursosTrancados = [];
    let _contraminutas = [];
    let _contrarrazoes = [];
    let _idsPorPaginaInicio = {};
    let _titulosPorPaginaInicio = {};
    let _tiposPorPaginaInicio = {};
    let _atosMultiplosPorPagina = {};
    let _paginasFimEstimado = [];
    let _intervalosSumario = _criarIntervalosSumarioVazios();

    // Feature flag de controle da Fase 3: ativar após validar o contrato de `origem: 'sumario_generico'`
    // no módulo consumidor externo (ai_interaction-tools.js / popup de classificação).
    const HABILITAR_SUGESTOES_SUMARIO_GENERICO = true;

    const _sanitizarMapaTexto = (obj) => {
        if (!obj || typeof obj !== 'object') return {};
        const limpo = {};
        Object.entries(obj).forEach(([k, v]) => {
            const pag = parseInt(k, 10);
            if (Number.isInteger(pag) && pag > 0 && typeof v === 'string' && v.trim()) {
                limpo[pag] = v.trim();
            }
        });
        return limpo;
    };

    const _sanitizarMapaContagem = (obj) => {
        if (!obj || typeof obj !== 'object') return {};
        const limpo = {};
        Object.entries(obj).forEach(([k, v]) => {
            const pag = parseInt(k, 10);
            const qtd = parseInt(v, 10);
            if (Number.isInteger(pag) && pag > 0 && Number.isInteger(qtd) && qtd > 1) {
                limpo[pag] = qtd;
            }
        });
        return limpo;
    };
    let _intervalos = _criarIntervalosVazios();
    let _intervalosSecundariosGerais = [];
    let _intervalosFavoritos = [];
    let _ultimaPecaAtiva = null;
    let _contextoEstrelaAtivo = null;
    let _ultimoCacheUI = null;
    let _analiseSeq = 0;
    let _emReconciliacao = false;

    function _sanitizarIntervalo(iv, modoSubtipo = null) {
        if (!iv || typeof iv !== 'object') return null;
        const inicio = Number(iv.inicio);
        const fim = Number(iv.fim);
        if (!Number.isInteger(inicio) || !Number.isInteger(fim) || inicio <= 0 || fim < inicio) {
            return null;
        }
        const limpo = { inicio, fim, fimEstimado: Boolean(iv.fimEstimado) };
        if (modoSubtipo === 'decisao') {
            limpo.subtipo = (
                iv.subtipo === 'decisao_denegatoria' ||
                iv.subtipo === 'acordao' ||
                iv.subtipo === 'embargos'
            ) ? iv.subtipo : 'sentenca';
        } else if (modoSubtipo === 'recurso_trancado') {
            limpo.subtipo = iv.subtipo === 'agravo_peticao' ? 'agravo_peticao' : 'recurso_ordinario';
        }
        if (typeof iv.idPje === 'string' && iv.idPje.trim()) {
            limpo.idPje = iv.idPje.trim().toLowerCase();
        }
        return limpo;
    }

    function _intervalosIguais(a, b) {
        if (a === b) return true;
        if (!a || !b) return false;
        return a.inicio === b.inicio && a.fim === b.fim && (a.subtipo || null) === (b.subtipo || null);
    }

    const _sanitizarFronteiras = (lista) => Array.isArray(lista)
        ? Array.from(new Set(lista.map(Number).filter(n => Number.isInteger(n) && n > 0))).sort((a, b) => a - b)
        : [];

    function _temAlgumIntervalo() {
        return PECAS_PRINCIPAIS.some(k => Boolean(_intervalos[k]))
            || _intervalosSecundariosGerais.length > 0
            || _intervalosFavoritos.length > 0;
    }

    function _extrairTrechosValidos(p) {
        return _extrairIntervalosMescladosPeca(p).map(iv => ({ inicio: iv.min, fim: iv.max }));
    }

    function _resolverIntervaloPorFronteiras(paginaAlvo, fronteirasSumario, primeiraPaginaSumario, totalPaginasPdf) {
        if (!Number.isInteger(paginaAlvo) || paginaAlvo <= 0) return null;
        if (!Array.isArray(fronteirasSumario) || fronteirasSumario.length === 0) return null;

        const limiteUltimoDoc = (Number.isInteger(primeiraPaginaSumario) && primeiraPaginaSumario > 1)
            ? primeiraPaginaSumario - 1
            : (Number.isInteger(totalPaginasPdf) && totalPaginasPdf > 0 ? totalPaginasPdf : null);
        if (limiteUltimoDoc && paginaAlvo > limiteUltimoDoc) return null;

        let lo = 0, hi = fronteirasSumario.length - 1, idx = -1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (fronteirasSumario[mid] <= paginaAlvo) { idx = mid; lo = mid + 1; }
            else { hi = mid - 1; }
        }
        if (idx === -1) return null;

        const inicio = fronteirasSumario[idx];
        const proxima = fronteirasSumario[idx + 1];
        let fim = inicio;
        let fimEstimado = false;

        if (Number.isInteger(proxima) && proxima > inicio) {
            fim = limiteUltimoDoc ? Math.min(proxima - 1, limiteUltimoDoc) : (proxima - 1);
        } else if (Number.isInteger(limiteUltimoDoc) && limiteUltimoDoc >= inicio) {
            fim = limiteUltimoDoc;
            fimEstimado = true;
        }
        return fim >= inicio ? { inicio, fim, fimEstimado } : null;
    }

    /**
     * Reconstrói _intervalosSumario a partir da fonte pura do sumário (_decisoes),
     * espelhando a precedência de ai_pje-parser.js sem promover intervalos de Peças Gerais ao sumário.
     */
    function _derivarIntervalosSumarioDasListas(fallbackIntervalos = null, dadosBrutos = null) {
        const decisaoPrincipal =
            [..._decisoes].reverse().find(d => d.subtipo === 'decisao_denegatoria')
            || [..._decisoes].reverse().find(d => d.subtipo !== 'embargos')
            || _decisoes[_decisoes.length - 1]
            || null;

        const base = {
            acordao: _sanitizarIntervalo(decisaoPrincipal, 'decisao')
        };

        // Fallback legado: aplica apenas quando a lista `decisoes` não existia no backup salvo
        if (_encontrado && fallbackIntervalos && typeof fallbackIntervalos === 'object') {
            const temListaDecisoes = Array.isArray(dadosBrutos?.decisoes);
            if (!temListaDecisoes && !base.acordao && fallbackIntervalos.acordao) {
                base.acordao = _sanitizarIntervalo(fallbackIntervalos.acordao, 'decisao');
            }
        }
        return base;
    }

    /**
     * Extrai os intervalos contíguos/mesclados de uma peça multi-trecho,
     * preservando lacunas omitidas entre trechos distintos.
     */
    function _extrairIntervalosMescladosPeca(p) {
        const trechosBrutos = (Array.isArray(p?.trechos) && p.trechos.length > 0)
            ? p.trechos
            : (p?.inicio && p?.fim ? [{ inicio: p.inicio, fim: p.fim }] : []);

        const trechosValidos = trechosBrutos
            .map(t => {
                const a = Number(t?.inicio?.pagina);
                const b = Number(t?.fim?.pagina);
                if (!Number.isInteger(a) || !Number.isInteger(b) || a <= 0 || b <= 0) return null;
                return { min: Math.min(a, b), max: Math.max(a, b) };
            })
            .filter(Boolean);

        if (trechosValidos.length === 0) return [];

        return [...trechosValidos]
            .sort((x, y) => x.min - y.min)
            .reduce((acc, iv) => {
                const ult = acc[acc.length - 1];
                if (ult && iv.min <= ult.max + 1) {
                    ult.max = Math.max(ult.max, iv.max);
                } else {
                    acc.push({ min: iv.min, max: iv.max });
                }
                return acc;
            }, []);
    }

    /**
     * Extrai [min, max] consolidados a partir dos intervalos válidos de uma peça.
     */
    function _extrairExtremosPeca(p) {
        const mesclados = _extrairIntervalosMescladosPeca(p);
        if (mesclados.length === 0) return null;
        return {
            min: mesclados[0].min,
            max: mesclados[mesclados.length - 1].max
        };
    }

    /**
     * FUNÇÃO PURA: computa todos os intervalos efetivos do zero a partir das 3 fontes independentes.
     * Sem efeitos colaterais, sem mutação externa, 100% determinística e testável.
     */
    function _computarIntervalosEfetivos({
        intervalosSumario,
        agravosInstrumento,
        fronteirasSumario = [],
        primeiraPaginaSumario = null,
        totalPaginasPdf = 0,
        pecasGerais = [],
        favoritos = [],
        shortcutState = null,
        docTipoFoco = null
    }) {
        const proximosIntervalos = _criarIntervalosVazios();
        const paginasAutoAtalho = {};
        const atribuicoesAgravo = new Map();
        const iniciosSumarioUsados = new Set();

        const chavesAgravo = Object.values(DOC_TIPO_RECURSO_PARA_ATALHO);
        const listaPecasGerais = Array.isArray(pecasGerais) ? pecasGerais : [];
        const listaAgravosSumario = Array.isArray(agravosInstrumento) ? agravosInstrumento : [];

        // ── A) AGRAVOS DE INSTRUMENTO (embargosAutora, embargosReu, embargosReu2) ──
        const paresAgravo = listaPecasGerais.filter(p =>
            p &&
            p.completa &&
            !p.invalida &&
            Object.prototype.hasOwnProperty.call(DOC_TIPO_RECURSO_PARA_ATALHO, p.docTipo)
        );

        // Prioridade 1: Peças Gerais de Agravo pareadas com o Sumário PJe (preserva lacunas multi-trecho)
        if (listaAgravosSumario.length > 0 && paresAgravo.length > 0) {
            const candidatos = [];
            paresAgravo.forEach(p => {
                const intervalosMesclados = _extrairIntervalosMescladosPeca(p);
                if (intervalosMesclados.length === 0) return;
                const atalhoKey = DOC_TIPO_RECURSO_PARA_ATALHO[p.docTipo];

                listaAgravosSumario.forEach(rec => {
                    const recFim = (Number.isInteger(rec.fim) && rec.fim >= rec.inicio) ? rec.fim : rec.inicio;
                    let overlapTotal = 0;
                    let menorDistInicio = Infinity;

                    intervalosMesclados.forEach(iv => {
                        const ov = Math.min(iv.max, recFim) - Math.max(iv.min, rec.inicio) + 1;
                        if (ov > 0) {
                            overlapTotal += ov;
                            menorDistInicio = Math.min(menorDistInicio, Math.abs(rec.inicio - iv.min));
                        }
                    });

                    if (overlapTotal > 0) {
                        candidatos.push({
                            docTipo: p.docTipo,
                            atalhoKey,
                            rec,
                            overlap: overlapTotal,
                            distInicio: menorDistInicio
                        });
                    }
                });
            });

            candidatos.sort((a, b) => {
                if (b.overlap !== a.overlap) return b.overlap - a.overlap;
                if (a.distInicio !== b.distInicio) return a.distInicio - b.distInicio;
                if (docTipoFoco) {
                    const aFoco = a.docTipo === docTipoFoco ? 0 : 1;
                    const bFoco = b.docTipo === docTipoFoco ? 0 : 1;
                    if (aFoco !== bFoco) return aFoco - bFoco;
                }
                return a.rec.inicio - b.rec.inicio;
            });

            candidatos.forEach(c => {
                if (atribuicoesAgravo.has(c.atalhoKey)) return;
                if (iniciosSumarioUsados.has(c.rec.inicio)) return;
                atribuicoesAgravo.set(c.atalhoKey, c.rec);
                iniciosSumarioUsados.add(c.rec.inicio);
                paginasAutoAtalho[c.atalhoKey] = c.rec.inicio;
            });
        }

        // Prioridade 2: Peças Gerais de Agravo sem correspondência no Sumário PJe (usa extremos diretos)
        paresAgravo.forEach(p => {
            const atalhoKey = DOC_TIPO_RECURSO_PARA_ATALHO[p.docTipo];
            if (atribuicoesAgravo.has(atalhoKey)) return;
            const ext = _extrairExtremosPeca(p);
            if (!ext) return;
            const ivGeral = { inicio: ext.min, fim: ext.max, fimEstimado: false };
            atribuicoesAgravo.set(atalhoKey, ivGeral);
            paginasAutoAtalho[atalhoKey] = ext.min;
        });

        // Prioridade 3: Atalho explicitamente MANUAL no ShortcutManager pareado com Sumário PJe
        if (listaAgravosSumario.length > 0 && shortcutState && typeof shortcutState === 'object') {
            const candidatosManual = [];
            chavesAgravo.forEach(atalhoKey => {
                if (atribuicoesAgravo.has(atalhoKey)) return;
                const cfg = shortcutState[atalhoKey];
                // Somente atalhos com origem === 'manual' e não customizados servem como âncora
                if (!cfg || typeof cfg !== 'object' || cfg.isCustom || cfg.origem !== 'manual') return;
                const pageAtalho = cfg.page;
                if (!Number.isInteger(pageAtalho) || pageAtalho <= 0) return;

                listaAgravosSumario.forEach(rec => {
                    if (iniciosSumarioUsados.has(rec.inicio)) return;
                    const recFim = (Number.isInteger(rec.fim) && rec.fim >= rec.inicio) ? rec.fim : rec.inicio;
                    if (pageAtalho >= rec.inicio && pageAtalho <= recFim) {
                        candidatosManual.push({
                            atalhoKey,
                            rec,
                            distInicio: Math.abs(pageAtalho - rec.inicio),
                            span: recFim - rec.inicio
                        });
                    }
                });
            });

            candidatosManual.sort((a, b) =>
                (a.distInicio - b.distInicio) || (a.span - b.span) || (a.rec.inicio - b.rec.inicio)
            );

            candidatosManual.forEach(c => {
                if (atribuicoesAgravo.has(c.atalhoKey) || iniciosSumarioUsados.has(c.rec.inicio)) return;
                atribuicoesAgravo.set(c.atalhoKey, c.rec);
                iniciosSumarioUsados.add(c.rec.inicio);
            });
        }

        chavesAgravo.forEach(atalhoKey => {
            const rec = atribuicoesAgravo.get(atalhoKey) || null;
            proximosIntervalos[atalhoKey] = _sanitizarIntervalo(rec);
        });

        // ── B) DECISÃO AGRAVADA / DENEGATÓRIA (acordao <-> sentenca) ──
        // Prioridade: Peças Gerais completa (sempre atualizada em edição/exclusão) > Sumário PJe
        Object.entries(DOC_TIPO_BASE_PARA_ATALHO).forEach(([docTipo, atalhoKey]) => {
            const parGeral = listaPecasGerais.find(p => p && p.docTipo === docTipo && p.completa && !p.invalida);
            const ext = parGeral ? _extrairExtremosPeca(parGeral) : null;
            if (ext) {
                const subtipoPreservado = intervalosSumario?.[atalhoKey]?.subtipo || 'decisao_denegatoria';
                proximosIntervalos[atalhoKey] = {
                    inicio: ext.min,
                    fim: ext.max,
                    fimEstimado: false,
                    subtipo: subtipoPreservado
                };
                paginasAutoAtalho[atalhoKey] = ext.min;
            } else {
                proximosIntervalos[atalhoKey] = _sanitizarIntervalo(
                    intervalosSumario?.[atalhoKey] || null,
                    atalhoKey === 'acordao' ? 'decisao' : null
                );
            }
        });

        // ── C) PEÇAS GERAIS SECUNDÁRIAS COMPLETAS (Tier 2 — Estrela Índigo, por trecho mesclado) ──
        const secundariosGerais = [];
        listaPecasGerais.forEach(p => {
            if (!p || !p.completa || p.invalida || !p.docTipo || DOC_TIPOS_DEDICADOS.has(p.docTipo)) return;
            const trechos = _extrairTrechosValidos(p);
            if (trechos.length === 0) return;
            const rotulo = p.nome
                || (window.JurisPecas ? JurisPecas.resolverNome(p.docTipo, p.docLabel) : (p.docLabel || p.docTipo));
            secundariosGerais.push({ docTipo: p.docTipo, docLabel: p.docLabel || null, rotulo, trechos });
        });

        // ── D) MARCADORES FAVORITOS RESOLVIDOS (Tier 3 — Estrela Âmbar) ──
        // Evita intervalo duplicado/divergente quando a peça já possui trechos exatos no Tier 2 (Peças Gerais)
        const docTiposCobertosNoTier2 = new Set(secundariosGerais.map(s => s.docTipo));
        const favoritosResolvidos = [];

        (Array.isArray(favoritos) ? favoritos : []).forEach(fav => {
            if (!fav || typeof fav !== 'object') return;
            if (fav.autoDocTipo && docTiposCobertosNoTier2.has(fav.autoDocTipo)) return;
            const page = Number(fav.page);
            const nome = typeof fav.nome === 'string' ? fav.nome.trim() : '';
            if (!Number.isInteger(page) || page <= 0 || !nome) return;
            if (totalPaginasPdf > 0 && page > totalPaginasPdf) return;

            const ivSumario = _resolverIntervaloPorFronteiras(page, fronteirasSumario, primeiraPaginaSumario, totalPaginasPdf);
            favoritosResolvidos.push({
                id: String(fav.id || `fav-${page}`),
                nome,
                page,
                criadoEm: Number.isFinite(fav.criadoEm) ? fav.criadoEm : 0,
                inicio: ivSumario ? ivSumario.inicio : page,
                fim: ivSumario ? ivSumario.fim : page,
                fimEstimado: ivSumario ? Boolean(ivSumario.fimEstimado) : false
            });
        });

        return {
            intervalos: proximosIntervalos,
            secundariosGerais,
            favoritosResolvidos,
            paginasAutoAtalho,
            recursosSumarioVinculados: iniciosSumarioUsados.size
        };
    }

    function isModoLegado() {
        return _analisado && !_encontrado;
    }

    function getState() {
        // Guarda C2: jamais persistir sumarioPecas antes da conclusão da análise (evita travamento em modo legado)
        if (!_analisado || _versao === 0) return null;

        const intervalosClone = _criarIntervalosVazios();
        PECAS_PRINCIPAIS.forEach(k => {
            if (_intervalos[k]) {
                const clone = {
                    inicio: _intervalos[k].inicio,
                    fim: _intervalos[k].fim,
                    fimEstimado: Boolean(_intervalos[k].fimEstimado)
                };
                if (k === 'acordao' && _intervalos[k].subtipo) {
                    clone.subtipo = _intervalos[k].subtipo;
                }
                intervalosClone[k] = clone;
            }
        });

        const clonarLista = (arr) => arr.map(x => ({
            inicio: x.inicio,
            fim: x.fim,
            fimEstimado: x.fimEstimado,
            ...(x.idPje ? { idPje: x.idPje } : {})
        }));

        return {
            versao: _versao,
            encontrado: _encontrado,
            pdfHash: _pdfHash,
            totalPaginasPdf: _totalPaginasPdf,
            primeiraPaginaSumario: _primeiraPaginaSumario,
            fronteirasSumario: _fronteirasSumario.slice(),
            decisoes: _decisoes.map(d => ({ inicio: d.inicio, fim: d.fim, fimEstimado: d.fimEstimado, subtipo: d.subtipo, ...(d.idPje ? { idPje: d.idPje } : {}) })),
            agravosInstrumento: clonarLista(_agravosInstrumento),
            recursosTrancados: _recursosTrancados.map(r => ({ inicio: r.inicio, fim: r.fim, fimEstimado: r.fimEstimado, subtipo: r.subtipo, ...(r.idPje ? { idPje: r.idPje } : {}) })),
            contraminutas: clonarLista(_contraminutas),
            contrarrazoes: clonarLista(_contrarrazoes),
            idsPorPaginaInicio: { ..._idsPorPaginaInicio },
            titulosPorPaginaInicio: { ..._titulosPorPaginaInicio },
            tiposPorPaginaInicio: { ..._tiposPorPaginaInicio },
            atosMultiplosPorPagina: { ..._atosMultiplosPorPagina },
            paginasFimEstimado: _paginasFimEstimado.slice(),
            intervalos: intervalosClone
        };
    }

    function setState(dados) {
        _analiseSeq += 1;

        if (!dados || typeof dados !== 'object') {
            reset();
            return;
        }

        _versao = Number.isInteger(dados.versao) ? dados.versao : 1;
        _analisado = true;
        _pdfHash = (typeof dados.pdfHash === 'string' && dados.pdfHash) ? dados.pdfHash : null;
        _totalPaginasPdf = (Number.isInteger(dados.totalPaginasPdf) && dados.totalPaginasPdf > 0)
            ? dados.totalPaginasPdf
            : 0;
        _primeiraPaginaSumario = (Number.isInteger(dados.primeiraPaginaSumario) && dados.primeiraPaginaSumario > 0)
            ? dados.primeiraPaginaSumario
            : null;
        _fronteirasSumario = _sanitizarFronteiras(dados.fronteirasSumario);
        _decisoes = Array.isArray(dados.decisoes)
            ? dados.decisoes.map(d => _sanitizarIntervalo(d, 'decisao')).filter(Boolean)
            : [];
        _agravosInstrumento = Array.isArray(dados.agravosInstrumento)
            ? dados.agravosInstrumento.map(a => _sanitizarIntervalo(a)).filter(Boolean)
            : [];
        _recursosTrancados = Array.isArray(dados.recursosTrancados)
            ? dados.recursosTrancados.map(r => _sanitizarIntervalo(r, 'recurso_trancado')).filter(Boolean)
            : [];
        _contraminutas = Array.isArray(dados.contraminutas)
            ? dados.contraminutas.map(c => _sanitizarIntervalo(c)).filter(Boolean)
            : [];
        _contrarrazoes = Array.isArray(dados.contrarrazoes)
            ? dados.contrarrazoes.map(c => _sanitizarIntervalo(c)).filter(Boolean)
            : [];
        _idsPorPaginaInicio = (dados.idsPorPaginaInicio && typeof dados.idsPorPaginaInicio === 'object')
            ? { ...dados.idsPorPaginaInicio }
            : {};
        _titulosPorPaginaInicio = _sanitizarMapaTexto(dados.titulosPorPaginaInicio);
        _tiposPorPaginaInicio = _sanitizarMapaTexto(dados.tiposPorPaginaInicio);
        _atosMultiplosPorPagina = _sanitizarMapaContagem(dados.atosMultiplosPorPagina);
        _paginasFimEstimado = _sanitizarFronteiras(dados.paginasFimEstimado);

        _intervalos = _criarIntervalosVazios();
        if (dados.intervalos && typeof dados.intervalos === 'object') {
            PECAS_PRINCIPAIS.forEach(k => {
                _intervalos[k] = _sanitizarIntervalo(dados.intervalos[k], k === 'acordao' ? 'decisao' : null);
            });
        }

        _encontrado = typeof dados.encontrado === 'boolean'
            ? dados.encontrado
            : Boolean(
                _primeiraPaginaSumario ||
                _fronteirasSumario.length > 0 ||
                _decisoes.length > 0 ||
                _agravosInstrumento.length > 0 ||
                _recursosTrancados.length > 0 ||
                _contraminutas.length > 0 ||
                _contrarrazoes.length > 0 ||
                _temAlgumIntervalo()
            );

        _intervalosSumario = _derivarIntervalosSumarioDasListas(dados.intervalos, dados);
        _intervalosSecundariosGerais = [];
        _intervalosFavoritos = [];
        _ultimaPecaAtiva = null;
        _contextoEstrelaAtivo = null;
        _ultimoCacheUI = null;

        atualizarEstadoNavegacao(null, true);
        if (window.ShortcutManager && typeof ShortcutManager.updateUI === 'function') {
            ShortcutManager.updateUI();
        }
    }

    function reset() {
        _analiseSeq += 1;
        _versao = getParserVersion();
        _analisado = false;
        _encontrado = false;
        _pdfHash = null;
        _totalPaginasPdf = 0;
        _primeiraPaginaSumario = null;
        _fronteirasSumario = [];
        _decisoes = [];
        _agravosInstrumento = [];
        _recursosTrancados = [];
        _contraminutas = [];
        _contrarrazoes = [];
        _idsPorPaginaInicio = {};
        _titulosPorPaginaInicio = {};
        _tiposPorPaginaInicio = {};
        _atosMultiplosPorPagina = {};
        _paginasFimEstimado = [];
        _intervalosSumario = _criarIntervalosSumarioVazios();
        _intervalos = _criarIntervalosVazios();
        _intervalosSecundariosGerais = [];
        _intervalosFavoritos = [];
        _ultimaPecaAtiva = null;
        _contextoEstrelaAtivo = null;
        _ultimoCacheUI = null;

        atualizarEstadoNavegacao(null, true);
        if (window.ShortcutManager && typeof ShortcutManager.updateUI === 'function') {
            ShortcutManager.updateUI();
        }
    }

    function marcarFalhaAnalise(totalPaginas) {
        _versao = 0;
        _analisado = true;
        _encontrado = false;
        _pdfHash = null;
        _primeiraPaginaSumario = null;
        _fronteirasSumario = [];
        _decisoes = [];
        _agravosInstrumento = [];
        _recursosTrancados = [];
        _contraminutas = [];
        _contrarrazoes = [];
        _idsPorPaginaInicio = {};
        _titulosPorPaginaInicio = {};
        _tiposPorPaginaInicio = {};
        _atosMultiplosPorPagina = {};
        _paginasFimEstimado = [];
        _intervalosSumario = _criarIntervalosSumarioVazios();
        _intervalos = _criarIntervalosVazios();
        _intervalosSecundariosGerais = [];
        _intervalosFavoritos = [];
        _totalPaginasPdf = (Number.isInteger(totalPaginas) && totalPaginas > 0) ? totalPaginas : 0;
        _ultimaPecaAtiva = null;
        _contextoEstrelaAtivo = null;
        _ultimoCacheUI = null;

        reconciliarRecursosComAlfinete({ permitirPreencherAtalho: false, atualizarUI: false });
        atualizarEstadoNavegacao(null, true);
        if (window.ShortcutManager && typeof ShortcutManager.updateUI === 'function') {
            ShortcutManager.updateUI();
        }
    }

    function precisaReanalisar(pdfHashAtual, totalPaginasAtual) {
        const versaoAtual = getParserVersion();
        // Auto-cura (C2): se um backup anterior tiver sido salvo vazio antes da análise, força reanálise
        if (_analisado && !_encontrado && !_pdfHash && _totalPaginasPdf === 0) {
            return true;
        }
        const paginasCompativeis =
            _totalPaginasPdf === 0 ||
            !totalPaginasAtual ||
            _totalPaginasPdf === totalPaginasAtual;
        const hashCompativel =
            !pdfHashAtual ||
            !_pdfHash ||
            _pdfHash === pdfHashAtual;

        // PARSER_VERSION (6) é o único gatilho: backups antigos atualizam 1 vez para v6 (zero loop)
        if (!paginasCompativeis || !hashCompativel) return true;
        if (!_analisado) return true;
        return _versao !== versaoAtual;
    }

    /**
     * Identifica se o sumário em memória já é válido para o PDF atual e precisa apenas
     * de enriquecimento silencioso de versão (ex.: backup v5 -> v6), sem tocar em atalhos FAB.
     */
    function isUpgradeDeVersao(pdfHashAtual, totalPaginasAtual) {
        if (!_analisado || !_encontrado || _versao <= 0) return false;
        const paginasCompativeis = _totalPaginasPdf === 0 || !totalPaginasAtual || _totalPaginasPdf === totalPaginasAtual;
        const hashCompativel = !pdfHashAtual || !_pdfHash || _pdfHash === pdfHashAtual;
        return paginasCompativeis && hashCompativel && _versao < getParserVersion();
    }

    function iniciarTokenAnalise() {
        _analiseSeq += 1;
        return _analiseSeq;
    }

    function isTokenValido(token, pdfDocRef) {
        if (token !== _analiseSeq || !pdfDocRef) return false;
        return Boolean(window.PdfEngine && PdfEngine.getPdfDoc() === pdfDocRef);
    }

    function _hidratarEstadoSumarioPuro(resultado, pdfHashAtual) {
        _versao = Number.isInteger(resultado.parserVersion) ? resultado.parserVersion : getParserVersion();
        _analisado = true;
        _encontrado = Boolean(resultado.encontrado);
        _pdfHash = pdfHashAtual || _pdfHash || null;
        _totalPaginasPdf = (Number.isInteger(resultado.totalPaginasPdf) && resultado.totalPaginasPdf > 0)
            ? resultado.totalPaginasPdf
            : 0;
        _primeiraPaginaSumario = (Number.isInteger(resultado.primeiraPaginaSumario) && resultado.primeiraPaginaSumario > 0)
            ? resultado.primeiraPaginaSumario
            : null;
        _fronteirasSumario = _sanitizarFronteiras(resultado.fronteirasSumario);
        _decisoes = Array.isArray(resultado.decisoes)
            ? resultado.decisoes.map(d => _sanitizarIntervalo(d, 'decisao')).filter(Boolean)
            : [];
        _agravosInstrumento = Array.isArray(resultado.agravosInstrumento)
            ? resultado.agravosInstrumento.map(a => _sanitizarIntervalo(a)).filter(Boolean)
            : [];
        _recursosTrancados = Array.isArray(resultado.recursosTrancados)
            ? resultado.recursosTrancados.map(r => _sanitizarIntervalo(r, 'recurso_trancado')).filter(Boolean)
            : [];
        _contraminutas = Array.isArray(resultado.contraminutas)
            ? resultado.contraminutas.map(c => _sanitizarIntervalo(c)).filter(Boolean)
            : [];
        _contrarrazoes = Array.isArray(resultado.contrarrazoes)
            ? resultado.contrarrazoes.map(c => _sanitizarIntervalo(c)).filter(Boolean)
            : [];
        _idsPorPaginaInicio = (resultado.idsPorPaginaInicio && typeof resultado.idsPorPaginaInicio === 'object')
            ? { ...resultado.idsPorPaginaInicio }
            : {};
        _titulosPorPaginaInicio = _sanitizarMapaTexto(resultado.titulosPorPaginaInicio);
        _tiposPorPaginaInicio = _sanitizarMapaTexto(resultado.tiposPorPaginaInicio);
        _atosMultiplosPorPagina = _sanitizarMapaContagem(resultado.atosMultiplosPorPagina);
        _paginasFimEstimado = _sanitizarFronteiras(resultado.paginasFimEstimado);

        const ivRes = resultado.intervalos || {};
        _intervalosSumario = {
            acordao: _sanitizarIntervalo(ivRes.acordao || ivRes.sentenca, 'decisao')
        };
    }

    // Atualiza o sumário sem mutar botões FAB (usado no upgrade silencioso e pela Bridge)
    function atualizarSumarioSilencioso(resultado, pdfHashAtual) {
        if (!resultado || typeof resultado !== 'object') return;
        _hidratarEstadoSumarioPuro(resultado, pdfHashAtual);
        const res = reconciliarRecursosComAlfinete({ permitirPreencherAtalho: false, atualizarUI: false });
        atualizarEstadoNavegacao(null, true);
        if (res?.atualizouIntervalo && window.ShortcutManager && typeof ShortcutManager.updateUI === 'function') {
            ShortcutManager.updateUI();
        }
    }

    function aplicarResultadoSumario(resultado, pdfHashAtual) {
        if (!resultado || typeof resultado !== 'object') {
            return { preenchidos: [], recursosSemVinculo: 0 };
        }

        _hidratarEstadoSumarioPuro(resultado, pdfHashAtual);

        const preenchidos = [];
        if (window.ShortcutManager && resultado.atalhos) {
            const tiposBase = ShortcutManager.preencherSeVazio(resultado.atalhos);
            tiposBase.forEach(type => {
                preenchidos.push({
                    type,
                    rotulo: ShortcutManager.getBaseRotulo(type),
                    page: resultado.atalhos[type]
                });
            });
        }

        const resRecursos = reconciliarRecursosComAlfinete({ atualizarUI: false });
        if (resRecursos && Array.isArray(resRecursos.preenchidos)) {
            resRecursos.preenchidos.forEach(item => preenchidos.push(item));
        }

        const recursosSemVinculo = Math.max(
            0,
            _agravosInstrumento.length - (resRecursos?.recursosSumarioVinculados || 0)
        );

        atualizarEstadoNavegacao(null, true);
        if (window.ShortcutManager && typeof ShortcutManager.updateUI === 'function') {
            ShortcutManager.updateUI();
        }
        return { preenchidos, recursosSemVinculo };
    }

    function reconciliarRecursosComAlfinete(opts = {}) {
        if (_emReconciliacao) {
            return { preenchidos: [], atualizouIntervalo: false, recursosSumarioVinculados: 0 };
        }
        _emReconciliacao = true;

        try {
            const permitirPreencherAtalho = opts.permitirPreencherAtalho !== false;
            const pecasGerais = window.GeneralPinsManager?.obterPecasAgrupadas?.() || [];
            const favoritos = window.FavoritosPanelManager?.getState?.() || [];
            const shortcutState = window.ShortcutManager?.getState?.() || null;
            const totalPaginasAtual = window.PdfEngine?.getPdfDoc?.()?.numPages || _totalPaginasPdf || 0;

            const resultado = _computarIntervalosEfetivos({
                intervalosSumario: _intervalosSumario,
                agravosInstrumento: _agravosInstrumento,
                fronteirasSumario: _fronteirasSumario,
                primeiraPaginaSumario: _primeiraPaginaSumario,
                totalPaginasPdf: totalPaginasAtual,
                pecasGerais,
                favoritos,
                shortcutState,
                docTipoFoco: opts.docTipoFoco || null
            });

            let atualizouIntervalo = false;
            PECAS_PRINCIPAIS.forEach(k => {
                if (!_intervalosIguais(_intervalos[k], resultado.intervalos[k])) {
                    _intervalos[k] = resultado.intervalos[k];
                    atualizouIntervalo = true;
                }
            });

            if (JSON.stringify(_intervalosSecundariosGerais) !== JSON.stringify(resultado.secundariosGerais)) {
                _intervalosSecundariosGerais = resultado.secundariosGerais;
                atualizouIntervalo = true;
            }

            if (JSON.stringify(_intervalosFavoritos) !== JSON.stringify(resultado.favoritosResolvidos)) {
                _intervalosFavoritos = resultado.favoritosResolvidos;
                atualizouIntervalo = true;
            }

            const preenchidos = [];
            if (permitirPreencherAtalho && window.ShortcutManager && Object.keys(resultado.paginasAutoAtalho).length > 0) {
                const tiposPreenchidos = ShortcutManager.preencherSeVazio(resultado.paginasAutoAtalho);
                tiposPreenchidos.forEach(type => {
                    preenchidos.push({
                        type,
                        rotulo: ShortcutManager.getBaseRotulo(type),
                        page: resultado.paginasAutoAtalho[type]
                    });
                });
            }

            if ((atualizouIntervalo || preenchidos.length > 0) && opts.atualizarUI !== false) {
                atualizarEstadoNavegacao(null, true);
                if (window.ShortcutManager && typeof ShortcutManager.updateUI === 'function') {
                    ShortcutManager.updateUI();
                }
            }

            return {
                preenchidos,
                atualizouIntervalo,
                recursosSumarioVinculados: resultado.recursosSumarioVinculados
            };
        } finally {
            _emReconciliacao = false;
        }
    }

    function obterIntervaloPeca(type) {
        const iv = _intervalos[type];
        return iv ? { ...iv } : null;
    }

    function obterContextoEstrelaAtivo() {
        return _contextoEstrelaAtivo ? { ..._contextoEstrelaAtivo } : null;
    }

    function obterPecaAtiva(pageNum) {
        if (!Number.isInteger(pageNum) || pageNum <= 0) return null;

        const escolherMelhor = (atual, cand) => {
            if (!atual) return cand;
            if (cand.span !== atual.span) return cand.span < atual.span ? cand : atual;
            if (cand.inicio !== atual.inicio) return cand.inicio > atual.inicio ? cand : atual;
            return String(cand.type).localeCompare(String(atual.type)) < 0 ? cand : atual;
        };

        // TIER 1: 4 botões dedicados + apenas Decisão Denegatória do sumário (exclusivo — Estrela não pulsa)
        let melhor = null;
        for (let i = 0; i < PECAS_PRINCIPAIS.length; i++) {
            const type = PECAS_PRINCIPAIS[i];
            const iv = _intervalos[type];
            if (!iv || !Number.isInteger(iv.fim) || iv.fim < iv.inicio || pageNum < iv.inicio || pageNum > iv.fim) continue;
            const rotulo = (type === 'acordao' && iv.subtipo && ROTULOS_DECISAO[iv.subtipo])
                ? ROTULOS_DECISAO[iv.subtipo]
                : (window.ShortcutManager?.getBaseRotulo ? ShortcutManager.getBaseRotulo(type) : type);
            melhor = escolherMelhor(melhor, {
                type, fabKey: type, pulseVariant: null, origem: 'dedicada',
                rotulo, inicio: iv.inicio, fim: iv.fim, fimEstimado: Boolean(iv.fimEstimado), span: iv.fim - iv.inicio
            });
        }
        for (let i = 0; i < _decisoes.length; i++) {
            const dec = _decisoes[i];
            if (!dec || dec.subtipo !== 'decisao_denegatoria' || !Number.isInteger(dec.fim) || dec.fim < dec.inicio || pageNum < dec.inicio || pageNum > dec.fim) continue;
            melhor = escolherMelhor(melhor, {
                type: `decisao:${dec.subtipo}`, fabKey: 'acordao', pulseVariant: null, origem: 'dedicada',
                rotulo: ROTULOS_DECISAO[dec.subtipo] || 'Decisão Denegatória',
                inicio: dec.inicio, fim: dec.fim, fimEstimado: Boolean(dec.fimEstimado), span: dec.fim - dec.inicio
            });
        }
        if (melhor) return melhor;

        // TIER 2: Peças Gerais secundárias completas (por trecho) -> Estrela Índigo
        for (let i = 0; i < _intervalosSecundariosGerais.length; i++) {
            const sec = _intervalosSecundariosGerais[i];
            for (let j = 0; j < sec.trechos.length; j++) {
                const tr = sec.trechos[j];
                if (pageNum < tr.inicio || pageNum > tr.fim) continue;
                melhor = escolherMelhor(melhor, {
                    type: `geral:${sec.docTipo}`, fabKey: 'favorito', pulseVariant: 'geral', origem: 'geral',
                    docTipo: sec.docTipo, docLabel: sec.docLabel, rotulo: sec.rotulo,
                    inicio: tr.inicio, fim: tr.fim, fimEstimado: false, span: tr.fim - tr.inicio
                });
            }
        }
        if (melhor) return melhor;

        // TIER 3: Marcadores Favoritos -> Estrela Dourada/Âmbar (prioriza o mais próximo da página atual)
        let melhorFav = null;
        for (let i = 0; i < _intervalosFavoritos.length; i++) {
            const fav = _intervalosFavoritos[i];
            if (pageNum < fav.inicio || pageNum > fav.fim) continue;
            const cand = {
                type: `favorito:${fav.id}`, fabKey: 'favorito', pulseVariant: 'favorito', origem: 'favorito',
                favoritoId: fav.id, favoritoPage: fav.page, criadoEm: fav.criadoEm,
                rotulo: fav.nome, inicio: fav.inicio, fim: fav.fim, fimEstimado: Boolean(fav.fimEstimado),
                dist: Math.abs(pageNum - fav.page), anteriorOuAtual: fav.page <= pageNum ? 0 : 1,
                span: fav.fim - fav.inicio
            };
            if (!melhorFav
                || cand.dist < melhorFav.dist
                || (cand.dist === melhorFav.dist && cand.anteriorOuAtual < melhorFav.anteriorOuAtual)
                || (cand.dist === melhorFav.dist && cand.anteriorOuAtual === melhorFav.anteriorOuAtual && cand.span < melhorFav.span)
                || (cand.dist === melhorFav.dist && cand.anteriorOuAtual === melhorFav.anteriorOuAtual && cand.span === melhorFav.span && cand.criadoEm > melhorFav.criadoEm)
            ) {
                melhorFav = cand;
            }
        }
        if (melhorFav) return melhorFav;

        // TIER 4: Peças não vinculadas do sumário PJe (decisões originárias, agravos não vinculados e recursos trancados — sem pulso)
        for (let i = 0; i < _decisoes.length; i++) {
            const dec = _decisoes[i];
            if (!dec || dec.subtipo === 'decisao_denegatoria' || !Number.isInteger(dec.fim) || dec.fim < dec.inicio || pageNum < dec.inicio || pageNum > dec.fim) continue;
            melhor = escolherMelhor(melhor, {
                type: `decisao:${dec.subtipo}`, fabKey: null, pulseVariant: null, origem: 'sumario_ambiguo',
                rotulo: ROTULOS_DECISAO[dec.subtipo] || 'Sentença',
                inicio: dec.inicio, fim: dec.fim, fimEstimado: Boolean(dec.fimEstimado), span: dec.fim - dec.inicio
            });
        }
        for (let i = 0; i < _agravosInstrumento.length; i++) {
            const rec = _agravosInstrumento[i];
            if (!rec || !Number.isInteger(rec.fim) || rec.fim < rec.inicio || pageNum < rec.inicio || pageNum > rec.fim) continue;
            melhor = escolherMelhor(melhor, {
                type: 'agravoInstrumento', fabKey: null, pulseVariant: null, origem: 'sumario_ambiguo',
                rotulo: 'Agravo de Instrumento',
                inicio: rec.inicio, fim: rec.fim, fimEstimado: Boolean(rec.fimEstimado), span: rec.fim - rec.inicio
            });
        }
        for (let i = 0; i < _recursosTrancados.length; i++) {
            const rec = _recursosTrancados[i];
            if (!rec || !Number.isInteger(rec.fim) || rec.fim < rec.inicio || pageNum < rec.inicio || pageNum > rec.fim) continue;
            melhor = escolherMelhor(melhor, {
                type: `recursoTrancado:${rec.subtipo}`, fabKey: null, pulseVariant: null, origem: 'sumario_ambiguo',
                rotulo: ROTULOS_RECURSO_TRANCADO[rec.subtipo] || 'Recurso Trancado',
                inicio: rec.inicio, fim: rec.fim, fimEstimado: Boolean(rec.fimEstimado), span: rec.fim - rec.inicio
            });
        }
        return melhor;
    }

    function obterSugestaoExtratorParaPagina(pageNum) {
        if (!Number.isInteger(pageNum) || pageNum <= 0) return null;
        const peca = obterPecaAtiva(pageNum);
        if (!peca) {
            if (!HABILITAR_SUGESTOES_SUMARIO_GENERICO) return null;
            const docSumario = obterDocumentoSumarioParaPagina(pageNum);
            if (!docSumario || docSumario.origem !== 'sumario_generico' || !docSumario.tituloReal) return null;
            const cl = window.JurisPecas?.classificarTituloSumario?.(docSumario.tituloReal, docSumario.tipoColunaNorm);
            if (!cl) return null;
            return {
                rotulo: docSumario.tituloReal,
                inicio: docSumario.inicio,
                fim: docSumario.fim,
                fimEstimado: Boolean(docSumario.fimEstimado),
                origem: 'sumario_generico',
                docTipo: cl.extratorDocTipo,
                docLabel: cl.extratorDocLabel || null,
                fabKey: null,
                ambiguidade: cl.extratorAmbiguidade || null
            };
        }

        const base = {
            rotulo: peca.rotulo, inicio: peca.inicio, fim: peca.fim,
            fimEstimado: Boolean(peca.fimEstimado), origem: peca.origem || 'dedicada'
        };

        if (peca.origem === 'geral' && peca.docTipo) {
            const isCustom = String(peca.docTipo).startsWith('custom_');
            return {
                ...base, docTipo: peca.docTipo,
                docLabel: isCustom ? (peca.docLabel || peca.rotulo) : (peca.docLabel || null),
                fabKey: 'favorito', ambiguidade: null
            };
        }
        if (peca.origem === 'favorito') {
            const cl = window.JurisPecas?.classificarNomeLivre?.(peca.rotulo);
            if (!cl) return null;
            return {
                ...base, docTipo: cl.extratorDocTipo, docLabel: cl.extratorDocLabel || null,
                fabKey: 'favorito', ambiguidade: cl.extratorAmbiguidade || null
            };
        }
        if (peca.fabKey && ATALHO_PARA_DOC_TIPO[peca.fabKey]) {
            return { ...base, docTipo: ATALHO_PARA_DOC_TIPO[peca.fabKey], docLabel: null, fabKey: peca.fabKey, ambiguidade: null };
        }
        if (peca.type === 'decisao:sentenca' || peca.type === 'decisao:acordao' || peca.type === 'decisao:embargos') {
            return { ...base, docTipo: 'decisao_originaria', docLabel: null, fabKey: null, ambiguidade: null };
        }
        if (peca.type === 'recursoTrancado:recurso_ordinario') {
            return { ...base, docTipo: 'inicial', docLabel: null, fabKey: null, ambiguidade: null };
        }
        if (peca.type === 'recursoTrancado:agravo_peticao') {
            return { ...base, docTipo: 'agravo_peticao_trancado', docLabel: null, fabKey: null, ambiguidade: null };
        }
        if (peca.type === 'agravoInstrumento') {
            return { ...base, docTipo: null, docLabel: null, fabKey: null, ambiguidade: 'agravo_instrumento' };
        }
        return null;
    }

    function obterSugestaoClassificacaoParaPagina(pageNum) {
        if (!Number.isInteger(pageNum) || pageNum <= 0) return null;
        const peca = obterPecaAtiva(pageNum);
        if (!peca) {
            if (!HABILITAR_SUGESTOES_SUMARIO_GENERICO) return null;
            const docSumario = obterDocumentoSumarioParaPagina(pageNum);
            if (!docSumario || docSumario.origem !== 'sumario_generico' || !docSumario.tituloReal) return null;
            const cl = window.JurisPecas?.classificarTituloSumario?.(docSumario.tituloReal, docSumario.tipoColunaNorm);
            if (!cl) return null;
            return {
                rotuloPeca: docSumario.tituloReal,
                inicio: docSumario.inicio,
                fim: docSumario.fim,
                fimEstimado: Boolean(docSumario.fimEstimado),
                origem: 'sumario_generico',
                docLabel: cl.docLabel,
                fase: cl.fase,
                poloSugerido: cl.poloSugerido,
                isPoloAmbiguo: Boolean(cl.isPoloAmbiguo),
                abrirEtapaPolo: cl.abrirEtapaPolo !== false,
                nomeManualSugerido: cl.nomeManualSugerido || null,
                exigirTerceiroHint: Boolean(cl.exigirTerceiroHint)
            };
        }

        const base = {
            rotuloPeca: peca.rotulo, inicio: peca.inicio, fim: peca.fim,
            fimEstimado: Boolean(peca.fimEstimado), origem: peca.origem || 'dedicada',
            nomeManualSugerido: null, exigirTerceiroHint: false, abrirEtapaPolo: true
        };

        if (peca.origem === 'geral' && peca.docTipo) {
            const mapped = window.JurisPecas?.mapearDocTipoParaClassificacao?.(peca.docTipo, peca.docLabel || peca.rotulo);
            return mapped ? { ...base, ...mapped } : null;
        }
        if (peca.origem === 'favorito') {
            const cl = window.JurisPecas?.classificarNomeLivre?.(peca.rotulo);
            if (!cl) return null;
            return {
                ...base, docLabel: cl.docLabel, fase: cl.fase,
                poloSugerido: cl.poloSugerido, isPoloAmbiguo: Boolean(cl.isPoloAmbiguo),
                abrirEtapaPolo: cl.abrirEtapaPolo !== false,
                nomeManualSugerido: cl.nomeManualSugerido || null,
                exigirTerceiroHint: Boolean(cl.exigirTerceiroHint)
            };
        }
        if (
            peca.fabKey === 'embargosAutora' ||
            peca.fabKey === 'embargosReu' ||
            peca.fabKey === 'embargosReu2' ||
            peca.type === 'agravoInstrumento'
        ) {
            return { ...base, docLabel: 'Agravo de Instrumento', fase: 1, poloSugerido: 'Agravante', isPoloAmbiguo: false };
        }
        if (peca.type === 'recursoTrancado:recurso_ordinario') {
            return { ...base, docLabel: 'Recurso Ordinário (Trancado)', fase: 2, poloSugerido: 'Agravante', isPoloAmbiguo: false };
        }
        if (peca.type === 'recursoTrancado:agravo_peticao') {
            return { ...base, docLabel: 'Agravo de Petição (Trancado)', fase: 2, poloSugerido: 'Agravante', isPoloAmbiguo: false };
        }
        if (peca.fabKey === 'acordao' || String(peca.type).startsWith('decisao:')) {
            let subtipo = String(peca.type).startsWith('decisao:') ? peca.type.split(':')[1] : null;
            if (!subtipo && _intervalos.acordao && _intervalos.acordao.inicio === peca.inicio && _intervalos.acordao.fim === peca.fim) {
                subtipo = _intervalos.acordao.subtipo || null;
            }
            if (!subtipo) {
                const decMatch = _decisoes.find(d => d.inicio === peca.inicio && d.fim === peca.fim);
                subtipo = decMatch ? decMatch.subtipo : 'decisao_denegatoria';
            }
            if (subtipo === 'decisao_denegatoria') {
                return { ...base, docLabel: 'Despacho Denegatório (1ª Instância)', fase: 3, poloSugerido: 'Juízo', isPoloAmbiguo: false };
            }
            if (subtipo === 'acordao') {
                return { ...base, docLabel: 'Acórdão do Colegiado (TRT)', fase: 3, poloSugerido: 'Tribunal', isPoloAmbiguo: false };
            }
            return { ...base, docLabel: null, fase: 3, poloSugerido: null, isPoloAmbiguo: true, abrirEtapaPolo: false };
        }
        return null;
    }

    function sincronizarPulsoAtivo() {
        if (window.ShortcutManager && typeof ShortcutManager.getFabId === 'function') {
            PECAS_PRINCIPAIS.forEach(type => {
                const btn = document.getElementById(ShortcutManager.getFabId(type));
                if (btn) btn.classList.remove('is-reading-piece');
            });
        }

        const activeTab = document.body.dataset.activeTab || 'leitura';
        const temPdf = Boolean(window.PdfEngine && PdfEngine.getPdfDoc());
        const peca = (activeTab === 'leitura' && temPdf) ? _ultimaPecaAtiva : null;

        if (!peca || !peca.fabKey) {
            _contextoEstrelaAtivo = null;
            window.FavoritosPanelManager?.atualizarBotaoEstrela?.();
            return;
        }

        if (peca.fabKey === 'favorito') {
            _contextoEstrelaAtivo = {
                origem: peca.origem,
                pulseVariant: peca.pulseVariant,
                rotulo: peca.rotulo,
                inicio: peca.inicio,
                fim: peca.fim,
                fimEstimado: Boolean(peca.fimEstimado)
            };
            window.FavoritosPanelManager?.atualizarBotaoEstrela?.();
            return;
        }

        _contextoEstrelaAtivo = null;
        window.FavoritosPanelManager?.atualizarBotaoEstrela?.();

        const shortcutState = window.ShortcutManager?.getState?.() || null;
        if (shortcutState && shortcutState[peca.fabKey]?.isCustom) return;

        const btnAtivo = window.ShortcutManager?.getFabId
            ? document.getElementById(ShortcutManager.getFabId(peca.fabKey))
            : null;
        if (btnAtivo) btnAtivo.classList.add('is-reading-piece');
    }

    function _obterFronteirasNavegaveis(totalPags) {
        if (!_encontrado || !Number.isInteger(totalPags) || totalPags <= 0) return [];
        const pontos = [];
        if (_fronteirasSumario.length > 0 && _fronteirasSumario[0] > 1) {
            pontos.push(1);
        }
        for (let i = 0; i < _fronteirasSumario.length; i++) {
            const p = _fronteirasSumario[i];
            if (p >= 1 && p <= totalPags) pontos.push(p);
        }
        if (Number.isInteger(_primeiraPaginaSumario) && _primeiraPaginaSumario >= 1 && _primeiraPaginaSumario <= totalPags) {
            pontos.push(_primeiraPaginaSumario);
        }
        return Array.from(new Set(pontos)).sort((a, b) => a - b);
    }

    function obterDocumentoSumarioParaPagina(pageNum) {
        if (!_encontrado || !Number.isInteger(pageNum) || pageNum <= 0) return null;
        const totalPags = window.PdfEngine?.getPdfDoc?.()?.numPages || _totalPaginasPdf || 0;
        if (totalPags > 0 && pageNum > totalPags) return null;

        if (_fronteirasSumario.length > 0 && pageNum < _fronteirasSumario[0]) {
            return {
                type: 'sumario:capa',
                fabKey: null,
                pulseVariant: null,
                origem: 'sumario_borda',
                rotulo: 'Capa do Processo',
                tituloReal: null,
                tipoColunaNorm: '',
                inicio: 1,
                fim: _fronteirasSumario[0] - 1,
                fimEstimado: false,
                qtdAtos: 1
            };
        }

        if (Number.isInteger(_primeiraPaginaSumario) && pageNum >= _primeiraPaginaSumario && totalPags >= _primeiraPaginaSumario) {
            return {
                type: 'sumario:indice',
                fabKey: null,
                pulseVariant: null,
                origem: 'sumario_borda',
                rotulo: 'Sumário PJe',
                tituloReal: null,
                tipoColunaNorm: '',
                inicio: _primeiraPaginaSumario,
                fim: totalPags,
                fimEstimado: false,
                qtdAtos: 1
            };
        }

        const iv = _resolverIntervaloPorFronteiras(pageNum, _fronteirasSumario, _primeiraPaginaSumario, totalPags);
        if (!iv) return null;

        const tituloReal = (typeof _titulosPorPaginaInicio[iv.inicio] === 'string' && _titulosPorPaginaInicio[iv.inicio].trim())
            ? _titulosPorPaginaInicio[iv.inicio].trim()
            : null;
        const tipoColunaNorm = typeof _tiposPorPaginaInicio[iv.inicio] === 'string'
            ? _tiposPorPaginaInicio[iv.inicio]
            : '';
        const qtdAtos = Number.isInteger(_atosMultiplosPorPagina[iv.inicio]) && _atosMultiplosPorPagina[iv.inicio] > 1
            ? _atosMultiplosPorPagina[iv.inicio]
            : 1;
        const fimEstimadoPorLink = _paginasFimEstimado.includes(iv.inicio);

        return {
            type: `sumario:doc:${iv.inicio}`,
            fabKey: null,
            pulseVariant: null,
            origem: 'sumario_generico',
            rotulo: tituloReal || 'Documento do processo',
            tituloReal,
            tipoColunaNorm,
            inicio: iv.inicio,
            fim: iv.fim,
            fimEstimado: Boolean(iv.fimEstimado || fimEstimadoPorLink),
            qtdAtos
        };
    }

    function obterAlvoNavegacao(pageNum) {
        const pecaPrincipal = obterPecaAtiva(pageNum);
        if (pecaPrincipal) {
            return { peca: pecaPrincipal, isPrincipalOuFavorita: true };
        }
        const docSumario = obterDocumentoSumarioParaPagina(pageNum);
        if (docSumario) {
            return { peca: docSumario, isPrincipalOuFavorita: false };
        }
        return null;
    }

    /**
     * Prioridade: peça ativa já qualificada com parte (Tiers 1–4) prevalece
     * sobre o título genérico do sumário (ex.: "Agravo (Autora)" > "Agravo de Instrumento").
     */
    function obterTituloSugeridoParaFavorito(pageNum) {
        if (!Number.isInteger(pageNum) || pageNum <= 0) return '';
        const peca = obterPecaAtiva(pageNum);
        if (peca?.rotulo) return peca.rotulo;

        const docSumario = obterDocumentoSumarioParaPagina(pageNum);
        if (!docSumario) return '';
        if (docSumario.origem === 'sumario_generico') {
            return docSumario.tituloReal || '';
        }
        return docSumario.rotulo || '';
    }

    function _formatarTooltipEAriaNavegacao(peca, direcao, labelPag, incluirShiftHint = true) {
        const totalPagsDoc = Math.max(1, (peca.fim - peca.inicio) + 1);
        const sufixoAtos = peca.qtdAtos > 1 ? ` (+${peca.qtdAtos - 1})` : '';
        const sufixoPags = totalPagsDoc > 1 ? ` · ${totalPagsDoc} págs.` : '';
        const sufixoEst = (direcao === 'fim' && peca.fimEstimado) ? ', fim estimado' : '';
        const prefixo = direcao === 'inicio' ? 'Início' : 'Fim';
        const linhaPrincipal = `${prefixo}: ${peca.rotulo}${sufixoAtos} (fl. ${labelPag}${sufixoPags}${sufixoEst})`;
        const atalhoBase = direcao === 'inicio' ? '[Alt+PgUp]' : '[Alt+PgDn]';
        const atalhoShift = incluirShiftHint
            ? (direcao === 'inicio' ? ' · [Shift+Clique] Doc. anterior' : ' · [Shift+Clique] Próximo doc.')
            : '';
        return {
            tooltip: `${linhaPrincipal}\n${atalhoBase}${atalhoShift}`,
            ariaLabel: linhaPrincipal
        };
    }

    /**
     * Ponto único de mutação visual/ARIA dos botões #btn-scroll-top e #btn-scroll-bottom.
     * Elimina qualquer risco de classes ou atributos residuais entre trocas de aba/estado.
     */
    function _aplicarVisualBotoesNavegacao(btnTop, btnBot, estado) {
        const CLASSES_GERENCIADAS = ['is-hidden', 'is-piece-inactive', 'is-piece-active', 'is-piece-muted-navigable'];
        const aplicarEm = (btn, cfg) => {
            btn.classList.remove(...CLASSES_GERENCIADAS);
            if (cfg.hidden) btn.classList.add('is-hidden');
            if (cfg.modo === 'active') btn.classList.add('is-piece-active');
            else if (cfg.modo === 'muted-navigable') btn.classList.add('is-piece-inactive', 'is-piece-muted-navigable');
            else if (cfg.modo === 'disabled') btn.classList.add('is-piece-inactive');

            if (cfg.disabled) btn.setAttribute('aria-disabled', 'true');
            else btn.removeAttribute('aria-disabled');

            if (cfg.tooltip) btn.setAttribute('data-tooltip', cfg.tooltip);
            else btn.removeAttribute('data-tooltip');

            btn.title = cfg.title ?? '';
            if (cfg.ariaLabel) btn.setAttribute('aria-label', cfg.ariaLabel);
        };

        aplicarEm(btnTop, estado.top);
        aplicarEm(btnBot, estado.bottom);
    }

    function atualizarEstadoNavegacao(pageNum = null, forcar = false) {
        const btnTop = document.getElementById('btn-scroll-top');
        const btnBot = document.getElementById('btn-scroll-bottom');
        if (!btnTop || !btnBot) return;

        const activeTab = document.body.dataset.activeTab || 'leitura';

        if (activeTab === 'historico') {
            _aplicarVisualBotoesNavegacao(btnTop, btnBot, {
                top:    { modo: 'plain', disabled: false, hidden: false, tooltip: null, title: 'Voltar ao Topo', ariaLabel: 'Voltar ao Topo' },
                bottom: { modo: 'plain', disabled: false, hidden: false, tooltip: null, title: 'Ir para o Final', ariaLabel: 'Ir para o Final' }
            });
            _ultimaPecaAtiva = null;
            sincronizarPulsoAtivo();
            _ultimoCacheUI = 'historico';
            if (typeof checkScrollFabState === 'function') checkScrollFabState();
            return;
        }

        const pdfDoc = window.PdfEngine ? PdfEngine.getPdfDoc() : null;
        if (!pdfDoc) {
            if (!forcar && _ultimoCacheUI === 'leitura:sem-pdf') return;
            _aplicarVisualBotoesNavegacao(btnTop, btnBot, {
                top:    { modo: 'plain', disabled: false, hidden: true, tooltip: null, title: 'Voltar ao Topo', ariaLabel: 'Voltar ao Topo' },
                bottom: { modo: 'plain', disabled: false, hidden: true, tooltip: null, title: 'Ir para o Final', ariaLabel: 'Ir para o Final' }
            });
            _ultimaPecaAtiva = null;
            sincronizarPulsoAtivo();
            _ultimoCacheUI = 'leitura:sem-pdf';
            return;
        }

        const paginaAtual = (Number.isInteger(pageNum) && pageNum > 0)
            ? pageNum
            : (PdfEngine.getCurrentPage() || 1);
        const totalPags = pdfDoc.numPages || _totalPaginasPdf || 1;

        if (!_analisado) {
            const cacheKey = 'leitura:analisando';
            if (!forcar && _ultimoCacheUI === cacheKey) return;
            _ultimoCacheUI = cacheKey;
            _ultimaPecaAtiva = null;

            _aplicarVisualBotoesNavegacao(btnTop, btnBot, {
                top:    { modo: 'disabled', disabled: true, hidden: false, tooltip: 'Analisando sumário do processo...', title: '', ariaLabel: 'Analisando sumário do processo' },
                bottom: { modo: 'disabled', disabled: true, hidden: false, tooltip: 'Analisando sumário do processo...', title: '', ariaLabel: 'Analisando sumário do processo' }
            });
            sincronizarPulsoAtivo();
            return;
        }

        if (!_encontrado) {
            const pecaFallback = _temAlgumIntervalo() ? obterPecaAtiva(paginaAtual) : null;

            if (pecaFallback) {
                const labelIni = typeof PdfEngine.getDisplayLabel === 'function' ? PdfEngine.getDisplayLabel(pecaFallback.inicio) : pecaFallback.inicio;
                const labelFim = typeof PdfEngine.getDisplayLabel === 'function' ? PdfEngine.getDisplayLabel(pecaFallback.fim) : pecaFallback.fim;
                const cacheKey = `leitura:legado-peca:${pecaFallback.type}:${pecaFallback.fabKey || 'none'}:${pecaFallback.pulseVariant || 'none'}:${pecaFallback.rotulo}:${pecaFallback.inicio}-${pecaFallback.fim}:${labelIni}-${labelFim}`;
                if (!forcar && _ultimoCacheUI === cacheKey) return;
                _ultimoCacheUI = cacheKey;
                _ultimaPecaAtiva = pecaFallback;

                const infoIni = _formatarTooltipEAriaNavegacao(pecaFallback, 'inicio', labelIni, false);
                const infoFim = _formatarTooltipEAriaNavegacao(pecaFallback, 'fim', labelFim, false);
                _aplicarVisualBotoesNavegacao(btnTop, btnBot, {
                    top:    { modo: 'active', disabled: false, hidden: false, tooltip: infoIni.tooltip, title: '', ariaLabel: infoIni.ariaLabel },
                    bottom: { modo: 'active', disabled: false, hidden: false, tooltip: infoFim.tooltip, title: '', ariaLabel: infoFim.ariaLabel }
                });
                sincronizarPulsoAtivo();
                return;
            }

            const noTopo = paginaAtual <= 1;
            const noFim = totalPags <= 1 || paginaAtual >= totalPags;
            const cacheKey = `leitura:legado:${noTopo ? 1 : 0}:${noFim ? 1 : 0}`;
            if (!forcar && _ultimoCacheUI === cacheKey) return;
            _ultimoCacheUI = cacheKey;
            _ultimaPecaAtiva = null;

            _aplicarVisualBotoesNavegacao(btnTop, btnBot, {
                top:    { modo: 'active', disabled: false, hidden: noTopo, tooltip: 'Voltar ao Topo do PDF\n[Alt+PgUp]', title: '', ariaLabel: 'Voltar ao Topo do PDF' },
                bottom: { modo: 'active', disabled: false, hidden: noFim,  tooltip: 'Ir para o Final do PDF\n[Alt+PgDn]', title: '', ariaLabel: 'Ir para o Final do PDF' }
            });
            sincronizarPulsoAtivo();
            return;
        }

        const alvo = obterAlvoNavegacao(paginaAtual);
        const peca = alvo ? alvo.peca : null;
        const isPrincipal = Boolean(alvo && alvo.isPrincipalOuFavorita);
        const labelIni = peca
            ? (typeof PdfEngine.getDisplayLabel === 'function' ? PdfEngine.getDisplayLabel(peca.inicio) : peca.inicio)
            : '';
        const labelFim = peca
            ? (typeof PdfEngine.getDisplayLabel === 'function' ? PdfEngine.getDisplayLabel(peca.fim) : peca.fim)
            : '';

        const cacheKey = peca
            ? `leitura:${isPrincipal ? 'pri' : 'gen'}:${peca.type}:${peca.fabKey || 'none'}:${peca.pulseVariant || 'none'}:${peca.rotulo}:${peca.qtdAtos || 1}:${peca.fimEstimado ? 1 : 0}:${peca.inicio}-${peca.fim}:${labelIni}-${labelFim}`
            : 'leitura:fora';

        if (!forcar && _ultimoCacheUI === cacheKey) return;

        _ultimoCacheUI = cacheKey;
        // BLINDAGEM DE PULSO: apenas peças principais/Peças Gerais/Favoritos (Tiers 1–4) alimentam o pulso
        _ultimaPecaAtiva = isPrincipal ? peca : null;

        if (peca) {
            const infoIni = _formatarTooltipEAriaNavegacao(peca, 'inicio', labelIni, true);
            const infoFim = _formatarTooltipEAriaNavegacao(peca, 'fim', labelFim, true);
            const modoVisual = isPrincipal ? 'active' : 'muted-navigable';

            _aplicarVisualBotoesNavegacao(btnTop, btnBot, {
                top:    { modo: modoVisual, disabled: false, hidden: false, tooltip: infoIni.tooltip, title: '', ariaLabel: infoIni.ariaLabel },
                bottom: { modo: modoVisual, disabled: false, hidden: false, tooltip: infoFim.tooltip, title: '', ariaLabel: infoFim.ariaLabel }
            });
        } else {
            _aplicarVisualBotoesNavegacao(btnTop, btnBot, {
                top:    { modo: 'disabled', disabled: true, hidden: false, tooltip: 'Fora das peças principais\nUse Ctrl+Home para o topo do PDF', title: '', ariaLabel: 'Fora das peças principais' },
                bottom: { modo: 'disabled', disabled: true, hidden: false, tooltip: 'Fora das peças principais\nUse Ctrl+End para o final do PDF', title: '', ariaLabel: 'Fora das peças principais' }
            });
        }

        sincronizarPulsoAtivo();
    }

    function irParaInicioPeca() {
        if ((document.body.dataset.activeTab || 'leitura') !== 'leitura') return false;
        const pdfDoc = window.PdfEngine ? PdfEngine.getPdfDoc() : null;
        if (!pdfDoc) return false;

        const alvo = obterAlvoNavegacao(PdfEngine.getCurrentPage());
        if (alvo?.peca) {
            PdfEngine.goToPage(alvo.peca.inicio, { align: 'top' });
            return true;
        }
        if (isModoLegado()) {
            PdfEngine.goToPage(1, { align: 'top' });
            return true;
        }
        return false;
    }

    function irParaFimPeca() {
        if ((document.body.dataset.activeTab || 'leitura') !== 'leitura') return false;
        const pdfDoc = window.PdfEngine ? PdfEngine.getPdfDoc() : null;
        if (!pdfDoc) return false;

        const alvo = obterAlvoNavegacao(PdfEngine.getCurrentPage());
        if (alvo?.peca) {
            PdfEngine.goToPage(alvo.peca.fim, { align: 'bottom' });
            return true;
        }
        if (isModoLegado()) {
            PdfEngine.goToPage(pdfDoc.numPages, { align: 'bottom' });
            return true;
        }
        return false;
    }

    function irParaDocumentoAnterior() {
        if ((document.body.dataset.activeTab || 'leitura') !== 'leitura') return false;
        const pdfDoc = window.PdfEngine ? PdfEngine.getPdfDoc() : null;
        if (!pdfDoc) return false;

        if (!_encontrado) {
            if (typeof exibirToast === 'function') exibirToast('Sumário PJe indisponível para saltar entre documentos.', 'aviso');
            return false;
        }

        const fronteiras = _obterFronteirasNavegaveis(pdfDoc.numPages);
        const pagAtual = PdfEngine.getCurrentPage();
        const inicioAtual = obterDocumentoSumarioParaPagina(pagAtual)?.inicio ?? pagAtual;

        let pagAnterior = null;
        for (let i = fronteiras.length - 1; i >= 0; i--) {
            if (fronteiras[i] < inicioAtual) {
                pagAnterior = fronteiras[i];
                break;
            }
        }

        if (!pagAnterior) {
            if (typeof exibirToast === 'function') exibirToast('Você já está no primeiro documento do processo.', 'info');
            return false;
        }

        const docDestino = obterDocumentoSumarioParaPagina(pagAnterior);
        const label = typeof PdfEngine.getDisplayLabel === 'function' ? PdfEngine.getDisplayLabel(pagAnterior) : pagAnterior;
        const toastTexto = docDestino?.rotulo
            ? `Doc. anterior: ${docDestino.rotulo} (fl. ${label}).`
            : `Acessando fl. ${label}.`;

        PdfEngine.goToPage(pagAnterior, { align: 'top', toastTexto });
        return true;
    }

    function irParaProximoDocumento() {
        if ((document.body.dataset.activeTab || 'leitura') !== 'leitura') return false;
        const pdfDoc = window.PdfEngine ? PdfEngine.getPdfDoc() : null;
        if (!pdfDoc) return false;

        if (!_encontrado) {
            if (typeof exibirToast === 'function') exibirToast('Sumário PJe indisponível para saltar entre documentos.', 'aviso');
            return false;
        }

        const fronteiras = _obterFronteirasNavegaveis(pdfDoc.numPages);
        const pagAtual = PdfEngine.getCurrentPage();
        const inicioAtual = obterDocumentoSumarioParaPagina(pagAtual)?.inicio ?? pagAtual;

        const pagProxima = fronteiras.find(p => p > inicioAtual) || null;
        if (!pagProxima) {
            if (typeof exibirToast === 'function') exibirToast('Você já está no último documento do processo.', 'info');
            return false;
        }

        const docDestino = obterDocumentoSumarioParaPagina(pagProxima);
        const label = typeof PdfEngine.getDisplayLabel === 'function' ? PdfEngine.getDisplayLabel(pagProxima) : pagProxima;
        const toastTexto = docDestino?.rotulo
            ? `Próximo doc.: ${docDestino.rotulo} (fl. ${label}).`
            : `Acessando fl. ${label}.`;

        PdfEngine.goToPage(pagProxima, { align: 'top', toastTexto });
        return true;
    }

    function _diagnosticarContexto(pageNum) {
        return {
            pagina: pageNum,
            analisado: _analisado,
            encontrado: _encontrado,
            totalFronteiras: _fronteirasSumario.length,
            vencedor: obterPecaAtiva(pageNum),
            sugestaoExtrator: obterSugestaoExtratorParaPagina(pageNum),
            sugestaoClassificacao: obterSugestaoClassificacaoParaPagina(pageNum),
            estrelaAtiva: obterContextoEstrelaAtivo()
        };
    }

    return {
        PECAS_PRINCIPAIS,
        DOC_TIPO_RECURSO_PARA_ATALHO,
        isModoLegado,
        getState,
        setState,
        reset,
        marcarFalhaAnalise,
        precisaReanalisar,
        isUpgradeDeVersao,
        iniciarTokenAnalise,
        isTokenValido,
        aplicarResultadoSumario,
        atualizarSumarioSilencioso,
        obterDadosSumarioParaRelatorio: () => ({
            analisado: _analisado,
            encontrado: _encontrado,
            versao: _versao,
            primeiraPaginaSumario: _primeiraPaginaSumario,
            totalPaginasPdf: _totalPaginasPdf,
            fronteirasSumario: _fronteirasSumario.slice(),
            decisoes: _decisoes.map(d => ({ ...d })),
            agravosInstrumento: _agravosInstrumento.map(a => ({ ...a })),
            recursosTrancados: _recursosTrancados.map(r => ({ ...r })),
            contraminutas: _contraminutas.map(c => ({ ...c })),
            contrarrazoes: _contrarrazoes.map(c => ({ ...c })),
            idsPorPaginaInicio: { ..._idsPorPaginaInicio }
        }),
        resolverIntervaloPorFronteiras: (paginaAlvo) => {
            const totalPags = window.PdfEngine?.getPdfDoc?.()?.numPages || _totalPaginasPdf || 0;
            return _resolverIntervaloPorFronteiras(paginaAlvo, _fronteirasSumario, _primeiraPaginaSumario, totalPags);
        },
        reconciliarRecursosComAlfinete,
        obterIntervaloPeca,
        obterContextoEstrelaAtivo,
        obterPecaAtiva,
        obterDocumentoSumarioParaPagina,
        obterAlvoNavegacao,
        obterTituloSugeridoParaFavorito,
        obterSugestaoExtratorParaPagina,
        obterSugestaoClassificacaoParaPagina,
        sincronizarPulsoAtivo,
        atualizarEstadoNavegacao,
        irParaInicioPeca,
        irParaFimPeca,
        irParaDocumentoAnterior,
        irParaProximoDocumento,
        _internals: {
            computarIntervalosEfetivos: _computarIntervalosEfetivos,
            resolverIntervaloPorFronteiras: _resolverIntervaloPorFronteiras,
            diagnosticarContexto: _diagnosticarContexto
        }
    };
})();

/* ================================================
   MÓDULO DE CONTRATO DE TRABALHO
   ================================================ */
window.ContratoManager = (function() {
    let dadosContrato = {
        admissao: '',
        demissao: '',
        funcao: ''
    };

    function abrirModal() {
        const backdrop = document.getElementById('contrato-modal-backdrop');
        const modal = document.getElementById('modal-contrato-trabalho');
        if (!backdrop || !modal) return;

        document.getElementById('input-contrato-admissao').value = dadosContrato.admissao;
        document.getElementById('input-contrato-demissao').value = dadosContrato.demissao;
        document.getElementById('input-contrato-funcao').value = dadosContrato.funcao;

        modal.style.display = 'flex';
        if (window.JurisBackdrop) {
            window.JurisBackdrop.open({
                id: 'contrato-trabalho',
                backdropEl: backdrop,
                modalEl: modal,
                closeOnEsc: true,
                closeOnBackdropClick: true,
                initialFocus: '#input-contrato-admissao',
                onClose: ({ force }) => fecharModal({ restoreFocus: !force })
            });
        } else {
            backdrop.style.display = 'block';
        }
    }

    function fecharModal(options = {}) {
        const restoreFocus = options && options.restoreFocus !== undefined ? options.restoreFocus : true;
        const modal = document.getElementById('modal-contrato-trabalho');
        if (modal) modal.style.display = 'none';

        if (window.JurisBackdrop) {
            window.JurisBackdrop.close('contrato-trabalho', { restoreFocus });
        } else {
            const backdrop = document.getElementById('contrato-modal-backdrop');
            if (backdrop) backdrop.style.display = 'none';
        }
    }

    function salvarContrato() {
        dadosContrato.admissao = document.getElementById('input-contrato-admissao').value;
        dadosContrato.demissao = document.getElementById('input-contrato-demissao').value;
        dadosContrato.funcao = document.getElementById('input-contrato-funcao').value.trim();

        const btnContrato = document.getElementById('btn-contrato-trabalho');
        if (btnContrato) {
            if (dadosContrato.admissao || dadosContrato.demissao || dadosContrato.funcao) {
                btnContrato.classList.add('has-data');
            } else {
                btnContrato.classList.remove('has-data');
            }
        }

        fecharModal();
        if (typeof exibirToast === 'function') exibirToast('Parâmetros do contrato atualizados.', 'sucesso');
        if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
    }

    return { abrirModal, fecharModal, salvarContrato, getDados: () => dadosContrato };
})();

/* ================================================
   MÓDULO DE LAYOUT ERGONÔMICO (FAB LAYOUT MANAGER)
   ================================================= */
window.FabLayoutManager = (function() {
    const STORAGE_KEY = 'juris_fab_vertical';
    let isVertical = false;

    function init() {
        // 1. Recupera o estado persistido do usuário
        const savedState = localStorage.getItem(STORAGE_KEY);
        isVertical = savedState === 'true';
        _applyState();

        // 2. Programação Defensiva: Busca o elemento e vincula o evento (Unobtrusive JS)
        const toggleEl = document.getElementById('toggle-fab-layout');
        if (toggleEl) {
            toggleEl.checked = isVertical;
            // Vinculação segura do evento
            toggleEl.addEventListener('change', _handleToggle);
        } else {
            console.warn('[FabLayoutManager] Checkbox de layout não encontrado no DOM.');
        }
    }

    function _handleToggle(event) {
        isVertical = event.target.checked;
        localStorage.setItem(STORAGE_KEY, isVertical);
        _applyState();
        
        const msg = isVertical ? 'Atalhos centralizados (Modo Vertical).' : 'Atalhos no rodapé (Modo Padrão).';
        if (typeof exibirToast === 'function') exibirToast(msg, 'info');
    }

    function _applyState() {
        // Usa a classe no body como uma "Single Source of Truth" para o CSS
        if (isVertical) {
            document.body.classList.add('fab-layout-vertical');
        } else {
            document.body.classList.remove('fab-layout-vertical');
        }
    }

    // Expõe apenas o init (encapsulamento estrito)
    return { init };
})();

/* ================================================
   MÓDULO DE POSICIONAMENTO ANTICOLISÃO DO PAGINADOR
   Fonte única de verdade — reativo via ResizeObserver, MutationObserver ('class') e transitionend
   ================================================ */
window.PaginadorLayoutManager = (function() {
    'use strict';

    const BASE_RIGHT_PX = 24;          // Deve espelhar `right: 24px` de .floating-page-panel
    const GAP_HORIZONTAL_PX = 14;      // Folga horizontal entre o paginador deslocado e a coluna FAB
    const MARGEM_ESQUERDA_MIN_PX = 16; // Folga mínima até a borda esquerda de #pdf-stage
    const MARGEM_ATIVAR_PX = 16;       // Ativa o deslocamento quando a folga vertical <= 16px
    const MARGEM_DESATIVAR_PX = 24;    // Desativa apenas quando a folga vertical > 24px (histerese 8px)
    const TRANSITION_FAILSAFE_MS = 360;

    let _initialized = false;
    let _isShifted = false;
    let _lastShiftPx = 0;
    let _rafId = null;
    let _failsafeTimer = null;
    let _aguardandoTransicaoFab = false;

    let _resizeObserver = null;
    let _bodyObserver = null;
    let _els = {};

    function _resolverElementos() {
        const panel = document.getElementById('floating-page-panel');
        const stage = document.getElementById('pdf-stage');
        const fabContainer = document.getElementById('scroll-fab-container');
        if (!panel || !stage || !fabContainer) return false;
        _els = { panel, stage, fabContainer };
        return true;
    }

    function _aplicarShift(panel, ativo, shiftPx) {
        const shiftFinal = ativo ? shiftPx : 0;
        if (_isShifted === ativo && _lastShiftPx === shiftFinal) return;

        _isShifted = ativo;
        _lastShiftPx = shiftFinal;
        panel.style.setProperty('--paginador-shift', shiftFinal > 0 ? `-${shiftFinal}px` : '0px');
        panel.classList.toggle('avoid-fab-collision', ativo);
    }

    function _avaliarColisao() {
        _rafId = null;

        const { panel, stage, fabContainer } = _els;
        if (!panel || !stage || !fabContainer) return;

        // Ao sair da aba Processo, limpa imediatamente o estado mesmo se houver transição pendente
        if (document.body.dataset.activeTab !== 'leitura') {
            _aplicarShift(panel, false, 0);
            return;
        }

        if (_aguardandoTransicaoFab) return;

        // Apenas 3 leituras geométricas O(1) — imune ao estado .is-hidden alterado durante a rolagem
        const panelRect = panel.getBoundingClientRect();
        const fabRect = fabContainer.getBoundingClientRect();
        const stageRect = stage.getBoundingClientRect();

        if (panelRect.height === 0 || fabRect.height === 0 || stageRect.width === 0) {
            _aplicarShift(panel, false, 0);
            return;
        }

        // 1. Histerese vertical de 8px: elimina tremulação perto do limite
        const folgaVertical = fabRect.top - panelRect.bottom;
        const precisaDeslocar = _isShifted
            ? folgaVertical <= MARGEM_DESATIVAR_PX
            : folgaVertical <= MARGEM_ATIVAR_PX;

        if (!precisaDeslocar) {
            _aplicarShift(panel, false, 0);
            return;
        }

        // 2. Cálculo 100% INVARIANTE ao translateX já aplicado (zero risco de ping-pong)
        const panelBaseRight = stageRect.right - BASE_RIGHT_PX;
        const shiftNecessario = Math.max(0, Math.ceil(panelBaseRight - (fabRect.left - GAP_HORIZONTAL_PX)));
        const espacoBaseEsquerda = stageRect.width - BASE_RIGHT_PX - panelRect.width;

        // Só desloca se houver espaço real à esquerda sem cortar o paginador;
        // em telas microscópicas, o z-index (1000 > 950) mantém o paginador legível e clicável.
        if (shiftNecessario > 0 && espacoBaseEsquerda >= (shiftNecessario + MARGEM_ESQUERDA_MIN_PX)) {
            _aplicarShift(panel, true, shiftNecessario);
        } else {
            _aplicarShift(panel, false, 0);
        }
    }

    function recalcular() {
        if (!_initialized) return;
        if (_rafId !== null) cancelAnimationFrame(_rafId);
        _rafId = requestAnimationFrame(_avaliarColisao);
    }

    function _obterDuracaoTransicaoMs(el) {
        const style = getComputedStyle(el);
        // Elementos em display: none nunca disparam transitionend
        if (style.display === 'none') return 0;

        return style.transitionDuration.split(',').reduce((maxMs, token) => {
            const val = parseFloat(token.trim()) || 0;
            const ms = token.includes('ms') ? val : val * 1000;
            return Math.max(maxMs, ms);
        }, 0);
    }

    function _handleBodyClassMutation(mutations) {
        let fabLayoutMudou = false;

        for (const m of mutations) {
            const tinhaAntes = (m.oldValue || '').split(/\s+/).includes('fab-layout-vertical');
            const temAgora = document.body.classList.contains('fab-layout-vertical');
            if (tinhaAntes !== temAgora) {
                fabLayoutMudou = true;
                break;
            }
        }

        if (!fabLayoutMudou || !_els.fabContainer) return;

        const duracaoMs = _obterDuracaoTransicaoMs(_els.fabContainer);
        if (duracaoMs > 0) {
            // Aguarda o fim da interpolação translateY(-50%) de 0.3s sem medir no quadro 0
            _aguardandoTransicaoFab = true;
            clearTimeout(_failsafeTimer);
            _failsafeTimer = setTimeout(() => {
                _aguardandoTransicaoFab = false;
                recalcular();
            }, Math.max(TRANSITION_FAILSAFE_MS, duracaoMs + 60));
        } else {
            // Cobre prefers-reduced-motion: reduce (transitionDuration === 0s) e coluna oculta
            _aguardandoTransicaoFab = false;
            clearTimeout(_failsafeTimer);
            recalcular();
        }
    }

    function _handleFabTransitionEnd(e) {
        // Ignora eventos borbulhados dos botões .fab-btn filhos (hover/opacity/scale)
        if (e.target !== _els.fabContainer) return;
        if (e.propertyName !== 'transform' && e.propertyName !== 'top' && e.propertyName !== 'bottom') return;

        _aguardandoTransicaoFab = false;
        clearTimeout(_failsafeTimer);
        recalcular();
    }

    function _handleWindowResize() {
        recalcular();
    }

    function init() {
        if (_initialized || !_resolverElementos()) return;
        _initialized = true;

        if (typeof ResizeObserver !== 'undefined') {
            _resizeObserver = new ResizeObserver(() => recalcular());
            _resizeObserver.observe(_els.panel);
            _resizeObserver.observe(_els.fabContainer);
            _resizeObserver.observe(_els.stage);
        }

        // Restrito exclusivamente a `class`: trocas de aba já são cobertas pelo ResizeObserver em #pdf-stage
        _bodyObserver = new MutationObserver(_handleBodyClassMutation);
        _bodyObserver.observe(document.body, {
            attributes: true,
            attributeOldValue: true,
            attributeFilter: ['class']
        });

        _els.fabContainer.addEventListener('transitionend', _handleFabTransitionEnd);
        window.addEventListener('resize', _handleWindowResize, { passive: true });

        recalcular();
    }

    function destroy() {
        if (!_initialized) return;
        if (_rafId !== null) cancelAnimationFrame(_rafId);
        clearTimeout(_failsafeTimer);
        _resizeObserver?.disconnect();
        _bodyObserver?.disconnect();
        _els.fabContainer?.removeEventListener('transitionend', _handleFabTransitionEnd);
        window.removeEventListener('resize', _handleWindowResize);
        _initialized = false;
        _aguardandoTransicaoFab = false;
        _isShifted = false;
        _lastShiftPx = 0;
    }

    return { init, recalcular, destroy };
})();

let _analiseSumarioEmCurso = null; // Single-Flight: { pdfDocRef, promise }

function _analisarSumarioPjeSeNecessario(isRetomada) {
    if (!window.PdfEngine || !window.PecaContextManager) return;
    const pdfDoc = PdfEngine.getPdfDoc();
    if (!pdfDoc) return;

    if (_analiseSumarioEmCurso && _analiseSumarioEmCurso.pdfDocRef === pdfDoc) {
        return _analiseSumarioEmCurso.promise;
    }

    const pdfHash = (window.BackupManager && typeof BackupManager.getPdfHash === 'function')
        ? BackupManager.getPdfHash()
        : null;
    const numPages = pdfDoc.numPages || 0;

    if (isRetomada && !PecaContextManager.precisaReanalisar(pdfHash, numPages)) {
        const resRec = PecaContextManager.reconciliarRecursosComAlfinete();
        PecaContextManager.atualizarEstadoNavegacao(PdfEngine.getCurrentPage(), true);
        if (resRec && resRec.preenchidos.length > 0 && typeof salvarBackupAutomatico === 'function') {
            salvarBackupAutomatico();
        }
        return;
    }

    const isUpgradeSilencioso = Boolean(
        isRetomada && PecaContextManager.isUpgradeDeVersao?.(pdfHash, numPages)
    );

    if (!window.PjeParser || typeof PjeParser.analisarSumario !== 'function') {
        if (!isUpgradeSilencioso) {
            PecaContextManager.marcarFalhaAnalise(numPages);
        }
        return;
    }

    if (!isRetomada) {
        exibirToast('Analisando sumário do processo em segundo plano...', 'aviso');
    }

    const token = PecaContextManager.iniciarTokenAnalise();
    if (!isUpgradeSilencioso) {
        PecaContextManager.atualizarEstadoNavegacao(PdfEngine.getCurrentPage(), true);
    }

    const promessaAnalise = PjeParser.analisarSumario(pdfDoc)
        .then(async (resultado) => {
            if (!PecaContextManager.isTokenValido(token, pdfDoc)) return;

            // Upgrade de schema (ex.: backup v5 -> v6): enriquece títulos/tipos SEM tocar em botões FAB limpos
            if (isUpgradeSilencioso) {
                if (resultado && resultado.encontrado) {
                    PecaContextManager.atualizarSumarioSilencioso(resultado, pdfHash);
                    if (typeof salvarBackupAutomatico === 'function') {
                        await salvarBackupAutomatico();
                    }
                }
                return;
            }

            const { preenchidos, recursosSemVinculo } = PecaContextManager.aplicarResultadoSumario(resultado, pdfHash);

            if (window.ShortcutManager) {
                ShortcutManager.toggleVisibility(
                    document.body.dataset.activeTab === 'leitura' && Boolean(PdfEngine.getPdfDoc())
                );
            }

            if (typeof salvarBackupAutomatico === 'function') {
                await salvarBackupAutomatico();
            }

            if (preenchidos.length > 0) {
                const rotulos = preenchidos.map(p => p.rotulo).join(', ');
                const dicaRec = (!isRetomada && recursosSemVinculo > 0)
                    ? ` (${recursosSemVinculo} agravo(s) detectado(s) — marque no Alfinete para identificar as partes).`
                    : '.';
                exibirToast(`Atalhos preenchidos automaticamente: ${rotulos}${dicaRec}`, 'sucesso');
            } else if (!isRetomada && recursosSemVinculo > 0) {
                exibirToast(`${recursosSemVinculo} agravo(s) de instrumento detectado(s); marque-os em Peças Gerais no Alfinete para identificar as partes.`, 'info');
            } else if (!isRetomada && !resultado.encontrado) {
                exibirToast('Sumário PJe não encontrado. Botões mantidos em navegação global do PDF.', 'aviso');
            }
        })
        .catch(e => {
            console.warn('[Juris Notes] Erro não-bloqueante no Parser PJe:', e);
            // Em upgrade silencioso, preserva integralmente o sumário v5 carregado em memória
            if (!isUpgradeSilencioso && PecaContextManager.isTokenValido(token, pdfDoc)) {
                PecaContextManager.marcarFalhaAnalise(numPages);
            }
        })
        .finally(() => {
            if (_analiseSumarioEmCurso && _analiseSumarioEmCurso.promise === promessaAnalise) {
                _analiseSumarioEmCurso = null;
            }
        });

    _analiseSumarioEmCurso = { pdfDocRef: pdfDoc, promise: promessaAnalise };
    return promessaAnalise;
}

/* ================================================
   BRIDGE DESACOPLADA PARA O JURIS RELATÓRIO (MODO AI)
   ================================================ */
window.JurisRelatorioBridge = (function () {
    'use strict';

    /**
     * Fonte Única de Verdade do padrão de formatação definido pelo gabinete:
     * - Múltiplas páginas: "Id. b57e694 (fls. 300/318)"
     * - Página única:      "Id. b57e694 (fl. 300)"
     */
    function formatarReferenciaPje({ pjeId, flInicio, flFim }) {
        const ini = String(flInicio ?? '').trim();
        const fim = String(flFim ?? ini).trim();
        if (!ini) return pjeId ? `Id. ${pjeId}` : '';

        const trechoFls = (ini === fim) ? `fl. ${ini}` : `fls. ${ini}/${fim}`;
        return pjeId ? `Id. ${pjeId} (${trechoFls})` : trechoFls;
    }

    function _obterExtremosPecaGeral(par) {
        if (!par) return null;
        const pags = (Array.isArray(par.trechos) && par.trechos.length > 0)
            ? par.trechos.flatMap(t => [t.inicio?.pagina, t.fim?.pagina])
            : [par.inicio?.pagina, par.fim?.pagina];
        const validas = pags.filter(n => Number.isInteger(n) && n > 0);
        if (validas.length === 0) return null;
        return { min: Math.min(...validas), max: Math.max(...validas) };
    }

    function _casarAncoraNoSumario(extremos, listaTipada, sumario) {
        if (!extremos) return null;

        // Camada 1: lista tipada do Sumário PJe (maior sobreposição -> início mais próximo)
        if (Array.isArray(listaTipada) && listaTipada.length > 0) {
            let melhor = null;
            listaTipada.forEach(item => {
                const fimItem = (Number.isInteger(item.fim) && item.fim >= item.inicio) ? item.fim : item.inicio;
                const overlap = Math.min(extremos.max, fimItem) - Math.max(extremos.min, item.inicio) + 1;
                if (overlap > 0) {
                    const dist = Math.abs(item.inicio - extremos.min);
                    if (!melhor || overlap > melhor.overlap || (overlap === melhor.overlap && dist < melhor.dist)) {
                        melhor = { item, overlap, dist };
                    }
                }
            });
            if (melhor) {
                return {
                    inicio: melhor.item.inicio,
                    fim: melhor.item.fim,
                    idPje: melhor.item.idPje || sumario?.idsPorPaginaInicio?.[melhor.item.inicio] || null,
                    origemIntervalo: 'sumario_tipado'
                };
            }
        }

        // Camada 2: fronteiras gerais do Sumário PJe (documento anterior -> próximo)
        if (window.PecaContextManager?.resolverIntervaloPorFronteiras) {
            const ivFront = PecaContextManager.resolverIntervaloPorFronteiras(extremos.min);
            if (ivFront) {
                return {
                    inicio: ivFront.inicio,
                    fim: ivFront.fim,
                    idPje: sumario?.idsPorPaginaInicio?.[ivFront.inicio] || null,
                    origemIntervalo: 'fronteiras_sumario'
                };
            }
        }

        // Camada 3: PDF sem Sumário PJe -> usa os limites da marcação direta
        return {
            inicio: extremos.min,
            fim: extremos.max,
            idPje: null,
            origemIntervalo: 'marcacao_direta'
        };
    }

    /**
     * Resolve fls. oficial (com propagação consistente de offset caso uma das pontas seja imagem sem cabeçalho)
     * e pjeId (fonte primária = carimbo da página; fallback = Sumário PJe).
     */
    async function _formatarPecaComMetadados(intervalo, sumario) {
        if (!intervalo || !Number.isInteger(intervalo.inicio)) return null;

        const pIni = intervalo.inicio;
        const pFim = (Number.isInteger(intervalo.fim) && intervalo.fim >= pIni) ? intervalo.fim : pIni;

        const metaInicio = await window.PdfEngine.extrairMetadadosDaPagina(pIni);
        const metaFim = (pFim !== pIni)
            ? await window.PdfEngine.extrairMetadadosDaPagina(pFim)
            : metaInicio;

        let flInicio = metaInicio?.flsNum || null;
        let flFim = metaFim?.flsNum || null;

        // Consistência de escala: se apenas uma fronteira possui cabeçalho "Fls.:", projeta o offset exato
        if (flInicio && !flFim && /^\d+$/.test(flInicio)) {
            flFim = String(parseInt(flInicio, 10) + (pFim - pIni));
        } else if (!flInicio && flFim && /^\d+$/.test(flFim)) {
            const projetada = parseInt(flFim, 10) - (pFim - pIni);
            if (projetada > 0) flInicio = String(projetada);
        }

        if (!flInicio) flInicio = String(window.PdfEngine.getDisplayLabel(pIni));
        if (!flFim) flFim = String(window.PdfEngine.getDisplayLabel(pFim));

        const pjeId = metaInicio?.pjeId
            || metaFim?.pjeId
            || intervalo.idPje
            || sumario?.idsPorPaginaInicio?.[pIni]
            || null;

        return {
            inicio: pIni,
            fim: pFim,
            flInicio,
            flFim,
            pjeId,
            texto: formatarReferenciaPje({ pjeId, flInicio, flFim })
        };
    }

    function _comporGrupoPartes(autoraFmt, re1Fmt, re2Fmt) {
        const temAutora = Boolean(autoraFmt);
        const temRe = Boolean(re1Fmt || re2Fmt);
        if (!temAutora && !temRe) return { codigoParte: null, nomeParte: null, textoFls: null, qtdMapeadas: 0 };

        let codigoParte = '1';
        let nomeParte = 'Parte reclamante';
        if (temAutora && temRe) {
            codigoParte = '3';
            nomeParte = 'Ambas as partes';
        } else if (temRe) {
            codigoParte = '2';
            nomeParte = 'Parte reclamada';
        }

        const entradas = [];
        if (autoraFmt) entradas.push({ rotulo: 'Autora', texto: autoraFmt.texto });
        if (re1Fmt && re2Fmt) {
            entradas.push({ rotulo: 'Ré 1', texto: re1Fmt.texto });
            entradas.push({ rotulo: 'Ré 2', texto: re2Fmt.texto });
        } else if (re1Fmt) {
            entradas.push({ rotulo: 'Ré', texto: re1Fmt.texto });
        } else if (re2Fmt) {
            entradas.push({ rotulo: 'Ré 2', texto: re2Fmt.texto });
        }

        // Peça única: padrão puro ("Id. b57e694 (fls. 300/318)"); múltiplas peças: identifica a parte antes do padrão
        const textoFls = entradas.length === 1
            ? entradas[0].texto
            : entradas.map(e => `${e.rotulo}: ${e.texto}`).join('; ');

        return { codigoParte, nomeParte, textoFls, qtdMapeadas: entradas.length };
    }

    async function _obterSumarioSeguro() {
        const pdfDoc = window.PdfEngine?.getPdfDoc?.();
        if (!pdfDoc || !window.PecaContextManager) return null;

        // 1. Reaproveita promessa em voo da análise de fundo (zero corrida e zero trabalho duplicado)
        if (_analiseSumarioEmCurso && _analiseSumarioEmCurso.pdfDocRef === pdfDoc) {
            await _analiseSumarioEmCurso.promise;
        }

        const pdfHash = window.BackupManager?.getPdfHash?.() || null;

        // 2. Se ainda não estiver na versão atual (ex.: backup legado), analisa sem mutar botões FAB
        if (PecaContextManager.precisaReanalisar(pdfHash, pdfDoc.numPages) && window.PjeParser?.analisarSumario) {
            const eraUpgrade = Boolean(PecaContextManager.isUpgradeDeVersao?.(pdfHash, pdfDoc.numPages));
            const promessaBridge = PjeParser.analisarSumario(pdfDoc)
                .then((resultado) => {
                    if (window.PdfEngine?.getPdfDoc?.() === pdfDoc && (!eraUpgrade || resultado?.encontrado)) {
                        PecaContextManager.atualizarSumarioSilencioso(resultado, pdfHash);
                        if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
                    }
                })
                .catch((err) => {
                    console.warn('[JurisRelatorioBridge] Erro não-bloqueante ao reanalisar sumário:', err);
                })
                .finally(() => {
                    if (_analiseSumarioEmCurso && _analiseSumarioEmCurso.promise === promessaBridge) {
                        _analiseSumarioEmCurso = null;
                    }
                });
            _analiseSumarioEmCurso = { pdfDocRef: pdfDoc, promise: promessaBridge };
            await promessaBridge;
        }
        return PecaContextManager.obterDadosSumarioParaRelatorio();
    }

    function irParaPaginaPdf(pageNum) {
        if (!Number.isInteger(pageNum) || pageNum < 1) return;
        if (!window.PdfEngine?.getPdfDoc?.()) return;
        if (typeof trocarAba === 'function') trocarAba('leitura');
        requestAnimationFrame(() => PdfEngine.goToPage(pageNum));
    }

    async function coletarDadosAI() {
        const pdfDoc = window.PdfEngine?.getPdfDoc?.();
        if (!pdfDoc) {
            return {
                ok: false,
                motivo: 'SEM_PDF',
                pendencias: [{ texto: 'Nenhum PDF carregado. Abra o processo na aba "Processo" antes de atualizar.' }]
            };
        }

        const sumario = await _obterSumarioSeguro();
        const pecasGerais = window.GeneralPinsManager ? GeneralPinsManager.obterPecasAgrupadas() : [];
        const mapaGeral = new Map(pecasGerais.map(p => [p.docTipo, p]));
        const shortcuts = window.ShortcutManager?.getState?.() || {};

        const obterExtremosComFab = (docTipos, fabKey = null) => {
            for (const dt of docTipos) {
                const par = mapaGeral.get(dt);
                const ext = _obterExtremosPecaGeral(par);
                if (ext) return ext;
            }
            if (fabKey) {
                const cfg = shortcuts[fabKey];
                const pag = (typeof cfg === 'number') ? cfg : (!cfg?.isCustom ? cfg?.page : null);
                if (Number.isInteger(pag) && pag > 0) return { min: pag, max: pag };
            }
            return null;
        };

        const pendencias = [];
        const resumoPreenchidos = [];
        const addPendencia = (texto, paginaAlvo = null, rotuloAcao = null) => {
            pendencias.push({ texto, paginaAlvo, rotuloAcao });
        };

        // ── 1. AGRAVO(S) DE INSTRUMENTO [A] e [A.1] (chaves FAB legadas no AI: embargosAutora/Reu/Reu2) ──
        const extAiAutora = obterExtremosComFab(['recurso_autora'], 'embargosAutora');
        const extAiRe1    = obterExtremosComFab(['recurso_re'], 'embargosReu');
        const extAiRe2    = obterExtremosComFab(['recurso_re2'], 'embargosReu2');

        const [aiAutoraFmt, aiRe1Fmt, aiRe2Fmt] = await Promise.all([
            extAiAutora ? _formatarPecaComMetadados(_casarAncoraNoSumario(extAiAutora, sumario?.agravosInstrumento, sumario), sumario) : null,
            extAiRe1    ? _formatarPecaComMetadados(_casarAncoraNoSumario(extAiRe1, sumario?.agravosInstrumento, sumario), sumario) : null,
            extAiRe2    ? _formatarPecaComMetadados(_casarAncoraNoSumario(extAiRe2, sumario?.agravosInstrumento, sumario), sumario) : null
        ]);

        const aiRes = _comporGrupoPartes(aiAutoraFmt, aiRe1Fmt, aiRe2Fmt);
        if (aiRes.nomeParte) {
            resumoPreenchidos.push('Agravo de Instrumento');
            const totalAiSumario = sumario?.agravosInstrumento?.length || 0;
            if (totalAiSumario > aiRes.qtdMapeadas) {
                const iniciosMapeados = new Set([aiAutoraFmt?.inicio, aiRe1Fmt?.inicio, aiRe2Fmt?.inicio].filter(Boolean));
                const faltante = sumario.agravosInstrumento.find(a => !iniciosMapeados.has(a.inicio));
                addPendencia(
                    `O Sumário PJe indica ${totalAiSumario} Agravo(s) de Instrumento, mas apenas ${aiRes.qtdMapeadas} está(ão) identificado(s) por parte.`,
                    faltante?.inicio || null,
                    faltante ? `Ir p/ pág. ${faltante.inicio}` : null
                );
            }
        } else if ((sumario?.agravosInstrumento?.length || 0) > 0) {
            const listaAi = await Promise.all(sumario.agravosInstrumento.map(a => _formatarPecaComMetadados(a, sumario)));
            const primeiro = listaAi[0];
            addPendencia(
                `Agravo de Instrumento detectado no Sumário (${listaAi.map(x => x.texto).join('; ')}), sem parte definida — marque em Peças Gerais ou nos botões rápidos.`,
                primeiro?.inicio || null,
                primeiro ? `Ir p/ fl. ${primeiro.flInicio}` : null
            );
        } else {
            addPendencia('Nenhum Agravo de Instrumento marcado em Peças Gerais ou nos botões rápidos.');
        }

        // ── 2. DESPACHO / DECISÃO DENEGATÓRIA [C] (FAB 'acordao' / Peça Geral 'sentenca') ──
        const decisoesDenegatorias = (sumario?.decisoes || []).filter(d => d.subtipo === 'decisao_denegatoria');
        const extDenegatoria = obterExtremosComFab(['sentenca'], 'acordao');

        let ivDenegatoria = null;
        if (extDenegatoria) {
            // Prioriza lista de denegatórias; se usuário marcou manualmente outra decisão, casa com todas as decisões/fronteiras
            ivDenegatoria = _casarAncoraNoSumario(
                extDenegatoria,
                decisoesDenegatorias.length > 0 ? decisoesDenegatorias : sumario?.decisoes,
                sumario
            );
        } else if (decisoesDenegatorias.length > 0) {
            // Sem marcação manual, autopreenche SOMENTE com decisão efetivamente denegatória (nunca com sentença de mérito)
            const ultimaDen = decisoesDenegatorias[decisoesDenegatorias.length - 1];
            ivDenegatoria = { inicio: ultimaDen.inicio, fim: ultimaDen.fim, idPje: ultimaDen.idPje || null, origemIntervalo: 'sumario_auto' };
        }

        const denegatoriaFmt = ivDenegatoria
            ? await _formatarPecaComMetadados(ivDenegatoria, sumario)
            : null;

        if (denegatoriaFmt) {
            resumoPreenchidos.push('Despacho Denegatório');
        } else {
            addPendencia('Despacho Denegatório não localizado — marque "Decisão Agravada / Sentença" em Peças Gerais ou no botão rápido.');
        }

        // Marcos temporais para evitar falsos positivos em processos multi-fase (Conhecimento + Execução)
        const iniciosAi = [
            aiAutoraFmt?.inicio,
            aiRe1Fmt?.inicio,
            aiRe2Fmt?.inicio,
            ...(sumario?.agravosInstrumento || []).map(a => a.inicio)
        ].filter(n => Number.isInteger(n) && n > 0);
        const primeiroAgravoInicio = iniciosAi.length > 0 ? Math.min(...iniciosAi) : null;
        const tetoRecursoTrancado = ivDenegatoria?.inicio || primeiroAgravoInicio || Infinity;
        const pisoRespostas = primeiroAgravoInicio || ivDenegatoria?.inicio || 0;

        // ── 3. RECURSO DENEGADO [B] (Inferência via Peças Gerais -> último Recurso Trancado anterior à denegatória) ──
        const temRoGeral = Boolean(obterExtremosComFab(['inicial']));
        const temApGeral = Boolean(obterExtremosComFab(['agravo_peticao_trancado', 'agravo_peticao_exequente', 'agravo_peticao_executada', 'agravo_peticao_terceiro']));

        let recursoDenegado = null;
        if (temRoGeral && temApGeral) {
            recursoDenegado = 'Recurso Ordinário e Agravo de Petição';
        } else if (temApGeral) {
            recursoDenegado = 'Agravo de Petição';
        } else if (temRoGeral) {
            recursoDenegado = 'Recurso Ordinário';
        } else if ((sumario?.recursosTrancados?.length || 0) > 0) {
            const anteriores = sumario.recursosTrancados.filter(r => r.inicio < tetoRecursoTrancado);
            const listaCandidatos = anteriores.length > 0 ? anteriores : sumario.recursosTrancados;
            const ultimoTrancado = listaCandidatos[listaCandidatos.length - 1];
            if (ultimoTrancado) {
                recursoDenegado = ultimoTrancado.subtipo === 'agravo_peticao' ? 'Agravo de Petição' : 'Recurso Ordinário';
            }
        }

        if (recursoDenegado) {
            resumoPreenchidos.push('Recurso Denegado');
        } else {
            addPendencia('Tipo de Recurso Denegado [B] não identificado automaticamente — preencha manualmente ou marque o recurso trancado em Peças Gerais.');
        }

        // ── 4. CONTRAMINUTA AO AGRAVO [D] e [D.1] (chaves legadas contrarrazões_* no AI) ──
        const extCmAutora = obterExtremosComFab(['contrarrazões_autora', 'contrarrazoes_autora']);
        const extCmRe1    = obterExtremosComFab(['contrarrazões_re', 'contrarrazoes_re']);
        const extCmRe2    = obterExtremosComFab(['contrarrazões_re2', 'contrarrazoes_re2']);

        const [cmAutoraFmt, cmRe1Fmt, cmRe2Fmt] = await Promise.all([
            extCmAutora ? _formatarPecaComMetadados(_casarAncoraNoSumario(extCmAutora, sumario?.contraminutas, sumario), sumario) : null,
            extCmRe1    ? _formatarPecaComMetadados(_casarAncoraNoSumario(extCmRe1, sumario?.contraminutas, sumario), sumario) : null,
            extCmRe2    ? _formatarPecaComMetadados(_casarAncoraNoSumario(extCmRe2, sumario?.contraminutas, sumario), sumario) : null
        ]);

        const contraminutasPosAI = pisoRespostas > 0
            ? (sumario?.contraminutas || []).filter(c => c.inicio > pisoRespostas)
            : (sumario?.contraminutas || []);

        const cmRes = _comporGrupoPartes(cmAutoraFmt, cmRe1Fmt, cmRe2Fmt);
        let contraminutaParte = null;
        let contraminutaFls = null;

        if (cmRes.codigoParte) {
            contraminutaParte = cmRes.codigoParte;
            contraminutaFls = cmRes.textoFls;
            resumoPreenchidos.push('Contraminuta');
            if (contraminutasPosAI.length > cmRes.qtdMapeadas) {
                const iniciosCm = new Set([cmAutoraFmt?.inicio, cmRe1Fmt?.inicio, cmRe2Fmt?.inicio].filter(Boolean));
                const faltanteCm = contraminutasPosAI.find(c => !iniciosCm.has(c.inicio));
                addPendencia(
                    `O Sumário PJe indica ${contraminutasPosAI.length} Contraminuta(s) após o Agravo, mas apenas ${cmRes.qtdMapeadas} está(ão) marcada(s) em Peças Gerais.`,
                    faltanteCm?.inicio || null,
                    faltanteCm ? `Ir p/ pág. ${faltanteCm.inicio}` : null
                );
            }
        } else if (contraminutasPosAI.length > 0) {
            const cmsSum = await Promise.all(contraminutasPosAI.map(c => _formatarPecaComMetadados(c, sumario)));
            const primeiraCm = cmsSum[0];
            addPendencia(
                `Contraminuta detectada no Sumário (${cmsSum.map(x => x.texto).join('; ')}), sem parte marcada em Peças Gerais.`,
                primeiraCm?.inicio || null,
                primeiraCm ? `Ir p/ fl. ${primeiraCm.flInicio}` : null
            );
        } else if (sumario?.encontrado) {
            contraminutaParte = '0';
            resumoPreenchidos.push('Contraminuta (Não ofertada)');
        }

        // ── 5. CONTRARRAZÕES AO RECURSO PRINCIPAL [E] e [E.1] (chaves dedicadas contrarrazoes_recurso_*) ──
        const extCrAutora = obterExtremosComFab(['contrarrazoes_recurso_autora']);
        const extCrRe1    = obterExtremosComFab(['contrarrazoes_recurso_re']);
        const extCrRe2    = obterExtremosComFab(['contrarrazoes_recurso_re2']);

        const [crAutoraFmt, crRe1Fmt, crRe2Fmt] = await Promise.all([
            extCrAutora ? _formatarPecaComMetadados(_casarAncoraNoSumario(extCrAutora, sumario?.contrarrazoes, sumario), sumario) : null,
            extCrRe1    ? _formatarPecaComMetadados(_casarAncoraNoSumario(extCrRe1, sumario?.contrarrazoes, sumario), sumario) : null,
            extCrRe2    ? _formatarPecaComMetadados(_casarAncoraNoSumario(extCrRe2, sumario?.contrarrazoes, sumario), sumario) : null
        ]);

        const contrarrazoesPosAI = pisoRespostas > 0
            ? (sumario?.contrarrazoes || []).filter(c => c.inicio > pisoRespostas)
            : (sumario?.contrarrazoes || []);

        const crRes = _comporGrupoPartes(crAutoraFmt, crRe1Fmt, crRe2Fmt);
        let contrarrazoesParte = null;
        let contrarrazoesFls = null;

        if (crRes.codigoParte) {
            contrarrazoesParte = crRes.codigoParte;
            contrarrazoesFls = crRes.textoFls;
            resumoPreenchidos.push('Contrarrazões ao Recurso');
            if (contrarrazoesPosAI.length > crRes.qtdMapeadas) {
                const iniciosCr = new Set([crAutoraFmt?.inicio, crRe1Fmt?.inicio, crRe2Fmt?.inicio].filter(Boolean));
                const faltanteCr = contrarrazoesPosAI.find(c => !iniciosCr.has(c.inicio));
                addPendencia(
                    `O Sumário PJe indica ${contrarrazoesPosAI.length} peça(s) de Contrarrazões após o Agravo, mas apenas ${crRes.qtdMapeadas} está(ão) marcada(s) em Peças Gerais.`,
                    faltanteCr?.inicio || null,
                    faltanteCr ? `Ir p/ pág. ${faltanteCr.inicio}` : null
                );
            }
        } else if (contrarrazoesPosAI.length > 0) {
            const crsSum = await Promise.all(contrarrazoesPosAI.map(c => _formatarPecaComMetadados(c, sumario)));
            const primeiraCr = crsSum[0];
            addPendencia(
                `Contrarrazões ao Recurso Principal detectadas no Sumário (${crsSum.map(x => x.texto).join('; ')}), sem parte marcada em Peças Gerais.`,
                primeiraCr?.inicio || null,
                primeiraCr ? `Ir p/ fl. ${primeiraCr.flInicio}` : null
            );
        } else if (sumario?.encontrado) {
            contrarrazoesParte = '0';
            resumoPreenchidos.push('Contrarrazões (Não ofertadas)');
        }

        if (!sumario?.encontrado) {
            addPendencia('Sumário PJe não localizado neste PDF: folhas calculadas diretamente a partir dos marcadores selecionados.');
        }

        return {
            ok: true,
            campos: {
                agravante: aiRes.nomeParte,
                agravoFls: aiRes.textoFls,
                recursoDenegado,
                despachoDenegatorio: denegatoriaFmt ? denegatoriaFmt.texto : null,
                contraminutaParte,
                contraminutaFls,
                contrarrazoesParte,
                contrarrazoesFls
            },
            resumoPreenchidos,
            pendencias
        };
    }

    return {
        coletarDadosAI,
        irParaPaginaPdf,
        formatarReferenciaPje
    };
})();

/* ================================================
   GATE FAIL-CLOSED DE SEGURANÇA LGPD (EXPORTAÇÕES E IA)
   ================================================ */
window.verificarSegurancaLGPDExportacao = function () {
    const backupExigeTarja = Boolean(window.BackupManager?.hasBackupRedactions?.());
    const moduloPronto = Boolean(window.RedactionManager?.garantirProntoParaExportar?.());

    if (backupExigeTarja && !moduloPronto) {
        exibirToast(
            'Exportação bloqueada por segurança (LGPD): este processo possui tarjas salvas, mas o módulo de anonimização não carregou. Recarregue a página.',
            'erro'
        );
        return false;
    }
    return true;
};

/* ================================================
   INICIALIZAÇÃO E INJEÇÃO DE DEPENDÊNCIAS
   ================================================ */
document.addEventListener("DOMContentLoaded", () => {
    document.body.dataset.activeTab = 'leitura';
    SplashScreenManager.init();
    inicializarCartuchoProcesso();
    AbaAnotacoesIndicator.init();
    
    if (window.TimeTrackerManager) {
        TimeTrackerManager.init({ getTopicos: () => topicos });
    }
    
    if (window.FabLayoutManager) {
        FabLayoutManager.init();
    }

    if (window.PaginadorLayoutManager) {
        PaginadorLayoutManager.init();
    }

    if (window.TextCaptureManager) {
        TextCaptureManager.init({
            setTempHighlightState: ({ rects, paginaFisica }) => {
                _tempHighlightState.rects = rects;
                _tempHighlightState.paginaFisica = paginaFisica;
            },
            exibirToast: exibirToast,
            abrirPopupClassificacao: (tipo, conteudo) => {
                if (typeof exibirPopupClassificacao === 'function') {
                    const conteudoTratado = (tipo === 'texto' && window.JurisUtils?.limparFormatacaoSelecaoPDF)
                        ? window.JurisUtils.limparFormatacaoSelecaoPDF(conteudo)
                        : conteudo;
                    exibirPopupClassificacao(tipo, conteudoTratado);
                }
            },
            sincronizarHighlights: () => {
                if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
            }
        });
    }

    if (window.PdfDrawingManager) {
        PdfDrawingManager.init({
            getTopicos: () => topicos,
            getActiveTabId: () => (window.TopicsManager ? TopicsManager.getActiveTabId() : null),
            exibirToast: exibirToast,
            salvarBackup: salvarBackupAutomatico
        });
    }

    if (window.RedactionManager) {
        RedactionManager.init({
            getTopicos: () => topicos,
            getActiveTabId: () => (window.TopicsManager ? TopicsManager.getActiveTabId() : null),
            exibirToast: exibirToast,
            salvarBackup: salvarBackupAutomatico,
            sincronizarHighlights: () => { if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais(); },
            renderizarTopicos: renderizarTopicos
        });
    }
    
    if (window.PdfEngine) {
        PdfEngine.init({
            getTopicos: () => topicos,
            getMarcosGerais: () => window.GeneralPinsManager ? GeneralPinsManager.getMarcos() : [],
            contarVinculosGeral: (docTipo) => window.GeneralPinsManager ? GeneralPinsManager.contarVinculos(docTipo, topicos) : 0,
            exibirToast: exibirToast,
            atualizarDisplayPaginador: atualizarDisplayPaginador,
            onPageViewStateChange: atualizarControlesVisualizacaoPagina,
            validarPdf: (buffer) => BackupManager.validarPdf(buffer),
            iniciarSessaoBackup: (name, buffer) => BackupManager.iniciarSessao(name, buffer),
            habilitarFerramentas: habilitarFerramentasDeTrabalho,
            onProcessoIdentificado: (numeroCurto) => {
                definirNumeroProcesso(numeroCurto);
                // Define o nome de backup padrão SEM o sufixo arbitrário "_backup"
                window._nomeArquivoSugerido = `AI_${numeroCurto}.json`;
            },
            onPdfCarregado: async (isRetomada) => {
                const numPagesAtual = window.PdfEngine?.getPdfDoc?.()?.numPages || 0;
                if (numPagesAtual > 0 && window.JurisPecas) {
                    const geraisInvalidos = window.GeneralPinsManager
                        ? JurisPecas.agruparPares(GeneralPinsManager.getMarcos(), numPagesAtual).filter(p => p.invalida)
                        : [];
                    const propriosInvalidos = topicos.flatMap(t =>
                        JurisPecas.agruparPares(t.marcosExtracao || [], numPagesAtual).filter(p => p.invalida)
                    );
                    const totalInvalidos = geraisInvalidos.length + propriosInvalidos.length;
                    if (totalInvalidos > 0) {
                        exibirToast(`Atenção: ${totalInvalidos} peça(s) marcada(s) apontam para páginas além do PDF atual (${numPagesAtual} págs.).`, 'aviso');
                    }
                }
                if (typeof window.atualizarVisibilidadeBotaoExportar === 'function') {
                    window.atualizarVisibilidadeBotaoExportar();
                }

                if (isRetomada) {
                    modoRetomada = false;
                    trocarAba('leitura');
                    exibirToast('PDF validado e carregado. Sessão retomada com sucesso. ✓');
                    
                    if (_sessaoPossuiAudio && typeof window.AudioManager?.prepararRetomada === 'function') {
                        window.AudioManager.prepararRetomada();
                    }
                    if (window.ThesisGuard && typeof ThesisGuard.inspecionarSessaoRestaurada === 'function') {
                        ThesisGuard.inspecionarSessaoRestaurada(topicos);
                    }
                } else {
                    trocarAba('leitura');
                    console.log("[JURIS LOG] PDF renderizado. Exibindo modal de backup.");
                    const modalBackup = document.getElementById('modal-ativar-backup');
                    const backdropBackup = document.getElementById('backup-modal-backdrop');
                    if (modalBackup) modalBackup.style.display = 'flex';
                    if (window.JurisBackdrop) {
                        window.JurisBackdrop.open({
                            id: 'ativar-backup',
                            backdropEl: backdropBackup,
                            modalEl: modalBackup,
                            closeOnEsc: false,
                            closeOnBackdropClick: false,
                            initialFocus: '#modal-ativar-backup button',
                            onClose: ({ force }) => {
                                if (!force) return; // Gate bloqueante: só encerra em session-end
                                if (modalBackup) modalBackup.style.display = 'none';
                                window.JurisBackdrop.close('ativar-backup', { restoreFocus: false });
                            }
                        });
                    } else if (backdropBackup) {
                        backdropBackup.style.display = 'block';
                    }
                }

                _analisarSumarioPjeSeNecessario(isRetomada);
            }
        });
    }

    const savedThemeProcesso = localStorage.getItem('theme-processo') || 'jasmine';
    const savedThemeAnotacoes = localStorage.getItem('theme-anotacoes') || 'white';
    document.body.classList.add(`theme-processo-${savedThemeProcesso}`);
    document.body.classList.add(`theme-anotacoes-${savedThemeAnotacoes}`);

    if (window.AudioManager) AudioManager.init({ getTopicos: () => topicos, exibirToast, salvarAnotacao });
    if (window.ExportManager) ExportManager.init({ getTopicos: () => topicos, exibirToast, getActiveTabId: () => TopicsManager.getActiveTabId() });
    if (window.ShortcutManager) window.ShortcutManager.init(); // <-- INICIALIZA O ICON REGISTRY DOS FABS NO AI
    if (window.FavoritosPanelManager) window.FavoritosPanelManager.init();

    const historyContainer = document.getElementById('history-container');
    if (historyContainer) historyContainer.addEventListener('scroll', checkScrollFabState, { passive: true });
    
    const pdfContainer = document.getElementById('pdf-container');
    if (pdfContainer) {
        pdfContainer.addEventListener('click', (e) => {
            const linkAncorado = e.target.closest('.linkAnnotation a');
            if (linkAncorado && !e.defaultPrevented) {
                console.error('🔴 ALERTA: O PDF.js rejeitou a vinculação do evento! O clique vazou.');
                e.preventDefault(); 
            }
        }, true);
    }

    document.addEventListener('keydown', (e) => {
        if (!e.altKey || e.ctrlKey || e.metaKey || e.repeat) return;
        if (e.key !== 'PageUp' && e.key !== 'PageDown') return;
        if ((document.body.dataset.activeTab || 'leitura') !== 'leitura') return;
        if (!window.PdfEngine?.getPdfDoc?.()) return;

        const el = document.activeElement;
        if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
        if (window.isOverlayModalAtivo && window.isOverlayModalAtivo()) return;

        e.preventDefault();
        if (!window.PecaContextManager) return;
        if (e.shiftKey) {
            if (e.key === 'PageUp') PecaContextManager.irParaDocumentoAnterior();
            else PecaContextManager.irParaProximoDocumento();
        } else {
            if (e.key === 'PageUp') PecaContextManager.irParaInicioPeca();
            else PecaContextManager.irParaFimPeca();
        }
    });

    SplashScreenManager.hideInitialLoad();
});

/* ================================================
   GERENCIAMENTO DE INTERFACE E SCROLL DISPATCHER
   ================================================ */
function atualizarDisplayPaginador(pageNum) {
    if (window.PdfEngine && PdfEngine.getCurrentPage() === pageNum) {
        const displayLabel = PdfEngine.getDisplayLabel(pageNum);
        const currentEl = document.getElementById('current-page-display');
        const totalEl = document.getElementById('total-page-display');
        const badgeEl = document.getElementById('btn-current-page-badge');

        if (currentEl) currentEl.textContent = displayLabel;
        if (badgeEl) {
            const totalText = totalEl ? totalEl.textContent : '?';
            badgeEl.title = `Pág. ${displayLabel} de ${totalText} (clique para digitar uma página)`;
        }
    }
}

window.togglePainelVisualizacaoPagina = function(forcarEstado = null) {
    const row = document.getElementById('page-view-tools-row');
    const btn = document.getElementById('btn-toggle-page-view-tools');
    const panel = document.getElementById('floating-page-panel');
    if (!row || !btn) return;

    const abrir = (forcarEstado !== null) ? Boolean(forcarEstado) : row.hidden;
    row.hidden = !abrir;
    btn.setAttribute('aria-expanded', String(abrir));
    if (panel) panel.classList.toggle('is-expanded', abrir);
};

function atualizarControlesVisualizacaoPagina(state) {
    const zoom = state?.zoom ?? 1.0;
    const rotation = state?.rotation ?? 0;
    const pct = Math.round(zoom * 100);
    const isZoomMod = Math.abs(zoom - 1.0) > 0.01;
    const isRotMod = rotation !== 0;
    const temAlteracao = isZoomMod || isRotMod;

    const panel = document.getElementById('floating-page-panel');
    const summaryDot = document.getElementById('page-view-summary-dot');
    const btnToggle = document.getElementById('btn-toggle-page-view-tools');
    const zoomDisplay = document.getElementById('page-zoom-display');
    const btnZoomReset = document.getElementById('btn-page-zoom-reset');
    const btnZoomOut = document.getElementById('btn-page-zoom-out');
    const btnZoomIn = document.getElementById('btn-page-zoom-in');
    const btnRotate = document.getElementById('btn-page-rotate');
    const rotDisplay = document.getElementById('page-rotate-display');
    const btnResetAll = document.getElementById('btn-page-view-reset');

    if (panel) panel.classList.toggle('has-active-transform', temAlteracao);
    if (summaryDot) summaryDot.style.display = temAlteracao ? 'block' : 'none';
    if (btnToggle) {
        btnToggle.classList.toggle('is-modified', temAlteracao);
        btnToggle.title = temAlteracao
            ? `Página ajustada (${pct}%${isRotMod ? ` · ${rotation}°` : ''}) — clique para abrir/fechar controles`
            : 'Abrir/fechar controles de Zoom e Rotação desta página';
    }

    if (zoomDisplay) zoomDisplay.textContent = `${pct}%`;
    if (btnZoomReset) {
        btnZoomReset.classList.toggle('is-modified', isZoomMod);
        btnZoomReset.setAttribute('aria-label', `Zoom atual da página: ${pct}%. Clique para restaurar o zoom normal`);
    }
    if (btnZoomOut) btnZoomOut.disabled = zoom <= 0.6;
    if (btnZoomIn) btnZoomIn.disabled = zoom >= 2.5;

    if (btnRotate) btnRotate.classList.toggle('is-modified', isRotMod);
    if (rotDisplay) {
        rotDisplay.style.display = isRotMod ? 'inline' : 'none';
        rotDisplay.textContent = `${rotation}°`;
    }
    if (btnResetAll) {
        btnResetAll.style.display = temAlteracao ? 'inline-flex' : 'none';
    }
    if (window.PecaContextManager) {
        window.PecaContextManager.atualizarEstadoNavegacao(state?.pageNum);
    }
}

window.aplicarTema = function(alvo, tema) { 
    const regex = alvo === 'processo' ? /^theme-processo-/ : /^theme-anotacoes-/;
    document.body.className = document.body.className.split(' ').filter(c => !regex.test(c)).join(' ');
    document.body.classList.add(`theme-${alvo}-${tema}`);
    localStorage.setItem(`theme-${alvo}`, tema);
    
    const menu = document.getElementById('juris-menu');
    if (menu) menu.style.display = 'none';
    exibirToast(`Fundo ${tema === 'white' ? 'Branco' : 'Jasmine'} aplicado a ${alvo}.`, 'sucesso');
};

function getActiveScrollContainer() {
    return document.getElementById('tab-leitura').classList.contains('active')
        ? document.getElementById('pdf-container')
        : document.getElementById('history-container');
}

window.atualizarVisibilidadeBotaoExportar = function() {
    const btnExportar = document.getElementById('btn-exportar-topico');
    if (!btnExportar) return;

    const abaAtual = document.body.dataset.activeTab || 'leitura';
    const temTopicos = Array.isArray(topicos) && topicos.length > 0;
    const temMarcosGerais = Boolean(window.GeneralPinsManager && GeneralPinsManager.getMarcos().length > 0);
    const temPdf = Boolean(window.PdfEngine && PdfEngine.getPdfDoc());

    if (abaAtual === 'historico') {
        const mostrar = temTopicos || (temPdf && temMarcosGerais);
        btnExportar.style.display = mostrar ? 'flex' : 'none';
        btnExportar.classList.toggle('is-geral-shortcut', !temTopicos && temMarcosGerais);
        btnExportar.title = temTopicos
            ? 'Exportação Avançada para IA (Hub do Tópico e Peças Gerais)'
            : 'Abrir Peças Gerais do Processo (Exportar .txt)';
    } else {
        const mostrarAtalhoGeral = temPdf && temMarcosGerais;
        btnExportar.style.display = mostrarAtalhoGeral ? 'flex' : 'none';
        btnExportar.classList.toggle('is-geral-shortcut', mostrarAtalhoGeral);
        btnExportar.title = 'Abrir Peças Gerais do Processo (Exportar / Gerenciar)';
    }
};

window.abrirHubExportacaoContextual = function() {
    const abaAtual = document.body.dataset.activeTab || 'leitura';
    const temTopicos = Array.isArray(topicos) && topicos.length > 0;

    if (abaAtual === 'leitura' || !temTopicos) {
        if (window.GeneralPinsManager) GeneralPinsManager.abrirModal({ modo: 'processo' });
        return;
    }

    if (window.ExportManager && typeof ExportManager.abrirPainelExportacao === 'function') {
        ExportManager.abrirPainelExportacao();
    }
};

function trocarAba(aba) {
    document.body.dataset.activeTab = aba;
    if (window.AbaAnotacoesIndicator) window.AbaAnotacoesIndicator.ocultar();

    const pdfStage = document.getElementById('pdf-stage');
    if (pdfStage) pdfStage.style.display                       = aba === 'leitura'   ? 'flex'  : 'none';
    document.getElementById('pdf-container').style.display     = aba === 'leitura'   ? 'flex'  : 'none';
    document.getElementById('history-container').style.display = aba === 'historico' ? 'block' : 'none';
    const tabLeituraEl = document.getElementById('tab-leitura');
    const tabHistoricoEl = document.getElementById('tab-historico');
    if (tabLeituraEl) {
        tabLeituraEl.classList.toggle('active', aba === 'leitura');
        tabLeituraEl.setAttribute('aria-pressed', String(aba === 'leitura'));
    }
    if (tabHistoricoEl) {
        tabHistoricoEl.classList.toggle('active', aba === 'historico');
        tabHistoricoEl.setAttribute('aria-pressed', String(aba === 'historico'));
    }

    const isAnotacoes = (aba === 'historico' && topicos.length > 0);
    const isLeitura   = (aba === 'leitura');

    window.atualizarVisibilidadeBotaoExportar();

    // GERENCIAMENTO DA VISIBILIDADE DO GERADOR DE CONTEXTO
    const btnGerador = document.getElementById('btn-gerador-contexto');
    if (btnGerador) btnGerador.style.display = isAnotacoes ? 'flex' : 'none';
    
    const btnAcervo = document.getElementById('btn-acervo-modelos');
    if (btnAcervo) btnAcervo.style.display = isAnotacoes ? 'flex' : 'none';

    const btnGlobais = document.getElementById('btn-toggle-globais');
    if (btnGlobais) btnGlobais.style.display = isAnotacoes ? 'flex' : 'none';

    const btnTexto = document.getElementById('btn-ferramenta-texto');
    if (btnTexto) btnTexto.style.display = isLeitura ? 'flex' : 'none';

    const btnTextoComposto = document.getElementById('btn-ferramenta-texto-composto');
    if (btnTextoComposto) btnTextoComposto.style.display = isLeitura ? 'flex' : 'none';

    if (window.TextCaptureManager) {
        TextCaptureManager.sincronizarVisibilidadeAba(aba);
    }

    const btnRecorte = document.getElementById('btn-ferramenta-recorte');
    if (btnRecorte) btnRecorte.style.display = isLeitura ? 'flex' : 'none';

    const btnDesenho = document.getElementById('btn-ferramenta-desenho');
    if (btnDesenho) btnDesenho.style.display = 'flex';

    if (window.PdfDrawingManager) {
        PdfDrawingManager.sincronizarVisibilidadeAba(aba);
    }

    const btnExtrator = document.getElementById('btn-ferramenta-extrator');
    if (btnExtrator) btnExtrator.style.display = isLeitura ? 'flex' : 'none';

    const btnAnonimizar = document.getElementById('btn-ferramenta-anonimizar');
    if (btnAnonimizar) btnAnonimizar.style.display = isLeitura ? 'flex' : 'none';
    if (!isLeitura && window.RedactionManager?.onSincronizacaoHighlights) {
        RedactionManager.onSincronizacaoHighlights();
    }

    const fabContainer = document.getElementById('scroll-fab-container');
    if (fabContainer) {
        fabContainer.style.display = 'flex';
    }

    if (window.ShortcutManager) {
        const temPdf = Boolean(window.PdfEngine && PdfEngine.getPdfDoc());
        window.ShortcutManager.toggleVisibility(aba === 'leitura' && temPdf);
    }

    if (aba === 'historico') {
        if (window.PecaContextManager) {
            window.PecaContextManager.atualizarEstadoNavegacao(null, true);
        }
        if (fabContainer) {
            setTimeout(checkScrollFabState, 60);
        }
    } else if (window.PecaContextManager) {
        window.PecaContextManager.atualizarEstadoNavegacao(null, true);
    }

    if (window.AudioManager && typeof window.AudioManager.onTabChange === 'function') {
        window.AudioManager.onTabChange(aba);
    }

    if (window.TimeTrackerManager) {
        TimeTrackerManager.toggleVisibility();
    }

    // [NOVO] Reavalia o botão ao trocar o contexto visual (Aba)
    if (window.atualizarStatusBotaoExtrator) window.atualizarStatusBotaoExtrator();
}

function checkScrollFabState() {
    if (document.body.dataset.activeTab === 'leitura') {
        if (window.PecaContextManager) window.PecaContextManager.atualizarEstadoNavegacao();
        return;
    }
    const hc     = getActiveScrollContainer();
    const btnTop = document.getElementById('btn-scroll-top');
    const btnBot = document.getElementById('btn-scroll-bottom');
    if (!hc || !btnTop || !btnBot) return;

    const scrollable = hc.scrollHeight > hc.clientHeight + 10;
    const atTop      = hc.scrollTop < 50;
    const atBottom   = hc.scrollTop + hc.clientHeight >= hc.scrollHeight - 30;

    btnTop.classList.toggle('is-hidden', atTop);
    btnBot.classList.toggle('is-hidden', !scrollable || atBottom);
}

function rolarParaTopo(event = null) {
    if (document.body.dataset.activeTab === 'leitura') {
        if (event && event.shiftKey) {
            event.preventDefault();
            window.PecaContextManager?.irParaDocumentoAnterior();
        } else {
            window.PecaContextManager?.irParaInicioPeca();
        }
        return;
    }
    const hc = getActiveScrollContainer();
    if (hc) hc.scrollTo({ top: 0, behavior: 'smooth' });
}

function rolarParaFinal(event = null) {
    if (document.body.dataset.activeTab === 'leitura') {
        if (event && event.shiftKey) {
            event.preventDefault();
            window.PecaContextManager?.irParaProximoDocumento();
        } else {
            window.PecaContextManager?.irParaFimPeca();
        }
        return;
    }
    const hc = getActiveScrollContainer();
    if (hc) hc.scrollTo({ top: hc.scrollHeight, behavior: 'smooth' });
}

function exibirToast(mensagem, tipo = 'sucesso', iconeSvgString = null) {
    const toast = document.getElementById('toast-feedback');
    
    if (iconeSvgString) {
        toast.innerHTML = `${iconeSvgString}<span class="toast-text"></span>`;
        toast.querySelector('.toast-text').textContent = mensagem;
    } else {
        toast.innerHTML = '';
        toast.textContent = mensagem;
    }

    toast.className = `toast-feedback toast-${tipo} visivel`;
    clearTimeout(toast._timer);
    
    const tempoExibicao = tipo === 'aviso' ? 4000 : 2800;
    toast._timer = setTimeout(() => {
        toast.classList.remove('visivel');
        setTimeout(() => toast.innerHTML = '', 300);
    }, tempoExibicao);
}

function atualizarStatusBackup(texto, ativa = false) {
    if (texto.includes('Restaurada') || texto.includes('Erro')) {
        exibirToast(`Sistema: ${texto}`, ativa ? 'sucesso' : 'erro');
    }
}

function habilitarFerramentasDeTrabalho() {
    ['btn-ferramenta-recorte', 'btn-ferramenta-desenho', 'btn-ferramenta-texto', 'btn-ferramenta-texto-composto', 'btn-novo-topico', 'btn-encerrar-sessao', 'btn-ferramenta-audio', 'btn-ferramenta-anonimizar', 'btn-balanca-justica', 'btn-ferramenta-extrator', 'btn-visao-estruturada', 'btn-visao-minuta']
        .forEach(id => {
            const btn = document.getElementById(id);
            if (btn) btn.disabled = false;
        });
    
    if (window.ShortcutManager && document.getElementById('tab-leitura').classList.contains('active')) {
        window.ShortcutManager.toggleVisibility(true);
        window.ShortcutManager.updateUI();
    }
    if (window.PecaContextManager) {
        window.PecaContextManager.atualizarEstadoNavegacao(null, true);
    }
    if (window.PdfDrawingManager && typeof PdfDrawingManager.sincronizarEstadoUI === 'function') {
        PdfDrawingManager.sincronizarEstadoUI();
    }
}

function encerrarSessao() {
    const btn = document.getElementById('btn-encerrar-sessao');

    if (!_encerrarConfirmando) {
        _encerrarConfirmando = true;
        btn.classList.add('confirmando');
        btn.title = 'Clique novamente para confirmar';
        exibirToast('Clique novamente no botão para confirmar o encerramento da sessão.', 'aviso');
        _encerrarTimer = setTimeout(() => {
            _encerrarConfirmando = false;
            btn.classList.remove('confirmando');
            btn.title = 'Encerrar Sessão';
        }, 3000);
        return;
    }

    clearTimeout(_encerrarTimer);
    _encerrarConfirmando = false;

    if (window.JurisBackdrop) {
        window.JurisBackdrop.closeAll({ reason: 'session-end', force: true });
    }
    if (typeof modoRecorteAtivo !== 'undefined' && modoRecorteAtivo) desativarOverlayRecorte();
    if (typeof fecharTudoWizard === 'function') fecharTudoWizard();
    if (typeof fecharPopupClassificacao === 'function') fecharPopupClassificacao();
    if (window.AudioManager) window.AudioManager.encerrar();
    if (window.TimeTrackerManager) {
        if (typeof window.TimeTrackerManager.pararSilencioso === 'function') {
            window.TimeTrackerManager.pararSilencioso();
        } else {
            window.TimeTrackerManager.parar();
        }
    }
    if (window.TaskManager) window.TaskManager.setTarefasState([]);
    if (window.TextCaptureManager) TextCaptureManager.limpar(true, true);
    if (window.PdfDrawingManager) window.PdfDrawingManager.reset();
    if (window.RedactionManager) window.RedactionManager.reset();

    topicos      = [];
    modoRetomada = false;
    sessionStorage.removeItem('juris_active_session');

    if (window.TopicsManager && typeof window.TopicsManager.resetVisibilidadeGlobais === 'function') {
        window.TopicsManager.resetVisibilidadeGlobais();
    }
    
    if (window.PdfEngine) window.PdfEngine.encerrar();
    BackupManager.encerrar();
    if (window.GeneralPinsManager) window.GeneralPinsManager.reset();
    if (window.PecaContextManager) window.PecaContextManager.reset();
    if (window.ShortcutManager) window.ShortcutManager.reset();
    if (window.FavoritosPanelManager) window.FavoritosPanelManager.reset();

    if (window.BalancaManager) {
        window.BalancaManager.resetarEstado(); // Limpa iframe, contadores e estilos na aba ED
    }

    const wrapper = document.getElementById('pdf-wrapper');
    wrapper.innerHTML     = '';
    wrapper.style.display = 'none';
    document.getElementById('pdf-placeholder').style.display = 'flex';
    document.getElementById('floating-page-panel').style.display = 'none';
    togglePainelVisualizacaoPagina(false);
    atualizarControlesVisualizacaoPagina({ zoom: 1.0, rotation: 0 });
    window.atualizarVisibilidadeBotaoExportar();
    const currentPageEl = document.getElementById('current-page-display');
    const totalPageEl = document.getElementById('total-page-display');
    const badgePageEl = document.getElementById('btn-current-page-badge');
    if (currentPageEl) currentPageEl.textContent = '1';
    if (totalPageEl) totalPageEl.textContent = '?';
    if (badgePageEl) badgePageEl.title = 'Página sendo visualizada (clique para digitar uma página)';
    document.getElementById('pdf-upload').value = '';

    // Limpeza de Estado do Cartucho do Número do Processo (Evitar State Leak)
    limparNumeroProcesso();
    if (window.AbaAnotacoesIndicator) window.AbaAnotacoesIndicator.reset();
    window._nomeArquivoSugerido = null; // Reseta nome do backup

    ['btn-ferramenta-recorte', 'btn-ferramenta-desenho', 'btn-ferramenta-texto', 'btn-ferramenta-texto-composto', 'btn-novo-topico', 'btn-encerrar-sessao', 'btn-ferramenta-audio', 'btn-ferramenta-anonimizar', 'btn-ferramenta-extrator', 'btn-visao-estruturada', 'btn-visao-minuta']
        .forEach(id => {
            const el = document.getElementById(id);
            if (el) {
                el.disabled = true;
                el.classList.remove('confirmando', 'ativo', 'has-hidden-drawings');
            }
        });
    btn.title = 'Encerrar Sessão';

    renderizarTopicos();
    atualizarStatusBackup('Aguardando...', false);
    trocarAba('leitura');
    exibirToast('Sessão encerrada. Sistema pronto para novo processo.', 'sucesso');
}

/* ================================================
   API DE SISTEMA DE ARQUIVOS E PROCESSO
   ================================================ */
async function retomarProcesso() {
    try {
        const [handle] = await window.showOpenFilePicker({
            types: [{ description: 'Arquivo de Backup', accept: { 'application/json': ['.json'] } }]
        });

        await window.SplashScreenManager.showWithYield("Restaurando mapa mental...");

        let pacote;
        try {
            pacote = await BackupManager.carregarJson(handle);
        } catch {
            window.SplashScreenManager.hide();
            exibirToast('O arquivo selecionado não é um backup válido ou está corrompido.', 'erro');
            return;
        }

        const permissao = await handle.requestPermission({ mode: 'readwrite' });

        topicos      = pacote.dados;
        limparNumeroProcesso();
        modoRetomada = true;
        _sessaoPossuiAudio = pacote.metadata.possuiAudio ?? false;

        // Hook de Supressão: Limpa activeTabId residual para abrir sempre na primeira aba
        // da esquerda para a direita (topicos[topicos.length - 1], contrato visual pós-AbaDnD)
        if (window.TopicsManager) {
            TopicsManager.setActiveTabId(null);
            if (typeof TopicsManager.suprimirProximaRestauracao === 'function') {
                TopicsManager.suprimirProximaRestauracao();
            }
        }

        const tabsHeader = document.getElementById('topics-tabs-header');
        if (tabsHeader) tabsHeader.scrollLeft = 0;

        renderizarTopicos();
        habilitarFerramentasDeTrabalho();
        trocarAba('historico');
        window.SplashScreenManager.hide();

        const isLegado = pacote.metadata.versaoApp === '1.0';
        const msgHash  = isLegado ? ' Backup legado.' : ' O PDF será validado por SHA-256.';

        atualizarStatusBackup(permissao === 'granted' ? 'Sessão Restaurada ✓' : 'Restaurada (sem auto-save)', true);
        exibirToast(`Anotações restauradas.${msgHash} Selecione agora o PDF do processo.`);

        document.getElementById('pdf-upload').click();
    } catch (err) {
        if (window.SplashScreenManager) window.SplashScreenManager.hide();
        modoRetomada = false;
        if (err.name !== 'AbortError') exibirToast('Erro ao restaurar a sessão.', 'erro');
    }
}

async function salvarBackupAutomatico() {
    if (window.ThesisGuard && typeof ThesisGuard.temDecisaoPendente === 'function' && ThesisGuard.temDecisaoPendente()) {
        ThesisGuard.registrarSalvamentoAdiado();
        return;
    }
    if (!BackupManager.isAtivo()) return;
    try {
        await BackupManager.salvar(topicos);
    } catch (err) {
        exibirToast('Não foi possível atualizar o backup automático.', 'aviso');
    }
}

async function novoProcesso(event) {
    const temMarcosGeraisAtivos = Boolean(window.GeneralPinsManager && GeneralPinsManager.getMarcos().length > 0);
    const temFavoritosAtivos = Boolean(window.FavoritosPanelManager && FavoritosPanelManager.getState().length > 0);
    const temDesenhosAtivos = Boolean(window.PdfDrawingManager && PdfDrawingManager.temDesenhos());
    const temAnonimizacoesAtivas = Boolean(window.RedactionManager && RedactionManager.temAnonimizacoes());
    if ((topicos.length > 0 || temMarcosGeraisAtivos || temFavoritosAtivos || temDesenhosAtivos || temAnonimizacoesAtivas || (window.PdfEngine && PdfEngine.getPdfDoc())) && !modoRetomada) {
        const continuar = confirm('Iniciar um novo processo irá apagar as anotações em memória não salvas.\nDeseja continuar?');
        if (!continuar) {
            event.target.value = '';
            return;
        }
        if (window.AudioManager) window.AudioManager.encerrar();
        if (window.TextCaptureManager) TextCaptureManager.limpar(true, true);
        if (window.PdfDrawingManager) window.PdfDrawingManager.reset();
        if (window.RedactionManager) window.RedactionManager.reset();
        if (window.GeneralPinsManager) window.GeneralPinsManager.reset();
        topicos = [];
        if (window.AbaAnotacoesIndicator) window.AbaAnotacoesIndicator.reset();
        BackupManager.encerrar();
        if (window.PecaContextManager) window.PecaContextManager.reset();
        if (window.ShortcutManager) window.ShortcutManager.reset();
        if (window.FavoritosPanelManager) window.FavoritosPanelManager.reset();
        renderizarTopicos();
        window.atualizarVisibilidadeBotaoExportar();
        atualizarStatusBackup('Aguardando...');
    }

    const file = event.target.files[0];
    if (!file) return;
    if (file.type !== 'application/pdf') {
        exibirToast('Selecione um arquivo PDF válido.', 'erro');
        return;
    }

    limparNumeroProcesso();
    window._nomeArquivoSugerido = file.name.replace(/\.[^/.]+$/, "").toLowerCase() + ".json";

    if (window.PdfEngine) {
        await window.SplashScreenManager.showWithYield("Processando arquivo PDF...");
        console.log("[JURIS LOG] Iniciando leitura do PDF:", file.name);
        await PdfEngine.carregarPDF(file, modoRetomada);
        window.SplashScreenManager.hide();
    }
}

/* ================================================
   GESTÃO DE TÓPICOS, ANOTAÇÕES E ACERVO (AI)
   ================================================ */

function verificarAcervoEmSegundoPlano(nomeTopico) {
    const agendarTarefaBackground = window.requestIdleCallback || ((cb, opts) => setTimeout(cb, opts?.timeout ?? 1));
    
    agendarTarefaBackground(async () => {
        if (typeof window.AcervoManager === 'undefined') return;
        
        try {
            const modelos = await AcervoManager.carregarModelos();
            if (!modelos || modelos.length === 0) return;
            
            const nomeTopicoMin = nomeTopico.toLowerCase();
            const modelosEncontrados = [];
            const tagsGatilho = new Set();
            
            modelos.forEach(mod => {
                if (mod.tags) {
                    const tagMatch = mod.tags.find(tag => nomeTopicoMin.includes(tag.toLowerCase()));
                    if (tagMatch) {
                        modelosEncontrados.push(mod);
                        tagsGatilho.add(tagMatch); 
                    }
                }
            });
            
            if (modelosEncontrados.length > 0) {
                const quantidade = modelosEncontrados.length;
                let mensagem = "";
                
                if (quantidade === 1) {
                    mensagem = `💡 Dica: Encontramos o modelo "${modelosEncontrados[0].nome}" relacionado a este tópico.`;
                } else {
                    const expressoes = Array.from(tagsGatilho).join(', ');
                    mensagem = `💡 Dica: Encontramos ${quantidade} modelos no acervo baseados na expressão (${expressoes}).`;
                }
                
                const DURACAO_TOAST_ORIGINAL_MS = 2800; 
                const MARGEM_SEGURANCA_MS = 400;
                
                setTimeout(() => {
                    exibirToast(mensagem, 'info');
                }, DURACAO_TOAST_ORIGINAL_MS + MARGEM_SEGURANCA_MS);
            }
            
        } catch (error) {
            console.warn("[Juris Notes] Verificação de acervo em background falhou:", error);
        }
    }, { timeout: 5000 });
}

// --- NOVO FLUXO DE CRIAÇÃO DE TÓPICO AI (VIA MODAL CARDS) ---

function criarTopicoPrompt() {
    const backdrop = document.getElementById('ai-topico-backdrop');
    const modal = document.getElementById('ai-topico-modal');
    const inputTema = document.getElementById('ai-topico-tema');
    if (inputTema) inputTema.value = '';

    if (modal) modal.style.display = 'flex';
    if (window.JurisBackdrop) {
        window.JurisBackdrop.open({
            id: 'ai-topico',
            backdropEl: backdrop,
            modalEl: modal,
            closeOnEsc: true,
            closeOnBackdropClick: true,
            initialFocus: '#ai-topico-tema',
            onClose: ({ force }) => fecharModalTopicoAI({ restoreFocus: !force })
        });
    } else {
        if (backdrop) backdrop.style.display = 'block';
        setTimeout(() => { if (inputTema) inputTema.focus(); }, 100);
    }
}

window.fecharModalTopicoAI = function(options = {}) {
    const restoreFocus = options && options.restoreFocus !== undefined ? options.restoreFocus : true;
    const modal = document.getElementById('ai-topico-modal');
    if (modal) modal.style.display = 'none';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('ai-topico', { restoreFocus });
    } else {
        const backdrop = document.getElementById('ai-topico-backdrop');
        if (backdrop) backdrop.style.display = 'none';
    }
};

window.confirmarCriacaoTopicoAI = function() {
    const radioSelecionado = document.querySelector('input[name="ai_obice"]:checked');
    const inputTema = document.getElementById('ai-topico-tema');
    
    if (!radioSelecionado) {
        exibirToast('Selecione uma hipótese normativa.', 'aviso');
        return;
    }
    
    const obiceTipado = radioSelecionado.value;
    const nomeEspecifico = inputTema.value.trim();
    
    if (!nomeEspecifico) {
        exibirToast('Defina o tema específico.', 'aviso');
        inputTema.focus();
        return;
    }

    const nomeCompleto = `${obiceTipado.toUpperCase()} — ${nomeEspecifico}`;
    
    const duplicado = topicos.some(t => t.nome.toLowerCase() === nomeCompleto.toLowerCase());
    if (duplicado) {
        exibirToast(`Já existe análise para "${nomeCompleto}".`, 'aviso');
        return;
    }

    const cor = TopicsManager.obterCor(topicos.length);
    const novoTopicoId = 'topico-' + Date.now();
    const vinculosIniciais = window.GeneralPinsManager
        ? GeneralPinsManager.obterVinculosIniciaisParaNovoTopico()
        : [];

    topicos.push({
        id: novoTopicoId,
        nome: nomeCompleto,
        matrizCalculo: 'admissibilidade',
        tipoObice: obiceTipado,
        cor,
        anotacoes: [],
        vinculosGerais: vinculosIniciais
    });

    // 1. Define o novo tópico como ativo e instrui o Scroll Guard a ir para o topo (y = 0)
    if (window.TopicsManager) {
        TopicsManager.setActiveTabId(novoTopicoId);
        if (typeof TopicsManager.suprimirProximaRestauracao === 'function') {
            TopicsManager.suprimirProximaRestauracao();
        }
    }

    // 2. Garante que o #history-container esteja visível (display: block) ANTES de medir/renderizar o DOM
    trocarAba('historico');

    // 3. Renderiza o fichário já focado no novo tópico, fecha o modal e persiste o estado
    renderizarTopicos();
    salvarBackupAutomatico();
    fecharModalTopicoAI({ restoreFocus: false });
    exibirToast(`Auditoria de ${obiceTipado} iniciada.`, 'sucesso');
    
    verificarAcervoEmSegundoPlano(nomeCompleto);
    
    if (window.TimeTrackerManager && typeof window.TimeTrackerManager.handleNovoTopicoCriado === 'function') {
        window.TimeTrackerManager.handleNovoTopicoCriado(novoTopicoId);
    }
};

function renderizarTopicos() {
    TopicsManager.renderizarFichario(topicos);
    // Garante coerência visual após re-renderizações (ex: restauração de backup ou exclusão de abas)
    if (window.atualizarStatusBotaoExtrator) window.atualizarStatusBotaoExtrator();
    if (typeof window.atualizarVisibilidadeBotaoExportar === 'function') window.atualizarVisibilidadeBotaoExportar();

    // Broadcast seguro enviando a variável EXPLICITAMENTE (Injeção de Dependência)
    if (window.BalancaManager && typeof window.BalancaManager.sincronizarTopicos === 'function') {
        window.BalancaManager.sincronizarTopicos(topicos);
    }
    if (window.PdfDrawingManager && typeof PdfDrawingManager.sincronizarEstadoUI === 'function') {
        PdfDrawingManager.sincronizarEstadoUI();
    }
}

async function capturarTrechoSelecionado() {
    if (window.TextCaptureManager) {
        return window.TextCaptureManager.capturarSimplesOuConcluir();
    }
}

window.acumularTrechoSelecionado = () => window.TextCaptureManager?.acumular();
window.concluirCapturaComposta = () => window.TextCaptureManager?.concluir(false);
window.desfazerUltimoTrechoComposto = () => window.TextCaptureManager?.desfazerUltimo();
window.cancelarCapturaComposta = () => window.TextCaptureManager?.limpar(false);

function identificarFaseMetodologica(docNome, docBase = null) {
    const alvo = docBase || docNome;
    if (!alvo) return 4;

    // 1. Consulta O(1) ao Catálogo Central (prioriza docBase para provas genéricas nomeadas)
    if (window.DocCatalog && typeof window.DocCatalog.resolver === 'function') {
        const conf = window.DocCatalog.resolver({ documento: docNome, docBase });
        if (conf && Number.isInteger(conf.fase)) return conf.fase;
    } else if (typeof DOC_CONFIG !== 'undefined') {
        const conf = DOC_CONFIG.find(d => d.label === alvo || d.label === docNome);
        if (conf && Number.isInteger(conf.fase)) return conf.fase;
    }

    // 2. Fallback heurístico específico do Agravo de Instrumento (normalizado sem acentos)
    const norm = String(alvo)
        .trim()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase();

    // Fase 4 (Provas de Pressupostos / Atos de Secretaria) — avaliada antes para evitar colisões em nomes manuais
    if (
        norm.startsWith('DOCUMENTO:') ||
        norm.includes('PROVA DOCUMENTAL') ||
        norm.includes('GUIA') ||
        norm.includes('COMPROVANTE') ||
        norm.includes('CERTIDAO') ||
        norm.includes('PROCURACAO') ||
        norm.includes('SUBSTABELECIMENTO') ||
        norm.includes('SECRETARIA') ||
        norm.includes('MANIFESTA') ||
        norm.includes('LAUDO')
    ) return 4;

    // Fase 3 (Decisões — avaliada antes de Agravo/Recurso para "Despacho Denegatório de Recurso")
    if (
        norm.includes('DENEGAT') ||
        norm.includes('ADMISSIBILIDADE') ||
        norm.includes('MONOCRATICA') ||
        norm.includes('ACORDAO') ||
        norm.includes('INTERLOCUTORIA') ||
        norm.includes('SENTENCA') ||
        norm.includes('DECISAO')
    ) return 3;

    // Fase 1 (Escopo — Agravo de Instrumento e Contraminuta)
    if (
        norm.includes('CONTRAMINUTA') ||
        norm.includes('AGRAVO DE INSTRUMENTO')
    ) return 1;

    // Fase 2 (Provocação — Recurso Originário Trancado)
    if (
        norm.includes('TRANCADO') ||
        norm.includes('RECURSO ORDINARIO') ||
        norm.includes('AGRAVO DE PETICAO') ||
        norm.includes('RECURSO') ||
        norm.includes('CONTRARRAZOES') ||
        norm.includes('INICIAL') ||
        norm.includes('CONTEST')
    ) return 2;

    // Agravo genérico sem qualificador cai na Fase 1 (Escopo)
    if (norm.includes('AGRAVO')) return 1;

    return 4; // Fase 4: Validação / Provas de Pressupostos (Padrão)
}

/**
 * Exclui um marco de extração (suporta multi-trecho por segmento) e atualiza a UI.
 */
window.excluirMarcadorExtracao = function(
    topicoId, docTipo, fronteira, onAfterDelete = null, segmento = null, ordemVisual = null
) {
    const fronteiraLabel = fronteira === 'inicio' ? 'INÍCIO' : 'FIM';
    const trechoNum = Number.isInteger(ordemVisual)
        ? ordemVisual
        : (Number.isInteger(segmento) && segmento > 1 ? segmento : null);
    const segLabel = Number.isInteger(trechoNum) ? ` (Trecho ${trechoNum})` : '';
    if (!confirm(`Deseja apagar o marcador de ${fronteiraLabel}${segLabel} deste documento?`)) return;

    const topico = topicos.find(t => t.id === topicoId);
    if (!topico || !topico.marcosExtracao) return;

    // Mutação Segura: Filtra o array preservando imutabilidade estrutural
    topico.marcosExtracao = topico.marcosExtracao.filter(m => {
        const mesmoDocEFronteira = m.docTipo === docTipo && m.fronteira === fronteira;
        if (!mesmoDocEFronteira) return true;
        if (segmento === null || !Number.isInteger(segmento)) return false;
        return (m.segmento || 1) !== segmento;
    });

    if (window.JurisPecas && typeof JurisPecas.normalizarContinua === 'function') {
        JurisPecas.normalizarContinua(topico.marcosExtracao, docTipo);
    }

    if (window.GeneralPinsManager && typeof GeneralPinsManager.limparSugestaoSeCorresponder === 'function') {
        GeneralPinsManager.limparSugestaoSeCorresponder(topicoId, docTipo);
    }

    exibirToast(`Marcador de ${fronteiraLabel}${segLabel} excluído.`, 'sucesso');

    // Atualização em Cascata (Assíncrona para não bloquear a UI)
    requestAnimationFrame(() => {
        if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
        if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
        if (window.atualizarStatusBotaoExtrator) window.atualizarStatusBotaoExtrator();
        if (typeof onAfterDelete === 'function') {
            onAfterDelete();
        } else if (window.ExportManager && typeof window.ExportManager.abrirPainelExportacao === 'function') {
            window.ExportManager.abrirPainelExportacao({ pularGuardrail: true });
        }
    });
};

/**
 * Encerra a pausa (continua: true) de uma peça própria do tópico sem adicionar mais trechos.
 */
window.encerrarContinuacaoExtracao = function(topicoId, docTipo, segmento = null) {
    const topico = topicos.find(t => t.id === topicoId);
    if (!topico || !Array.isArray(topico.marcosExtracao)) return;

    const fins = topico.marcosExtracao.filter(m => m.docTipo === docTipo && m.fronteira === 'fim');
    if (fins.length === 0) return;

    const segParsed = (segmento !== null && segmento !== undefined && segmento !== '')
        ? parseInt(segmento, 10)
        : NaN;
    const segAlvo = Number.isInteger(segParsed)
        ? segParsed
        : Math.max(...fins.map(m => m.segmento || 1));

    const marcoFim = fins.find(m => (m.segmento || 1) === segAlvo);
    if (!marcoFim) return;

    delete marcoFim.continua;
    if (window.JurisPecas && typeof JurisPecas.normalizarContinua === 'function') {
        JurisPecas.normalizarContinua(topico.marcosExtracao, docTipo);
    }

    if (window.GeneralPinsManager && typeof GeneralPinsManager.limparSugestaoSeCorresponder === 'function') {
        GeneralPinsManager.limparSugestaoSeCorresponder(topicoId, docTipo);
    }

    const parAtualizado = window.JurisPecas
        ? JurisPecas.agruparPares(topico.marcosExtracao).find(p => p.docTipo === docTipo)
        : null;
    const aindaIncompleta = Boolean(parAtualizado && !parAtualizado.completa);
    exibirToast(
        aindaIncompleta
            ? 'Continuação encerrada. Complete os trechos pendentes para liberar a exportação.'
            : 'Continuação encerrada: peça pronta para exportação.',
        aindaIncompleta ? 'info' : 'sucesso'
    );

    requestAnimationFrame(() => {
        if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
        if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
        if (window.atualizarStatusBotaoExtrator) window.atualizarStatusBotaoExtrator();
        if (window.ExportManager && typeof window.ExportManager.abrirPainelExportacao === 'function') {
            window.ExportManager.abrirPainelExportacao({ pularGuardrail: true });
        }
    });
};

/* ================================================
   JURIS INDEX UTILS (ÍNDICES VISUAIS CHECKPOINT-SAFE)
   ================================================ */
window.JurisIndexUtils = window.JurisIndexUtils || (function () {
    'use strict';

    function ehCheckpoint(item) {
        return Boolean(item && typeof item.tipo === 'string' && item.tipo.startsWith('checkpoint'));
    }

    function obterIndicesReaisValidos(anotacoes) {
        const indices = [];
        if (!Array.isArray(anotacoes)) return indices;
        for (let i = 0; i < anotacoes.length; i++) {
            if (anotacoes[i] && !ehCheckpoint(anotacoes[i])) {
                indices.push(i);
            }
        }
        return indices;
    }

    function construirMapaVisual(anotacoes) {
        const mapa = new Map();
        const validos = obterIndicesReaisValidos(anotacoes);
        validos.forEach((realIdx, pos) => mapa.set(realIdx, pos + 1));
        return mapa;
    }

    function realParaVisual(anotacoes, realIndex) {
        if (!Number.isInteger(realIndex) || realIndex < 0) return null;
        const validos = obterIndicesReaisValidos(anotacoes);
        const pos = validos.indexOf(realIndex);
        return pos !== -1 ? (pos + 1) : null;
    }

    function resolverIndiceAgrupamento(anotacoes, valorBruto, hasBadInput = false) {
        const validos = obterIndicesReaisValidos(anotacoes);
        const total = validos.length;
        if (hasBadInput) {
            return { valido: false, numeroVisual: null, realIndex: null, total };
        }
        const bruto = String(valorBruto ?? '').trim();
        if (!/^[1-9]\d*$/.test(bruto)) {
            return { valido: false, numeroVisual: null, realIndex: null, total };
        }
        const numeroVisual = Number(bruto);
        if (!Number.isSafeInteger(numeroVisual) || numeroVisual < 1 || numeroVisual > total) {
            return { valido: false, numeroVisual: null, realIndex: null, total };
        }
        return {
            valido: true,
            numeroVisual,
            realIndex: validos[numeroVisual - 1],
            total
        };
    }

    return Object.freeze({
        ehCheckpoint,
        obterIndicesReaisValidos,
        construirMapaVisual,
        realParaVisual,
        resolverIndiceAgrupamento
    });
})();

async function salvarAnotacao(tipo, conteudo, documento, polo, topicoId, comentario = '', targetParentIndex = null, anchorPageOverride = null, vicioAlegado = null, docBase = null) {
    const capturedHighlights = (tipo === 'texto' || tipo === 'imagem') && _tempHighlightState.rects 
        ? structuredClone(_tempHighlightState.rects) : null;
    const capturedPagina = _tempHighlightState.paginaFisica;

    const topicoAlvo = topicos.find(t => t.id === topicoId);
    if (!topicoAlvo) return;

    const pageTarget = anchorPageOverride || (capturedPagina ? capturedPagina : (window.PdfEngine ? PdfEngine.getCurrentPage() : 1));
    let metaDaPagina = { pjeId: null, flsNum: null };
    
    if (window.PdfEngine) {
        metaDaPagina = await PdfEngine.extrairMetadadosDaPagina(pageTarget);
    }

    let rotuloPaginaFinal = window.PdfEngine ? PdfEngine.obterRotuloPagina(pageTarget) : pageTarget;

    if (tipo === 'texto' && window.PdfEngine && Array.isArray(capturedHighlights) && capturedHighlights.length > 0) {
        const paginasFisicasUnicas = [...new Set(capturedHighlights.map(r => r.page).filter(p => Number.isInteger(p)))];
        if (paginasFisicasUnicas.length > 1) {
            const saoConsecutivas = paginasFisicasUnicas.every((p, idx) => idx === 0 || p === paginasFisicasUnicas[idx - 1] + 1);
            const rotulosUnicos = [...new Set(paginasFisicasUnicas.map(p => String(PdfEngine.obterRotuloPagina(p))))];

            if (rotulosUnicos.length === 2 && saoConsecutivas) {
                rotuloPaginaFinal = `${rotulosUnicos[0]}/${rotulosUnicos[1]}`;
            } else if (rotulosUnicos.length > 2 && saoConsecutivas) {
                rotuloPaginaFinal = `${rotulosUnicos[0]}-${rotulosUnicos[rotulosUnicos.length - 1]}`;
            } else if (rotulosUnicos.length > 1) {
                rotuloPaginaFinal = rotulosUnicos.join(', ');
            }
        }
    }

    const docBaseEfetivo = (docBase && docBase !== documento) ? docBase : null;
    const faseNova = identificarFaseMetodologica(documento, docBaseEfetivo);
    const conteudoFinal = (tipo === 'texto' && window.JurisUtils?.limparFormatacaoSelecaoPDF)
        ? window.JurisUtils.limparFormatacaoSelecaoPDF(conteudo)
        : conteudo;

    const novaExtracao = {
        uuid: 'id-' + Math.random().toString(36).substr(2, 9) + '-' + Date.now().toString(36),
        tipo,
        documento,
        polo,
        fase: faseNova,
        pagina: rotuloPaginaFinal,
        paginaFisica: pageTarget,
        timestamp: Date.now(),
        conteudo: conteudoFinal,
        pjeId: metaDaPagina.pjeId,
        comentario: comentario
    };

    // Gravado antes da bifurcação Agrupar / Nova Ideia: preserva docBase também em itensCorrelacionados
    if (docBaseEfetivo) {
        novaExtracao.docBase = docBaseEfetivo;
    }

    if (capturedHighlights) novaExtracao.highlightRects = capturedHighlights;

    if (targetParentIndex !== null && targetParentIndex !== '') {
        const parentNode = topicoAlvo.anotacoes[targetParentIndex];
        if (!parentNode.itensCorrelacionados) parentNode.itensCorrelacionados = [];
        parentNode.itensCorrelacionados.push(novaExtracao);
        const idxRealPai = parseInt(targetParentIndex, 10);
        const numVisualPai = window.JurisIndexUtils.realParaVisual(topicoAlvo.anotacoes, idxRealPai) ?? (idxRealPai + 1);
        exibirToast(`Item agrupado à Ideia ${numVisualPai}.`);
    } else {
        // --- NOVA LÓGICA DE INJEÇÃO E PROPAGAÇÃO DO VÍCIO ---
        if (vicioAlegado) {
            novaExtracao.vicio = vicioAlegado; // Injeta no Card
            // Propaga para o Tópico (Base para o Dashboard de Maturidade)
            if (!topicoAlvo.vicio) topicoAlvo.vicio = vicioAlegado;
        }

        novaExtracao.subAnotacoes = [];
        novaExtracao.itensCorrelacionados = [];

        const ehChk = (item) => Boolean(item && typeof item.tipo === 'string' && item.tipo.startsWith('checkpoint'));

        // Ajuste de Terminologia no Aviso de Pulo Metodológico (Contexto AI)
        const temFase2 = topicoAlvo.anotacoes.some(a => !ehChk(a) && identificarFaseMetodologica(a.documento, a.docBase) === 2);
        if (faseNova === 3 && !temFase2) {
            exibirToast("Atenção: Você não extraiu o Recurso Trancado. A IA precisará dele para contexto.", "aviso");
        } else {
            exibirToast(`Anotação salva em "${topicoAlvo.nome}".`);
        }

        let insertIndex = topicoAlvo.anotacoes.length;
        for (let i = 0; i < topicoAlvo.anotacoes.length; i++) {
            const itemAtual = topicoAlvo.anotacoes[i];
            if (ehChk(itemAtual)) continue;
            if (identificarFaseMetodologica(itemAtual.documento, itemAtual.docBase) > faseNova) {
                insertIndex = i;
                break;
            }
        }
        topicoAlvo.anotacoes.splice(insertIndex, 0, novaExtracao);
    }

    if (capturedHighlights && capturedPagina) {
        if (window.getSelection) window.getSelection().removeAllRanges();
    }

    if (tipo === 'texto' && window.TextCaptureManager && TextCaptureManager.temTrechos()) {
        TextCaptureManager.limpar(true, true); // pularSync = true evita dupla renderização
    }
    
    if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
    renderizarTopicos();
    salvarBackupAutomatico();
}

/* ================================================
   NAVEGAÇÃO E UTILITÁRIOS DA INTERFACE
   ================================================ */
window.navegarParaAnotacao = function(topicoId, anotacaoIndex) {
    if (!document.getElementById('tab-historico').classList.contains('active')) {
        trocarAba('historico');
    }

    if (window.TopicsManager && TopicsManager.getActiveTabId() !== topicoId) {
        TopicsManager.setActiveTabId(topicoId);
        renderizarTopicos(); 
    }

    exibirToast('Localizando anotação no fichário...');

    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            const scrollContainer = document.getElementById('history-container');
            const topicoTarget = topicos.find(t => t.id === topicoId);
            const uuidTarget = topicoTarget && topicoTarget.anotacoes[anotacaoIndex] ? topicoTarget.anotacoes[anotacaoIndex].uuid : null;
            const targetId = uuidTarget ? `timeline-wrapper-${uuidTarget}` : `timeline-wrapper-${anotacaoIndex}`;
            const targetElement = document.getElementById(targetId);

            if (!targetElement) {
                exibirToast('Não foi possível localizar o card alvo. Ele pode ter sido excluído.', 'erro');
                return;
            }

            if (scrollContainer) {
                const containerRect = scrollContainer.getBoundingClientRect();
                const targetRect = targetElement.getBoundingClientRect();
                const offset = (targetRect.top - containerRect.top) + scrollContainer.scrollTop - 16;
                
                scrollContainer.scrollTo({ top: offset, behavior: 'smooth' });

                const card = targetElement.querySelector('.main-card-wrapper > .annotation-card');
                if (card) {
                    card.classList.remove('card-flash-focus');
                    void card.offsetWidth; 
                    card.classList.add('card-flash-focus');
                }
            }
        });
    });
};

function irParaPagina() {
    const input = document.getElementById('goto-page-input');
    const termoBusca = input.value.trim().toLowerCase();
    
    if (!window.PdfEngine || !PdfEngine.getPdfDoc()) {
        exibirToast('Carregue um documento primeiro.', 'aviso');
        return;
    }
    
    if (!termoBusca) return;

    const targetPage = PdfEngine.resolverPagina(termoBusca);

    if (targetPage) {
        PdfEngine.goToPage(targetPage);
        input.value = '';
    } else {
        exibirToast(`Página não encontrada. Digite um número ou rótulo válido.`, 'erro');
    }
}

document.getElementById('goto-page-input')?.addEventListener('keypress', function (e) {
    if (e.key === 'Enter') irParaPagina();
});

document.addEventListener('click', function (e) {
    const menu = document.getElementById('annotation-context-menu');
    if (menu) menu.style.display = 'none';

    const menuSub = document.getElementById('sub-annotation-context-menu');
    if (menuSub) menuSub.style.display = 'none';

    const menuJuris = document.getElementById('juris-menu');
    if (menuJuris && menuJuris.style.display === 'flex' && !menuJuris.contains(e.target) && !e.target.closest('.sidebar-logo-container')) {
        menuJuris.style.display = 'none';
    }

    const loginMenu = document.getElementById('login-menu');
    if (loginMenu && loginMenu.style.display === 'flex' && !loginMenu.contains(e.target) && !e.target.closest('#btn-login-user')) {
        loginMenu.style.display = 'none';
    }
});

/* ================================================
   MENU JURIS NOTES E GESTÃO DE ABAS
   ================================================ */
function abrirMenuJuris(event) {
    event.stopPropagation();
    const menu = document.getElementById('juris-menu');
    menu.style.display = 'flex';
    menu.style.left = (event.clientX + 10) + 'px';
    menu.style.top = (event.clientY + 20) + 'px';
}

function renderizarListaGerenciarAbas() {
    const container = document.getElementById('lista-abas-gerenciador');
    if (!container) return;
    container.innerHTML = '';

    if (topicos.length === 0) {
        container.innerHTML = '<p class="popup-label" style="text-align:center;">Nenhuma aba criada.</p>';
        return;
    }

    let htmlAcumulado = '';
    topicos.forEach((t, index) => {
        const nomeSeguro = TopicsManager.escaparHTML(t.nome);
        htmlAcumulado += `
            <div class="aba-manager-item" draggable="true" 
                 data-index="${index}"
                 ondragstart="AbaDnD.start(event)"
                 ondragover="AbaDnD.over(event)"
                 ondrop="AbaDnD.drop(event)"
                 ondragenter="AbaDnD.enter(event)"
                 ondragleave="AbaDnD.leave(event)"
                 ondragend="AbaDnD.end(event)"
                 style="cursor: grab; transition: opacity 0.2s;">
                <span class="aba-manager-nome" title="${nomeSeguro}">
                    <span style="color:#ccc; margin-right:6px; font-size:1.1rem; vertical-align: middle;">⋮⋮</span> ${nomeSeguro}
                </span>
                <div class="aba-manager-actions">
                    <button type="button" class="ann-action-btn" title="Editar Nome" onclick="renomearAba('${t.id}')">
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
                    </button>
                    <button type="button" class="ann-action-btn ann-action-delete" title="Excluir Aba" onclick="solicitarExclusaoAba(this, '${t.id}')">
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                    </button>
                </div>
            </div>`;
    });
    container.innerHTML = htmlAcumulado;
}

function abrirModalGerenciarAbas() {
    const menu = document.getElementById('juris-menu');
    if (menu) menu.style.display = 'none';

    renderizarListaGerenciarAbas();

    const modal = document.getElementById('modal-gerenciar-abas');
    const backdrop = document.getElementById('abas-modal-backdrop');
    if (modal) modal.style.display = 'flex';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.open({
            id: 'gerenciar-abas',
            backdropEl: backdrop,
            modalEl: modal,
            closeOnEsc: true,
            closeOnBackdropClick: true,
            returnFocusEl: document.querySelector('.sidebar-logo-container'),
            initialFocus: '#modal-gerenciar-abas .chip-cancelar',
            onClose: ({ force }) => fecharModalGerenciarAbas({ restoreFocus: !force })
        });
    } else if (backdrop) {
        backdrop.style.display = 'block';
    }
}

function fecharModalGerenciarAbas(options = {}) {
    const restoreFocus = options && options.restoreFocus !== undefined ? options.restoreFocus : true;
    const modal = document.getElementById('modal-gerenciar-abas');
    if (modal) modal.style.display = 'none';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('gerenciar-abas', { restoreFocus });
    } else {
        const backdrop = document.getElementById('abas-modal-backdrop');
        if (backdrop) backdrop.style.display = 'none';
    }
}

async function renomearAba(id) {
    const topico = topicos.find(t => t.id === id);
    if (!topico) return;
    
    const novoNome = await JurisPrompt.ask(
        '✏️ Renomear Aba', 
        'Digite o novo nome para a aba:', 
        'Novo nome...', 
        topico.nome
    );
    
    if (novoNome && novoNome.trim() !== '' && novoNome.trim() !== topico.nome) {
        topico.nome = novoNome.trim();
        renderizarTopicos();
        salvarBackupAutomatico();
        renderizarListaGerenciarAbas();
        exibirToast('Aba renomeada com sucesso!', 'sucesso');
    }
}

function solicitarExclusaoAba(btnEl, id) {
    if (btnEl.dataset.confirming === "true") {
        if (window.TopicsManager && TopicsManager.getActiveTabId() === id) {
            if (window.TimeTrackerManager && typeof window.TimeTrackerManager.tratarExclusaoAba === 'function') {
                window.TimeTrackerManager.tratarExclusaoAba();
            }
        }
        
        topicos = topicos.filter(t => t.id !== id);
        if (window.PdfDrawingManager && typeof PdfDrawingManager.removerTopico === 'function') {
            PdfDrawingManager.removerTopico(id);
        }
        renderizarTopicos();
        salvarBackupAutomatico();
        if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
        renderizarListaGerenciarAbas();
        exibirToast('Aba excluída.', 'sucesso');
    } else {
        btnEl.dataset.confirming = "true";
        const svgOriginal = btnEl.innerHTML;
        btnEl.innerHTML = "<span style='font-size:0.75rem; font-weight:bold;'>Confirma?</span>";
        btnEl.style.color = "#c62828";
        btnEl.style.backgroundColor = "#ffebee";
        
        setTimeout(() => {
            if (document.body.contains(btnEl)) {
                btnEl.dataset.confirming = "false";
                btnEl.innerHTML = svgOriginal;
                btnEl.style.color = "";
                btnEl.style.backgroundColor = "";
            }
        }, 3500);
    }
}

window.handleMetaClick = async function(event, topicoId, index, isCorrelated = false, cIdx = null) {
    const topico = topicos.find(t => t.id === topicoId);
    if (!topico) return;

    const anotacao = isCorrelated 
        ? topico.anotacoes[index].itensCorrelacionados[cIdx] 
        : topico.anotacoes[index];

    if (event.shiftKey) {
        const novaPagina = await JurisPrompt.ask(
            '📄 Editar Âncora de Página', 
            `Editar folha (Atual: ${anotacao.pagina || 'vazio'}):`, 
            'Nº da folha (ex: 302)', 
            anotacao.pagina || ''
        );
        
        if (novaPagina !== null) {
            anotacao.pagina = novaPagina;
            renderizarTopicos();
            salvarBackupAutomatico();
            exibirToast('Numeração de página atualizada!', 'sucesso');
        }

    } else if (event.ctrlKey && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation(); 

        const targetPage = anotacao.paginaFisica;

        if (!targetPage || isNaN(targetPage)) {
            exibirToast('Esta anotação foi capturada em uma versão antiga e não possui âncora física.', 'aviso');
            return;
        }

        if (!window.PdfEngine || !PdfEngine.getPdfDoc()) {
            exibirToast('Carregue o PDF do processo para acessar a folha correspondente.', 'aviso');
            return;
        }

        const isAbaProcessoAtiva = document.getElementById('tab-leitura').classList.contains('active');
        if (!isAbaProcessoAtiva) {
            trocarAba('leitura');
        }

        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                PdfEngine.goToPage(targetPage);
            });
        });

    } else {
        let textoParaCopiar = event.target.innerText;

        if (anotacao.tipo === 'audio') {
            try {
                const dados = JSON.parse(anotacao.conteudo);
                textoParaCopiar = `(${dados.labelInicio} a ${dados.labelFim} da gravação da audiência)`;
            } catch (e) {
                console.warn("[Juris Notes] Falha ao processar metadados de áudio.", e);
            }
        }

        navigator.clipboard.writeText(textoParaCopiar).then(() => {
            exibirToast('Referência copiada para a área de transferência.', 'sucesso');
        }).catch(() => {
            exibirToast('Falha ao copiar texto.', 'erro');
        });
    }
};

function abrirModalAjuda() {
    const menuJuris = document.getElementById('juris-menu');
    if (menuJuris) menuJuris.style.display = 'none';

    const modal = document.getElementById('modal-ajuda-intencoes');
    const backdrop = document.getElementById('ajuda-modal-backdrop');
    if (modal) modal.style.display = 'flex';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.open({
            id: 'modal-ajuda',
            backdropEl: backdrop,
            modalEl: modal,
            closeOnEsc: true,
            closeOnBackdropClick: true,
            returnFocusEl: document.querySelector('.sidebar-logo-container'),
            initialFocus: '#modal-ajuda-intencoes .wizard-header button',
            onClose: ({ force }) => fecharModalAjuda({ restoreFocus: !force })
        });
    } else if (backdrop) {
        backdrop.style.display = 'block';
    }
}

function fecharModalAjuda(options = {}) {
    const restoreFocus = options && options.restoreFocus !== undefined ? options.restoreFocus : true;
    const modal = document.getElementById('modal-ajuda-intencoes');
    if (modal) modal.style.display = 'none';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('modal-ajuda', { restoreFocus });
    } else {
        const backdrop = document.getElementById('ajuda-modal-backdrop');
        if (backdrop) backdrop.style.display = 'none';
    }
}

window.AbaDnD = {
    draggedIndex: null,
    start: function(e) {
        this.draggedIndex = parseInt(e.currentTarget.dataset.index);
        e.currentTarget.style.opacity = '0.4';
        e.dataTransfer.effectAllowed = 'move';
    },
    over: function(e) { 
        e.preventDefault(); 
        e.dataTransfer.dropEffect = 'move'; 
    },
    enter: function(e) { 
        const item = e.currentTarget;
        item._dragCount = (item._dragCount || 0) + 1;
        item.style.borderTop = '3px dashed var(--trt-blue-mid)';
    },
    leave: function(e) { 
        const item = e.currentTarget;
        item._dragCount = (item._dragCount || 1) - 1;
        if (item._dragCount <= 0) {
            item.style.borderTop = '1px solid var(--border-color)';
            item._dragCount = 0;
        }
    },
    drop: function(e) {
        e.preventDefault();
        const targetElement = e.currentTarget.closest('.aba-manager-item');
        if (!targetElement) return;
        
        const targetIndex = parseInt(targetElement.dataset.index);
        if (this.draggedIndex === targetIndex) return;

        // CONTRATO DE ORDENAÇÃO VISUAL: #topics-tabs-header renderiza [...topicos].reverse(),
        // logo topicos[topicos.length - 1] é a primeira aba da esquerda para a direita e prevalece
        // na retomada de sessão e no fallback pós-exclusão.
        const [movido] = topicos.splice(this.draggedIndex, 1);
        topicos.splice(targetIndex, 0, movido);

        renderizarTopicos();
        salvarBackupAutomatico();
        exibirToast('Abas reordenadas com sucesso!', 'sucesso');
    },
    end: function(e) {
        e.currentTarget.style.opacity = '1';
        document.querySelectorAll('.aba-manager-item').forEach(el => {
            el.style.borderTop = '1px solid var(--border-color)';
            el._dragCount = 0;
        });
        if (typeof renderizarListaGerenciarAbas === 'function') renderizarListaGerenciarAbas();
    }
};

window.addEventListener('pageshow', (event) => {
    if (event.persisted && window.TopicsManager && topicos.length > 0) {
        TopicsManager.renderizarFichario(topicos);
    }
});

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
        if (sessionStorage.getItem('juris_active_session') === 'true' && topicos.length === 0) {
            exibirToast('O navegador suspendeu esta aba e limpou a memória. Clique em "Retomar Processo" para carregar seu arquivo de backup.', 'erro');
            sessionStorage.removeItem('juris_active_session'); 
            return;
        }

        // Recuperação ativa e cirúrgica dos Canvases (Sem layout thrashing O(N))
        const temDesenhosAtivos = Boolean(window.PdfDrawingManager && PdfDrawingManager.temDesenhos());
        if (window.PdfEngine && window.PdfEngine.getPdfDoc && PdfEngine.getPdfDoc() && (topicos.length > 0 || temDesenhosAtivos)) {
            console.log("[JURIS LOG] Retornou à aba. Reconstruindo contexto das páginas na viewport...");
            // O(1) restrito às páginas ativas (Tracking via Set)
            PdfEngine.forcarReRenderizacaoVisiveis();
            
            // Re-renderização leve e síncrona do UI paralelo
            if (topicos.length > 0 && window.TopicsManager) TopicsManager.renderizarFichario(topicos);
        }
    }
});

/* ================================================
   CRIAÇÃO EXPLÍCITA DE BACKUP (Resolve erro de ativação)
   ================================================ */
async function acionarCriacaoBackup() {
    console.log("[JURIS LOG] Usuário clicou em criar backup. Iniciando FileSystem API...");
    
    try {
        const handle = await window.showSaveFilePicker({
            suggestedName: window._nomeArquivoSugerido || 'backup_processo.json',
            types: [{ description: 'Arquivo de Backup Juris Notes', accept: { 'application/json': ['.json'] } }]
        });
        
        console.log("[JURIS LOG] Permissão concedida pelo usuário. Handle capturado.");
        
        BackupManager.setFileHandle(handle);
        atualizarStatusBackup('Sessão Ativa ✓', true);
        sessionStorage.setItem('juris_active_session', 'true');
        
        await salvarBackupAutomatico();
        
        const modalBackup = document.getElementById('modal-ativar-backup');
        if (modalBackup) modalBackup.style.display = 'none';
        if (window.JurisBackdrop) {
            window.JurisBackdrop.close('ativar-backup', { restoreFocus: false });
        } else {
            const backdropBackup = document.getElementById('backup-modal-backdrop');
            if (backdropBackup) backdropBackup.style.display = 'none';
        }
        exibirToast('Backup ancorado! Salvamento automático ativado.', 'sucesso');
        
    } catch (err) {
        console.error("[JURIS LOG FATAL] Falha ao criar arquivo de backup:");
        console.error("Nome do Erro:", err.name);
        console.error("Mensagem:", err.message);
        
        if (err.name === 'AbortError') {
            console.log("[JURIS LOG] O usuário cancelou a janela de salvar.");
            exibirToast('Você cancelou a criação do backup. Clique novamente para tentar.', 'aviso');
        } else if (err.name === 'SecurityError' || err.name === 'NotAllowedError') {
            exibirToast('O navegador bloqueou a gravação. Verifique as permissões de download.', 'erro');
        } else {
            exibirToast('Erro desconhecido ao tentar criar o arquivo.', 'erro');
        }
    }
}

/* ================================================
   MÓDULO DE MEDIÇÃO DE EFICIÊNCIA (TIME TRACKER)
   ================================================ */
window.TimeTrackerManager = (function() {
    let _getTopicos = () => []; 
    
    let isAutoMode = false;
    let isRodando = false;
    let tempoSegundos = 0;
    let intervaloId = null;
    let complexidadeAtual = 'medio';
    let marcosAtingidos = { excelente: false, bom: false, cautela: false };

    const limites = {
        simples: [45 * 60, 60 * 60, 90 * 60],
        medio: [60 * 60, 90 * 60, 105 * 60],
        complexo: [90 * 60, 120 * 60, 150 * 60]
    };

    function init(deps) {
        if (deps && typeof deps.getTopicos === 'function') {
            _getTopicos = deps.getTopicos;
        }
        
        const savedState = localStorage.getItem('juris_auto_timer_ai');
        isAutoMode = savedState === 'true';

        const toggleEl = document.getElementById('toggle-auto-cronometro');
        if (toggleEl) {
            toggleEl.checked = isAutoMode;
            toggleEl.addEventListener('change', (e) => {
                isAutoMode = e.target.checked;
                localStorage.setItem('juris_auto_timer_ai', isAutoMode);
                exibirToast(`Modo Automático ${isAutoMode ? 'Ativado' : 'Desativado'}.`, 'info');
            });
        }
    }

    function toggleVisibility() {
        const container = document.getElementById('efficiency-tracker-container');
        const isHistorico = document.body.dataset.activeTab === 'historico';
        const temTopico = _getTopicos().length > 0;
        
        const deveExibir = isHistorico && temTopico;
        
        container.style.display = deveExibir ? 'flex' : 'none';
        if (deveExibir) sincronizarCor();
    }

    function handleClick() {
        const modal = document.getElementById('modal-tracker-config');
        const backdrop = document.getElementById('modal-tracker-backdrop');
        if (!modal) return;

        const svgIcon = isRodando
            ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:18px; height:18px; margin-right:6px; vertical-align:middle;"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>'
            : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:18px; height:18px; margin-right:6px; vertical-align:middle;"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>';

        document.getElementById('tracker-modal-title').innerHTML = `${svgIcon} ${isRodando ? 'Pausar / Encerrar' : 'Iniciar Contagem'}`;
        document.getElementById('tracker-start-step').style.display = isRodando ? 'none' : 'block';
        document.getElementById('tracker-stop-step').style.display = isRodando ? 'block' : 'none';

        modal.style.display = 'block';
        if (window.JurisBackdrop) {
            window.JurisBackdrop.open({
                id: 'tracker-config',
                backdropEl: backdrop,
                modalEl: modal,
                closeOnEsc: true,
                closeOnBackdropClick: true,
                initialFocus: isRodando ? '#tracker-stop-step button' : '#tracker-complexity-select',
                onClose: ({ force }) => fecharModal({ restoreFocus: !force })
            });
        } else if (backdrop) {
            backdrop.style.display = 'block';
        }
    }

    function fecharModal(options = {}) {
        const restoreFocus = options && options.restoreFocus !== undefined ? options.restoreFocus : true;
        const modal = document.getElementById('modal-tracker-config');
        if (modal) modal.style.display = 'none';

        if (window.JurisBackdrop) {
            window.JurisBackdrop.close('tracker-config', { restoreFocus });
        } else {
            const backdrop = document.getElementById('modal-tracker-backdrop');
            if (backdrop) backdrop.style.display = 'none';
        }
    }

    function iniciar(isSilencioso = false, topicoIdForce = null) {
        const selectEl = document.getElementById('tracker-complexity-select');
        if (selectEl && selectEl.value) {
            complexidadeAtual = selectEl.value;
        }

        marcosAtingidos = { excelente: false, bom: false, cautela: false };
        isRodando = true;
        fecharModal();
        
        sincronizarCor(topicoIdForce);
        document.getElementById('efficiency-tracker-dot').classList.add('pulsing');
        
        const pill = document.getElementById('efficiency-tracker-pill');
        if (pill) pill.classList.remove('milestone-1', 'milestone-2', 'milestone-3');
        
        if (intervaloId) clearInterval(intervaloId);
        intervaloId = setInterval(tick, 1000);

        if (!isSilencioso) {
            exibirToast(`Cronômetro ativado. Foco na análise!`, 'info');
        }
    }

    function pararSilencioso() {
        isRodando = false;
        if (intervaloId) clearInterval(intervaloId);
        
        const dot = document.getElementById('efficiency-tracker-dot');
        const pill = document.getElementById('efficiency-tracker-pill');
        
        if(dot) {
            dot.classList.remove('pulsing');
            dot.style.backgroundColor = '#ccc';
            dot.style.boxShadow = 'none';
        }
        
        if(pill) pill.classList.remove('milestone-1', 'milestone-2', 'milestone-3');
        
        tempoSegundos = 0;
        atualizarDisplay();
    }

    function parar() {
        const timeEl = document.getElementById('efficiency-tracker-time');
        const tempoFinal = timeEl ? timeEl.textContent : '00:00';
        pararSilencioso();
        fecharModal();
        exibirToast(`Tópico concluído. Tempo de tela: ${tempoFinal}`, 'sucesso');
    }

    function tick() {
        tempoSegundos++;
        atualizarDisplay();
        verificarMarcos();
    }

    function atualizarDisplay() {
        const timeEl = document.getElementById('efficiency-tracker-time');
        if(!timeEl) return;

        const h = Math.floor(tempoSegundos / 3600);
        const m = Math.floor((tempoSegundos % 3600) / 60);
        const s = tempoSegundos % 60;
        
        let texto = '';
        if (h > 0) texto += `${h.toString().padStart(2, '0')}:`;
        texto += `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
        timeEl.textContent = texto;
    }

    function verificarMarcos() {
        if (!complexidadeAtual) return;
        const metas = limites[complexidadeAtual];
        const pill = document.getElementById('efficiency-tracker-pill');
        if (!pill) return;

        if (tempoSegundos === metas[0] && !marcosAtingidos.excelente) {
            pill.classList.add('milestone-1');
            marcosAtingidos.excelente = true;
        } 
        else if (tempoSegundos === metas[1] && !marcosAtingidos.bom) {
            pill.classList.remove('milestone-1');
            pill.classList.add('milestone-2');
            marcosAtingidos.bom = true;
        } 
        else if (tempoSegundos === metas[2] && !marcosAtingidos.cautela) {
            pill.classList.remove('milestone-2');
            pill.classList.add('milestone-3');
            marcosAtingidos.cautela = true;
        }
    }

    function sincronizarCor(topicoIdForce = null) {
        const topicosData = _getTopicos();
        const activeTabId = topicoIdForce || (typeof TopicsManager !== 'undefined' ? TopicsManager.getActiveTabId() : null);
        let cor = '#ccc'; 
        
        if (activeTabId && topicosData.length > 0) {
            const topico = topicosData.find(t => t.id === activeTabId);
            if (topico && topico.cor) cor = topico.cor;
        }

        const pill = document.getElementById('efficiency-tracker-pill');
        const dot = document.getElementById('efficiency-tracker-dot');
        
        if (pill) {
            pill.style.setProperty('--tracker-color', cor);
        }

        if (isRodando && dot) {
            dot.style.backgroundColor = cor;
            dot.style.boxShadow = `0 0 8px ${cor}`;
        }
    }

    function handleNovoTopicoCriado(novoTopicoId = null) {
        if (!isAutoMode) return;
        if (isRodando) pararSilencioso();

        requestAnimationFrame(() => {
            iniciar(true, novoTopicoId);
        });
    }

    function tratarExclusaoAba() {
        if (isRodando) {
            pararSilencioso();
        }
    }

    return {
        init, toggleVisibility, handleClick, fecharModal, iniciar, parar, pararSilencioso,
        sincronizarCor, handleNovoTopicoCriado, tratarExclusaoAba
    };
})();

/* ================================================
   [NOVO] Validador de Estado do Extrator (Escopo: Tópico Ativo)
   ================================================ */
window.atualizarStatusBotaoExtrator = function() {
    const btn = document.getElementById('btn-ferramenta-extrator');
    if (!btn) return;

    const activeTabId = typeof TopicsManager !== 'undefined' ? TopicsManager.getActiveTabId() : null;
    const topico = activeTabId ? topicos.find(t => t.id === activeTabId) : null;
    if (!topico || !window.JurisPecas) {
        btn.classList.remove('extrator-completo');
        btn.title = 'Alfinete de Extração (Marcar Início/Fim para IA)';
        return;
    }

    const totalPaginasPdf = window.PdfEngine?.getPdfDoc?.()?.numPages || null;
    const marcosGerais = window.GeneralPinsManager ? GeneralPinsManager.getMarcos() : [];
    const efetivos = JurisPecas.obterMarcosEfetivos(topico, marcosGerais, totalPaginasPdf);

    const hasDecisaoCompleta = efetivos.some(p => p.categoria === 'decisao' && p.completa && !p.invalida);
    const hasRecursoCompleto = efetivos.some(p => p.categoria === 'recurso' && p.completa && !p.invalida);

    if (hasDecisaoCompleta && hasRecursoCompleto) {
        btn.classList.add('extrator-completo');
        btn.title = 'Contexto Completo! (Decisão e Agravo mapeados)';
    } else {
        btn.classList.remove('extrator-completo');
        btn.title = 'Alfinete de Extração (Marcar Início/Fim para IA)';
    }
};

/* ================================================
   MÓDULO GERENCIADOR DE TAREFAS NATIVO (TASK MANAGER)
   ================================================ */
window.TaskManager = (function() {
    let selectorArmTimer = null;
    let _activeThemeMenuCleanup = null;

    function _fecharSeletorTemasAberto() {
        if (selectorArmTimer) {
            clearTimeout(selectorArmTimer);
            selectorArmTimer = null;
        }
        if (typeof _activeThemeMenuCleanup === 'function') {
            _activeThemeMenuCleanup();
            _activeThemeMenuCleanup = null;
        }
        document.querySelectorAll('.obs-topic-selector-menu').forEach(m => m.remove());
    }

    // NOVO HELPER: Garante proteção XSS usando o motor do projeto
    function _escaparSeguro(str) {
        if (!str) return '';
        if (window.TopicsManager && typeof TopicsManager.escaparHTML === 'function') {
            return TopicsManager.escaparHTML(str);
        }
        // Fallback robusto
        return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    // NOVO HELPER: Busca o nome em tempo real (O(n) pontual)
    function _obterNomeTopicoEmTempoReal(topicId) {
        if (topicId === 'global') return 'Global';
        // Variável 'topicos' é acessada do escopo global
        const topico = topicos.find(t => t.id === topicId);
        return topico ? topico.nome : 'Tópico Excluído (Órfão)';
    }

    // NOVO HELPER: Event Delegation para o Tooltip e Acessibilidade (Just-in-Time)
    function _setupTooltipDinamico() {
        const container = document.getElementById('modal-tarefas');
        if (!container || container.dataset.tooltipBound === 'true') return;

        const handleFocusOrHover = (e) => {
            const circle = e.target.closest('.topic-circle-indicator');
            if (!circle) return;
            
            const topicId = circle.dataset.topicId;
            if (topicId) {
                // Resolve e higieniza no milissegundo da interação
                const nomeSeguro = _escaparSeguro(_obterNomeTopicoEmTempoReal(topicId));
                circle.setAttribute('title', nomeSeguro);
                circle.setAttribute('aria-label', nomeSeguro);
            }
        };

        // Captura tanto mouse quanto navegação por teclado (Tab)
        container.addEventListener('mouseover', handleFocusOrHover);
        container.addEventListener('focusin', handleFocusOrHover);
        container.dataset.tooltipBound = 'true';
    }

    async function abrirModal(e) {
        if (e) e.stopPropagation();
        const backdrop = document.getElementById('tarefas-modal-backdrop');
        const modal = document.getElementById('modal-tarefas');
        if (!modal) return;

        modal.style.display = 'flex';
        if (window.JurisBackdrop) {
            window.JurisBackdrop.open({
                id: 'modal-tarefas',
                backdropEl: backdrop,
                modalEl: modal,
                closeOnEsc: true,
                closeOnBackdropClick: true,
                initialFocus: '#modal-tarefas .btn-adicionar-tarefa',
                onClose: ({ force }) => fecharModal({ force, skipBackup: force, restoreFocus: !force })
            });
        } else if (backdrop) {
            backdrop.style.display = 'block';
        }

        await RenderCycle.awaitNextFrame();

        atualizarBadge();
        const lista = document.getElementById('native-obs-list');
        if (lista) lista.scrollTop = 0;
    }

    function fecharModal(options = {}) {
        const force = Boolean(options && options.force);
        const skipBackup = force || Boolean(options && options.skipBackup);
        const restoreFocus = options && options.restoreFocus !== undefined ? options.restoreFocus : !force;

        _fecharSeletorTemasAberto();

        const modal = document.getElementById('modal-tarefas');
        if (modal) modal.style.display = 'none';

        if (window.JurisBackdrop) {
            window.JurisBackdrop.close('modal-tarefas', { restoreFocus });
        } else {
            const backdrop = document.getElementById('tarefas-modal-backdrop');
            if (backdrop) backdrop.style.display = 'none';
        }

        atualizarBadge();
        if (!skipBackup && typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
    }

    function adicionarTarefa() {
        const container = document.getElementById('native-obs-list');
        if(!container) return;
        const div = document.createElement('div');
        div.className = 'native-task-item';
        
        _setupTooltipDinamico(); // Garante que o listener raiz exista
        
        div.innerHTML = `
            <input type="checkbox" onchange="TaskManager.toggleConcluido(this)">
            <div class="topic-circle-indicator" role="button" tabindex="0" data-topic-id="global" style="background-color: #ffffff; border: 2px solid #cbd5e1;" onclick="TaskManager.abrirSeletorTemas(this, event)"></div>
            <input type="text" placeholder="Escreva sua tarefa..." oninput="this.setAttribute('value', this.value);">
            <button onclick="this.parentElement.remove(); TaskManager.atualizarBadge();" style="border:none; background:none; cursor:pointer; color:#ef4444; margin-left: 8px;" aria-label="Excluir tarefa">✕</button>
        `;
        container.appendChild(div);
        
        // Desce o scroll suavemente para a nova tarefa
        requestAnimationFrame(() => {
            container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
        });
        atualizarBadge();
        if(typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
    }

    function toggleConcluido(chk) {
        const item = chk.closest('.native-task-item');
        if(chk.checked) {
            item.classList.add('completed');
            chk.setAttribute('checked', 'checked');
        } else {
            item.classList.remove('completed');
            chk.removeAttribute('checked');
        }
        atualizarBadge();
        if(typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
    }

    function atualizarBadge() {
        const container = document.getElementById('native-obs-list');
        if(!container) return;
        
        const pendentes = container.querySelectorAll('input[type="checkbox"]:not(:checked)').length;
        const btn = document.getElementById('btn-lembretes-tarefa');
        const badge = document.getElementById('badge-tarefas');
        
        if (!btn) return;

        if(pendentes > 0) {
            btn.classList.add('has-tasks');
            if(badge) {
                badge.style.display = 'flex';
                badge.textContent = pendentes > 99 ? '99+' : pendentes;
            }
        } else {
            btn.classList.remove('has-tasks');
            if(badge) badge.style.display = 'none';
        }
    }

    function abrirSeletorTemas(circleEl, event) {
        if (event) event.stopPropagation();

        // Remove menus antigos e eventuais listeners pendentes
        _fecharSeletorTemasAberto();

        const menu = document.createElement('div');
        menu.className = 'obs-topic-selector-menu jcs-options-portal';
        menu.style.visibility = 'hidden'; 
        menu.style.position = 'fixed';
        menu.style.width = '200px';

        const optionGlobal = document.createElement('div');
        optionGlobal.className = 'jcs-option';
        optionGlobal.innerHTML = `<div class="jcs-color-dot" style="background: #ffffff; border: 1px solid #ccc;"></div> Global`;
        optionGlobal.addEventListener('click', () => applyTheme(circleEl, 'global', 'Global', '#ffffff', menu));
        menu.appendChild(optionGlobal);

        if (typeof topicos !== 'undefined' && topicos.length > 0) {
            const div = document.createElement('div');
            div.style.height = '1px';
            div.style.backgroundColor = '#eee';
            menu.appendChild(div);

            // Algoritmo Cronológico Seguro: extrai o timestamp ou assume 0 (para legado)
            const topicosCronologicos = [...topicos].sort((a, b) => {
                const timeA = parseInt(a.id.replace('topico-', ''), 10) || 0;
                const timeB = parseInt(b.id.replace('topico-', ''), 10) || 0;
                return timeB - timeA; // Maior (mais recente) no topo
            });

            topicosCronologicos.forEach(t => {
                const opt = document.createElement('div');
                opt.className = 'jcs-option';
                opt.role = 'button';
                opt.tabIndex = 0;
                
                // Proteção XSS no innerHTML
                const nomeSeguro = _escaparSeguro(t.nome);
                
                opt.innerHTML = `<div class="jcs-color-dot" style="background: ${t.cor};"></div> <span style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${nomeSeguro}">${nomeSeguro}</span>`;
                opt.addEventListener('click', () => applyTheme(circleEl, t.id, t.nome, t.cor, menu));
                menu.appendChild(opt);
            });
        }

        document.body.appendChild(menu);

        const rect = circleEl.getBoundingClientRect();
        menu.style.left = rect.left + 'px';
        menu.style.top = (rect.bottom + 4) + 'px';

        requestAnimationFrame(() => {
            menu.style.visibility = 'visible';
        });

        const closeFn = () => {
            menu.remove();
            document.removeEventListener('click', closeFn);
            document.removeEventListener('keydown', escFn, true);
            _activeThemeMenuCleanup = null;
        };
        const escFn = (ev) => {
            if (ev.key === 'Escape') {
                ev.preventDefault();
                ev.stopPropagation();
                ev.stopImmediatePropagation();
                closeFn();
                circleEl.focus({ preventScroll: true });
            }
        };
        _activeThemeMenuCleanup = closeFn;

        selectorArmTimer = setTimeout(() => {
            selectorArmTimer = null;
            document.addEventListener('click', closeFn);
            document.addEventListener('keydown', escFn, true);
        }, 50);
    }

    function applyTheme(circleEl, id, nome, cor, menu) {
        circleEl.dataset.topicId = id;
        circleEl.style.backgroundColor = cor;
        circleEl.title = nome;
        if(id === 'global') {
            circleEl.style.border = '2px solid #cbd5e1';
            circleEl.style.boxShadow = 'none';
        } else {
            circleEl.style.border = '2px solid transparent';
            circleEl.style.boxShadow = `0 0 6px ${cor}40`;
        }
        _fecharSeletorTemasAberto();
        if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
    }

    // Exporta estado das tarefas para persistência
    function getTarefasState() {
        const container = document.getElementById('native-obs-list');
        if(!container) return [];
        
        return Array.from(container.querySelectorAll('.native-task-item')).map(item => {
            const chk = item.querySelector('input[type="checkbox"]');
            const txt = item.querySelector('input[type="text"]');
            const ind = item.querySelector('.topic-circle-indicator');
            return {
                concluida: chk.checked,
                texto: txt.value,
                topicId: ind ? ind.dataset.topicId : 'global',
                topicCor: ind ? ind.style.backgroundColor : '#ffffff'
            };
        });
    }

    function setTarefasState(tarefasArray) {
        const container = document.getElementById('native-obs-list');
        if(!container) return;
        container.innerHTML = '';
        
        _setupTooltipDinamico(); // Garante que o listener raiz exista

        if(!tarefasArray || tarefasArray.length === 0) {
            atualizarBadge();
            return;
        }

        tarefasArray.forEach(t => {
            const div = document.createElement('div');
            div.className = 'native-task-item';
            if(t.concluida) div.classList.add('completed');
            
            const checkedAttr = t.concluida ? 'checked="checked"' : '';
            const borderStyle = t.topicId === 'global' ? '2px solid #cbd5e1' : '2px solid transparent';
            const shadowStyle = t.topicId === 'global' ? 'none' : `0 0 6px ${t.topicCor}40`;

            // ARQUITETURA CORRIGIDA: Não inserimos 'title' aqui. 
            // O Event Delegation cuidará disso. Adicionamos ARIA roles.
            div.innerHTML = `
                <input type="checkbox" onchange="TaskManager.toggleConcluido(this)" ${checkedAttr}>
                <div class="topic-circle-indicator" 
                     role="button" tabindex="0" 
                     data-topic-id="${_escaparSeguro(t.topicId)}" 
                     style="background-color: ${_escaparSeguro(t.topicCor)}; border: ${borderStyle}; box-shadow: ${shadowStyle};" 
                     onclick="TaskManager.abrirSeletorTemas(this, event)"></div>
                <input type="text" placeholder="Escreva sua tarefa..." value="${_escaparSeguro(t.texto)}" oninput="this.setAttribute('value', this.value);">
                <button onclick="this.parentElement.remove(); TaskManager.atualizarBadge();" style="border:none; background:none; cursor:pointer; color:#ef4444; margin-left: 8px;" aria-label="Excluir tarefa">✕</button>
            `;
            container.appendChild(div);
        });
        atualizarBadge();
    }

    return { abrirModal, fecharModal, adicionarTarefa, toggleConcluido, atualizarBadge, abrirSeletorTemas, getTarefasState, setTarefasState };
})();

/* =========================================================
   INTERCEPTOR: GUARDRAIL DE NOTAS OCULTAS NO GERADOR IA (AI)
   ========================================================= */
(function() {
    if (typeof window.abrirModalGeradorContexto === 'function') {
        const originalAbrirModalGeradorContexto = window.abrirModalGeradorContexto;
        window.abrirModalGeradorContexto = function() {
            if (typeof window.verificarSegurancaLGPDExportacao === 'function' && !window.verificarSegurancaLGPDExportacao()) {
                return;
            }
            originalAbrirModalGeradorContexto.apply(this, arguments);
            if (window.TopicsManager && typeof TopicsManager.sinalizarNotasOcultasPendentes === 'function') {
                TopicsManager.sinalizarNotasOcultasPendentes();
            }
        };
    }
})();
/* ================================================
   ed_app-core.js — v3.25.0
   ORQUESTRADOR CENTRAL E INFRAESTRUTURA DA APLICAÇÃO
   ================================================ */

// Utilitário para evitar Layout Thrashing e Flickering
window.RenderCycle = {
    awaitNextFrame: () => new Promise(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
    }),
    bloquearScrollBody: (bloquear) => {
        if (bloquear) {
            const scrollBarWidth = window.innerWidth - document.documentElement.clientWidth;
            document.body.style.overflow = 'hidden';
            document.body.style.paddingRight = `${scrollBarWidth}px`;
        } else {
            document.body.style.overflow = '';
            document.body.style.paddingRight = '';
        }
    }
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
     * (cobre splash aberta durante carregarPDF assíncrono, fade-out em curso de 480ms e splash já oculta).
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

    function _handleKeydown(e) {
        if (e.isComposing) return;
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
        if (e.target === _elementos.backdrop || action === 'cancel') {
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

            _isBusy = true;
            _resolvePromise = resolve;

            _elementos.title.innerHTML = titulo;
            _elementos.message.textContent = mensagem;
            _elementos.input.placeholder = placeholder;
            _elementos.input.value = valorInicial || '';

            _elementos.backdrop.addEventListener('mousedown', _handleClick);
            document.addEventListener('keydown', _handleKeydown, true);

            _elementos.backdrop.classList.add('is-active');

            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    _elementos.input.focus();
                    _elementos.input.select();
                });
            });
        });
    }

    function _fechar(valor) {
        if (!_isBusy) return;
        
        _elementos.backdrop.classList.remove('is-active');
        _elementos.backdrop.removeEventListener('mousedown', _handleClick);
        document.removeEventListener('keydown', _handleKeydown, true);
        _isBusy = false;

        setTimeout(() => {
            if (_resolvePromise) {
                _resolvePromise(valor);
                _resolvePromise = null;
            }
        }, 300); 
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
            console.warn('[AppCore ED] Erro no Clipboard API:', err);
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
   MÓDULO INDICADOR DO TÓPICO ATIVO NA ABA INATIVA (PROCESSO ↔ ANOTAÇÕES — ED)
   (Exibe cor do tópico e tooltip instantâneo no cartucho da aba inativa)
   ================================================ */
window.AbaAnotacoesIndicator = (function() {
    'use strict';

    const MARGEM_VIEWPORT = 12;
    const GAP_VERTICAL = 10;
    const MARGEM_SETA = 14;
    const ARIA_LABEL_HISTORICO_FALLBACK = 'Anotações — Embargos de Declaração';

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

    function _haOverlayAberto() {
        if (window.JurisBackdrop && typeof window.JurisBackdrop.isOpen === 'function' && window.JurisBackdrop.isOpen()) {
            return true;
        }
        if (window.FavoritosPanelManager && typeof window.FavoritosPanelManager.isAberto === 'function' && window.FavoritosPanelManager.isAberto()) {
            return true;
        }
        const sharedBackdrop = document.getElementById('shared-tools-backdrop');
        if (sharedBackdrop && sharedBackdrop.style.display === 'block') {
            return true;
        }
        const promptBackdrop = document.getElementById('juris-prompt-backdrop');
        if (promptBackdrop && promptBackdrop.classList.contains('is-active')) {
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
     * 1. Bloco Read: mede geometria sem nenhuma escrita prévia (zero forced synchronous layout),
     *    ancorando horizontalmente no rótulo da aba inativa ("Processo" ou "Anotações").
     * 2. Bloco Write: aplica coordenadas calculadas e revela o elemento.
     */
    function _agendarExibicao(tabKey) {
        if (!_initialized && !_cacheDOM()) return;
        const abaAtiva = document.body.dataset.activeTab || 'leitura';
        if (!tabKey || tabKey === abaAtiva) return;
        if (_haOverlayAberto()) return;
        const alvo = _alvos[tabKey];
        if (!alvo || !_topicoAtivo || !_topicoAtivo.nome || !_els.tooltip) return;

        _cancelarFramePendente();
        _rafId = requestAnimationFrame(() => {
            _rafId = null;
            const abaAtual = document.body.dataset.activeTab || 'leitura';
            if (tabKey === abaAtual) return;
            if (_haOverlayAberto()) return;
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

window.JurisUtils.criarRegexDeRepeticao = function(textoExemplo) {
    if (!textoExemplo || typeof textoExemplo !== 'string') return null;

    let snippet = (typeof this.limparTextoPDF === 'function') 
        ? this.limparTextoPDF(textoExemplo) 
        : textoExemplo.trim();
    
    if (snippet.length < 20) return null; 

    let pattern = snippet.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    pattern = pattern.replace(/\d+/g, '[\\d\\s]+');
    pattern = pattern.replace(/[-–—_]/g, '[-–—_\\s]*');
    pattern = pattern.replace(/\s+/g, '\\s+');
    
    return new RegExp('\\s*' + pattern + '\\s*', 'gi');
};

window.JurisUtils.limparTextoPDF = function(texto) {
    if (!texto || typeof texto !== 'string') return '';
    return texto
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        // Expressão Regular Segura: Limita a captura à própria linha do rodapé, englobando as variações comuns do PJe
        .replace(/(?:Documento\s+assinado\s+eletronicamente\s+por|Assinado\s+(?:digitalmente|eletronicamente)\s+por|Signatário(?:\(a\))?[:\s])[^\n]*(?=\n|$)/gi, ' ')
        .replace(/([\p{L}])-\r?\n\s*([\p{L}])/gu, '$1$2')
        .replace(/([^\n\r])\r?\n([^\n\r])/g, '$1 $2')
        .replace(/ {2,}/g, ' ')
        .trim();
};

window.JurisUtils.limparEscapeMarkdown = function(texto) {
    if (!texto || typeof texto !== 'string') return '';
    return texto.replace(/\\([\\`*_{}\[\]()#+\-.!])/g, '$1');
};

(function(JurisUtils) {
    const REGEX_TAGS_HTML_SEGURAS = /<\/?[a-z][a-z0-9]*(?:\s[^>]*)?>/gi;
    const REGEX_MARCACOES_INTERNAS = /\[\[(?:\/?size(?::[^\]]+)?|\/?u)\]\]/gi;
    const REGEX_FORMATACAO_UNICODE = /[\u00AD\u0305\u0332\u0333\u0336\u200B-\u200F\u202A-\u202E\uFEFF]/g;
    const REGEX_ESPACOS_ESPECIAIS = /[\t\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;
    const REGEX_SUBLINHADO_RESIDUAL = /(?:^|\s)_{3,}(?=\s|$)/g;
    const REGEX_ESTILO_TEXTO_PURO = /\*\*([\s\S]*?)\*\*|__([\s\S]*?)__|\[\[\/?(?:u|size(?::[^\]]+)?)\]\]/g;

    JurisUtils.limparFormatacaoSelecaoPDF = function(texto) {
        if (!texto || typeof texto !== 'string') return '';

        let limpo = texto
            .replace(REGEX_TAGS_HTML_SEGURAS, ' ')
            .replace(REGEX_FORMATACAO_UNICODE, '')
            .replace(REGEX_ESPACOS_ESPECIAIS, ' ')
            .replace(REGEX_SUBLINHADO_RESIDUAL, ' ')
            .replace(REGEX_ESTILO_TEXTO_PURO, (_, boldMd, underMd) => boldMd || underMd || '');

        limpo = JurisUtils.limparTextoPDF(limpo);

        // Corrige espaço residual entre palavra em negrito e pontuação em fonte regular (ex.: "fatos ,")
        return limpo
            .replace(/ +([,;:])/g, '$1')
            .replace(/ +([.!?])(?!\.)/g, '$1')
            .trim();
    };
    const REGEX_CPF_LGPD = /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g;
    const REGEX_CNPJ_LGPD = /\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g;
    const REGEX_EMAIL_LGPD = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
    // Exige DDD ou celular 9xxxx-xxxx para não mascarar períodos contratuais como "2020-2024"
    const REGEX_TEL_LGPD = /(?:\+?55\s?)?(?:\(\d{2}\)\s?|\b\d{2}\s+)(?:9\d{4}|\d{4})-?\d{4}\b|\b9\d{4}-\d{4}\b/g;

    /**
     * Normaliza strings livres para nomes de arquivo portáveis (ASCII/snake_case),
     * com proteção contra nomes compostos apenas por símbolos e limite de comprimento.
     * @param {string} texto
     * @param {{ fallback?: string, maxLength?: number }} [opcoes]
     * @returns {string}
     */
    JurisUtils.slugifyArquivo = function(texto, opcoes = {}) {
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

    /**
     * SSOT de sanitização LGPD/PII e higienização estrutural para envio a APIs de IA.
     * @param {string} textoBruto
     * @param {number} [limiteCaracteres=1500]
     * @param {{ neutralizarDelimitadores?: boolean }} [opcoes={}]
     * @returns {string}
     */
    JurisUtils.sanitizarParaIA = function(textoBruto, limiteCaracteres = 1500, opcoes = {}) {
        if (!textoBruto || typeof textoBruto !== 'string') return '';

        // 1. Remove apenas tags HTML válidas (preserva comparações como "jornada < 6h e intervalo > 15min")
        let texto = textoBruto.replace(REGEX_TAGS_HTML_SEGURAS, ' ');
        texto = JurisUtils.limparTextoPDF(texto);
        texto = JurisUtils.limparEscapeMarkdown(texto);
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
})(window.JurisUtils);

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

window.JurisUtils.formatarVicioED = function(vicioRaw) {
    if (!vicioRaw) return 'Vício Não Especificado';
    
    // Dicionário Híbrido: Mapeia Legado + Novas Chaves normativas
    const dicionario = {
        // Legados da V1
        'omissao': 'Omissão',
        'contradicao': 'Contradição',
        'erro': 'Erro Material', // Fallback Legado garantido
        
        // Novas chaves da V2
        'obscuridade': 'Obscuridade',
        'manifesto_equivoco': 'Manifesto Equívoco',
        'erro_material': 'Erro Material',
        'pre_questionamento': 'Pré-Questionamento'
    };
    
    return dicionario[vicioRaw.toLowerCase()] || vicioRaw;
};

window.JurisUtils.obterBadgeTeseCompleto = function(vicioRaw, teseTexto, renderHtml = false) {
    const vicioFormatado = window.JurisUtils.formatarVicioED(vicioRaw);
    if (teseTexto && teseTexto.trim() !== '') {
        return `${vicioFormatado} — ${teseTexto.trim()}`;
    }
    // Se a tese estiver vazia, aplicamos a melhoria de UX caso a flag renderHtml seja true
    return renderHtml 
        ? `${vicioFormatado} <span style="opacity:0.6; font-style:italic; font-weight:normal;">— (Clique para definir a tese recursal)</span>` 
        : vicioFormatado;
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
   MÓDULO DE ATALHOS FLUTUANTES (SHORTCUT MANAGER V2.1 - SMART FABS REVISED - ED)
   ================================================ */
window.ShortcutManager = (function() {
    let state = { 
        fav1: null, fav2: null,
        embargosAutora: null, embargosReu: null, embargosReu2: null, acordao: null 
    };
    let currentEditingType = null;
    let isCustomizing = false;
    let hoveredType = null; 
    
    const originalIcons = {};
    const baseOrder = ['fav2', 'fav1', 'embargosAutora', 'embargosReu', 'embargosReu2', 'acordao'];
    const ICON_KEYS  = ['star', 'search', 'cash', 'chat', 'clock', 'sun'];
    const COLOR_KEYS = ['fuchsia', 'purple', 'teal', 'orange', 'cyan'];
    
    const safeIcon  = i => ICON_KEYS.includes(i) ? i : 'star';
    const safeColor = c => COLOR_KEYS.includes(c) ? c : 'fuchsia';

    const baseColors = { 
        fav1: 'is-active-fav1', fav2: 'is-active-fav2',
        embargosAutora: 'is-active-alvo-autora', embargosReu: 'is-active-alvo-re', 
        embargosReu2: 'is-active-alvo-re2', acordao: 'is-active-acordao' 
    };
    const baseRotulos = { 
        fav1: 'Favorito 1', fav2: 'Favorito 2',
        embargosAutora: 'Embargos (Autora)', embargosReu: 'Embargos (Ré 1)', 
        embargosReu2: 'Embargos (Ré 2)', acordao: 'Acórdão Embargado' 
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
            'fab-fav1': 'fav1', 'fab-fav2': 'fav2',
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
            const modal = document.getElementById('shortcut-modal');
            if (modal && modal.style.display === 'flex') return;

            let targetType = hoveredType;
            if (!targetType && activeEl && activeEl.classList.contains('fab-shortcut')) {
                targetType = getTypeFromFabId(activeEl.id);
            }
            if (!targetType) return;
            event.preventDefault(); event.stopPropagation(); abrirCustomizacao(targetType);
        });
    }

    async function _commitShortcut(type, payload) {
        const isEmbargo = Boolean(
            window.PecaContextManager &&
            Object.values(PecaContextManager.POLO_EMBARGOS_PARA_ATALHO || {}).includes(type)
        );
        const payloadComOrigem = payload
            ? { ...payload, origem: 'manual' }
            : null;

        state[type] = payloadComOrigem;

        // Para botões de embargos, reconcilia antes de finalizar feedback para refletir o vínculo real
        if (window.PecaContextManager && isEmbargo) {
            window.PecaContextManager.reconciliarEmbargosComAlfinete({
                preencherAtalhos: false
            });
        }

        updateUI();

        if (!payloadComOrigem) {
            exibirToast('Atalho revertido para o padrão.', 'sucesso');
        } else if (isEmbargo && !payloadComOrigem.isCustom && window.PecaContextManager) {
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
        let tooltip = isEmpty ? `${prefix}${rotulo} — sem página` : `${prefix}${rotulo} (fl. ${page})`;
        if (['fav1', 'fav2'].includes(type)) {
            tooltip += isEmpty ? `\n[Ctrl+Clique] Capturar página\n[Botão direito] Customizar` : `\n[Shift+Clique] Editar\n[Botão direito] Customizar`;
        } else if (!isEmpty && !isCustom && ['embargosAutora', 'embargosReu', 'embargosReu2'].includes(type)) {
            const temIntervalo = Boolean(window.PecaContextManager?.obterIntervaloPeca?.(type));
            if (!temIntervalo) {
                tooltip += `\nSem intervalo mapeado — marque Início e Fim em Peças Gerais`;
            }
        }
        return tooltip;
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
            if ((type === 'fav3' || type === 'favorito') && window.FavoritosPanelManager) {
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
            if(firstIcon) firstIcon.checked = true;
        }
        
        const modalShortcut = document.getElementById('shortcut-modal');
        if (modalShortcut) modalShortcut.style.display = 'flex';
        if (window.JurisBackdrop) {
            window.JurisBackdrop.open({
                id: 'shortcut-modal',
                backdropEl: '#shortcut-modal-backdrop',
                modalEl: modalShortcut,
                initialFocus: '#shortcut-page-input',
                onClose: (ctx) => fecharModal(ctx)
            });
        } else {
            const bk = document.getElementById('shortcut-modal-backdrop');
            if (bk) bk.style.display = 'block';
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
    
    function fecharModal(ctx = {}) {
        currentEditingType = null;
        const modalShortcut = document.getElementById('shortcut-modal');
        if (modalShortcut) modalShortcut.style.display = 'none';
        if (window.JurisBackdrop) {
            window.JurisBackdrop.close('shortcut-modal', { restoreFocus: !ctx?.force });
        } else {
            const bk = document.getElementById('shortcut-modal-backdrop');
            if (bk) bk.style.display = 'none';
        }
    }

    function getFabId(type) {
        const map = { 
            fav1: 'fab-fav1', fav2: 'fab-fav2',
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
                fav1: null,
                fav2: null,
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
            state = { fav1: null, fav2: null, embargosAutora: null, embargosReu: null, embargosReu2: null, acordao: null }; 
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
   MÓDULO DE MARCADORES DE DOCUMENTOS (FAVORITOS PANEL MANAGER V2.0 — ED)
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

        // PdfEngine.getDisplayLabel(page) devolve o índice físico para páginas ainda não renderizadas
        // (_pageMetadataCache vazio após retomada de sessão); manter `liveStr !== pageStr || !rotuloSalvo`
        // evita perder o rótulo `fls.` já salvo no backup.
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
        const autoDocTipoBruto = (typeof raw.autoDocTipo === 'string' && raw.autoDocTipo.trim())
            ? raw.autoDocTipo.trim()
            : null;
        const autoChaveBruta = (typeof raw.autoChave === 'string' && raw.autoChave.trim())
            ? raw.autoChave.trim()
            : (autoDocTipoBruto && autoDocTipoBruto.includes('|') ? autoDocTipoBruto : null);
        const autoChave = autoChaveBruta
            ? (window.JurisPecas?.normalizarChave ? JurisPecas.normalizarChave(autoChaveBruta) : autoChaveBruta)
            : null;
        const autoDocTipo = (autoDocTipoBruto && autoDocTipoBruto.includes('|') && window.JurisPecas?.parseChaveComposta)
            ? JurisPecas.parseChaveComposta(autoDocTipoBruto).docTipo
            : autoDocTipoBruto;
        const editadoManualmente = Boolean(raw.editadoManualmente);

        return { id, nome, page, rotulo, criadoEm, origem, autoDocTipo, autoChave, editadoManualmente };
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

    function _haModalSuperiorAberto() {
        const promptBackdrop = document.getElementById('juris-prompt-backdrop');
        if (promptBackdrop && promptBackdrop.classList.contains('is-active')) return true;

        const safecutBackdrop = document.getElementById('safecut-backdrop');
        if (safecutBackdrop && safecutBackdrop.classList.contains('is-active')) return true;

        const transitarBackdrop = document.getElementById('transitar-volumes-backdrop');
        if (transitarBackdrop && transitarBackdrop.classList.contains('is-active')) return true;

        const excluirVolBackdrop = document.getElementById('excluir-volume-backdrop');
        if (excluirVolBackdrop && excluirVolBackdrop.classList.contains('is-active')) return true;

        const thesisModal = document.getElementById('modal-redirecionar-nos-tese');
        if (thesisModal && (thesisModal.style.display === 'flex' || thesisModal.style.display === 'block')) return true;

        const sharedBackdrop = document.getElementById('shared-tools-backdrop');
        if (sharedBackdrop && sharedBackdrop.style.display === 'block') return true;

        return false;
    }

    function _handleDocumentEscape(e) {
        if (!_aberto || e.key !== 'Escape') return;
        if (_haModalSuperiorAberto()) return;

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

        if (backdrop) {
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

        if (backdrop) {
            backdrop.classList.add('is-active');
            backdrop.setAttribute('aria-hidden', 'false');
        }
        panel.classList.add('is-active');
        panel.setAttribute('aria-hidden', 'false');

        if (fab) {
            fab.classList.add('is-panel-open');
            fab.setAttribute('aria-expanded', 'true');
        }

        document.addEventListener('keydown', _handleDocumentEscape, true);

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

        const botaoVisivel = Boolean(
            fab && _fabVisivel && !fab.hidden && fab.style.display !== 'none' && fab.offsetParent !== null
        );
        if (deveDevolverFoco && estavaAberto && botaoVisivel && typeof fab.focus === 'function') {
            fab.focus({ preventScroll: true });
        } else if (panel && document.activeElement && panel.contains(document.activeElement) && typeof document.activeElement.blur === 'function') {
            document.activeElement.blur();
        }

        if (panel) {
            panel.classList.remove('is-active');
            panel.setAttribute('aria-hidden', 'true');
            panel.inert = true;
        }
        if (backdrop) {
            backdrop.classList.remove('is-active');
            backdrop.setAttribute('aria-hidden', 'true');
        }
        if (fab) {
            fab.classList.remove('is-panel-open');
            fab.setAttribute('aria-expanded', 'false');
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
            autoChave: null,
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
        const resRec = window.PecaContextManager?.reconciliarEmbargosComAlfinete?.({ preencherAtalhos: false });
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
        const chaveDescarte = removido.autoChave || removido.autoDocTipo;
        if (chaveDescarte) _autoDescartados.add(chaveDescarte);
        if (_editingId === id) _editingId = null;
        renderizarLista();
        const resRec = window.PecaContextManager?.reconciliarEmbargosComAlfinete?.({ preencherAtalhos: false });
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
            const resRec = window.PecaContextManager?.reconciliarEmbargosComAlfinete?.({ preencherAtalhos: false });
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

    function _obterChaveVinculoItem(item) {
        if (!item) return null;
        if (item.autoChave) return item.autoChave;
        if (item.autoDocTipo && item.autoDocTipo.includes('|')) {
            return window.JurisPecas?.normalizarChave
                ? JurisPecas.normalizarChave(item.autoDocTipo)
                : item.autoDocTipo;
        }
        return null;
    }

    function _buscarIndiceVinculado(chave, docTipo) {
        const exato = _items.findIndex(it => _obterChaveVinculoItem(it) === chave);
        if (exato !== -1) return exato;
        return _items.findIndex(it => !_obterChaveVinculoItem(it) && it.autoDocTipo === docTipo);
    }

    function _itemCorrespondeAoDocTipo(item, chave, docTipo, nomePadrao, docTipoCanonico = null, polo = 'Comum') {
        const itemChave = _obterChaveVinculoItem(item);
        if (itemChave) return itemChave === chave;
        if (item.autoDocTipo && item.autoDocTipo === docTipo) return true;

        const poloNorm = window.JurisPecas?.normalizarPolo ? JurisPecas.normalizarPolo(polo) : (polo || 'Comum');
        if (_normalizarTexto(item.nome) === _normalizarTexto(nomePadrao)) return true;

        const cl = window.JurisPecas?.classificarNomeLivre?.(item.nome);
        const bateDoc = Boolean(
            cl && (cl.extratorDocTipo === docTipo || (docTipoCanonico && cl.extratorDocTipo === docTipoCanonico))
        );
        if (!bateDoc) return false;

        const poloItem = cl.extratorPolo || null;
        if (poloNorm !== 'Comum' && poloItem && poloItem !== 'Comum' && poloItem !== poloNorm) {
            return false;
        }
        return true;
    }

    /**
     * Ponto de entrada explícito chamado por ed_interaction-tools.js e ed_general-pins-manager.js
     * ANTES de PecaContextManager.reconciliarEmbargosComAlfinete(), garantindo 1 único ciclo de paint.
     * Ciente de chave composta (`docTipo|polo`) do módulo ED.
     *
     * @param {string} chaveOuDocTipo
     * @param {{ polo?: string, pecasGerais?: Array, removerSeAusente?: boolean, forcarReativacao?: boolean, atualizarUI?: boolean }} [opcoes]
     */
    function sincronizarComAlfinete(chaveOuDocTipo, opcoes = {}) {
        const opts = (opcoes && typeof opcoes === 'object') ? opcoes : {};
        const removerSeAusente = Boolean(opts.removerSeAusente);
        const forcarReativacao = opts.forcarReativacao !== false;
        const atualizarUI = opts.atualizarUI !== false;

        if (!chaveOuDocTipo) return { acao: 'invalido', item: null };

        const parsed = window.JurisPecas?.parseChaveComposta
            ? JurisPecas.parseChaveComposta(
                opts.polo !== undefined && opts.polo !== null
                    ? JurisPecas.gerarChaveComposta(
                        JurisPecas.parseChaveComposta(chaveOuDocTipo).docTipo,
                        opts.polo
                    )
                    : chaveOuDocTipo
            )
            : {
                docTipo: String(chaveOuDocTipo).split('|')[0].trim(),
                polo: String(opts.polo || String(chaveOuDocTipo).split('|')[1] || 'Comum').trim() || 'Comum',
                chave: `${String(chaveOuDocTipo).split('|')[0].trim()}|${String(opts.polo || String(chaveOuDocTipo).split('|')[1] || 'Comum').trim() || 'Comum'}`
            };

        const { docTipo, polo, chave } = parsed;
        if (!docTipo) return { acao: 'invalido', item: null };

        const pecasGerais = Array.isArray(opts.pecasGerais)
            ? opts.pecasGerais
            : (window.GeneralPinsManager?.obterPecasAgrupadas?.() || []);
        const par = pecasGerais.find(p => {
            if (!p) return false;
            const pChave = p.chave || (window.JurisPecas?.gerarChaveComposta ? JurisPecas.gerarChaveComposta(p.docTipo, p.polo) : `${p.docTipo}|${p.polo || 'Comum'}`);
            return pChave === chave;
        }) || null;
        const regra = window.JurisPecas?.obterRegraFavoritoAuto?.(chave, par?.docLabel || null) || null;

        const finalizar = (resultado) => {
            if (_aberto) renderizarLista();
            if (atualizarUI) atualizarBotaoEstrela();
            return resultado;
        };

        // CASO A: Todos os marcos desta peça (docTipo|polo) foram removidos de Peças Gerais
        if (!par) {
            if (!removerSeAusente) return { acao: 'ausente', item: null };
            const idxExistente = _buscarIndiceVinculado(chave, docTipo);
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
            existente.autoChave = null;
            return finalizar({ acao: 'desvinculado', item: { ...existente } });
        }

        // CASO B: Peça não pertence às 4 elegíveis
        if (!regra) return { acao: 'nao_elegivel', item: null };

        // CASO C: Peça ainda incompleta ou fora do limite do PDF atual
        if (!par.completa || par.invalida) {
            if (!removerSeAusente) return { acao: 'incompleta', item: null };
            const idxIncomp = _buscarIndiceVinculado(chave, docTipo);
            if (idxIncomp !== -1 && _items[idxIncomp].origem === 'alfinete' && !_items[idxIncomp].editadoManualmente) {
                const [removido] = _items.splice(idxIncomp, 1);
                if (_editingId === removido.id) _editingId = null;
                return finalizar({ acao: 'removido', item: { ...removido } });
            }
            // Se editadoManualmente === true e ainda resta 1 marco (ex.: trocando Início), preserva vínculo intacto
            return { acao: 'incompleta_preservada', item: null };
        }

        // CASO D: Peça completa e válida — aplica critério da página inicial marcada no Alfinete (ext.min)
        if (forcarReativacao) {
            _autoDescartados.delete(chave);
            _autoDescartados.delete(docTipo);
        } else if (_autoDescartados.has(chave) || _autoDescartados.has(docTipo)) {
            return { acao: 'descartado', item: null };
        }

        const page = _obterPaginaInicialPeca(par);
        if (!Number.isInteger(page) || page <= 0) return { acao: 'invalido', item: null };

        const rotuloFinal = _obterRotuloPagina(page);
        const temMultiplosPolosDoDocTipo = pecasGerais.filter(p => p && p.docTipo === docTipo).length > 1;
        const baseRotulo = String(par.docLabel || regra.rotuloPadrao || par.nomeBase || docTipo).trim();
        const deveAnexarPolo = Boolean(
            (regra.incluirPoloNoRotulo || temMultiplosPolosDoDocTipo) &&
            polo !== 'Comum' &&
            !baseRotulo.toLowerCase().includes(polo.toLowerCase())
        );
        const nomeBase = (deveAnexarPolo ? `${baseRotulo} (${polo})` : baseRotulo).slice(0, MAX_NOME_LEN);

        // 1. Já existe favorito vinculado a esta chave -> atualiza página e preserva nome manual/editado
        const idxVinc = _buscarIndiceVinculado(chave, docTipo);
        if (idxVinc !== -1) {
            const vinculado = _items[idxVinc];
            const mudouPagina = vinculado.page !== page;
            const preservarNome = (vinculado.origem === 'manual' || vinculado.editadoManualmente);

            vinculado.page = page;
            vinculado.rotulo = rotuloFinal;
            vinculado.autoDocTipo = docTipo;
            vinculado.autoChave = chave;
            if (!preservarNome && nomeBase) {
                vinculado.nome = nomeBase;
            }
            _ordenarItens();
            return finalizar({
                acao: mudouPagina ? 'atualizado' : 'inalterado',
                item: { ...vinculado }
            });
        }

        // 2. Já existe favorito manual sem vínculo equivalente na mesma página -> vincula sem forjar editadoManualmente
        const manualNaMesmaPagina = _items.find(
            it => !_obterChaveVinculoItem(it) && !it.autoDocTipo && it.page === page &&
                _itemCorrespondeAoDocTipo(it, chave, docTipo, nomeBase, regra.docTipo, polo)
        );
        if (manualNaMesmaPagina) {
            manualNaMesmaPagina.autoDocTipo = docTipo;
            manualNaMesmaPagina.autoChave = chave;
            return finalizar({ acao: 'vinculado_existente', item: { ...manualNaMesmaPagina } });
        }

        // 3. Verifica se há marcador manual sem vínculo equivalente em outra página apenas para aviso transparente no toast
        const manualEmOutraPagina = _items.find(
            it => !_obterChaveVinculoItem(it) && !it.autoDocTipo && it.page !== page &&
                _itemCorrespondeAoDocTipo(it, chave, docTipo, nomeBase, regra.docTipo, polo)
        );

        const novoItem = {
            id: _gerarId(),
            nome: nomeBase,
            page,
            rotulo: rotuloFinal,
            criadoEm: Date.now(),
            origem: 'alfinete',
            autoDocTipo: docTipo,
            autoChave: chave,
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

    function setState(lista, favoritoLegado = null) {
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
                if (idsVistos.has(sanitizado.id)) {
                    sanitizado.id = _gerarId();
                }
                idsVistos.add(sanitizado.id);
                _items.push(sanitizado);
            });
            _ordenarItens();
        } else if (favoritoLegado !== null && favoritoLegado !== undefined) {
            let pageLegada = null;
            let nomeLegado = 'Favorito';
            let criadoEmLegado = Date.now();

            if (typeof favoritoLegado === 'number') {
                pageLegada = Number.isInteger(favoritoLegado) && favoritoLegado > 0 ? favoritoLegado : null;
            } else if (typeof favoritoLegado === 'object') {
                const parsed = Number.isInteger(favoritoLegado.page)
                    ? favoritoLegado.page
                    : parseInt(favoritoLegado.page, 10);
                if (Number.isInteger(parsed) && parsed > 0) {
                    pageLegada = parsed;
                }
                if (typeof favoritoLegado.label === 'string' && favoritoLegado.label.trim()) {
                    nomeLegado = favoritoLegado.label.trim().slice(0, MAX_NOME_LEN);
                }
                if (typeof favoritoLegado.customizedAt === 'number' && Number.isFinite(favoritoLegado.customizedAt)) {
                    criadoEmLegado = favoritoLegado.customizedAt;
                }
            }

            _items = pageLegada
                ? [{
                    id: _gerarId(),
                    nome: nomeLegado,
                    page: pageLegada,
                    rotulo: String(pageLegada),
                    criadoEm: criadoEmLegado,
                    origem: 'manual',
                    autoDocTipo: null,
                    autoChave: null,
                    editadoManualmente: false
                }]
                : [];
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
   MÓDULO DE CONTEXTO DE PEÇAS PROCESSUAIS (PECA CONTEXT MANAGER V2.1 — ED)
   ================================================ */
window.PecaContextManager = (function () {
    'use strict';

    const getParserVersion = () =>
        (window.PjeParser && Number.isInteger(window.PjeParser.PARSER_VERSION))
            ? window.PjeParser.PARSER_VERSION
            : 7;

    const PECAS_PRINCIPAIS = Object.freeze([
        'embargosAutora',
        'embargosReu',
        'embargosReu2',
        'acordao'
    ]);

    const ATALHO_PARA_EXTRATOR = Object.freeze({
        embargosAutora: Object.freeze({ docTipo: 'embargos', polo: 'Parte Autora' }),
        embargosReu: Object.freeze({ docTipo: 'embargos', polo: 'Parte Ré' }),
        embargosReu2: Object.freeze({ docTipo: 'embargos', polo: 'Parte Ré 2' }),
        acordao: Object.freeze({ docTipo: 'decisao', polo: 'Comum' })
    });

    // Derivado do mapa mestre para eliminar duplicação preservando o contrato público
    const POLO_EMBARGOS_PARA_ATALHO = Object.freeze(
        Object.fromEntries(
            ['embargosAutora', 'embargosReu', 'embargosReu2'].map(k => [ATALHO_PARA_EXTRATOR[k].polo, k])
        )
    );

    const ROTULOS_DECISAO = Object.freeze({
        acordao: 'Acórdão',
        embargos: 'Decisão de Embargos',
        sentenca: 'Sentença'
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

    const _ehPecaGeralDedicada = (p) =>
        p.docTipo === 'decisao' ||
        (p.docTipo === 'embargos' && Object.prototype.hasOwnProperty.call(POLO_EMBARGOS_PARA_ATALHO, p.polo));

    let _versao = getParserVersion();
    let _analisado = false;
    let _encontrado = false;
    let _pdfHash = null;
    let _totalPaginasPdf = 0;
    let _primeiraPaginaSumario = null;
    let _fronteirasSumario = [];
    let _decisoes = [];
    let _embargosDeclaracao = [];
    let _contestacoes = [];
    let _recursosOrdinarios = [];
    let _contraminutas = [];
    let _contrarrazoes = [];
    let _despachosPosDecisao = [];
    let _idsPorPaginaInicio = {};
    let _titulosPorPaginaInicio = {};
    let _tiposPorPaginaInicio = {};
    let _atosMultiplosPorPagina = {};
    let _paginasFimEstimado = [];
    let _intervalosSumario = _criarIntervalosSumarioVazios();
    let _peticaoInicial = null;

    function _sanitizarPeticaoInicial(raw) {
        if (!raw || typeof raw !== 'object') return null;
        const inicio = Number(raw.inicio);
        if (!Number.isInteger(inicio) || inicio <= 0) return null;
        const fimNum = Number(raw.fim);
        const fim = (Number.isInteger(fimNum) && fimNum >= inicio) ? fimNum : inicio;
        return {
            inicio,
            fim,
            fimEstimado: Boolean(raw.fimEstimado),
            ...(typeof raw.idPje === 'string' && raw.idPje.trim() ? { idPje: raw.idPje.trim().toLowerCase() } : {})
        };
    }

    // Feature flag de controle da Fase 3: ativar após validar o contrato de `origem: 'sumario_generico'`
    // no módulo consumidor externo (ed_interaction-tools.js / popup de classificação).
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

    const ORIGENS_INTERVALO = new Set(['sumario', 'alfinete', 'atalho']);

    function _sanitizarIntervalo(iv, incluirSubtipo = false) {
        if (!iv || typeof iv !== 'object') return null;
        const inicio = Number(iv.inicio);
        const fim = Number(iv.fim);
        if (!Number.isInteger(inicio) || !Number.isInteger(fim) || inicio <= 0 || fim < inicio) {
            return null;
        }
        const limpo = { inicio, fim, fimEstimado: Boolean(iv.fimEstimado) };
        if (incluirSubtipo) {
            limpo.subtipo = (iv.subtipo === 'acordao' || iv.subtipo === 'embargos') ? iv.subtipo : 'sentenca';
        }
        if (typeof iv.origem === 'string' && ORIGENS_INTERVALO.has(iv.origem)) {
            limpo.origem = iv.origem;
        }
        if (typeof iv.idPje === 'string' && iv.idPje.trim()) {
            limpo.idPje = iv.idPje.trim().toLowerCase();
        }
        return limpo;
    }

    function _intervalosIguais(a, b) {
        if (a === b) return true;
        if (!a || !b) return false;
        return a.inicio === b.inicio
            && a.fim === b.fim
            && Boolean(a.fimEstimado) === Boolean(b.fimEstimado)
            && (a.subtipo || null) === (b.subtipo || null)
            && (a.origem || null) === (b.origem || null);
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
        if (Array.isArray(p?.trechos) && p.trechos.length > 0) {
            return p.trechos.map(t => {
                const p1 = Number(t?.inicio?.pagina);
                const p2 = Number(t?.fim?.pagina);
                return (Number.isInteger(p1) && Number.isInteger(p2) && p1 > 0 && p2 > 0)
                    ? { inicio: Math.min(p1, p2), fim: Math.max(p1, p2) }
                    : null;
            }).filter(Boolean);
        }
        const ext = _extrairExtremosPeca(p);
        return ext ? [{ inicio: ext.min, fim: ext.max }] : [];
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
     * Reconstrói _intervalosSumario a partir das fontes puras do sumário (_decisoes).
     * Preserva subtipo da decisão embargada e impede que intervalos de Peças Gerais vazem ao sumário.
     */
    function _derivarIntervalosSumarioDasListas(fallbackIntervalos = null, dadosBrutos = null) {
        const ivFallbackAcordao = fallbackIntervalos && typeof fallbackIntervalos === 'object'
            ? fallbackIntervalos.acordao
            : null;
        const ehFallbackSumario = Boolean(ivFallbackAcordao && ivFallbackAcordao.origem !== 'alfinete');

        if (ehFallbackSumario) {
            const matchDecisao = _decisoes.find(
                d => d.inicio === Number(ivFallbackAcordao.inicio) && d.fim === Number(ivFallbackAcordao.fim)
            );
            if (matchDecisao) {
                return {
                    acordao: _sanitizarIntervalo({ ...matchDecisao, origem: 'sumario' }, true)
                };
            }
            if (_encontrado && !Array.isArray(dadosBrutos?.decisoes)) {
                return {
                    acordao: _sanitizarIntervalo(ivFallbackAcordao, Boolean(ivFallbackAcordao.subtipo))
                };
            }
        }

        const decisaoPrincipal =
            [..._decisoes].reverse().find(d => d.subtipo === 'acordao')
            || [..._decisoes].reverse().find(d => d.subtipo !== 'embargos')
            || _decisoes[_decisoes.length - 1]
            || null;

        return {
            acordao: decisaoPrincipal
                ? _sanitizarIntervalo({ ...decisaoPrincipal, origem: 'sumario' }, true)
                : null
        };
    }

    /**
     * Extrai [min, max] considerando todos os trechos de uma peça multi-trecho.
     */
    function _extrairExtremosPeca(p) {
        const pags = (Array.isArray(p?.trechos) && p.trechos.length > 0)
            ? p.trechos.flatMap(t => [Number(t.inicio?.pagina), Number(t.fim?.pagina)])
            : [Number(p?.inicio?.pagina), Number(p?.fim?.pagina)];
        const validas = pags.filter(n => Number.isInteger(n) && n > 0);
        if (validas.length === 0) return null;
        return { min: Math.min(...validas), max: Math.max(...validas) };
    }

    /**
     * FUNÇÃO PURA: computa os 4 intervalos efetivos do ED do zero a partir das 3 fontes independentes.
     * Sem efeitos colaterais, sem mutação externa, 100% determinística e testável.
     */
    function _computarIntervalosEfetivos({
        intervalosSumario,
        embargosDeclaracao,
        fronteirasSumario = [],
        primeiraPaginaSumario = null,
        pecasGerais = [],
        favoritos = [],
        shortcutState = null,
        totalPaginasPdf = 0,
        poloFoco = null
    }) {
        const proximosIntervalos = _criarIntervalosVazios();
        const paginasAutoAtalho = {};
        const atribuicoesEmbargos = new Map();
        const iniciosSumarioUsados = new Set();

        const chavesEmbargos = Object.values(POLO_EMBARGOS_PARA_ATALHO);
        const listaPecasGerais = Array.isArray(pecasGerais) ? pecasGerais : [];
        const listaEmbSumario = Array.isArray(embargosDeclaracao) ? embargosDeclaracao : [];

        // ── A) EMBARGOS DE DECLARAÇÃO (embargosAutora, embargosReu, embargosReu2) ──
        const paresEmbargos = listaPecasGerais.filter(p =>
            p &&
            p.completa &&
            !p.invalida &&
            p.docTipo === 'embargos' &&
            Object.prototype.hasOwnProperty.call(POLO_EMBARGOS_PARA_ATALHO, p.polo)
        );

        // Prioridade 1: Peças Gerais (Alfinete) x Sumário PJe por sobreposição (suporta multi-trecho)
        if (listaEmbSumario.length > 0 && paresEmbargos.length > 0) {
            const candidatos = [];
            paresEmbargos.forEach(p => {
                const ext = _extrairExtremosPeca(p);
                if (!ext) return;
                const atalhoKey = POLO_EMBARGOS_PARA_ATALHO[p.polo];

                listaEmbSumario.forEach(emb => {
                    const embFim = (Number.isInteger(emb.fim) && emb.fim >= emb.inicio) ? emb.fim : emb.inicio;
                    const overlap = Math.min(ext.max, embFim) - Math.max(ext.min, emb.inicio) + 1;
                    if (overlap > 0) {
                        candidatos.push({
                            polo: p.polo,
                            atalhoKey,
                            emb,
                            overlap,
                            distInicio: Math.abs(emb.inicio - ext.min)
                        });
                    }
                });
            });

            candidatos.sort((a, b) => {
                if (b.overlap !== a.overlap) return b.overlap - a.overlap;
                if (a.distInicio !== b.distInicio) return a.distInicio - b.distInicio;
                if (poloFoco) {
                    const aFoco = a.polo === poloFoco ? 0 : 1;
                    const bFoco = b.polo === poloFoco ? 0 : 1;
                    if (aFoco !== bFoco) return aFoco - bFoco;
                }
                return a.emb.inicio - b.emb.inicio;
            });

            candidatos.forEach(c => {
                if (atribuicoesEmbargos.has(c.atalhoKey)) return;
                if (iniciosSumarioUsados.has(c.emb.inicio)) return;
                atribuicoesEmbargos.set(c.atalhoKey, { ...c.emb, origem: 'sumario' });
                iniciosSumarioUsados.add(c.emb.inicio);
                paginasAutoAtalho[c.atalhoKey] = c.emb.inicio;
            });
        }

        // Prioridade 2: Peças Gerais de Embargos sem correspondência no Sumário PJe (extremos diretos)
        paresEmbargos.forEach(p => {
            const atalhoKey = POLO_EMBARGOS_PARA_ATALHO[p.polo];
            if (atribuicoesEmbargos.has(atalhoKey)) return;
            const ext = _extrairExtremosPeca(p);
            if (!ext) return;
            if (totalPaginasPdf > 0 && ext.max > totalPaginasPdf) return;
            atribuicoesEmbargos.set(atalhoKey, {
                inicio: ext.min,
                fim: ext.max,
                fimEstimado: false,
                origem: 'alfinete'
            });
            paginasAutoAtalho[atalhoKey] = ext.min;
        });

        // Prioridade 3: Atalho explicitamente MANUAL no ShortcutManager pareado 1-para-1 com Sumário PJe
        if (listaEmbSumario.length > 0 && shortcutState && typeof shortcutState === 'object') {
            const candidatosPorEmbargo = new Map();

            chavesEmbargos.forEach(atalhoKey => {
                if (atribuicoesEmbargos.has(atalhoKey)) return;
                const cfg = shortcutState[atalhoKey];
                // Somente atalhos com origem === 'manual' e não customizados servem como âncora
                if (!cfg || typeof cfg !== 'object' || cfg.isCustom || cfg.origem !== 'manual') return;
                const page = cfg.page;
                if (!Number.isInteger(page) || page <= 0) return;

                const matches = listaEmbSumario.filter(emb =>
                    !iniciosSumarioUsados.has(emb.inicio) &&
                    Number.isInteger(emb.fim) &&
                    page >= emb.inicio &&
                    page <= emb.fim
                );
                if (matches.length !== 1) return;

                const emb = matches[0];
                if (!candidatosPorEmbargo.has(emb.inicio)) {
                    candidatosPorEmbargo.set(emb.inicio, []);
                }
                candidatosPorEmbargo.get(emb.inicio).push({ atalhoKey, emb });
            });

            candidatosPorEmbargo.forEach((lista, embInicio) => {
                if (lista.length !== 1) return; // Rejeita ambiguidade se 2 polos apontarem ao mesmo embargo
                const { atalhoKey, emb } = lista[0];
                atribuicoesEmbargos.set(atalhoKey, { ...emb, origem: 'atalho' });
                iniciosSumarioUsados.add(embInicio);
            });
        }

        chavesEmbargos.forEach(atalhoKey => {
            const iv = atribuicoesEmbargos.get(atalhoKey) || null;
            proximosIntervalos[atalhoKey] = _sanitizarIntervalo(iv);
        });

        // ── B) DECISÃO EMBARGADA (acordao) ──
        // Prioridade: Peças Gerais completa (docTipo === 'decisao') > Sumário PJe
        const paresDecisao = listaPecasGerais.filter(p => p && p.docTipo === 'decisao' && p.completa && !p.invalida);
        const parDecisao = paresDecisao.find(p => !p.polo || p.polo === 'Comum') || paresDecisao[0] || null;
        const extDecisao = parDecisao ? _extrairExtremosPeca(parDecisao) : null;

        if (extDecisao && !(totalPaginasPdf > 0 && extDecisao.max > totalPaginasPdf)) {
            const sumAcordao = intervalosSumario?.acordao || null;
            const sobrepoeSumario = Boolean(
                sumAcordao &&
                Math.min(extDecisao.max, sumAcordao.fim) >= Math.max(extDecisao.min, sumAcordao.inicio)
            );
            const subtipoPreservado = (sobrepoeSumario && sumAcordao?.subtipo) ? sumAcordao.subtipo : null;
            const ivDecisaoGeral = {
                inicio: extDecisao.min,
                fim: extDecisao.max,
                fimEstimado: false,
                origem: 'alfinete',
                ...(subtipoPreservado ? { subtipo: subtipoPreservado } : {})
            };
            proximosIntervalos.acordao = _sanitizarIntervalo(ivDecisaoGeral, Boolean(subtipoPreservado));
            paginasAutoAtalho.acordao = extDecisao.min;
        } else {
            const ivSumAcordao = intervalosSumario?.acordao || null;
            proximosIntervalos.acordao = _sanitizarIntervalo(ivSumAcordao, Boolean(ivSumAcordao?.subtipo));
        }

        // ── C) PEÇAS GERAIS SECUNDÁRIAS COMPLETAS (Tier 2 — Estrela Índigo, por trecho e chave composta) ──
        const secundariosGerais = [];
        listaPecasGerais.forEach(p => {
            if (!p || !p.completa || p.invalida || !p.docTipo || _ehPecaGeralDedicada(p)) return;
            const trechos = _extrairTrechosValidos(p);
            if (trechos.length === 0) return;
            const polo = (window.JurisPecas && typeof JurisPecas.normalizarPolo === 'function')
                ? JurisPecas.normalizarPolo(p.polo)
                : (p.polo || 'Comum');
            const chave = p.chave || `${p.docTipo}|${polo}`;
            const nomeBase = p.nomeBase
                || (window.JurisPecas ? JurisPecas.resolverNome(p.docTipo, p.docLabel) : (p.docLabel || p.docTipo));
            const rotulo = p.nome
                || (window.JurisPecas ? JurisPecas.resolverNome(p.docTipo, p.docLabel, polo) : nomeBase);
            secundariosGerais.push({ chave, docTipo: p.docTipo, docLabel: p.docLabel || null, polo, nomeBase, rotulo, trechos });
        });

        // ── D) MARCADORES FAVORITOS RESOLVIDOS (Tier 3 — Estrela Âmbar) ──
        // Evita intervalo duplicado/divergente quando a peça (docTipo|polo) já possui trechos exatos no Tier 2 (Peças Gerais)
        const chavesCobertasNoTier2 = new Set(secundariosGerais.map(s => s.chave));
        const docTiposCobertosNoTier2 = new Set(secundariosGerais.map(s => s.docTipo));
        const favoritosResolvidos = [];

        (Array.isArray(favoritos) ? favoritos : []).forEach(fav => {
            if (!fav || typeof fav !== 'object') return;
            if (fav.autoChave) {
                if (chavesCobertasNoTier2.has(fav.autoChave)) return;
            } else if (fav.autoDocTipo && docTiposCobertosNoTier2.has(fav.autoDocTipo)) {
                return;
            }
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
            vinculadosSumario: iniciosSumarioUsados.size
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
                if (_intervalos[k].origem) {
                    clone.origem = _intervalos[k].origem;
                }
                if (_intervalos[k].idPje) {
                    clone.idPje = _intervalos[k].idPje;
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
            embargosDeclaracao: clonarLista(_embargosDeclaracao),
            contestacoes: clonarLista(_contestacoes),
            recursosOrdinarios: clonarLista(_recursosOrdinarios),
            contraminutas: clonarLista(_contraminutas),
            contrarrazoes: clonarLista(_contrarrazoes),
            despachosPosDecisao: clonarLista(_despachosPosDecisao),
            idsPorPaginaInicio: { ..._idsPorPaginaInicio },
            titulosPorPaginaInicio: { ..._titulosPorPaginaInicio },
            tiposPorPaginaInicio: { ..._tiposPorPaginaInicio },
            atosMultiplosPorPagina: { ..._atosMultiplosPorPagina },
            paginasFimEstimado: _paginasFimEstimado.slice(),
            intervalos: intervalosClone,
            peticaoInicial: _peticaoInicial ? { ..._peticaoInicial } : null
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
            ? dados.decisoes.map(d => _sanitizarIntervalo(d, true)).filter(Boolean)
            : [];
        _embargosDeclaracao = Array.isArray(dados.embargosDeclaracao)
            ? dados.embargosDeclaracao.map(e => _sanitizarIntervalo(e)).filter(Boolean)
            : [];
        _contestacoes = Array.isArray(dados.contestacoes)
            ? dados.contestacoes.map(c => _sanitizarIntervalo(c)).filter(Boolean)
            : [];
        _recursosOrdinarios = Array.isArray(dados.recursosOrdinarios)
            ? dados.recursosOrdinarios.map(r => _sanitizarIntervalo(r)).filter(Boolean)
            : [];
        _contraminutas = Array.isArray(dados.contraminutas)
            ? dados.contraminutas.map(c => _sanitizarIntervalo(c)).filter(Boolean)
            : [];
        _contrarrazoes = Array.isArray(dados.contrarrazoes)
            ? dados.contrarrazoes.map(c => _sanitizarIntervalo(c)).filter(Boolean)
            : [];
        _despachosPosDecisao = Array.isArray(dados.despachosPosDecisao)
            ? dados.despachosPosDecisao.map(d => _sanitizarIntervalo(d)).filter(Boolean)
            : [];
        _idsPorPaginaInicio = (dados.idsPorPaginaInicio && typeof dados.idsPorPaginaInicio === 'object')
            ? { ...dados.idsPorPaginaInicio }
            : {};
        _titulosPorPaginaInicio = _sanitizarMapaTexto(dados.titulosPorPaginaInicio);
        _tiposPorPaginaInicio = _sanitizarMapaTexto(dados.tiposPorPaginaInicio);
        _atosMultiplosPorPagina = _sanitizarMapaContagem(dados.atosMultiplosPorPagina);
        _paginasFimEstimado = _sanitizarFronteiras(dados.paginasFimEstimado);
        _peticaoInicial = _sanitizarPeticaoInicial(dados.peticaoInicial);

        _intervalos = _criarIntervalosVazios();
        if (dados.intervalos && typeof dados.intervalos === 'object') {
            PECAS_PRINCIPAIS.forEach(k => {
                const rawIv = dados.intervalos[k];
                _intervalos[k] = _sanitizarIntervalo(rawIv, k === 'acordao' && Boolean(rawIv?.subtipo));
            });
        }

        _encontrado = typeof dados.encontrado === 'boolean'
            ? dados.encontrado
            : Boolean(_peticaoInicial || 
                _primeiraPaginaSumario ||
                _fronteirasSumario.length > 0 ||
                _decisoes.length > 0 ||
                _embargosDeclaracao.length > 0 ||
                _contestacoes.length > 0 ||
                _recursosOrdinarios.length > 0 ||
                _contraminutas.length > 0 ||
                _contrarrazoes.length > 0 ||
                _despachosPosDecisao.length > 0 ||
                _temAlgumIntervalo()
            );

        // Reconstrói as fontes puras do sumário sem promover intervalos de Peças Gerais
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
        _embargosDeclaracao = [];
        _contestacoes = [];
        _recursosOrdinarios = [];
        _contraminutas = [];
        _contrarrazoes = [];
        _despachosPosDecisao = [];
        _idsPorPaginaInicio = {};
        _titulosPorPaginaInicio = {};
        _tiposPorPaginaInicio = {};
        _atosMultiplosPorPagina = {};
        _paginasFimEstimado = [];
        _intervalosSumario = _criarIntervalosSumarioVazios();
        _peticaoInicial = null;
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
        _embargosDeclaracao = [];
        _contestacoes = [];
        _recursosOrdinarios = [];
        _contraminutas = [];
        _contrarrazoes = [];
        _despachosPosDecisao = [];
        _idsPorPaginaInicio = {};
        _titulosPorPaginaInicio = {};
        _tiposPorPaginaInicio = {};
        _atosMultiplosPorPagina = {};
        _paginasFimEstimado = [];
        _intervalosSumario = _criarIntervalosSumarioVazios();
        _peticaoInicial = null;
        _intervalos = _criarIntervalosVazios();
        _intervalosSecundariosGerais = [];
        _intervalosFavoritos = [];
        _totalPaginasPdf = (Number.isInteger(totalPaginas) && totalPaginas > 0) ? totalPaginas : 0;
        _ultimaPecaAtiva = null;
        _contextoEstrelaAtivo = null;
        _ultimoCacheUI = null;

        reconciliarEmbargosComAlfinete({ preencherAtalhos: false, atualizarUI: false });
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
            ? resultado.decisoes.map(d => _sanitizarIntervalo(d, true)).filter(Boolean)
            : [];
        _embargosDeclaracao = Array.isArray(resultado.embargosDeclaracao)
            ? resultado.embargosDeclaracao.map(e => _sanitizarIntervalo(e)).filter(Boolean)
            : [];
        _contestacoes = Array.isArray(resultado.contestacoes)
            ? resultado.contestacoes.map(c => _sanitizarIntervalo(c)).filter(Boolean)
            : [];
        _recursosOrdinarios = Array.isArray(resultado.recursosOrdinarios)
            ? resultado.recursosOrdinarios.map(r => _sanitizarIntervalo(r)).filter(Boolean)
            : [];
        _contraminutas = Array.isArray(resultado.contraminutas)
            ? resultado.contraminutas.map(c => _sanitizarIntervalo(c)).filter(Boolean)
            : [];
        _contrarrazoes = Array.isArray(resultado.contrarrazoes)
            ? resultado.contrarrazoes.map(c => _sanitizarIntervalo(c)).filter(Boolean)
            : [];
        _despachosPosDecisao = Array.isArray(resultado.despachosPosDecisao)
            ? resultado.despachosPosDecisao.map(d => _sanitizarIntervalo(d)).filter(Boolean)
            : [];
        _idsPorPaginaInicio = (resultado.idsPorPaginaInicio && typeof resultado.idsPorPaginaInicio === 'object')
            ? { ...resultado.idsPorPaginaInicio }
            : {};
        _titulosPorPaginaInicio = _sanitizarMapaTexto(resultado.titulosPorPaginaInicio);
        _tiposPorPaginaInicio = _sanitizarMapaTexto(resultado.tiposPorPaginaInicio);
        _atosMultiplosPorPagina = _sanitizarMapaContagem(resultado.atosMultiplosPorPagina);
        _paginasFimEstimado = _sanitizarFronteiras(resultado.paginasFimEstimado);
        _peticaoInicial = _sanitizarPeticaoInicial(resultado.peticaoInicial);

        const ivRes = resultado.intervalos || {};
        const ivAcordao = ivRes.acordao || ivRes.sentenca || null;
        _intervalosSumario = {
            acordao: ivAcordao
                ? _sanitizarIntervalo({ ...ivAcordao, origem: 'sumario' }, Boolean(ivAcordao.subtipo))
                : null
        };
    }

    // Atualiza o sumário sem mutar botões FAB (usado no upgrade silencioso e pela Bridge)
    function atualizarSumarioSilencioso(resultado, pdfHashAtual) {
        if (!resultado || typeof resultado !== 'object') return;
        _hidratarEstadoSumarioPuro(resultado, pdfHashAtual);
        const res = reconciliarEmbargosComAlfinete({ preencherAtalhos: false, atualizarUI: false });
        atualizarEstadoNavegacao(null, true);
        if (res?.atualizouIntervalo && window.ShortcutManager && typeof ShortcutManager.updateUI === 'function') {
            ShortcutManager.updateUI();
        }
    }

    function aplicarResultadoSumario(resultado, pdfHashAtual) {
        if (!resultado || typeof resultado !== 'object') {
            return { preenchidos: [], embargosSemVinculo: 0 };
        }

        _hidratarEstadoSumarioPuro(resultado, pdfHashAtual);

        const preenchidos = [];
        const paginaAcordao = resultado.atalhos?.acordao ?? resultado.atalhos?.sentenca ?? null;
        if (window.ShortcutManager && Number.isInteger(paginaAcordao) && paginaAcordao > 0) {
            const tiposBase = ShortcutManager.preencherSeVazio({ acordao: paginaAcordao });
            tiposBase.forEach(type => {
                preenchidos.push({
                    type,
                    rotulo: ShortcutManager.getBaseRotulo(type),
                    page: paginaAcordao
                });
            });
        }

        // Reconciliação única combinando Sumário + Peças Gerais + Favoritos + Atalhos Manuais
        const resEmbargos = reconciliarEmbargosComAlfinete({ atualizarUI: false });
        if (resEmbargos && Array.isArray(resEmbargos.preenchidos)) {
            resEmbargos.preenchidos.forEach(item => preenchidos.push(item));
        }

        const vinculadosSumario = resEmbargos?.vinculadosSumario ?? 0;
        const embargosSemVinculo = Math.max(0, _embargosDeclaracao.length - vinculadosSumario);

        atualizarEstadoNavegacao(null, true);
        if (window.ShortcutManager && typeof ShortcutManager.updateUI === 'function') {
            ShortcutManager.updateUI();
        }
        return { preenchidos, embargosSemVinculo };
    }

    function reconciliarEmbargosComAlfinete(opts = {}) {
        if (_emReconciliacao) {
            return { preenchidos: [], atualizouIntervalo: false, vinculadosSumario: 0 };
        }
        _emReconciliacao = true;

        try {
            const permitirAutoPreencher = opts.preencherAtalhos !== false && opts.permitirPreencherAtalho !== false;
            const totalPagsAtual = (window.PdfEngine && PdfEngine.getPdfDoc()?.numPages) || _totalPaginasPdf || 0;
            const pecasGerais = window.GeneralPinsManager?.obterPecasAgrupadas?.() || [];
            const favoritos = window.FavoritosPanelManager?.getState?.() || [];
            const shortcutState = window.ShortcutManager?.getState?.() || null;

            const resultado = _computarIntervalosEfetivos({
                intervalosSumario: _intervalosSumario,
                embargosDeclaracao: _embargosDeclaracao,
                fronteirasSumario: _fronteirasSumario,
                primeiraPaginaSumario: _primeiraPaginaSumario,
                pecasGerais,
                favoritos,
                shortcutState,
                totalPaginasPdf: totalPagsAtual,
                poloFoco: opts.poloFoco || null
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
            if (permitirAutoPreencher && window.ShortcutManager && Object.keys(resultado.paginasAutoAtalho).length > 0) {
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
                vinculadosSumario: resultado.vinculadosSumario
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

        // TIER 1: 4 botões dedicados do painel ED (exclusivo — a Estrela não pulsa)
        let melhor = null;
        for (let i = 0; i < PECAS_PRINCIPAIS.length; i++) {
            const type = PECAS_PRINCIPAIS[i];
            const iv = _intervalos[type];
            if (!iv || !Number.isInteger(iv.fim) || iv.fim < iv.inicio || pageNum < iv.inicio || pageNum > iv.fim) continue;

            let rotulo = window.ShortcutManager?.getBaseRotulo ? ShortcutManager.getBaseRotulo(type) : type;
            if (type === 'acordao' && iv.subtipo === 'sentenca') rotulo = 'Sentença Embargada';
            else if (type === 'acordao' && iv.subtipo === 'embargos') rotulo = 'Decisão de Embargos';

            melhor = escolherMelhor(melhor, {
                type, fabKey: type, pulseVariant: null, origem: 'dedicada',
                rotulo, inicio: iv.inicio, fim: iv.fim, fimEstimado: Boolean(iv.fimEstimado), span: iv.fim - iv.inicio
            });
        }
        if (melhor) return melhor;

        // TIER 2: Peças Gerais secundárias completas (por trecho individual e chave composta) -> Estrela Índigo
        for (let i = 0; i < _intervalosSecundariosGerais.length; i++) {
            const sec = _intervalosSecundariosGerais[i];
            for (let j = 0; j < sec.trechos.length; j++) {
                const tr = sec.trechos[j];
                if (pageNum < tr.inicio || pageNum > tr.fim) continue;
                melhor = escolherMelhor(melhor, {
                    type: `geral:${sec.chave}`, fabKey: 'favorito', pulseVariant: 'geral', origem: 'geral',
                    docTipo: sec.docTipo, docLabel: sec.docLabel, polo: sec.polo, nomeBase: sec.nomeBase, rotulo: sec.rotulo,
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

        // TIER 4: Peças não vinculadas do sumário PJe (sem pulso nos botões)
        for (let i = 0; i < _embargosDeclaracao.length; i++) {
            const emb = _embargosDeclaracao[i];
            if (!emb || !Number.isInteger(emb.fim) || emb.fim < emb.inicio || pageNum < emb.inicio || pageNum > emb.fim) continue;
            melhor = escolherMelhor(melhor, {
                type: 'embargosDeclaracao', fabKey: null, pulseVariant: null, origem: 'sumario_ambiguo',
                rotulo: 'Embargos de Declaração', inicio: emb.inicio, fim: emb.fim, fimEstimado: Boolean(emb.fimEstimado), span: emb.fim - emb.inicio
            });
        }
        for (let i = 0; i < _decisoes.length; i++) {
            const dec = _decisoes[i];
            if (!dec || !Number.isInteger(dec.fim) || dec.fim < dec.inicio || pageNum < dec.inicio || pageNum > dec.fim) continue;
            melhor = escolherMelhor(melhor, {
                type: `decisao:${dec.subtipo}`, fabKey: null, pulseVariant: null, origem: 'sumario_ambiguo',
                rotulo: ROTULOS_DECISAO[dec.subtipo] || 'Decisão', inicio: dec.inicio, fim: dec.fim, fimEstimado: Boolean(dec.fimEstimado), span: dec.fim - dec.inicio
            });
        }
        for (let i = 0; i < _recursosOrdinarios.length; i++) {
            const rec = _recursosOrdinarios[i];
            if (!rec || !Number.isInteger(rec.fim) || rec.fim < rec.inicio || pageNum < rec.inicio || pageNum > rec.fim) continue;
            melhor = escolherMelhor(melhor, {
                type: 'recursoOrdinario', fabKey: null, pulseVariant: null, origem: 'sumario_ambiguo',
                rotulo: 'Recurso Ordinário', inicio: rec.inicio, fim: rec.fim, fimEstimado: Boolean(rec.fimEstimado), span: rec.fim - rec.inicio
            });
        }
        for (let i = 0; i < _contestacoes.length; i++) {
            const c = _contestacoes[i];
            if (!c || !Number.isInteger(c.fim) || c.fim < c.inicio || pageNum < c.inicio || pageNum > c.fim) continue;
            melhor = escolherMelhor(melhor, {
                type: 'contestacaoExtra', fabKey: null, pulseVariant: null, origem: 'sumario_ambiguo',
                rotulo: 'Contestação', inicio: c.inicio, fim: c.fim, fimEstimado: Boolean(c.fimEstimado), span: c.fim - c.inicio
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
                polo: cl.extratorPolo ?? null,
                fabKey: null,
                ambiguidade: cl.extratorAmbiguidade || null
            };
        }

        const base = {
            rotulo: peca.rotulo, inicio: peca.inicio, fim: peca.fim,
            fimEstimado: Boolean(peca.fimEstimado), origem: peca.origem || 'dedicada'
        };

        // Tier 2: Peça Geral secundária (ciente de polo e nomeBase sem duplicar polo em custom_*)
        if (peca.origem === 'geral' && peca.docTipo) {
            const isCustom = String(peca.docTipo).startsWith('custom_');
            return {
                ...base,
                docTipo: peca.docTipo,
                docLabel: isCustom ? (peca.docLabel || peca.nomeBase || peca.rotulo) : (peca.docLabel || null),
                polo: peca.polo || 'Comum',
                fabKey: 'favorito',
                ambiguidade: null
            };
        }

        // Tier 3: Marcador Favorito (classificador léxico ciente de polo)
        if (peca.origem === 'favorito') {
            const cl = window.JurisPecas?.classificarNomeLivre?.(peca.rotulo);
            if (!cl) return null;
            return {
                ...base,
                docTipo: cl.extratorDocTipo,
                docLabel: cl.extratorDocLabel || null,
                polo: cl.extratorPolo ?? null,
                fabKey: 'favorito',
                ambiguidade: cl.extratorAmbiguidade || null
            };
        }

        // Tier 1: Paridade 1:1 com o pulso .is-reading-piece dos FABs do ED
        if (peca.fabKey && ATALHO_PARA_EXTRATOR[peca.fabKey]) {
            const mapa = ATALHO_PARA_EXTRATOR[peca.fabKey];
            return { ...base, docTipo: mapa.docTipo, docLabel: null, polo: mapa.polo, fabKey: peca.fabKey, ambiguidade: null };
        }

        // Tier 4A: Embargos de Declaração no sumário sem polo reconciliado
        if (peca.type === 'embargosDeclaracao') {
            return { ...base, docTipo: 'embargos', docLabel: null, polo: null, fabKey: null, ambiguidade: 'embargos_polo' };
        }

        // Tier 4B: Demais decisões (fora da decisão embargada _intervalos.acordao)
        if (typeof peca.type === 'string' && peca.type.startsWith('decisao:')) {
            const subtipo = peca.type.slice('decisao:'.length);
            if (subtipo === 'sentenca' && _intervalos.acordao && _intervalos.acordao.subtipo !== 'sentenca') {
                return { ...base, docTipo: 'sentenca_primeiro_grau', docLabel: null, polo: 'Comum', fabKey: null, ambiguidade: null };
            }
            return { ...base, docTipo: null, docLabel: null, polo: 'Comum', fabKey: null, ambiguidade: 'decisao_secundaria' };
        }

        // Tier 4C: Recurso Ordinário
        if (peca.type === 'recursoOrdinario') {
            const multiplosRecursos = _recursosOrdinarios.length > 1;
            return { ...base, docTipo: 'recurso_ordinario', docLabel: null, polo: multiplosRecursos ? null : 'Comum', fabKey: null, ambiguidade: multiplosRecursos ? 'recurso_polo' : null };
        }

        // Tier 4D: Contestação
        if (peca.type === 'contestacaoExtra') {
            const multiplasContestacoes = _contestacoes.length > 1;
            return { ...base, docTipo: 'contestacao', docLabel: null, polo: multiplasContestacoes ? null : 'Parte Ré', fabKey: null, ambiguidade: multiplasContestacoes ? 'contestacao_polo' : null };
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
                nomeManualSugerido: cl.nomeManualSugerido || null,
                exigirTerceiroHint: Boolean(cl.exigirTerceiroHint)
            };
        }

        const base = {
            rotuloPeca: peca.rotulo, inicio: peca.inicio, fim: peca.fim,
            fimEstimado: Boolean(peca.fimEstimado), origem: peca.origem || 'dedicada',
            nomeManualSugerido: null, exigirTerceiroHint: false
        };

        if (peca.origem === 'geral' && peca.docTipo) {
            const mapped = window.JurisPecas?.mapearDocTipoParaClassificacao?.(peca.docTipo, peca.docLabel || peca.nomeBase, peca.polo);
            return mapped ? { ...base, ...mapped } : null;
        }
        if (peca.origem === 'favorito') {
            const cl = window.JurisPecas?.classificarNomeLivre?.(peca.rotulo);
            if (!cl) return null;
            return {
                ...base, docLabel: cl.docLabel, fase: cl.fase,
                poloSugerido: cl.poloSugerido, isPoloAmbiguo: Boolean(cl.isPoloAmbiguo),
                nomeManualSugerido: cl.nomeManualSugerido || null,
                exigirTerceiroHint: Boolean(cl.exigirTerceiroHint)
            };
        }

        // Fase 1 (Escopo): Embargos de Declaração
        if (peca.fabKey === 'embargosAutora') return { ...base, docLabel: 'Embargos de Declaração', fase: 1, poloSugerido: 'Parte Autora', isPoloAmbiguo: false };
        if (peca.fabKey === 'embargosReu' || peca.fabKey === 'embargosReu2') return { ...base, docLabel: 'Embargos de Declaração', fase: 1, poloSugerido: 'Parte Ré', isPoloAmbiguo: false };
        if (peca.type === 'embargosDeclaracao') return { ...base, docLabel: 'Embargos de Declaração', fase: 1, poloSugerido: null, isPoloAmbiguo: true };

        // Fase 3 (A Decisão): Decisão Embargada e Decisões de Origem
        if (peca.fabKey === 'acordao') {
            let subtipo = _intervalos.acordao?.subtipo || null;
            if (!subtipo) {
                const decMatch = _decisoes.find(d => d.inicio === peca.inicio && d.fim === peca.fim);
                subtipo = decMatch ? decMatch.subtipo : 'acordao';
            }
            const mapaEmbargada = { sentenca: 'Sentença Embargada', embargos: 'Sentença de Embargos de Declaração', acordao: 'Acórdão Embargado' };
            return { ...base, docLabel: mapaEmbargada[subtipo] || 'Acórdão Embargado', fase: 3, poloSugerido: 'Juízo', isPoloAmbiguo: false };
        }
        if (String(peca.type).startsWith('decisao:')) {
            const subtipo = String(peca.type).slice('decisao:'.length);
            const mapaSecundaria = { embargos: 'Sentença de Embargos de Declaração', sentenca: 'Sentença de 1º Grau (Origem)', acordao: 'Acórdão Embargado' };
            return { ...base, docLabel: mapaSecundaria[subtipo] || 'Acórdão Embargado', fase: 3, poloSugerido: 'Juízo', isPoloAmbiguo: false };
        }

        // Fase 2 (Provocação Original): Recurso Ordinário e Contestação
        if (peca.type === 'recursoOrdinario') return { ...base, docLabel: 'Recurso Ordinário', fase: 2, poloSugerido: null, isPoloAmbiguo: true };
        if (peca.type === 'contestacaoExtra') return { ...base, docLabel: 'Contestação', fase: 2, poloSugerido: 'Parte Ré', isPoloAmbiguo: false };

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
        const cfgAtivo = shortcutState ? shortcutState[peca.fabKey] : null;
        const temPagina = typeof cfgAtivo === 'number' ? cfgAtivo > 0 : Boolean(cfgAtivo?.page);
        if (shortcutState && (cfgAtivo?.isCustom || !temPagina)) return;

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
     * Prioridade corrigida: peça ativa já qualificada (Tiers 1–4) prevalece
     * sobre o título genérico do sumário (Tier 5).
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
        // BLINDAGEM DE PULSO: apenas peças principais/Peças Gerais/Favoritos/Tier 4 qualificadas alimentam o pulso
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

    function obterPaginaPeticaoInicial() {
        if (_peticaoInicial && Number.isInteger(_peticaoInicial.inicio) && _peticaoInicial.inicio > 0) {
            return _peticaoInicial.inicio;
        }

        // Fallback 1: Petição Inicial marcada manualmente em Peças Gerais (no ED o docTipo canônico é 'peticao_inicial')
        const pecasGerais = window.GeneralPinsManager?.obterPecasAgrupadas?.() || [];
        const inicialGeral = pecasGerais.find(
            p => p && (p.docTipo === 'peticao_inicial' || p.docTipo === 'inicial') && !p.invalida
        );
        const ext = inicialGeral ? _extrairExtremosPeca(inicialGeral) : null;
        if (ext && Number.isInteger(ext.min) && ext.min > 0) return ext.min;

        // Fallback 2: Sumário v6 já carregado antes do upgrade para v7
        const REGEX_EXCL_DOC = /\b(AUDIENCIA|ATA|EMENDA|ADITAMENTO|DESPACHO|CERTIDAO|DECISAO|SENTENCA|ACORDAO|CONTESTACAO|IMPUGNACAO|RECURSO|CONTRAMINUTA|EMBARGOS|MANIFESTACAO|REPLICA)\b/;
        const candidatas = [];
        Object.entries(_titulosPorPaginaInicio).forEach(([pagStr, titulo]) => {
            const pag = parseInt(pagStr, 10);
            if (!Number.isInteger(pag) || pag <= 0) return;
            const normTit = String(titulo || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
            const normTipo = String(_tiposPorPaginaInicio[pag] || '').toUpperCase();
            const bate = (normTipo === 'PETICAO INICIAL' || /\bPETICAO\s+INICIAL\b/.test(normTit))
                && !REGEX_EXCL_DOC.test(`${normTit} ${normTipo}`);
            if (bate) candidatas.push(pag);
        });
        return candidatas.length > 0 ? Math.min(...candidatas) : null;
    }

    function obterPaginaContestacao() {
        const primeiraSumario = _contestacoes.find(c => c && Number.isInteger(c.inicio) && c.inicio > 0);
        if (primeiraSumario) return primeiraSumario.inicio;

        // Fallback: Contestação marcada manualmente em Peças Gerais (ED não possui botão FAB dedicado para Contestação)
        const pecasGerais = window.GeneralPinsManager?.obterPecasAgrupadas?.() || [];
        const contGeral = pecasGerais.find(p => p && p.docTipo === 'contestacao' && !p.invalida);
        const ext = contGeral ? _extrairExtremosPeca(contGeral) : null;
        return (ext && Number.isInteger(ext.min) && ext.min > 0) ? ext.min : null;
    }

    return {
        PECAS_PRINCIPAIS,
        obterPaginaPeticaoInicial,
        obterPaginaContestacao,
        POLO_EMBARGOS_PARA_ATALHO,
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
            embargosDeclaracao: _embargosDeclaracao.map(e => ({ ...e })),
            contraminutas: _contraminutas.map(c => ({ ...c })),
            contrarrazoes: _contrarrazoes.map(c => ({ ...c })),
            despachosPosDecisao: _despachosPosDecisao.map(d => ({ ...d })),
            idsPorPaginaInicio: { ..._idsPorPaginaInicio }
        }),
        resolverIntervaloPorFronteiras: (paginaAlvo) => {
            const totalPags = window.PdfEngine?.getPdfDoc?.()?.numPages || _totalPaginasPdf || 0;
            return _resolverIntervaloPorFronteiras(paginaAlvo, _fronteirasSumario, _primeiraPaginaSumario, totalPags);
        },
        reconciliarEmbargosComAlfinete,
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
   Modularizado em: js/ed_contrato-manager.js (v2.2)
   ================================================ */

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

function _analisarSumarioPjeSeNecessario(modo = 'novo', pdfHashOverride = null) {
    if (!window.PdfEngine || !window.PecaContextManager) return;
    const pdfDoc = PdfEngine.getPdfDoc();
    if (!pdfDoc) return;

    if (_analiseSumarioEmCurso && _analiseSumarioEmCurso.pdfDocRef === pdfDoc) {
        return _analiseSumarioEmCurso.promise;
    }

    const isRetomada = (modo === 'retomada');
    const isSubstituicao = (modo === 'substituicao');

    const pdfHash = pdfHashOverride
        || (window.BackupManager && typeof BackupManager.getPdfHash === 'function'
            ? BackupManager.getPdfHash()
            : (window.BackupManager && typeof BackupManager.getMetadadosPdf === 'function'
                ? BackupManager.getMetadadosPdf()?.pdfHash || null
                : null));
    const numPages = pdfDoc.numPages || 0;

    if (isRetomada && !PecaContextManager.precisaReanalisar(pdfHash, numPages)) {
        const resEmb = PecaContextManager.reconciliarEmbargosComAlfinete();
        PecaContextManager.atualizarEstadoNavegacao(PdfEngine.getCurrentPage(), true);
        const mudouEmb = Boolean(resEmb && (resEmb.preenchidos.length > 0 || resEmb.atualizouIntervalo));
        const promessaAuto = window.ContratoManager?.tentarPreencherAjuizamentoAutomatico?.({ silencioso: true });
        if (promessaAuto && typeof promessaAuto.then === 'function') {
            promessaAuto.then(res => {
                if ((res?.preenchido || mudouEmb) && typeof salvarBackupAutomatico === 'function') {
                    salvarBackupAutomatico();
                }
            });
        } else if (mudouEmb && typeof salvarBackupAutomatico === 'function') {
            salvarBackupAutomatico();
        }
        return;
    }

    // Upgrade silencioso restrito exclusivamente a retomada de backup antigo (nunca em 'substituicao'/Hot-Swap)
    const isUpgradeSilencioso = Boolean(
        isRetomada && PecaContextManager.isUpgradeDeVersao?.(pdfHash, numPages)
    );

    if (!window.PjeParser || typeof PjeParser.analisarSumario !== 'function') {
        if (!isUpgradeSilencioso) {
            PecaContextManager.marcarFalhaAnalise(numPages);
        }
        return;
    }

    if (!isRetomada && !isSubstituicao) {
        exibirToast('Analisando sumário do processo em segundo plano...', 'aviso');
    }

    const token = PecaContextManager.iniciarTokenAnalise();
    if (!isUpgradeSilencioso) {
        PecaContextManager.atualizarEstadoNavegacao(PdfEngine.getCurrentPage(), true);
    }

    const promessaAnalise = PjeParser.analisarSumario(pdfDoc)
        .then(async (resultado) => {
            if (!PecaContextManager.isTokenValido(token, pdfDoc)) return;

            // Upgrade de schema (ex.: backup v6 -> v7): enriquece títulos/tipos SEM tocar em botões FAB limpos
            if (isUpgradeSilencioso) {
                if (resultado && resultado.encontrado) {
                    PecaContextManager.atualizarSumarioSilencioso(resultado, pdfHash);
                    await window.ContratoManager?.tentarPreencherAjuizamentoAutomatico?.({ silencioso: true });
                    if (typeof salvarBackupAutomatico === 'function') {
                        await salvarBackupAutomatico();
                    }
                }
                return;
            }

            const { preenchidos, embargosSemVinculo } = PecaContextManager.aplicarResultadoSumario(resultado, pdfHash);
            await window.ContratoManager?.tentarPreencherAjuizamentoAutomatico?.({ silencioso: isRetomada || isSubstituicao });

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
                const dicaEmb = (!isRetomada && !isSubstituicao && embargosSemVinculo > 0)
                    ? ` (${embargosSemVinculo} embargo(s) detectado(s) — marque em Peças Gerais no Alfinete para identificar as partes).`
                    : '.';
                exibirToast(`Atalhos preenchidos automaticamente: ${rotulos}${dicaEmb}`, 'sucesso');
            } else if (!isRetomada && !isSubstituicao && embargosSemVinculo > 0) {
                exibirToast(`${embargosSemVinculo} embargo(s) de declaração detectado(s); marque-os em Peças Gerais no Alfinete para identificar as partes.`, 'info');
            } else if (!isRetomada && !isSubstituicao && !resultado.encontrado) {
                exibirToast('Sumário PJe não encontrado. Botões mantidos em navegação global do PDF.', 'aviso');
            }
        })
        .catch(e => {
            console.warn('[Juris Notes ED] Erro não-bloqueante no Parser PJe:', e);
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
   BRIDGE DESACOPLADA PARA O JURIS RELATÓRIO (MODO ED)
   ================================================ */
window.JurisRelatorioBridge = (function () {
    'use strict';

    /**
     * Fonte Única de Verdade do padrão oficial do gabinete:
     * - Múltiplas páginas: "Id. 35c8bd9 (fls. 313/325)"
     * - Página única:      "Id. 35c8bd9 (fl. 313)"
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

    function _comporEmbargantesED(autoraFmt, re1Fmt, re2Fmt) {
        const temAutora = Boolean(autoraFmt);
        const temRe = Boolean(re1Fmt || re2Fmt);
        if (!temAutora && !temRe) return { embargante: null, textoFls: null, qtdMapeadas: 0 };

        let embargante = 'Parte reclamante';
        if (temAutora && temRe) embargante = 'Ambas as partes';
        else if (temRe) embargante = 'Parte reclamada';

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

        const textoFls = entradas.length === 1
            ? entradas[0].texto
            : entradas.map(e => `${e.rotulo}: ${e.texto}`).join('; ');

        return { embargante, textoFls, qtdMapeadas: entradas.length };
    }

    async function _obterSumarioSeguro() {
        const pdfDoc = window.PdfEngine?.getPdfDoc?.();
        if (!pdfDoc || !window.PecaContextManager) return null;

        // 1. Reaproveita promessa em voo da análise de fundo (Single-Flight)
        if (_analiseSumarioEmCurso && _analiseSumarioEmCurso.pdfDocRef === pdfDoc) {
            await _analiseSumarioEmCurso.promise;
        }

        const pdfHash = (window.BackupManager && typeof BackupManager.getPdfHash === 'function'
            ? BackupManager.getPdfHash()
            : (window.BackupManager && typeof BackupManager.getMetadadosPdf === 'function'
                ? BackupManager.getMetadadosPdf()?.pdfHash || null
                : null));

        // 2. Se ainda não estiver na versão atual (backup legado < v5), analisa sem mutar botões FAB
        if (PecaContextManager.precisaReanalisar(pdfHash, pdfDoc.numPages) && window.PjeParser?.analisarSumario) {
            const promessaBridge = PjeParser.analisarSumario(pdfDoc)
                .then((resultado) => {
                    if (window.PdfEngine?.getPdfDoc?.() === pdfDoc) {
                        PecaContextManager.atualizarSumarioSilencioso(resultado, pdfHash);
                        if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
                    }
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

    async function coletarDadosED() {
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
        const shortcuts = window.ShortcutManager?.getState?.() || {};

        const buscarPecaGeral = (docTipo, polo = null) => {
            if (polo !== null) {
                return pecasGerais.find(p => p.docTipo === docTipo && (p.polo || 'Comum') === polo) || null;
            }
            return pecasGerais.find(p => p.docTipo === docTipo && (p.polo || 'Comum') === 'Comum')
                || pecasGerais.find(p => p.docTipo === docTipo)
                || null;
        };

        const obterExtremosComFab = (docTipo, polo = null, fabKey = null) => {
            const par = buscarPecaGeral(docTipo, polo);
            const ext = _obterExtremosPecaGeral(par);
            if (ext) return ext;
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

        // ── 1. ACÓRDÃO EMBARGADO [B] (e definição da linha de corte temporal pós-Acórdão) ──
        const todasDecisoes = sumario?.decisoes || [];
        const acordaosSumario = todasDecisoes.filter(d => d.subtipo === 'acordao');
        const decisoesPrincipais = todasDecisoes.filter(d => d.subtipo !== 'embargos');

        const extAcordao = obterExtremosComFab('decisao', null, 'acordao');
        let ivAcordao = extAcordao
            ? _casarAncoraNoSumario(extAcordao, acordaosSumario.length > 0 ? acordaosSumario : decisoesPrincipais, sumario)
            : null;

        if (!ivAcordao) {
            const principal = acordaosSumario[acordaosSumario.length - 1]
                || decisoesPrincipais[decisoesPrincipais.length - 1]
                || todasDecisoes[todasDecisoes.length - 1]
                || null;
            if (principal) {
                ivAcordao = { inicio: principal.inicio, fim: principal.fim, idPje: principal.idPje || null, origemIntervalo: 'sumario_auto' };
            }
        }

        const acordaoFmt = ivAcordao ? await _formatarPecaComMetadados(ivAcordao, sumario) : null;
        if (acordaoFmt) {
            resumoPreenchidos.push('Acórdão Embargado');
        } else {
            addPendencia('Acórdão Embargado não localizado no Sumário PJe nem em Peças Gerais.');
        }

        // Recorte temporal: ignora EDs, contrarrazões e despachos antigos de 1º grau anteriores ao Acórdão Embargado
        const cortePosAcordao = ivAcordao ? ivAcordao.inicio : 0;
        const edsPosAcordao = (sumario?.embargosDeclaracao || []).filter(e => e.inicio > cortePosAcordao);
        const respostasPosAcordao = [
            ...(sumario?.contraminutas || []),
            ...(sumario?.contrarrazoes || [])
        ]
            .filter(r => r.inicio > cortePosAcordao)
            .sort((a, b) => a.inicio - b.inicio);
        const despachosPosAcordao = (sumario?.despachosPosDecisao || []).filter(d => d.inicio > cortePosAcordao);

        // ── 2. EMBARGOS DE DECLARAÇÃO [A] e [A.1] ──
        const extEdAutora = obterExtremosComFab('embargos', 'Parte Autora', 'embargosAutora');
        const extEdRe1    = obterExtremosComFab('embargos', 'Parte Ré', 'embargosReu');
        const extEdRe2    = obterExtremosComFab('embargos', 'Parte Ré 2', 'embargosReu2');

        const listaEdsCasamento = edsPosAcordao.length > 0 ? edsPosAcordao : (sumario?.embargosDeclaracao || []);
        const [edAutoraFmt, edRe1Fmt, edRe2Fmt] = await Promise.all([
            extEdAutora ? _formatarPecaComMetadados(_casarAncoraNoSumario(extEdAutora, listaEdsCasamento, sumario), sumario) : null,
            extEdRe1    ? _formatarPecaComMetadados(_casarAncoraNoSumario(extEdRe1, listaEdsCasamento, sumario), sumario) : null,
            extEdRe2    ? _formatarPecaComMetadados(_casarAncoraNoSumario(extEdRe2, listaEdsCasamento, sumario), sumario) : null
        ]);

        const edRes = _comporEmbargantesED(edAutoraFmt, edRe1Fmt, edRe2Fmt);
        if (edRes.embargante) {
            resumoPreenchidos.push('Embargos de Declaração');
            if (edsPosAcordao.length > edRes.qtdMapeadas) {
                const iniciosMapeados = new Set([edAutoraFmt?.inicio, edRe1Fmt?.inicio, edRe2Fmt?.inicio].filter(Boolean));
                const faltante = edsPosAcordao.find(e => !iniciosMapeados.has(e.inicio));
                addPendencia(
                    `O Sumário PJe indica ${edsPosAcordao.length} peça(s) de Embargos após o Acórdão, mas apenas ${edRes.qtdMapeadas} está(ão) identificada(s) por parte.`,
                    faltante?.inicio || null,
                    faltante ? `Ir p/ pág. ${faltante.inicio}` : null
                );
            }
        } else if (edsPosAcordao.length > 0) {
            const listaEds = await Promise.all(edsPosAcordao.map(e => _formatarPecaComMetadados(e, sumario)));
            const primeiro = listaEds[0];
            addPendencia(
                `Embargos de Declaração detectados no Sumário após o Acórdão (${listaEds.map(x => x.texto).join('; ')}), sem parte definida — marque em Peças Gerais ou nos botões rápidos.`,
                primeiro?.inicio || null,
                primeiro ? `Ir p/ fl. ${primeiro.flInicio}` : null
            );
        } else {
            addPendencia('Nenhum Embargo de Declaração localizado após o Acórdão nem marcado em Peças Gerais.');
        }

        // ── 3. CONTRADITÓRIO [D], DESPACHO DE INTIMAÇÃO [D.1] E MANIFESTAÇÃO [D.2] ──
        const iniciosEdsReais = [edAutoraFmt?.inicio, edRe1Fmt?.inicio, edRe2Fmt?.inicio].filter(n => Number.isInteger(n));
        const cortePosEd = iniciosEdsReais.length > 0
            ? Math.min(...iniciosEdsReais)
            : (edsPosAcordao[0]?.inicio || cortePosAcordao);

        const respostasPosEd = respostasPosAcordao.filter(r => r.inicio > cortePosEd);
        const despachosPosEd = despachosPosAcordao.filter(d => d.inicio > cortePosEd);

        // 3a. Despacho de Intimação marcado em Peças Gerais
        const extDespachoGeral = _obterExtremosPecaGeral(buscarPecaGeral('despacho_intimacao'));
        const despachoGeralFmt = extDespachoGeral
            ? await _formatarPecaComMetadados(
                _casarAncoraNoSumario(extDespachoGeral, despachosPosEd.length > 0 ? despachosPosEd : despachosPosAcordao, sumario),
                sumario
            )
            : null;

        // 3b. Manifestação / Contraminuta marcada em Peças Gerais (qualquer polo; aceita contrarrazoes pós-ED se não houver contraminuta)
        const pecasContraminuta = pecasGerais.filter(p => p.docTipo === 'contraminuta' && _obterExtremosPecaGeral(p));
        const pecasContrarrazoesPosEd = pecasContraminuta.length === 0
            ? pecasGerais.filter(p => {
                if (p.docTipo !== 'contrarrazoes') return false;
                const ext = _obterExtremosPecaGeral(p);
                return Boolean(ext && ext.min > cortePosEd);
            })
            : [];
        const pecasRespostaMarcadas = pecasContraminuta.length > 0 ? pecasContraminuta : pecasContrarrazoesPosEd;

        let manifestacaoTexto = null;
        let inicioPrimeiraManifestacao = null;

        if (pecasRespostaMarcadas.length > 0) {
            const listaCasamentoResp = respostasPosEd.length > 0 ? respostasPosEd : respostasPosAcordao;
            const respostasFmt = await Promise.all(
                pecasRespostaMarcadas.map(async p => {
                    const ext = _obterExtremosPecaGeral(p);
                    const fmt = await _formatarPecaComMetadados(_casarAncoraNoSumario(ext, listaCasamentoResp, sumario), sumario);
                    return fmt ? { polo: p.polo || 'Comum', fmt } : null;
                })
            );
            const validasResp = respostasFmt.filter(Boolean);
            if (validasResp.length > 0) {
                inicioPrimeiraManifestacao = Math.min(...validasResp.map(r => r.fmt.inicio));
                if (validasResp.length === 1) {
                    manifestacaoTexto = validasResp[0].fmt.texto;
                } else {
                    const rotuloPolo = (polo) => {
                        if (polo === 'Parte Autora') return 'Autora';
                        if (polo === 'Parte Ré') return 'Ré';
                        if (polo === 'Parte Ré 2') return 'Ré 2';
                        return '';
                    };
                    manifestacaoTexto = validasResp
                        .map(r => {
                            const rot = rotuloPolo(r.polo);
                            return rot ? `${rot}: ${r.fmt.texto}` : r.fmt.texto;
                        })
                        .join('; ');
                }
            }
        }

        let contraditorioStatus = null;
        let despachoFls = null;
        let manifestacaoFls = null;

        if (manifestacaoTexto) {
            contraditorioStatus = '1';
            manifestacaoFls = manifestacaoTexto;
            resumoPreenchidos.push('Contraditório / Manifestação');

            if (despachoGeralFmt) {
                despachoFls = despachoGeralFmt.texto;
                resumoPreenchidos.push('Despacho de Intimação');
            } else {
                const despachosAntesManif = despachosPosEd.filter(d => !inicioPrimeiraManifestacao || d.inicio < inicioPrimeiraManifestacao);
                if (despachosAntesManif.length === 1) {
                    const autoDesp = await _formatarPecaComMetadados(despachosAntesManif[0], sumario);
                    if (autoDesp) {
                        despachoFls = autoDesp.texto;
                        resumoPreenchidos.push('Despacho de Intimação');
                    }
                } else if (despachosAntesManif.length > 1) {
                    const primeiroDesp = despachosAntesManif[0];
                    addPendencia(
                        `Foram encontrados ${despachosAntesManif.length} despachos entre os Embargos e a Manifestação — marque o Despacho de Intimação em Peças Gerais ou preencha [D.1].`,
                        primeiroDesp.inicio,
                        `Ir p/ pág. ${primeiroDesp.inicio}`
                    );
                } else {
                    addPendencia('Manifestação vinculada, mas o Despacho de Intimação [D.1] não foi localizado — marque em Peças Gerais ou preencha manualmente.');
                }
            }
        } else if (despachoGeralFmt) {
            despachoFls = despachoGeralFmt.texto;
            resumoPreenchidos.push('Despacho de Intimação');

            const respostasAposDespacho = respostasPosEd.filter(r => r.inicio > despachoGeralFmt.inicio);
            if (respostasAposDespacho.length === 1) {
                const autoResp = await _formatarPecaComMetadados(respostasAposDespacho[0], sumario);
                contraditorioStatus = '1';
                manifestacaoFls = autoResp ? autoResp.texto : null;
                resumoPreenchidos.push('Manifestação (Sumário)');
            } else if (respostasAposDespacho.length > 1) {
                const listaResp = await Promise.all(respostasAposDespacho.map(r => _formatarPecaComMetadados(r, sumario)));
                contraditorioStatus = '1';
                addPendencia(
                    `Foram detectadas ${listaResp.length} manifestações após o Despacho de Intimação (${listaResp.map(x => x.texto).join('; ')}) — marque em Peças Gerais ou revise [D.2].`,
                    listaResp[0]?.inicio || null,
                    listaResp[0] ? `Ir p/ fl. ${listaResp[0].flInicio}` : null
                );
            } else {
                contraditorioStatus = '2';
                resumoPreenchidos.push('Contraditório (In albis)');
                addPendencia('Despacho de Intimação marcado sem manifestação posterior detectada — confirme se o prazo transcorreu in albis.');
            }
        } else if (respostasPosEd.length === 1) {
            // [D.2] não exige identificação de polo: 1 única contraminuta/contrarrazão pós-ED já pode ser preenchida com segurança
            const autoResp = await _formatarPecaComMetadados(respostasPosEd[0], sumario);
            if (autoResp) {
                contraditorioStatus = '1';
                manifestacaoFls = autoResp.texto;
                resumoPreenchidos.push('Contraditório / Manifestação');

                const despachosAntesAuto = despachosPosEd.filter(d => d.inicio < autoResp.inicio);
                if (despachosAntesAuto.length === 1) {
                    const autoDesp = await _formatarPecaComMetadados(despachosAntesAuto[0], sumario);
                    if (autoDesp) {
                        despachoFls = autoDesp.texto;
                        resumoPreenchidos.push('Despacho de Intimação');
                    }
                } else if (despachosAntesAuto.length > 1) {
                    addPendencia(
                        `Foram encontrados ${despachosAntesAuto.length} despachos antes da Manifestação — marque o Despacho de Intimação em Peças Gerais para preencher [D.1].`,
                        despachosAntesAuto[0].inicio,
                        `Ir p/ pág. ${despachosAntesAuto[0].inicio}`
                    );
                } else {
                    addPendencia('Manifestação localizada no Sumário, mas o Despacho de Intimação [D.1] não foi identificado — marque em Peças Gerais ou preencha manualmente.');
                }
            }
        } else if (respostasPosEd.length > 1) {
            const listaResp = await Promise.all(respostasPosEd.map(r => _formatarPecaComMetadados(r, sumario)));
            const primeiraResp = listaResp[0];
            addPendencia(
                `Múltiplas respostas/manifestações detectadas após os Embargos (${listaResp.map(x => x.texto).join('; ')}) — marque em Peças Gerais para preencher [D.2].`,
                primeiraResp?.inicio || null,
                primeiraResp ? `Ir p/ fl. ${primeiraResp.flInicio}` : null
            );
        } else if (despachosPosEd.length > 0) {
            const despFmt = await _formatarPecaComMetadados(despachosPosEd[0], sumario);
            addPendencia(
                `Detectado(s) ${despachosPosEd.length} despacho(s) após os Embargos (${despFmt ? despFmt.texto : `pág. ${despachosPosEd[0].inicio}`}) — verifique se houve intimação para contraditório e marque em Peças Gerais.`,
                despFmt?.inicio || despachosPosEd[0].inicio,
                despFmt ? `Ir p/ fl. ${despFmt.flInicio}` : `Ir p/ pág. ${despachosPosEd[0].inicio}`
            );
        } else if (sumario?.encontrado) {
            contraditorioStatus = '0';
            resumoPreenchidos.push('Contraditório (Não houve intimação)');
        }

        if (!sumario?.encontrado) {
            addPendencia('Sumário PJe não localizado neste PDF: folhas calculadas diretamente a partir dos marcadores selecionados.');
        }

        return {
            ok: true,
            campos: {
                embargante: edRes.embargante,
                embargosFls: edRes.textoFls,
                acordaoFls: acordaoFmt ? acordaoFmt.texto : null,
                contraditorioStatus,
                despachoFls,
                manifestacaoFls
            },
            resumoPreenchidos,
            pendencias
        };
    }

    return {
        coletarDadosED,
        irParaPaginaPdf,
        formatarReferenciaPje
    };
})();

/* ================================================
   GATE FAIL-CLOSED DE SEGURANÇA LGPD (EXPORTAÇÕES E IA — ED)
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
            contarVinculosGeral: (docTipo, polo = 'Comum') => {
                if (!window.GeneralPinsManager) return 0;
                return GeneralPinsManager.contarVinculos(docTipo, polo || 'Comum', topicos);
            },
            exibirToast: exibirToast,
            atualizarDisplayPaginador: atualizarDisplayPaginador,
            onPageViewStateChange: atualizarControlesVisualizacaoPagina,
            validarPdf: (buffer) => BackupManager.validarPdf(buffer),
            compararPdf: (buffer) => BackupManager.compararPdf(buffer),
            resolverDivergenciaPdf: resolverDivergenciaPdf,
            iniciarSessaoBackup: (name, opcoesOuBuffer) => BackupManager.iniciarSessao(name, opcoesOuBuffer),
            habilitarFerramentas: habilitarFerramentasDeTrabalho,
            onProcessoIdentificado: (numeroCurto) => {
                definirNumeroProcesso(numeroCurto);
                window._nomeArquivoSugerido = `ED_${numeroCurto}.json`;
            },
            onPdfCarregado: async (modoOuFlag, info = {}) => {
                const modo = info.modo || (modoOuFlag === 'substituicao' ? 'substituicao' : (modoOuFlag ? 'retomada' : 'novo'));

                const numPagesAtual = info.numPaginas || window.PdfEngine?.getPdfDoc?.()?.numPages || 0;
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

                if (modo === 'substituicao') {
                    BackupManager.confirmarAtualizacaoPdf({
                        numPaginas: info.numPaginas,
                        processoCnj: info.numeroCnj,
                        ultimaPaginaHash: info.ultimaPaginaHash
                    });
                    if (typeof salvarBackupAutomatico === 'function') {
                        await salvarBackupAutomatico();
                    }
                    _analisarSumarioPjeSeNecessario('substituicao', info.hash || null);
                    return;
                }

                if (modo === 'retomada') {
                    modoRetomada = false;
                    const confirmouNovoPdf = BackupManager.confirmarAtualizacaoPdf({
                        numPaginas: info.numPaginas,
                        processoCnj: info.numeroCnj,
                        ultimaPaginaHash: info.ultimaPaginaHash
                    });

                    // Se era um backup legado (sem hash/numPaginas) ou primeira validação completa, promove os metadados
                    const promoveuLegado = BackupManager.registrarMetadadosPdf({
                        hash: info.hash,
                        numPaginas: info.numPaginas,
                        processoCnj: info.numeroCnj,
                        ultimaPaginaHash: info.ultimaPaginaHash
                    });

                    if ((confirmouNovoPdf || promoveuLegado) && typeof salvarBackupAutomatico === 'function') {
                        await salvarBackupAutomatico();
                    }

                    trocarAba('leitura');
                    exibirToast(
                        confirmouNovoPdf
                            ? 'PDF atualizado (Diligência) e vinculado ao backup com sucesso! ✓'
                            : 'PDF validado e carregado. Sessão retomada com sucesso. ✓',
                        'sucesso'
                    );
                    
                    if (_sessaoPossuiAudio && typeof window.AudioManager?.prepararRetomada === 'function') {
                        window.AudioManager.prepararRetomada();
                    }
                    if (window.ThesisGuard && typeof ThesisGuard.inspecionarSessaoRestaurada === 'function') {
                        ThesisGuard.inspecionarSessaoRestaurada(topicos);
                    }
                    _analisarSumarioPjeSeNecessario('retomada', info.hash || null);
                    return;
                }

                // Ramo 'novo'
                BackupManager.registrarMetadadosPdf({
                    hash: info.hash,
                    numPaginas: info.numPaginas,
                    processoCnj: info.numeroCnj,
                    ultimaPaginaHash: info.ultimaPaginaHash
                });

                trocarAba('leitura');
                console.log("[JURIS LOG] PDF renderizado. Exibindo modal de backup.");
                abrirModalAtivarBackup();

                _analisarSumarioPjeSeNecessario('novo', info.hash || null);
            }
        });
    }

    const savedThemeProcesso = localStorage.getItem('theme-processo') || 'jasmine';
    const savedThemeAnotacoes = localStorage.getItem('theme-anotacoes') || 'white';
    document.body.classList.add(`theme-processo-${savedThemeProcesso}`);
    document.body.classList.add(`theme-anotacoes-${savedThemeAnotacoes}`);

    if (window.AudioManager) AudioManager.init({ getTopicos: () => topicos, exibirToast, salvarAnotacao });
    if (window.ExportManager) ExportManager.init({ getTopicos: () => topicos, exibirToast, getActiveTabId: () => TopicsManager.getActiveTabId() });
    if (window.ShortcutManager) window.ShortcutManager.init(); // <-- INICIALIZA O ICON REGISTRY E EVENTOS
    if (window.FavoritosPanelManager) window.FavoritosPanelManager.init();

    const historyContainer = document.getElementById('history-container');
    if (historyContainer) historyContainer.addEventListener('scroll', checkScrollFabState, { passive: true });
    
    const pdfContainer = document.getElementById('pdf-container');
    if (pdfContainer) {
        const PROTOCOLOS_EXTERNOS_SEGUROS = new Set(['http:', 'https:', 'mailto:']);

        pdfContainer.addEventListener('click', (e) => {
            const linkAncorado = e.target.closest('.linkAnnotation a');
            if (!linkAncorado || e.defaultPrevented) return;

            const rawHref = (linkAncorado.getAttribute('href') || '').trim();
            if (!rawHref || rawHref === '#') {
                console.warn('⚠️ [PdfEngine] Link interno do PDF sem tratamento pelo PDF.js bloqueado por segurança.');
                e.preventDefault();
                return;
            }

            // Allowlist (Fail-Closed): só permite navegar sem preventDefault se abrir em nova aba
            // (protege a SPA inclusive quando mailto: abre webmail via registerProtocolHandler)
            try {
                const urlResolvida = new URL(linkAncorado.href, window.location.href);
                const protocolo = urlResolvida.protocol.toLowerCase();
                if (PROTOCOLOS_EXTERNOS_SEGUROS.has(protocolo) && linkAncorado.target === '_blank') {
                    return;
                }
            } catch {
                // URL malformada cai no bloqueio de segurança abaixo
            }

            console.warn('⚠️ [PdfEngine] Navegação não autorizada em link do PDF bloqueada para preservar a sessão:', rawHref);
            e.preventDefault();
        }, false); // Bubble phase: executa APÓS o handler nativo do PDF.js no elemento <a>
    }

    document.addEventListener('keydown', (e) => {
        if (!e.altKey || e.ctrlKey || e.metaKey || e.repeat) return;
        if (e.key !== 'PageUp' && e.key !== 'PageDown') return;
        if ((document.body.dataset.activeTab || 'leitura') !== 'leitura') return;
        if (!window.PdfEngine?.getPdfDoc?.()) return;

        const el = document.activeElement;
        if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;

        const modalAberto = (window.JurisBackdrop && window.JurisBackdrop.isOpen()) || Array.from(
            document.querySelectorAll('.crop-wizard-popup, .fechavel-por-esc, .text-edit-modal, #classification-popup, [role="dialog"], [role="alertdialog"], .safe-cut-backdrop')
        ).some(m => m.style.display === 'flex' || m.style.display === 'block' || m.classList.contains('is-active'));
        if (modalAberto) return;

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

window.toggleModoFoco = function(ativar) {
    const pdfWrapper = document.getElementById('pdf-wrapper');
    if (!pdfWrapper) return;
    if (ativar) pdfWrapper.classList.add('pdf-foco-ativo');
    else pdfWrapper.classList.remove('pdf-foco-ativo');
};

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
            ? 'Exportação Avançada para IA (Hub dos Embargos e Peças Gerais)'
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
    
    if (window.TopicsManager && typeof TopicsManager.atualizarEstadoFerramentasVolume === 'function') {
        TopicsManager.atualizarEstadoFerramentasVolume();
    } else {
        const btnTesoura = document.getElementById('btn-dividir-topico');
        if (btnTesoura) btnTesoura.disabled = !isAnotacoes;
    }
    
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
    const temPdfCarregado = Boolean(window.PdfEngine && PdfEngine.getPdfDoc());

    ['btn-ferramenta-recorte', 'btn-ferramenta-texto', 'btn-ferramenta-texto-composto', 'btn-novo-topico', 'btn-encerrar-sessao', 'btn-ferramenta-audio', 'btn-balanca-justica', 'btn-ferramenta-extrator', 'btn-visao-estruturada', 'btn-visao-minuta']
        .forEach(id => {
            const btn = document.getElementById(id);
            if (btn) btn.disabled = false;
        });

    // Botões dependentes de PDF carregado na viewport (evita ativação precoce durante a retomada)
    const btnAtualizarPdf = document.getElementById('btn-atualizar-pdf');
    if (btnAtualizarPdf) {
        btnAtualizarPdf.disabled = !temPdfCarregado;
    }

    const btnAnonimizar = document.getElementById('btn-ferramenta-anonimizar');
    if (btnAnonimizar) {
        btnAnonimizar.disabled = !temPdfCarregado;
    }

    if (window.PdfDrawingManager && typeof PdfDrawingManager.sincronizarEstadoUI === 'function') {
        PdfDrawingManager.sincronizarEstadoUI();
    } else {
        const btnDesenho = document.getElementById('btn-ferramenta-desenho');
        if (btnDesenho) btnDesenho.disabled = !temPdfCarregado;
    }
    
    if (window.ShortcutManager && document.getElementById('tab-leitura').classList.contains('active')) {
        window.ShortcutManager.toggleVisibility(true);
        window.ShortcutManager.updateUI();
    }
    if (window.PecaContextManager) {
        window.PecaContextManager.atualizarEstadoNavegacao(null, true);
    }

    if (window.TopicsManager && typeof TopicsManager.atualizarEstadoFerramentasVolume === 'function') {
        TopicsManager.atualizarEstadoFerramentasVolume();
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
    if (window.TimeTrackerManager) window.TimeTrackerManager.parar();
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
    if (window.GeneralPinsManager) window.GeneralPinsManager.reset();
    BackupManager.encerrar();
    if (window.PecaContextManager) window.PecaContextManager.reset();
    if (window.ContratoManager) {
        if (typeof window.ContratoManager.fecharModal === 'function') window.ContratoManager.fecharModal({ silencioso: true });
        if (typeof window.ContratoManager.setDados === 'function') window.ContratoManager.setDados(null);
        if (typeof window.ContratoManager.setConfronto === 'function') window.ContratoManager.setConfronto(null);
    }
    if (window.ShortcutManager) window.ShortcutManager.reset();
    if (window.FavoritosPanelManager) window.FavoritosPanelManager.reset();
    window.atualizarVisibilidadeBotaoExportar();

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
    document.getElementById('btn-exportar-topico').style.display = 'none';
    const currentPageEl = document.getElementById('current-page-display');
    const totalPageEl = document.getElementById('total-page-display');
    const badgePageEl = document.getElementById('btn-current-page-badge');
    if (currentPageEl) currentPageEl.textContent = '1';
    if (totalPageEl) totalPageEl.textContent = '?';
    if (badgePageEl) badgePageEl.title = 'Página sendo visualizada (clique para digitar uma página)';
    document.getElementById('pdf-upload').value = '';
    const updateUploadEl = document.getElementById('pdf-update-upload');
    if (updateUploadEl) updateUploadEl.value = '';

    // Limpeza de Estado do Cartucho do Número do Processo (Evitar State Leak)
    limparNumeroProcesso();
    if (window.AbaAnotacoesIndicator) window.AbaAnotacoesIndicator.reset();
    window._nomeArquivoSugerido = null; // Reseta nome do backup

    ['btn-ferramenta-recorte', 'btn-ferramenta-desenho', 'btn-ferramenta-texto', 'btn-ferramenta-texto-composto', 'btn-novo-topico', 'btn-encerrar-sessao', 'btn-ferramenta-audio', 'btn-ferramenta-anonimizar', 'btn-ferramenta-extrator', 'btn-visao-estruturada', 'btn-visao-minuta', 'btn-atualizar-pdf', 'btn-dividir-topico', 'btn-transitar-volumes']
        .forEach(id => {
            const el = document.getElementById(id);
            if (el) {
                el.disabled = true;
                el.classList.remove('confirmando', 'ativo');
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

        if (window.TextCaptureManager) TextCaptureManager.limpar(true, true);

        topicos      = pacote.dados;
        limparNumeroProcesso();
        modoRetomada = true;
        _sessaoPossuiAudio = pacote.metadata.possuiAudio ?? false;

        // Hook de Supressão: Limpa activeTabId residual para abrir sempre na primeira aba
        // da esquerda para a direita (topicos[topicos.length - 1], contrato visual pós-AbaDnD)
        if (window.TopicsManager) {
            if (typeof TopicsManager.resetVisibilidadeGlobais === 'function') {
                TopicsManager.resetVisibilidadeGlobais();
            }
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
        if (window.TopicsManager && typeof TopicsManager.resetVisibilidadeGlobais === 'function') {
            TopicsManager.resetVisibilidadeGlobais();
        }
        if (window.AbaAnotacoesIndicator) window.AbaAnotacoesIndicator.reset();
        BackupManager.encerrar();
        if (window.PecaContextManager) window.PecaContextManager.reset();
        if (window.ContratoManager) {
            if (typeof window.ContratoManager.fecharModal === 'function') window.ContratoManager.fecharModal({ silencioso: true });
            if (typeof window.ContratoManager.setDados === 'function') window.ContratoManager.setDados(null);
            if (typeof window.ContratoManager.setConfronto === 'function') window.ContratoManager.setConfronto(null);
        }
        if (window.ShortcutManager) window.ShortcutManager.reset();
        if (window.FavoritosPanelManager) window.FavoritosPanelManager.reset();
        limparNumeroProcesso();
        renderizarTopicos();
        window.atualizarVisibilidadeBotaoExportar();
        atualizarStatusBackup('Aguardando...');
    }

    const file = event.target.files[0];
    if (!file) return;
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
    if (!isPdf) {
        exibirToast('Selecione um arquivo PDF válido.', 'erro');
        event.target.value = '';
        return;
    }

    limparNumeroProcesso();
    window._nomeArquivoSugerido = file.name.replace(/\.[^/.]+$/, "").toLowerCase() + ".json";

    if (window.PdfEngine) {
        const modoCarga = modoRetomada ? 'retomada' : 'novo';
        await window.SplashScreenManager.showWithYield("Processando arquivo PDF...");
        try {
            console.log("[JURIS LOG] Iniciando leitura do PDF:", file.name);
            const resultado = await PdfEngine.carregarPDF(file, { modo: modoCarga });
            if (!resultado || !resultado.ok) {
                BackupManager.descartarAtualizacaoPdf();
            }
        } catch (err) {
            console.error("[JURIS LOG] Falha ao carregar PDF:", err);
            BackupManager.descartarAtualizacaoPdf();
            exibirToast('Erro inesperado ao processar o PDF.', 'erro');
        } finally {
            window.SplashScreenManager.hide();
        }
    }
}

/* ================================================
   GESTÃO DE TÓPICOS, ANOTAÇÕES E ACERVO (ED)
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

window.criarTopicoPrompt = function() {
    document.getElementById('input-tema-novo-topico').value = '';
    // Reseta para o primeiro radio selecionado
    document.querySelector('input[name="vicio_alegado_novo"][value="omissao"]').checked = true;

    const modalNovoTopico = document.getElementById('modal-novo-topico');
    if (modalNovoTopico) modalNovoTopico.style.display = 'flex';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.open({
            id: 'novo-topico',
            backdropEl: '#novo-topico-backdrop',
            modalEl: modalNovoTopico,
            onClose: () => window.fecharModalCriarTopico()
        });
    } else {
        const bk = document.getElementById('novo-topico-backdrop');
        if (bk) bk.style.display = 'block';
    }

    setTimeout(() => {
        document.getElementById('input-tema-novo-topico').focus();
    }, 100);
};

window.fecharModalCriarTopico = function() {
    const modalNovoTopico = document.getElementById('modal-novo-topico');
    if (modalNovoTopico) modalNovoTopico.style.display = 'none';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('novo-topico');
    } else {
        const bk = document.getElementById('novo-topico-backdrop');
        if (bk) bk.style.display = 'none';
    }
};

window.confirmarCriacaoTopico = function() {
    const radioVicio = document.querySelector('input[name="vicio_alegado_novo"]:checked');
    if (!radioVicio) {
        exibirToast('Selecione uma hipótese legal.', 'erro');
        return;
    }

    const vicioTipado = radioVicio.value; // Chave estruturada limpa (ex: pre_questionamento)
    
    const inputTema = document.getElementById('input-tema-novo-topico');
    const nomeEspecifico = inputTema.value.trim();
    if (!nomeEspecifico) {
        exibirToast('Por favor, defina o tema do embargo.', 'aviso');
        inputTema.focus();
        return;
    }

    // Formatação elegante usando a camada de normalização
    const vicioFormatadoVisivel = window.JurisUtils.formatarVicioED(vicioTipado);
    const nomeCompleto = `${vicioFormatadoVisivel.toUpperCase()} — ${nomeEspecifico}`;
    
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
    
    // Injeta a variável no "Cérebro" do Tópico (SSOT) + auto-vínculos de Peças Gerais
    topicos.push({ 
        id: novoTopicoId, 
        nome: nomeCompleto, 
        vicio: vicioTipado, 
        cor, 
        anotacoes: [],
        vinculosGerais: vinculosIniciais
    });

    fecharModalCriarTopico();

    // 1. Define o novo tópico como ativo e instrui o Scroll Guard a ir para o topo (y = 0)
    if (window.TopicsManager) {
        TopicsManager.setActiveTabId(novoTopicoId);
        if (typeof TopicsManager.suprimirProximaRestauracao === 'function') {
            TopicsManager.suprimirProximaRestauracao();
        }
    }

    // 2. Garante que o #history-container esteja visível (display: block) ANTES de medir/renderizar o DOM
    trocarAba('historico');

    // 3. Renderiza o fichário já focado no novo tópico e persiste o estado
    renderizarTopicos();
    
    if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
    
    exibirToast(`Análise de ${vicioFormatadoVisivel} iniciada.`, 'sucesso');
    
    if (typeof verificarAcervoEmSegundoPlano === 'function') {
        verificarAcervoEmSegundoPlano(nomeCompleto);
    }
    
    // Dispara o gatilho automático injetando o ID seguro para feedback visual instantâneo
    if (window.TimeTrackerManager && typeof window.TimeTrackerManager.handleNovoTopicoCriado === 'function') {
        window.TimeTrackerManager.handleNovoTopicoCriado(novoTopicoId);
    }
};

function renderizarTopicos() {
    TopicsManager.renderizarFichario(topicos);
    // [NOVO] Garante coerência visual após re-renderizações (ex: restauração de backup)
    if (window.atualizarStatusBotaoExtrator) window.atualizarStatusBotaoExtrator();
    
    // NOVO: Broadcast seguro enviando a variável EXPLICITAMENTE (Injeção de Dependência)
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

/* ================================================
   UTILITÁRIO DE INDEXAÇÃO FÍSICA VS VISUAL (CHECKPOINT-SAFE)
   ================================================ */
window.JurisIndexUtils = (function() {
    'use strict';

    function ehCheckpoint(anotacao) {
        return !!(anotacao && typeof anotacao.tipo === 'string' && anotacao.tipo.startsWith('checkpoint'));
    }

    function obterIndicesReaisValidos(anotacoes) {
        const indices = [];
        if (!Array.isArray(anotacoes)) return indices;
        for (let i = 0; i < anotacoes.length; i++) {
            if (!ehCheckpoint(anotacoes[i])) {
                indices.push(i);
            }
        }
        return indices;
    }

    function visualParaReal(anotacoes, numeroVisual) {
        const num = parseInt(numeroVisual, 10);
        if (isNaN(num) || num < 1) return -1;
        const validos = obterIndicesReaisValidos(anotacoes);
        return (num <= validos.length) ? validos[num - 1] : -1;
    }

    function realParaVisual(anotacoes, realIndex) {
        if (!Array.isArray(anotacoes) || realIndex < 0 || realIndex >= anotacoes.length) return 1;
        let contador = 0;
        for (let i = 0; i <= realIndex; i++) {
            if (!ehCheckpoint(anotacoes[i])) contador++;
        }
        return Math.max(1, contador);
    }

    function construirMapaVisual(anotacoes) {
        const mapa = new Map();
        if (!Array.isArray(anotacoes)) return mapa;
        let contador = 1;
        for (let i = 0; i < anotacoes.length; i++) {
            if (!ehCheckpoint(anotacoes[i])) {
                mapa.set(i, contador++);
            }
        }
        return mapa;
    }

    /**
     * Valida estritamente um número visual de grupo de ideia (inteiro positivo sem decimais/sinais)
     * e resolve para o índice real checkpoint-safe no array de anotações.
     */
    function resolverIndiceAgrupamento(anotacoes, valorBruto) {
        const validos = obterIndicesReaisValidos(anotacoes);
        const total = validos.length;
        const str = String(valorBruto ?? '').trim();

        if (!/^[1-9]\d*$/.test(str)) {
            return { valido: false, realIndex: -1, numeroVisual: null, total };
        }
        const num = Number(str);
        if (!Number.isSafeInteger(num) || num < 1 || num > total) {
            return { valido: false, realIndex: -1, numeroVisual: null, total };
        }
        return { valido: true, realIndex: validos[num - 1], numeroVisual: num, total };
    }

    return {
        ehCheckpoint,
        obterIndicesReaisValidos,
        visualParaReal,
        realParaVisual,
        construirMapaVisual,
        resolverIndiceAgrupamento
    };
})();

function identificarFaseMetodologica(docNome, docBase = null) {
    // 1. Busca O(1) via DocCatalog (prioriza docBase para documentos manuais)
    if (window.DocCatalog && typeof window.DocCatalog.resolver === 'function') {
        const conf = window.DocCatalog.resolver({ documento: docNome, docBase });
        if (conf) return conf.fase;
    } else if (Array.isArray(window.DOC_CONFIG)) {
        const buscar = (chave) => {
            if (!chave) return null;
            const upper = String(chave).trim().toUpperCase();
            return window.DOC_CONFIG.find(d => String(d.label || '').trim().toUpperCase() === upper) || null;
        };
        const conf = buscar(docBase) || buscar(docNome);
        if (conf) return conf.fase;
    }

    const alvo = docBase || docNome;
    if (!alvo) return 4;

    // 2. Fallback de Segurança e Retrocompatibilidade (Backups antigos — Semântica ED)
    const upper = String(alvo)
        .trim()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase();

    // Avalia LAUDO e DESPACHO antes de IMPUGNACAO/DECISAO para evitar falsos desvios de fase
    if (upper.includes('LAUDO') || upper.includes('DESPACHO')) return 4;
    // Decisões/Sentenças de Embargos são Fase 3 (vencem EMBARGOS e EMBARGOS A EXECUCAO)
    if (upper.includes('DECISAO DE EMBARGOS') || upper.includes('SENTENCA DE EMBARGOS')) return 3;
    // Fase 1 no ED: Escopo dos Embargos (inclui Embargos à Execução, Impugnação aos Cálculos e Contraminuta aos EDs)
    if (
        upper.includes('IMPUGNACAO AOS CALCULOS') ||
        upper.includes('EMBARGOS A EXECUCAO') ||
        upper.includes('CONTRAMINUTA AOS ED') ||
        (upper.includes('EMBARGOS') && !upper.includes('DECISAO') && !upper.includes('SENTENCA') && !upper.includes('IMPUGNACAO'))
    ) return 1;
    // Fase 2 no ED: Provocação Original (inclui Agravo/Contraminuta ao Agravo, RO, Impugnação à Sentença, Audiência de Instrução)
    if (
        upper.includes('AGRAVO') ||
        upper.includes('RECURSO') || upper.includes('CONTRARRAZOES') ||
        upper.includes('INICIAL') || upper.includes('CONTEST') ||
        upper.includes('RECONVEN') || upper.includes('RAZOES FINAIS') ||
        upper.includes('IMPUGNACAO') || upper.includes('TITULO') || upper.includes('CALCULOS') ||
        upper.includes('AUDIENCIA DE INSTRUCAO')
    ) return 2;
    if (upper.includes('CONTRAMINUTA')) return 1;
    if (upper.includes('SENTENCA') || upper.includes('ACORDAO') || upper.includes('DECISAO')) return 3;

    return 4;
}

/**
 * Exclui um marco de extração (suporta multi-trecho por segmento, ciente de polo no ED) e atualiza a UI.
 */
window.excluirMarcadorExtracao = function(
    topicoId, docTipo, fronteira, polo = 'Comum', onAfterDelete = null, segmento = null, ordemVisual = null
) {
    const poloNorm = (window.JurisPecas && typeof JurisPecas.normalizarPolo === 'function')
        ? JurisPecas.normalizarPolo(polo)
        : (polo || 'Comum');
    const fronteiraLabel = fronteira === 'inicio' ? 'INÍCIO' : 'FIM';
    const trechoNum = Number.isInteger(ordemVisual)
        ? ordemVisual
        : (Number.isInteger(segmento) && segmento > 1 ? segmento : null);
    const segLabel = Number.isInteger(trechoNum) ? ` (Trecho ${trechoNum})` : '';
    if (!confirm(`Deseja apagar o marcador de ${fronteiraLabel}${segLabel} deste documento?`)) return;

    const topico = topicos.find(t => t.id === topicoId);
    if (!topico || !topico.marcosExtracao) return;

    // Exclusão estrita via Identity Check Completo (docTipo + polo + segmento + fronteira)
    topico.marcosExtracao = topico.marcosExtracao.filter(m => {
        const mesmoAlvo = m.docTipo === docTipo && m.fronteira === fronteira && (m.polo || 'Comum') === poloNorm;
        if (!mesmoAlvo) return true;
        if (segmento === null || !Number.isInteger(segmento)) return false;
        return (m.segmento || 1) !== segmento;
    });

    if (window.JurisPecas && typeof JurisPecas.normalizarContinua === 'function') {
        JurisPecas.normalizarContinua(topico.marcosExtracao, docTipo, poloNorm);
    }

    if (window.GeneralPinsManager && typeof GeneralPinsManager.limparSugestaoSeCorresponder === 'function') {
        GeneralPinsManager.limparSugestaoSeCorresponder(topicoId, docTipo, poloNorm);
    }

    exibirToast(`Marcador de ${fronteiraLabel}${segLabel} excluído.`, 'sucesso');

    // Atualização em Cascata (Assíncrona + refresh in-place do Hub preservando JurisBackdrop)
    requestAnimationFrame(() => {
        if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
        if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
        if (window.atualizarStatusBotaoExtrator) window.atualizarStatusBotaoExtrator();
        if (typeof onAfterDelete === 'function') {
            onAfterDelete();
        } else if (window.ExportManager) {
            if (typeof window.ExportManager.atualizarPainelExportacao === 'function') {
                window.ExportManager.atualizarPainelExportacao();
            } else if (typeof window.ExportManager.abrirPainelExportacao === 'function') {
                window.ExportManager.abrirPainelExportacao();
            }
        }
    });
};

/**
 * Encerra a pausa (continua: true) de uma peça própria do tópico (ciente de polo) sem adicionar mais trechos.
 */
window.encerrarContinuacaoExtracao = function(topicoId, docTipo, polo = 'Comum', segmento = null) {
    const topico = topicos.find(t => t.id === topicoId);
    if (!topico || !Array.isArray(topico.marcosExtracao)) return;

    const poloNorm = (window.JurisPecas && typeof JurisPecas.normalizarPolo === 'function')
        ? JurisPecas.normalizarPolo(polo)
        : (polo || 'Comum');

    const fins = topico.marcosExtracao.filter(
        m => m.docTipo === docTipo && m.fronteira === 'fim' && (m.polo || 'Comum') === poloNorm
    );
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
        JurisPecas.normalizarContinua(topico.marcosExtracao, docTipo, poloNorm);
    }

    if (window.GeneralPinsManager && typeof GeneralPinsManager.limparSugestaoSeCorresponder === 'function') {
        GeneralPinsManager.limparSugestaoSeCorresponder(topicoId, docTipo, poloNorm);
    }

    const chaveAlvo = (window.JurisPecas && typeof JurisPecas.gerarChaveComposta === 'function')
        ? JurisPecas.gerarChaveComposta(docTipo, poloNorm)
        : `${docTipo}|${poloNorm}`;
    const parAtualizado = window.JurisPecas
        ? JurisPecas.agruparPares(topico.marcosExtracao).find(p => p.chave === chaveAlvo)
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
        if (window.ExportManager) {
            if (typeof window.ExportManager.atualizarPainelExportacao === 'function') {
                window.ExportManager.atualizarPainelExportacao();
            } else if (typeof window.ExportManager.abrirPainelExportacao === 'function') {
                window.ExportManager.abrirPainelExportacao();
            }
        }
    });
};

/**
 * Salva anotação como Nova Ideia ou agrupada em Ideia existente.
 * Compatível com chamadas posicionais legadas (ex.: AudioManager injetado no DOMContentLoaded)
 * e com objeto de opções no 7º parâmetro: { targetParentIndex, anchorPageOverride, vicioAlegado, docBase }.
 */
async function salvarAnotacao(
    tipo, conteudo, documento, polo, topicoId,
    comentario = '', targetOrOptions = null, anchorPageOverride = null, vicioAlegado = null
) {
    const isOptsObj = (targetOrOptions !== null && typeof targetOrOptions === 'object');
    const targetParentIndex = isOptsObj ? (targetOrOptions.targetParentIndex ?? null) : targetOrOptions;
    const resolvedAnchorPage = isOptsObj
        ? (targetOrOptions.anchorPageOverride ?? anchorPageOverride)
        : anchorPageOverride;
    const resolvedVicioAlegado = isOptsObj
        ? (targetOrOptions.vicioAlegado ?? vicioAlegado)
        : vicioAlegado;
    const docBase = (isOptsObj && typeof targetOrOptions.docBase === 'string' && targetOrOptions.docBase.trim())
        ? targetOrOptions.docBase.trim()
        : null;

    const capturedHighlights = (tipo === 'texto' || tipo === 'imagem') && _tempHighlightState.rects 
        ? structuredClone(_tempHighlightState.rects) : null;
    const capturedPagina = _tempHighlightState.paginaFisica;

    const topicoAlvo = topicos.find(t => t.id === topicoId);
    if (!topicoAlvo) return;

    const pageTarget = resolvedAnchorPage || (capturedPagina ? capturedPagina : (window.PdfEngine ? PdfEngine.getCurrentPage() : 1));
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
        let idxAlvo = parseInt(targetParentIndex, 10);
        let parentNode = topicoAlvo.anotacoes[idxAlvo];

        // GUARDRAIL DE INTEGRIDADE: Se o índice apontar acidentalmente para um checkpoint,
        // redireciona para o primeiro card probatório válido do volume.
        if (window.JurisIndexUtils.ehCheckpoint(parentNode)) {
            const validos = window.JurisIndexUtils.obterIndicesReaisValidos(topicoAlvo.anotacoes);
            if (validos.length > 0) {
                idxAlvo = validos[0];
                parentNode = topicoAlvo.anotacoes[idxAlvo];
            } else {
                parentNode = null;
            }
        }

        if (parentNode) {
            if (!parentNode.itensCorrelacionados) parentNode.itensCorrelacionados = [];
            parentNode.itensCorrelacionados.push(novaExtracao);
            const numVisual = window.JurisIndexUtils.realParaVisual(topicoAlvo.anotacoes, idxAlvo);
            exibirToast(`Item agrupado à Ideia ${numVisual}.`);
        } else {
            // Caso o volume só possua o checkpoint_entrada e nenhuma ideia ainda, cria como 1ª ideia
            if (resolvedVicioAlegado) {
                novaExtracao.vicio = resolvedVicioAlegado;
                if (!topicoAlvo.vicio) topicoAlvo.vicio = resolvedVicioAlegado;
            }
            novaExtracao.subAnotacoes = [];
            novaExtracao.itensCorrelacionados = [];
            const idxSaida = topicoAlvo.anotacoes.findIndex(a => a && a.tipo === 'checkpoint_saida');
            if (idxSaida !== -1) topicoAlvo.anotacoes.splice(idxSaida, 0, novaExtracao);
            else topicoAlvo.anotacoes.push(novaExtracao);
            exibirToast(`Anotação salva como Ideia 1 em "${topicoAlvo.nome}".`);
        }
    } else {
        // --- NOVA LÓGICA DE INJEÇÃO E PROPAGAÇÃO DO VÍCIO ---
        if (resolvedVicioAlegado) {
            novaExtracao.vicio = resolvedVicioAlegado; // Injeta no Card
            // Propaga para o Tópico (Base para o Dashboard de Maturidade)
            if (!topicoAlvo.vicio) topicoAlvo.vicio = resolvedVicioAlegado;
        }

        novaExtracao.subAnotacoes = [];
        novaExtracao.itensCorrelacionados = [];
        
        // Ajuste de Terminologia no Aviso de Pulo Metodológico (ignorando checkpoints)
        const temFase2 = topicoAlvo.anotacoes.some(a => 
            !window.JurisIndexUtils.ehCheckpoint(a) && identificarFaseMetodologica(a.documento, a.docBase) === 2
        );
        if (faseNova === 3 && !temFase2) {
            exibirToast("Atenção: Cadê a peça de provocação original (RO/Contestação) para validar o ED?", "aviso");
        } else {
            exibirToast(`Anotação salva em "${topicoAlvo.nome}".`);
        }

        // Insere a Nova Ideia sempre ao final da lista de ideias existentes
        // (respeitando apenas o limite de um eventual checkpoint_saida no rodapé)
        const idxSaida = topicoAlvo.anotacoes.findIndex(a => a && a.tipo === 'checkpoint_saida');
        const insertIndex = idxSaida !== -1 ? idxSaida : topicoAlvo.anotacoes.length;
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

document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || e.defaultPrevented || e.repeat || e.isComposing) return;

    // [GATE ED-2B] Descomentar a linha abaixo APENAS após aplicar os diffs dos 6 JS restantes
    // (ed_topics-manager, ed_document-views, ed_export-manager, ed_general-pins-manager,
    //  ed_balanca-manager e ed_thesis-guard):
    // if (window.JurisBackdrop) return;

    const modalBalanca = document.getElementById('balanca-painel');
    // Se a balança estiver aberta, delega o fechamento com salvamento seguro
    if (modalBalanca && modalBalanca.style.display === 'flex') {
        e.preventDefault();
        if (window.BalancaManager) window.BalancaManager.fecharPainel();
        return;
    }

    const modalFiltro = document.getElementById('modal-filtro-repeticao');
    if (modalFiltro && modalFiltro.style.display === 'block' && window.ExportManager?.fecharModalFiltro) {
        e.preventDefault();
        ExportManager.fecharModalFiltro();
        return;
    }

    const modalGeral = document.getElementById('modal-extrator-geral');
    if (modalGeral && modalGeral.style.display === 'flex' && window.GeneralPinsManager) {
        e.preventDefault();
        GeneralPinsManager.fecharModal();
        return;
    }

    let fechouModal = false;

    // Delegação genérica para modais ainda pendentes do Lote ED-2B
    const modaisFechaveis = document.querySelectorAll('.fechavel-por-esc');
    modaisFechaveis.forEach(modal => {
        if (modal.style.display === 'flex' || modal.style.display === 'block' || modal.classList.contains('is-active') || (modal.previousElementSibling && modal.previousElementSibling.classList.contains('is-active'))) {
            if (modal.id === 'outline-view-modal' && window.OutlineViewManager) { OutlineViewManager.fechar(); fechouModal = true; }
            if (modal.id === 'minuta-view-modal' && window.MinutaViewManager) { MinutaViewManager.fechar(); fechouModal = true; }
            if (modal.id === 'modal-notas-ocultas' && window.TopicsManager) { TopicsManager.fecharModalNotasOcultas(); fechouModal = true; }
            if (modal.id === 'modal-predivisao' && window.TopicsManager) { TopicsManager.fecharModalPreDivisao(); fechouModal = true; }
            if (modal.id === 'modal-transitar-volumes' && window.TopicsManager) { TopicsManager.fecharModalTransitarVolumes(); fechouModal = true; }
            if (modal.id === 'modal-excluir-volume' && window.TopicsManager) { TopicsManager.fecharModalExcluirVolume(); fechouModal = true; }
            if (modal.id === 'modal-redirecionar-nos-tese' && window.ThesisGuard) { ThesisGuard.desfazerOperacao(); fechouModal = true; }
        }
    });

    if (fechouModal) e.preventDefault();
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

function abrirModalGerenciarAbas() {
    document.getElementById('juris-menu').style.display = 'none';
    const container = document.getElementById('lista-abas-gerenciador');
    container.innerHTML = '';

    // Atualiza barra condicional de reversão da última exclusão de volume
    const barraReversao = document.getElementById('barra-reversao-exclusao-volume');
    const textoReversao = document.getElementById('texto-reversao-exclusao-volume');
    const infoReversao = window.TopicsManager?.obterInfoReversaoExclusaoVolume?.() || null;
    if (barraReversao) {
        barraReversao.hidden = !infoReversao;
        if (infoReversao && textoReversao) {
            textoReversao.textContent = `Volume "${infoReversao.nomeExcluido}" excluído recentemente.`;
        }
    }

    if (topicos.length === 0) {
        container.innerHTML = '<p class="popup-label" style="text-align:center;">Nenhuma aba criada.</p>';
    } else {
        let htmlAcumulado = '';
        topicos.forEach((t, index) => {
            const nomeSeguro = TopicsManager.escaparHTML(t.nome);
            const statusVol = window.TopicsManager?.obterStatusExclusaoVolume?.(t.id) || null;

            let badgeVolumeHtml = '';
            let btnExcluirHtml = '';

            if (statusVol && statusVol.ehFamiliaVolumes) {
                const romanoVol = TopicsManager.toRoman(statusVol.numeroVolume);
                const pillMod = statusVol.podeExcluirVolume ? ' aba-manager-volume-pill--last' : '';
                const pillTexto = statusVol.podeExcluirVolume
                    ? `Vol. ${romanoVol} · Último`
                    : `Vol. ${romanoVol}`;
                badgeVolumeHtml = `<span class="aba-manager-volume-pill${pillMod}">${pillTexto}</span>`;
            }

            if (statusVol && statusVol.bloqueado) {
                const motivoSeguro = TopicsManager.escaparHTML(statusVol.motivoBloqueio);
                btnExcluirHtml = `
                    <button class="ann-action-btn ann-action-delete is-locked-volume"
                            aria-disabled="true"
                            title="${motivoSeguro}"
                            onclick="solicitarExclusaoAba(this, '${t.id}')">
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                            <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
                            <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
                        </svg>
                    </button>`;
            } else {
                const titleExcluir = (statusVol && statusVol.podeExcluirVolume)
                    ? 'Excluir último volume (permite resgatar grupos de ideias e diretrizes)'
                    : 'Excluir Aba';
                btnExcluirHtml = `
                    <button class="ann-action-btn ann-action-delete"
                            title="${titleExcluir}"
                            onclick="solicitarExclusaoAba(this, '${t.id}')">
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                            <polyline points="3 6 5 6 21 6"></polyline>
                            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                        </svg>
                    </button>`;
            }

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
                        <span style="color:#ccc; margin-right:2px; font-size:1.1rem; flex-shrink:0;">⋮⋮</span>
                        <span class="aba-manager-nome-text">${nomeSeguro}</span>
                        ${badgeVolumeHtml}
                    </span>
                    <div class="aba-manager-actions">
                        <button class="ann-action-btn" title="Editar Nome" onclick="renomearAba('${t.id}')">
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
                        </button>
                        ${btnExcluirHtml}
                    </div>
                </div>`;
        });
        container.innerHTML = htmlAcumulado;
    }

    const modalAbas = document.getElementById('modal-gerenciar-abas');
    if (modalAbas) modalAbas.style.display = 'flex';
    if (window.JurisBackdrop) {
        window.JurisBackdrop.open({
            id: 'gerenciar-abas',
            backdropEl: '#abas-modal-backdrop',
            modalEl: modalAbas,
            initialFocus: 'modal',
            returnFocusEl: document.querySelector('.sidebar-logo-container') || undefined,
            onClose: (ctx) => fecharModalGerenciarAbas(ctx)
        });
    } else {
        const bk = document.getElementById('abas-modal-backdrop');
        if (bk) bk.style.display = 'block';
    }
}

function fecharModalGerenciarAbas(ctx = {}) {
    const modalAbas = document.getElementById('modal-gerenciar-abas');
    if (modalAbas) modalAbas.style.display = 'none';
    const restoreFocus = (ctx && !(ctx instanceof Event) && ctx.restoreFocus !== undefined)
        ? ctx.restoreFocus
        : !ctx?.force;
    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('gerenciar-abas', { restoreFocus });
    } else {
        const bk = document.getElementById('abas-modal-backdrop');
        if (bk) bk.style.display = 'none';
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
        abrirModalGerenciarAbas(); 
        exibirToast('Aba renomeada com sucesso!', 'sucesso');
    }
}

function solicitarExclusaoAba(btnEl, id) {
    const topicoAlvo = topicos.find(t => t.id === id);
    if (!topicoAlvo) return;

    const statusVol = (typeof window.TopicsManager?.obterStatusExclusaoVolume === 'function')
        ? window.TopicsManager.obterStatusExclusaoVolume(id)
        : null;

    // Fail-closed: se TopicsManager não respondeu e há indícios de volume, aborta em segurança
    const temIndicioVolume = Boolean(
        topicoAlvo.volumeData ||
        (Array.isArray(topicoAlvo.anotacoes) && topicoAlvo.anotacoes.some(a => a && typeof a.tipo === 'string' && a.tipo.startsWith('checkpoint')))
    );
    if (!statusVol && temIndicioVolume) {
        exibirToast('Não foi possível verificar a cadeia de volumes. Recarregue a página antes de excluir esta aba.', 'erro');
        return;
    }

    // Bloqueio LIFO: volumes iniciais ou intermediários não podem ser excluídos
    if (statusVol && statusVol.bloqueado) {
        exibirToast(statusVol.motivoBloqueio, 'aviso');
        return;
    }

    // Último volume da série: aciona modal de reversão/resgate
    if (statusVol && statusVol.podeExcluirVolume) {
        window.TopicsManager.abrirModalExcluirVolume(id);
        return;
    }

    // Tópico simples (fora de série de volumes): mantém confirmação em 2 cliques
    if (btnEl.dataset.confirming === "true") {
        if (window.TopicsManager && TopicsManager.getActiveTabId() === id) {
            if (window.TimeTrackerManager && typeof window.TimeTrackerManager.tratarExclusaoAba === 'function') {
                window.TimeTrackerManager.tratarExclusaoAba();
            }
        }

        // Proteção defensiva mantida: religa eventual anteriorId legado antes de remover
        const ancestralHerdado = topicoAlvo.volumeData?.anteriorId || null;
        topicos.forEach(t => {
            if (t.volumeData && t.volumeData.anteriorId === id) {
                t.volumeData.anteriorId = ancestralHerdado;
            }
        });

        const idxRemover = topicos.findIndex(t => t.id === id);
        if (idxRemover !== -1) topicos.splice(idxRemover, 1);

        if (window.PdfDrawingManager && typeof PdfDrawingManager.removerTopico === 'function') {
            PdfDrawingManager.removerTopico(id);
        }
        renderizarTopicos();
        salvarBackupAutomatico();
        if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
        abrirModalGerenciarAbas();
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
    const modalAjuda = document.getElementById('modal-ajuda-intencoes');
    if (modalAjuda) modalAjuda.style.display = 'flex';
    if (window.JurisBackdrop) {
        window.JurisBackdrop.open({
            id: 'ajuda-intencoes',
            backdropEl: '#ajuda-modal-backdrop',
            modalEl: modalAjuda,
            onClose: (ctx) => fecharModalAjuda(ctx)
        });
    } else {
        const bk = document.getElementById('ajuda-modal-backdrop');
        if (bk) bk.style.display = 'block';
    }
}

function fecharModalAjuda(ctx = {}) {
    const modalAjuda = document.getElementById('modal-ajuda-intencoes');
    if (modalAjuda) modalAjuda.style.display = 'none';
    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('ajuda-intencoes', { restoreFocus: !ctx?.force });
    } else {
        const bk = document.getElementById('ajuda-modal-backdrop');
        if (bk) bk.style.display = 'none';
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
        if (typeof abrirModalGerenciarAbas === 'function') abrirModalGerenciarAbas(); 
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
        const temDesenhosNaSessao = Boolean(window.PdfDrawingManager && PdfDrawingManager.temDesenhos());
        const temTarjasNaSessao = Boolean(window.RedactionManager && RedactionManager.temAnonimizacoes());
        if (window.PdfEngine && window.PdfEngine.getPdfDoc && PdfEngine.getPdfDoc() && (topicos.length > 0 || temDesenhosNaSessao || temTarjasNaSessao)) {
            console.log("[JURIS LOG ED] Retornou à aba. Reconstruindo contexto das páginas na viewport...");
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
function abrirModalAtivarBackup() {
    const modal = document.getElementById('modal-ativar-backup');
    if (modal) modal.style.display = 'flex';
    if (window.JurisBackdrop) {
        window.JurisBackdrop.open({
            id: 'ativar-backup',
            backdropEl: '#backup-modal-backdrop',
            modalEl: modal,
            closeOnBackdropClick: false,
            closeOnEsc: false,
            initialFocus: '#modal-ativar-backup button',
            onClose: (ctx) => {
                if (ctx?.force) fecharModalAtivarBackup(ctx);
            }
        });
    } else {
        const bk = document.getElementById('backup-modal-backdrop');
        if (bk) bk.style.display = 'block';
    }
}

function fecharModalAtivarBackup(ctx = {}) {
    const modal = document.getElementById('modal-ativar-backup');
    if (modal) modal.style.display = 'none';
    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('ativar-backup', { restoreFocus: !ctx?.force });
    } else {
        const bk = document.getElementById('backup-modal-backdrop');
        if (bk) bk.style.display = 'none';
    }
}

async function acionarCriacaoBackup(customNameSuffix = null) {
    console.log("[JURIS LOG] Usuário clicou em criar backup. Iniciando FileSystem API...");
    
    try {
        // Manipulação limpa de string, sem tocar no DOM
        let sugestaoNome = window._nomeArquivoSugerido || 'backup_processo.json';
        if (customNameSuffix) {
            sugestaoNome = sugestaoNome.replace('.json', `${customNameSuffix}.json`);
        }

        const handle = await window.showSaveFilePicker({
            suggestedName: sugestaoNome,
            types: [{ description: 'Arquivo de Backup Juris Notes', accept: { 'application/json': ['.json'] } }]
        });
        
        console.log("[JURIS LOG] Permissão concedida pelo usuário. Handle capturado.");
        
        BackupManager.setFileHandle(handle);
        atualizarStatusBackup('Sessão Ativa ✓', true);
        sessionStorage.setItem('juris_active_session', 'true');
        
        await salvarBackupAutomatico();
        
        // Fechamento de modal genérico (caso o usuário tenha acionado do modal inicial)
        fecharModalAtivarBackup();
        
        exibirToast('Backup ancorado! Salvamento automático ativado.', 'sucesso');
        
    } catch (err) {
        console.error("[JURIS LOG FATAL] Falha ao criar arquivo de backup:", err);
        
        if (err.name === 'AbortError') {
            console.log("[JURIS LOG] O usuário cancelou a janela de salvar.");
            exibirToast('Operação cancelada.', 'aviso');
            throw err; // Relança o erro para o TopicsManager saber que falhou
        } else if (err.name === 'SecurityError' || err.name === 'NotAllowedError') {
            exibirToast('O navegador bloqueou a gravação. Verifique as permissões de download.', 'erro');
            throw err;
        } else {
            exibirToast('Erro desconhecido ao tentar criar o arquivo.', 'erro');
            throw err;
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
        
        const savedState = localStorage.getItem('juris_auto_timer_ed');
        isAutoMode = savedState === 'true';

        const toggleEl = document.getElementById('toggle-auto-cronometro');
        if (toggleEl) {
            toggleEl.checked = isAutoMode;
            toggleEl.addEventListener('change', (e) => {
                isAutoMode = e.target.checked;
                localStorage.setItem('juris_auto_timer_ed', isAutoMode);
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
        if (modal) modal.style.display = 'block';

        const svgIcon = isRodando
            ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:18px; height:18px; margin-right:6px; vertical-align:middle;"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>'
            : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:18px; height:18px; margin-right:6px; vertical-align:middle;"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>';

        document.getElementById('tracker-modal-title').innerHTML = `${svgIcon} ${isRodando ? 'Pausar / Encerrar' : 'Iniciar Contagem'}`;
        document.getElementById('tracker-start-step').style.display = isRodando ? 'none' : 'block';
        document.getElementById('tracker-stop-step').style.display = isRodando ? 'block' : 'none';

        if (window.JurisBackdrop) {
            window.JurisBackdrop.open({
                id: 'tracker-config',
                backdropEl: '#modal-tracker-backdrop',
                modalEl: modal,
                onClose: (ctx) => fecharModal(ctx)
            });
        } else {
            const bk = document.getElementById('modal-tracker-backdrop');
            if (bk) bk.style.display = 'block';
        }
    }

    function fecharModal(ctx = {}) {
        const modal = document.getElementById('modal-tracker-config');
        if (modal) modal.style.display = 'none';
        if (window.JurisBackdrop) {
            window.JurisBackdrop.close('tracker-config', { restoreFocus: !ctx?.force });
        } else {
            const bk = document.getElementById('modal-tracker-backdrop');
            if (bk) bk.style.display = 'none';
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
        init, toggleVisibility, handleClick, fecharModal, iniciar, parar, 
        sincronizarCor, handleNovoTopicoCriado, tratarExclusaoAba 
    };
})();

/* ================================================
   Validador de Estado do Extrator (Escopo: Tópico Ativo + Vínculos Gerais — ED)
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

    // Exige estritamente Decisão Embargada ('decisao') + Inteiro Teor dos Embargos ('embargos')
    // Contraminuta, Contrarrazões, Laudo e peças custom_* não disparam falso positivo
    const hasDecisaoCompleta = efetivos.some(p => p.categoria === 'decisao' && p.completa && !p.invalida);
    const hasEmbargosCompleto = efetivos.some(p => p.categoria === 'embargos' && p.completa && !p.invalida);

    if (hasDecisaoCompleta && hasEmbargosCompleto) {
        btn.classList.add('extrator-completo');
        btn.title = 'Contexto Completo! (Decisão Embargada e Embargos mapeados)';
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
        // Variável 'topicos' é acessada do escopo global do ed_app-core.js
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
        const modal = document.getElementById('modal-tarefas');
        if (!modal) return;

        modal.style.display = 'flex';
        if (window.JurisBackdrop) {
            window.JurisBackdrop.open({
                id: 'tarefas',
                backdropEl: '#tarefas-modal-backdrop',
                modalEl: modal,
                onClose: (ctx) => fecharModal(ctx)
            });
        } else {
            const backdrop = document.getElementById('tarefas-modal-backdrop');
            if (backdrop) backdrop.style.display = 'block';
        }

        await RenderCycle.awaitNextFrame();

        atualizarBadge();
        const lista = document.getElementById('native-obs-list');
        if (lista) lista.scrollTop = 0;
    }

    function fecharModal(ctx = {}) {
        const modal = document.getElementById('modal-tarefas');
        if (modal) modal.style.display = 'none';

        if (window.JurisBackdrop) {
            window.JurisBackdrop.close('tarefas', { restoreFocus: !ctx?.force });
        } else {
            const backdrop = document.getElementById('tarefas-modal-backdrop');
            if (backdrop) backdrop.style.display = 'none';
        }

        atualizarBadge();
        if (!ctx?.force && typeof salvarBackupAutomatico === 'function') {
            salvarBackupAutomatico();
        }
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

        document.querySelectorAll('.obs-topic-selector-menu').forEach(m => m.remove());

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

        if (selectorArmTimer) clearTimeout(selectorArmTimer);
        selectorArmTimer = setTimeout(() => {
            const closeFn = () => {
                menu.remove();
                document.removeEventListener('click', closeFn);
            };
            document.addEventListener('click', closeFn);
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
        menu.remove();
        if(typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
    }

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

    function sinalizarTarefasPendentes() {
        const container = document.getElementById('native-obs-list');
        if (!container) return;
        
        const pendentes = container.querySelectorAll('input[type="checkbox"]:not(:checked)').length;
        
        if (pendentes > 0) {
            if (typeof exibirToast === 'function') {
                exibirToast(`Aviso: Existem ${pendentes} tarefa(s) pendente(s) no seu painel.`, 'aviso');
            }
            
            const btn = document.getElementById('btn-lembretes-tarefa');
            if (btn) {
                // 1. Limpa qualquer timer anterior (Previne Race Condition de múltiplos cliques)
                clearTimeout(btn._pulseTimer);
                
                // 2. Força o navegador a recalcular o layout (Reset da animação)
                btn.classList.remove('alerta-pulsante');
                void btn.offsetWidth; 
                
                // 3. Aplica a classe que dispara o @keyframes
                btn.classList.add('alerta-pulsante');
                
                // 4. Remove a classe após 1.9s (Duração: 0.6s * 3 pulsos = 1800ms + folga)
                btn._pulseTimer = setTimeout(() => {
                    btn.classList.remove('alerta-pulsante');
                }, 1900);
            }
        }
    }

    function reatribuirTopico(origemId, destinoId, destinoCor) {
        const container = document.getElementById('native-obs-list');
        if (!container || !origemId || !destinoId) return 0;

        let atualizadas = 0;
        container.querySelectorAll('.topic-circle-indicator').forEach(ind => {
            if (ind.dataset.topicId !== origemId) return;
            ind.dataset.topicId = destinoId;
            if (destinoCor) {
                ind.style.backgroundColor = destinoCor;
                ind.style.border = '2px solid transparent';
                ind.style.boxShadow = `0 0 6px ${destinoCor}40`;
            }
            atualizadas++;
        });
        return atualizadas;
    }

    return {
        abrirModal, fecharModal, adicionarTarefa, toggleConcluido, atualizarBadge,
        abrirSeletorTemas, getTarefasState, setTarefasState, sinalizarTarefasPendentes,
        reatribuirTopico
    };
})();

/* ================================================
   PATCH: INTERCEPTOR DO GERADOR DE CONTEXTO (ED)
   (Acoplamento seguro via Monkey Patch)
   ================================================ */
document.addEventListener("DOMContentLoaded", () => {
    if (typeof window.abrirModalGeradorContexto === 'function') {
        const originalAbrirModalGeradorContexto = window.abrirModalGeradorContexto;
        
        window.abrirModalGeradorContexto = function() {
            if (typeof window.verificarSegurancaLGPDExportacao === 'function' && !window.verificarSegurancaLGPDExportacao()) {
                return false;
            }
            const exportacaoOcupada = Boolean(window.ExportManager?.isExporting?.());

            // Executa a função original preservando o retorno da Promise
            const resultado = originalAbrirModalGeradorContexto.apply(this, arguments);
            if (exportacaoOcupada) return resultado;

            // Guardrail: Alerta se houver notas ocultas pendentes de revisão no processo
            if (window.TopicsManager && typeof TopicsManager.sinalizarNotasOcultasPendentes === 'function') {
                TopicsManager.sinalizarNotasOcultasPendentes();
            }

            // Injeta a lógica de UX do Selo de Continuidade
            if (typeof TopicsManager !== 'undefined') {
                const activeTabId = TopicsManager.getActiveTabId();
                const topico = topicos.find(t => t.id === activeTabId);
                const banner = document.getElementById('banner-continuacao-ia');
                const spanVol = document.getElementById('span-vol-atual');

                if (banner && spanVol) {
                    banner.classList.remove('is-active'); 
                    if (topico && topico.volumeData && topico.volumeData.sequencia > 1) {
                        spanVol.textContent = TopicsManager.toRoman(topico.volumeData.sequencia);
                        
                        requestAnimationFrame(() => {
                            banner.classList.add('is-active');
                        });
                    }
                }
            }

            return resultado;
        };
    }
});

/* ================================================
   GOVERNANÇA DE ATUALIZAÇÃO DE PDF (RETORNO DE DILIGÊNCIA & HOT-SWAP - ED)
   ================================================ */

/**
 * Calcula a maior página física referenciada em todas as anotações, grifos,
 * alfinetes de extração da IA e atalhos flutuantes da sessão.
 * @returns {number} Maior página referenciada (0 se nenhuma)
 */
function _calcularMaiorPaginaReferenciada() {
    let maior = 0;
    const registrar = (p) => {
        const num = parseInt(p, 10);
        if (!isNaN(num) && num > maior) maior = num;
    };

    if (Array.isArray(topicos)) {
        topicos.forEach(topico => {
            const inspecionarItens = (itens) => {
                if (!Array.isArray(itens)) return;
                itens.forEach(item => {
                    if (!item) return;
                    registrar(item.paginaFisica);
                    if (Array.isArray(item.highlightRects)) {
                        item.highlightRects.forEach(r => registrar(r?.page));
                    }
                    if (Array.isArray(item.itensCorrelacionados)) {
                        inspecionarItens(item.itensCorrelacionados);
                    }
                });
            };
            inspecionarItens(topico.anotacoes);

            if (Array.isArray(topico.marcosExtracao)) {
                topico.marcosExtracao.forEach(m => registrar(m?.pagina));
            }
        });
    }

    if (window.GeneralPinsManager && typeof window.GeneralPinsManager.getMarcos === 'function') {
        window.GeneralPinsManager.getMarcos().forEach(m => registrar(m?.pagina));
    }

    if (window.ShortcutManager && typeof window.ShortcutManager.getState === 'function') {
        const atalhos = window.ShortcutManager.getState() || {};
        Object.values(atalhos).forEach(val => {
            if (typeof val === 'number') registrar(val);
            else if (val && typeof val === 'object') registrar(val.page);
        });
    }

    if (window.FavoritosPanelManager && typeof window.FavoritosPanelManager.getState === 'function') {
        window.FavoritosPanelManager.getState().forEach(item => registrar(item?.page));
    }

    if (window.PdfDrawingManager && typeof window.PdfDrawingManager.getMaiorPaginaComDesenho === 'function') {
        registrar(window.PdfDrawingManager.getMaiorPaginaComDesenho());
    }

    if (window.RedactionManager && typeof window.RedactionManager.getMaiorPaginaComTarja === 'function') {
        registrar(window.RedactionManager.getMaiorPaginaComTarja());
    }

    return maior;
}

/**
 * Decide de forma assistida se um PDF divergente (Retomada ou Hot-Swap) pode ser aceito.
 * Executa validações de piso de páginas, identidade CNJ da capa e impressão digital
 * da antiga última página (detecção de Page Shift no meio do processo).
 */
async function resolverDivergenciaPdf({
    hash,
    coincide,
    numPaginas,
    nomeArquivo,
    numeroCnj,
    novaUltimaPaginaHash,
    inspecionarHashPagina,
    modo
}) {
    const meta = BackupManager.getMetadadosPdf();
    const maiorPaginaRef = _calcularMaiorPaginaReferenciada();
    const paginasAnteriores = meta.pdfNumPaginas || 0;
    const pisoMinimoPaginas = Math.max(maiorPaginaRef, paginasAnteriores);

    // Oculta a Splash Screen antes de qualquer diálogo modal para dar contexto visual ao assistente
    if (window.SplashScreenManager) {
        window.SplashScreenManager.hide();
    }
    if (window.RenderCycle && typeof window.RenderCycle.awaitNextFrame === 'function') {
        await window.RenderCycle.awaitNextFrame();
    }

    // 1. BLOQUEIO RÍGIDO: O novo PDF tem menos páginas do que o processo anterior ou do que as anotações feitas
    if (pisoMinimoPaginas > 0 && numPaginas < pisoMinimoPaginas) {
        const detalhePiso = paginasAnteriores > 0
            ? `o PDF anterior possuía ${paginasAnteriores} página(s)`
            : `existem anotações/atalhos ancorados até a folha ${maiorPaginaRef}`;

        exibirToast(`Bloqueado: o PDF selecionado tem apenas ${numPaginas} pág(s), menos que o mínimo exigido (${pisoMinimoPaginas}).`, 'erro');
        alert(
            "⛔ ATUALIZAÇÃO DE PDF BLOQUEADA POR SEGURANÇA ⛔\n\n" +
            `O arquivo selecionado ("${nomeArquivo}") possui apenas ${numPaginas} página(s), mas ${detalhePiso}.\n\n` +
            "Para proteger suas marcações contra perda de referência, o Juris Notes não permite substituir o processo por um PDF menor.\n\n" +
            "Selecione o PDF integral e atualizado do processo."
        );
        return false;
    }

    // 2. Caso o usuário tenha acionado o botão de Hot-Swap com exatamente o mesmo PDF já aberto
    if (coincide && modo === 'substituicao') {
        const recarregarMesmo = confirm(
            "ℹ️ MESMO ARQUIVO PDF DETECTADO\n\n" +
            "O arquivo selecionado possui exatamente a mesma assinatura digital (SHA-256) do PDF que já está na sessão.\n\n" +
            "Deseja recarregá-lo mesmo assim?"
        );
        if (recarregarMesmo && window.SplashScreenManager) {
            await window.SplashScreenManager.showWithYield("Recarregando PDF...");
        }
        return recarregarMesmo;
    }

    // 3. Verificação matemática de Page Shift (compara a antiga última página N dentro do novo PDF)
    let alertaPageShift = "";
    if (paginasAnteriores > 0 && meta.ultimaPaginaHash && typeof inspecionarHashPagina === 'function') {
        try {
            const hashMesmaPaginaNoNovoPdf = await inspecionarHashPagina(paginasAnteriores);
            if (hashMesmaPaginaNoNovoPdf && hashMesmaPaginaNoNovoPdf !== meta.ultimaPaginaHash) {
                alertaPageShift =
                    "\n🚨 ALERTA DE DESLOCAMENTO DE PÁGINAS (PAGE SHIFT):\n" +
                    `O conteúdo da página ${paginasAnteriores} (que era a última página do PDF anterior) MUDOU neste novo arquivo!\n` +
                    "Isso indica que páginas foram inseridas ou removidas NO MEIO do processo, o que tirará seus grifos do lugar.\n";
            } else if (hashMesmaPaginaNoNovoPdf && hashMesmaPaginaNoNovoPdf === meta.ultimaPaginaHash) {
                alertaPageShift =
                    `\n✅ Verificação de Integridade: A página ${paginasAnteriores} permanece idêntica (novas folhas anexadas ao final).\n`;
            }
        } catch (e) {
            console.warn("[Juris Notes ED] Não foi possível comparar o hash da última página antiga:", e);
        }
    }

    // 4. Verificação de identidade do processo (CNJ da capa e nome do arquivo)
    let alertaIdentidade = "";
    if (meta.processoCnj && numeroCnj && meta.processoCnj !== numeroCnj) {
        alertaIdentidade =
            "\n⚠️ ATENÇÃO — NÚMERO DO PROCESSO DIVERGENTE NA CAPA:\n" +
            `• Processo registrado no Backup: ${meta.processoCnj}\n` +
            `• Processo identificado no novo PDF: ${numeroCnj}\n` +
            "Verifique se você não selecionou o PDF de outro processo por engano!\n";
    } else if (!meta.processoCnj && meta.processoId) {
        const novoId = String(nomeArquivo || '').replace(/\.[^/.]+$/, '').toLowerCase();
        if (novoId && meta.processoId !== novoId) {
            alertaIdentidade =
                `\n• Arquivo original: ${meta.processoId}.pdf\n` +
                `• Novo arquivo: ${nomeArquivo}\n`;
        }
    }

    // 5. Resumo quantitativo de páginas (Antes -> Agora)
    let resumoPaginas = "";
    if (paginasAnteriores > 0) {
        const delta = numPaginas - paginasAnteriores;
        const deltaTexto = delta > 0 ? `+${delta} nova(s) página(s)` : "mesma quantidade de páginas";
        resumoPaginas = `\n📄 Páginas: Antes ${paginasAnteriores} págs. ➔ Agora ${numPaginas} págs. (${deltaTexto}).`;
    } else {
        resumoPaginas = `\n📄 Total do novo PDF: ${numPaginas} página(s)` +
                        (maiorPaginaRef > 0 ? ` (última folha anotada: pág. ${maiorPaginaRef}).` : ".");
    }

    const tituloModal = modo === 'substituicao'
        ? "⚠️ ATUALIZAR PDF DA SESSÃO ATUAL (RETORNO DE DILIGÊNCIA) ⚠️"
        : "⚠️ PDF ATUALIZADO DETECTADO (RETORNO DE DILIGÊNCIA) ⚠️";

    const msgConfirmacao =
        `${tituloModal}\n` +
        resumoPaginas +
        alertaIdentidade +
        alertaPageShift +
        "\n\nREGRA VITAL: O Juris Notes preserva todas as suas anotações quando os novos documentos (ex: Retorno de Diligência) são juntados EXCLUSIVAMENTE AO FINAL do processo.\n\n" +
        "Deseja aceitar este novo PDF e atualizar a assinatura digital da sessão?";

    if (confirm(msgConfirmacao)) {
        BackupManager.prepararAtualizacaoPdf({
            hash,
            numPaginas,
            processoCnj: numeroCnj,
            ultimaPaginaHash: novaUltimaPaginaHash
        });
        if (window.SplashScreenManager) {
            await window.SplashScreenManager.showWithYield("Sincronizando novo PDF...");
        }
        return true;
    }

    BackupManager.descartarAtualizacaoPdf();
    return false;
}

/**
 * Substitui o PDF durante uma sessão ativa (Hot-Swap) mantendo todas as anotações
 * e restaurando silenciosamente a página de leitura atual.
 */
window.substituirPdfSessaoAtiva = async function(event) {
    const inputEl = event.target;
    const file = inputEl?.files?.[0];
    if (!file) return;

    if (!window.PdfEngine || !PdfEngine.getPdfDoc()) {
        exibirToast('Carregue o PDF do processo antes de usar a atualização.', 'aviso');
        inputEl.value = '';
        return;
    }

    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
    if (!isPdf) {
        exibirToast('Selecione um arquivo PDF válido (.pdf).', 'erro');
        inputEl.value = '';
        return;
    }

    // Fecha popups ou overlays abertos antes de iniciar a transição
    if (window.PdfDrawingManager && PdfDrawingManager.isAtivo()) {
        PdfDrawingManager.desativar();
    }
    if (window.RedactionManager?.onSincronizacaoHighlights) {
        window.RedactionManager.onSincronizacaoHighlights();
    }
    if (typeof modoRecorteAtivo !== 'undefined' && modoRecorteAtivo && typeof desativarOverlayRecorte === 'function') {
        desativarOverlayRecorte();
    }
    if (typeof fecharTudoWizard === 'function') fecharTudoWizard();
    if (typeof fecharPopupClassificacao === 'function') fecharPopupClassificacao();
    if (window.FavoritosPanelManager && typeof FavoritosPanelManager.isAberto === 'function' && FavoritosPanelManager.isAberto()) {
        FavoritosPanelManager.fechar(false);
    }

    const paginaAnterior = PdfEngine.getCurrentPage() || 1;

    await window.SplashScreenManager.showWithYield("Inspecionando novo PDF...");

    try {
        // Invariante: NÃO chamar limparNumeroProcesso() no retorno de diligência, pois o processo é o mesmo.
        // Caso a capa do PDF atualizado contenha CNJ válido, onProcessoIdentificado atualizará o valor.
        const resultado = await PdfEngine.carregarPDF(file, { modo: 'substituicao' });

        if (resultado && resultado.ok) {
            if (window.TextCaptureManager) TextCaptureManager.limpar(true, false);
            if (!document.getElementById('tab-leitura').classList.contains('active')) {
                trocarAba('leitura');
            }
            await window.RenderCycle.awaitNextFrame();
            PdfEngine.goToPage(paginaAnterior, { silencioso: true });
            const overridesAtivos = typeof PdfEngine.getOverridesCount === 'function' ? PdfEngine.getOverridesCount() : 0;
            const msgAtualizacao = overridesAtivos > 0
                ? `PDF atualizado (${resultado.numPaginas} págs.)! Ajustes de zoom/rotação mantidos por número de página.`
                : `PDF atualizado com sucesso (${resultado.numPaginas} págs.)! Sessão e leitura mantidas.`;
            exibirToast(msgAtualizacao, 'sucesso');
        } else if (resultado && resultado.motivo === 'recusado') {
            BackupManager.descartarAtualizacaoPdf();
            exibirToast('Atualização de PDF cancelada. O documento anterior foi mantido intacto.', 'info');
        }
    } catch (err) {
        console.error('[Juris Notes ED] Erro durante Hot-Swap de PDF:', err);
        BackupManager.descartarAtualizacaoPdf();
        exibirToast('Falha ao atualizar o PDF. O documento anterior foi preservado.', 'erro');
    } finally {
        window.SplashScreenManager.hide();
        inputEl.value = '';
    }
};
/* ================================================
   balanca-manager.js — v1.1.0
   Módulo de Integração Segura de Painéis HTML Externos
   ================================================ */
window.BalancaManager = (function() {
    'use strict';
    
    const MAX_LEGACY_HTML_BYTES = 10 * 1024 * 1024; // 10 MB

    let htmlState = null;
    let pendingTasksCount = 0;
    let iframeContentReady = false;
    let iframeNeedsReload = true;
    let iframeLoadSeq = 0;
    let pendingLoadListener = null;

    function _obterTargetOrigin() {
        return (window.location.origin && window.location.origin !== 'null')
            ? window.location.origin
            : '*';
    }

    function _limparLoadListener(iframe) {
        if (iframe && pendingLoadListener) {
            iframe.removeEventListener('load', pendingLoadListener);
            pendingLoadListener = null;
        }
    }

    function _iframePossuiConteudoValido(iframe) {
        try {
            const doc = iframe?.contentDocument || iframe?.contentWindow?.document;
            return Boolean(doc && doc.readyState === 'complete' && doc.body && doc.body.childElementCount > 0);
        } catch (_) {
            return false;
        }
    }

    /**
     * Carrega um Dossiê em iframe.srcdoc uma única vez, controlando prontidão real via sequência monotônica.
     */
    function _carregarSrcdoc(iframe, conteudoHtml, { rolarParaTrilha = false } = {}) {
        if (!iframe || !conteudoHtml) return;

        _limparLoadListener(iframe);
        iframeContentReady = false;
        iframeNeedsReload = false;
        const seq = ++iframeLoadSeq;

        const onLoad = () => {
            if (pendingLoadListener === onLoad) pendingLoadListener = null;
            if (seq !== iframeLoadSeq) return;

            if (_iframePossuiConteudoValido(iframe)) {
                iframeContentReady = true;
            }
            sincronizarContextoDossie(typeof topicos !== 'undefined' ? topicos : []);
            if (rolarParaTrilha) {
                aguardarDomERolarParaTrilha(iframe);
            }
        };

        pendingLoadListener = onLoad;
        iframe.addEventListener('load', onLoad, { once: true });

        iframe.removeAttribute('src');
        iframe.removeAttribute('srcdoc');
        void iframe.offsetWidth; // garante novo ciclo de navegação ao reatribuir srcdoc
        iframe.srcdoc = conteudoHtml;
    }

    function _carregarGerador(iframe) {
        if (!iframe) return;

        _limparLoadListener(iframe);
        iframeContentReady = false;
        iframeNeedsReload = true;
        const seq = ++iframeLoadSeq;

        const onLoad = () => {
            if (pendingLoadListener === onLoad) pendingLoadListener = null;
            if (seq !== iframeLoadSeq) return;
            sincronizarContextoDossie(typeof topicos !== 'undefined' ? topicos : []);
        };

        pendingLoadListener = onLoad;
        iframe.addEventListener('load', onLoad, { once: true });

        iframe.removeAttribute('srcdoc');
        iframe.src = urlDoGerador();
    }

    function obterTemaModulo() {
        const metaModulo = document.querySelector('meta[name="juris-module"]');
        const module = metaModulo ? metaModulo.content : 'ro';
        if (!metaModulo) console.warn('[Juris Notes] Meta tag juris-module ausente. Usando tema padrão (RO).');
        return ['ro', 'ed', 'ai'].includes(module) ? module : 'ro';
    }

    function urlDoGerador() {
        return `../dossie/index.html?theme=${obterTemaModulo()}`;
    }

    function garantirTemaNoHtml(rawHtml) {
        if (!rawHtml || typeof rawHtml !== 'string') return rawHtml;
        try {
            const parser = new DOMParser();
            const doc = parser.parseFromString(rawHtml, 'text/html');
            doc.documentElement.setAttribute('data-theme', obterTemaModulo());
            return '<!DOCTYPE html>\n' + doc.documentElement.outerHTML;
        } catch (e) {
            return rawHtml;
        }
    }

    function _isLoopbackDev(origin) {
        try {
            const u = new URL(origin);
            return u.hostname === 'localhost' || u.hostname === '127.0.0.1';
        } catch (_) {
            return false;
        }
    }

    // Active Element Guard: modal aberto = atalho inativo (protege gate e evita reload destrutivo do srcdoc)
    document.addEventListener('keydown', function(e) {
        if (e.altKey && (e.key === 'b' || e.key === 'B')) {
            if (window.JurisBackdrop
                ? window.JurisBackdrop.isOpen()
                : document.getElementById('balanca-painel')?.style.display === 'flex') {
                return;
            }
            const activeTag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
            const isTyping = activeTag === 'input' || activeTag === 'textarea' || document.activeElement?.isContentEditable;
            
            if (!isTyping) {
                e.preventDefault();
                // Se já tem HTML, apenas abre. Se não, abre o gerador.
                htmlState ? abrirPainel() : resetToGenerator();
            }
        }
    });

    // Validação estrita por fonte (iframe.contentWindow) e origem exata (loopback só se o host pai for dev)
    window.addEventListener('message', function(event) {
        const iframe = document.getElementById('balanca-iframe');
        if (!iframe || event.source !== iframe.contentWindow) return;

        const isSameOrigin = event.origin === window.location.origin;
        const isLocalDevCrossPort = _isLoopbackDev(window.location.origin) && _isLoopbackDev(event.origin);
        if (!isSameOrigin && !isLocalDevCrossPort) return;

        if (event.data && event.data.type === 'DOSSIE_GENERATED') {
            htmlState = garantirTemaNoHtml(event.data.html);
            _carregarSrcdoc(iframe, htmlState, { rolarParaTrilha: false });

            atualizarInterface();

            if (typeof window.salvarBackupAutomatico === 'function') {
                window.salvarBackupAutomatico();
            }
            if (typeof window.exibirToast === 'function') {
                window.exibirToast('Dossiê vinculado com sucesso!', 'sucesso');
            }
        }
    });

    function abrirPainel(e) {
        const painel = document.getElementById('balanca-painel');
        if (painel) painel.style.display = 'flex';

        if (window.JurisBackdrop) {
            window.JurisBackdrop.open({
                id: 'balanca-painel',
                backdropEl: '#balanca-modal-backdrop',
                modalEl: painel,
                initialFocus: 'modal',
                returnFocusEl: (e && e.currentTarget) ? e.currentTarget : undefined,
                onClose: ({ force }) => fecharPainel({ force: Boolean(force) })
            });
        } else {
            const bk = document.getElementById('balanca-modal-backdrop');
            if (bk) bk.style.display = 'block';
        }

        const iframe = document.getElementById('balanca-iframe');
        if (!iframe) return;

        if (htmlState) {
            // Reaproveita o iframe já carregado sem flicker nem nova janela de corrida
            if (!iframeNeedsReload && iframeContentReady && _iframePossuiConteudoValido(iframe)) {
                sincronizarContextoDossie(typeof topicos !== 'undefined' ? topicos : []);
                rolarParaTrilhaDeJulgamento(iframe.contentDocument);
            } else {
                _carregarSrcdoc(iframe, htmlState, { rolarParaTrilha: true });
            }
        } else {
            _carregarGerador(iframe);
        }
    }

    /**
     * Aguarda o DOM interno do iframe estar pronto (sem número mágico de tempo)
     * e então executa a busca + scroll até a Trilha de Julgamento.
     */
    function aguardarDomERolarParaTrilha(iframe, tentativas = 0) {
        const MAX_TENTATIVAS = 20; // ~1s no total (20 x 50ms)
        const doc = iframe.contentDocument;

        if (!doc || doc.readyState !== 'complete') {
            if (tentativas < MAX_TENTATIVAS) {
                setTimeout(() => aguardarDomERolarParaTrilha(iframe, tentativas + 1), 50);
            }
            return;
        }

        rolarParaTrilhaDeJulgamento(doc);
    }

    function rolarParaTrilhaDeJulgamento(doc) {
        try {
            // ESTRATÉGIA 1 (preferencial e confirmada no gerador atual):
            // id="secao-trilha-julgamento" já existe em index.html do Dossiê.
            let alvo = doc.getElementById('secao-trilha-julgamento');

            // ESTRATÉGIA 2 (fallback de compatibilidade retroativa):
            // cobre dossiês antigos salvos sem o id, e também variações de
            // numeração/rótulo (ex.: "4. Trilha de Julgamento (Arraste para Reordenar)").
            if (!alvo) {
                const candidatos = Array.from(doc.querySelectorAll('h1, h2, h3, h4, div.section-title'));
                alvo = candidatos.find(el =>
                    el.textContent.trim().toLowerCase().includes('trilha de julgamento')
                );
            }

            if (alvo) {
                alvo.scrollIntoView({ behavior: 'smooth', block: 'start' });
                // Reaproveita a animação já existente no projeto (juris-reader-tools.css)
                alvo.classList.add('card-flash-focus');
                setTimeout(() => alvo.classList.remove('card-flash-focus'), 1300);
            }
        } catch (e) {
            console.warn('[Juris Notes] Não foi possível localizar a Trilha de Julgamento no dossiê.', e);
        }
    }

    // (abrirLembretes removido - transferido para TaskManager nativo)

    function sincronizarContextoDossie(topicosInjetados) {
        const iframe = document.getElementById('balanca-iframe');
        if (iframe && iframe.contentWindow) {
            const arrayReferencia = topicosInjetados || (typeof topicos !== 'undefined' ? topicos : []);
            const topicosAtivos = arrayReferencia.map(t => ({
                id: t.id,
                nome: t.nome,
                cor: t.cor
            }));
            iframe.contentWindow.postMessage({
                type: 'SYNC_TOPICS',
                theme: obterTemaModulo(),
                topicos: topicosAtivos
            }, _obterTargetOrigin());
        }
    }

    function resetToGenerator() {
        if (htmlState !== null) {
            const confirmacao = confirm("⚠️ Atenção:\n\nIsso substituirá o Dossiê atual. Se você fez marcações de checkbox que não foram salvas no backup principal, elas serão perdidas.\n\nDeseja gerar um novo dossiê?");
            if (!confirmacao) return;
        }

        htmlState = null;
        pendingTasksCount = 0;
        iframeContentReady = false;
        iframeNeedsReload = true;

        // Delega a definição de iframe.src exclusivamente a abrirPainel() (elimina duplo carregamento)
        abrirPainel();
        atualizarInterface();
    }

    // ==========================================
    // NOVO: DELEGAÇÃO DE TAREFAS
    // ==========================================
    function avaliarTarefasPendentes() {
        // Redireciona para o TaskManager nativo
        const badge = document.getElementById('badge-tarefas');
        if(badge && badge.style.display !== 'none') {
            return parseInt(badge.textContent.replace('+', '')) || 0;
        }
        return 0;
    }

    // ==========================================
    // NOVO: ATUALIZAÇÃO VISUAL CENTRALIZADA
    // ==========================================
    function atualizarInterface() {
        const btnBalanca = document.getElementById('btn-balanca-justica');
        const btnLembrete = document.getElementById('btn-lembretes-tarefa');
        
        if (!btnBalanca || !btnLembrete) return;

        // Regra 1: O ícone da balança só fica amarelo se houver HTML carregado
        if (htmlState) {
            btnBalanca.classList.add('is-loaded');
        } else {
            btnBalanca.classList.remove('is-loaded');
        }
        
        // Regra 2: O Lembrete agora é nativo e independe da balança
        btnLembrete.disabled = false;
    }

    function fecharPainel(options = {}) {
        const opts = (options && !(options instanceof Event)) ? options : {};
        const force = Boolean(opts.force);

        if (!force) {
            sincronizarEstadoInterno();
            atualizarInterface();
        }

        const painel = document.getElementById('balanca-painel');
        if (painel) painel.style.display = 'none';

        if (window.JurisBackdrop) {
            window.JurisBackdrop.close('balanca-painel', { restoreFocus: !force });
        } else {
            const bk = document.getElementById('balanca-modal-backdrop');
            if (bk) bk.style.display = 'none';
        }

        if (!force && typeof window.salvarBackupAutomatico === 'function') {
            window.salvarBackupAutomatico();
        }
    }

    function processarUpload(event) {
        const file = event.target.files[0];
        if (!file) return;

        if (file.size > MAX_LEGACY_HTML_BYTES) {
            if (typeof window.exibirToast === 'function') {
                window.exibirToast('Arquivo HTML muito grande (limite de 10 MB).', 'erro');
            }
            event.target.value = '';
            return;
        }

        const confirmar = confirm(
            `⚠️ Confirmação de Segurança (Importar Legado)\n\n` +
            `Arquivo: "${file.name}"\n\n` +
            `Arquivos HTML importados podem executar scripts no contexto da sessão atual do Juris Notes. ` +
            `Prossiga apenas se este arquivo for um Dossiê gerado pelo próprio sistema ou de origem confiável.\n\n` +
            `Deseja importar este arquivo?`
        );
        if (!confirmar) {
            event.target.value = '';
            return;
        }

        const reader = new FileReader();
        reader.onload = function(e) {
            const conteudo = typeof e.target.result === 'string' ? e.target.result : '';
            if (!conteudo.trim()) {
                if (typeof window.exibirToast === 'function') {
                    window.exibirToast('O arquivo selecionado está vazio.', 'aviso');
                }
                return;
            }

            htmlState = garantirTemaNoHtml(conteudo);
            iframeContentReady = false;
            iframeNeedsReload = true;
            atualizarInterface();

            if (typeof window.salvarBackupAutomatico === 'function') {
                window.salvarBackupAutomatico();
            }
            if (typeof window.exibirToast === 'function') {
                window.exibirToast('Painel HTML importado e ancorado com sucesso!', 'sucesso');
            }
            // Carregamento único centralizado em abrirPainel()
            abrirPainel();
        };
        reader.readAsText(file);
        event.target.value = '';
    }

    function renderizarIframe(conteudoHTML) {
        const iframe = document.getElementById('balanca-iframe');
        if (!iframe || typeof conteudoHTML !== 'string' || !conteudoHTML.trim()) return;
        htmlState = garantirTemaNoHtml(conteudoHTML);
        _carregarSrcdoc(iframe, htmlState, { rolarParaTrilha: false });
    }

    function sincronizarEstadoInterno() {
        const iframe = document.getElementById('balanca-iframe');
        // Proteção contra perda de dados: jamais serializa enquanto o iframe ainda não concluiu o load
        if (!iframe || !htmlState || !iframeContentReady) return;
        if (!_iframePossuiConteudoValido(iframe)) return;

        try {
            const doc = iframe.contentDocument || iframe.contentWindow.document;

            doc.querySelectorAll('textarea').forEach(el => el.textContent = el.value);
            doc.querySelectorAll('input[type="text"], input[type="number"], input[type="hidden"]').forEach(el => el.setAttribute('value', el.value));

            doc.querySelectorAll('input[type="checkbox"], input[type="radio"]').forEach(el => {
                if (el.checked) el.setAttribute('checked', 'checked');
                else el.removeAttribute('checked');
            });

            doc.querySelectorAll('select').forEach(select => {
                Array.from(select.options).forEach(opt => {
                    if (opt.selected) opt.setAttribute('selected', 'selected');
                    else opt.removeAttribute('selected');
                });
            });

            doc.documentElement.setAttribute('data-theme', obterTemaModulo());
            htmlState = '<!DOCTYPE html>\n' + doc.documentElement.outerHTML;
        } catch (e) {
            console.error('[Juris Notes] Sincronização do painel falhou.', e);
        }
    }

    function getHtmlState() {
        return htmlState;
    }

    function restoreHtmlState(htmlData) {
        if (typeof htmlData === 'string' && htmlData.trim() && htmlData.length <= MAX_LEGACY_HTML_BYTES) {
            htmlState = garantirTemaNoHtml(htmlData);
            iframeContentReady = false;
            iframeNeedsReload = true;
            // Carregamento diferido: só renderiza quando o usuário abrir o Dossiê (economiza CPU/memória na retomada)
        } else {
            htmlState = null;
            iframeContentReady = false;
            iframeNeedsReload = true;
        }
        atualizarInterface();
    }

    function resetarEstado() {
        htmlState = null;
        pendingTasksCount = 0;
        iframeContentReady = false;
        iframeNeedsReload = true;
        iframeLoadSeq++;

        const iframe = document.getElementById('balanca-iframe');
        if (iframe) {
            _limparLoadListener(iframe);
            iframe.removeAttribute('srcdoc');
            iframe.removeAttribute('src');
        }
        atualizarInterface();
    }

    return { 
        abrirPainel, 
        fecharPainel, 
        processarUpload, 
        getHtmlState, 
        restoreHtmlState,
        resetarEstado,
        resetToGenerator,
        getPendingTasks: avaliarTarefasPendentes,
        sincronizarTopicos: sincronizarContextoDossie 
    };
})();
